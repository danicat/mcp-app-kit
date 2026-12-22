// Copyright 2026 Daniela Petruzalek
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

import {
  KIT_AUTH_SETUP_CSS,
  KIT_PRIMITIVES_CSS,
  KIT_SHADOW_BASE_CSS,
} from "./embedded-styles.js";
import { dismissKitTooltips } from "./feedback.js";
import { getDefaultModalStack } from "./modal.js";
import { attachDialogLightDismissFallback } from "./settings-dialog.js";
import { syncHostThemeAttribute } from "./theme.js";

export type AuthBackend = "gemini_enterprise" | "gemini_api" | "none";
export type AuthSetupTab = "enterprise" | "api_key";
export type AuthFeedbackKind = "idle" | "info" | "success" | "error";

export interface AuthStatusSnapshot {
  configured: boolean;
  backend: AuthBackend;
  envPath: string;
  envExists?: boolean;
  source?: string;
  project?: string;
  location?: string;
  detail?: string;
}

export interface AuthSetupFeedback {
  kind: AuthFeedbackKind;
  message: string;
}

export interface AuthSetupStateSnapshot {
  readonly authSetupOpen: boolean;
  readonly allowDismiss: boolean;
  readonly activeTab: AuthSetupTab;
  readonly project: string;
  readonly location: string;
  readonly busyAction: "save" | "test" | "refresh" | null;
  readonly enterpriseVerified: boolean;
  readonly apiKeyVerified: boolean;
  readonly feedback: AuthSetupFeedback;
  readonly reason: string;
  readonly status: AuthStatusSnapshot;
}

export interface EnterpriseConfigureResult {
  status: AuthStatusSnapshot;
  message?: string;
}

export interface RefreshAuthResult {
  ok: boolean;
  status: AuthStatusSnapshot;
  message?: string;
}

export interface AuthSetupToolBridge {
  /** Calls `app_configure_enterprise_auth({ project, location })`. Save only: no probe, no auto-close. */
  configureEnterpriseAuth(
    params: {
      project: string;
      location: string;
    },
    currentStatus: AuthStatusSnapshot,
  ): Promise<EnterpriseConfigureResult>;
  /** Calls `app_refresh_auth({ expected_backend })`. */
  refreshAuth(
    params: {
      expected_backend: "gemini_enterprise" | "gemini_api";
    },
    currentStatus: AuthStatusSnapshot,
  ): Promise<RefreshAuthResult>;
}

export interface AuthSetupControllerOptions {
  status: AuthStatusSnapshot;
  bridge: AuthSetupToolBridge;
  /** Whether the screen starts open. Defaults to `false` (Lazy AI Auth: never block first launch). */
  open?: boolean;
  /** Allow dismissing/cancelling back to non-AI mode without verifying credentials. Defaults to `true`. */
  allowDismiss?: boolean;
  /**
   * When true, revokes `allowDismiss` whenever refreshed status becomes unconfigured.
   * Defaults to `false` so users can always cancel back to degraded non-AI mode.
   */
  mandatory?: boolean;
  /** Initial active tab. Defaults to `"api_key"` if current backend is `"gemini_api"`, else `"enterprise"`. */
  initialTab?: AuthSetupTab;
  onContinue?: (status: AuthStatusSnapshot, snapshot: AuthSetupStateSnapshot) => void;
  onDismiss?: (currentStatus: AuthStatusSnapshot, snapshot: AuthSetupStateSnapshot) => void;
  onStateChange?: (snapshot: AuthSetupStateSnapshot, currentStatus: AuthStatusSnapshot) => void;
}

export interface OpenConfigureAISupportOptions {
  /** Optional preferred tab to show when opening. */
  tab?: AuthSetupTab;
  /** Optional plain-English explanation of which AI feature triggered the dialog. */
  reason?: string;
}

export interface ConfigureAISupportDialogOptions {
  controller: AuthSetupController;
  /** Mount parent element. Defaults to `document.body` if available. */
  mountParent?: HTMLElement | null;
  /** Optional custom clipboard writer for tests. */
  copyText?: (text: string) => Promise<void>;
  /** Optional document override for tests. */
  document?: Document;
}

export interface ConfigureAISupportDialogHandle {
  /** Host wrapper element (`<div class="kit-auth-dialog-host">`) mounted in the document. */
  readonly element: HTMLElement;
  /** Native `<dialog closedby="any">` element inside the open Shadow Root. */
  readonly dialog: HTMLDialogElement;
  /** Open Shadow Root isolating modal and card styles, or `null` in non-Shadow-DOM mocks. */
  readonly shadowRoot: ShadowRoot | null;
  /** Opens Configure AI support on demand; resolves with verified status on Continue or `null` on Cancel/Dismiss. */
  openConfigureAISupport: (
    opts?: OpenConfigureAISupportOptions,
  ) => Promise<AuthStatusSnapshot | null>;
  /** Returns current status immediately if already configured, else opens the modal on demand. */
  ensureAIAuth: (
    opts?: OpenConfigureAISupportOptions,
  ) => Promise<AuthStatusSnapshot | null>;
  /** Closes the modal dialog cleanly back to non-AI mode. */
  close: () => void;
  /** Returns true while the dialog is open. */
  isOpen: () => boolean;
  /** Re-renders the dialog view from current controller state. */
  render: () => void;
  /** Cleans up listeners, observers, and DOM nodes. */
  destroy: () => void;
}

export interface ConfigureAISupportViewOptions {
  controller: AuthSetupController;
  /** Optional custom clipboard writer for tests. */
  copyText?: (text: string) => Promise<void>;
  /** Optional document override for tests. */
  document?: Document;
}

export interface ConfigureAISupportViewHandle {
  /** Host wrapper element (`<div class="kit-auth-host">`) to mount in the document. */
  readonly element: HTMLElement;
  /** Open Shadow Root isolating kit styles from host resets, or `null` in non-Shadow-DOM mocks. */
  readonly shadowRoot: ShadowRoot | null;
  render: () => void;
  destroy: () => void;
}

/** 2-line `.env` snippet shown in the API Key tab (contains zero realistic key literals). */
export const API_KEY_ENV_SNIPPET =
  "GOOGLE_GENAI_USE_ENTERPRISE=false\nGEMINI_API_KEY=<your-api-key>";

const DEFAULT_LOCATION = "global";

function normalizeLocation(value?: string): string {
  const trimmed = (value ?? "").trim();
  return trimmed.length > 0 ? trimmed : DEFAULT_LOCATION;
}

/**
 * Coordinates the centered 2-tab Configure AI support screen: directly owns state
 * transitions, enforces the explicit `authSetupOpen` anti-auto-close guard across
 * Save, Test, Refresh, and incoming status updates, invokes the async tool bridge,
 * and notifies subscribers on state changes.
 */
export class AuthSetupController {
  private state: AuthSetupStateSnapshot;
  private locationEdited = false;
  private readonly mandatory: boolean;
  private readonly bridge: AuthSetupToolBridge;
  private readonly listeners = new Set<
    (snapshot: AuthSetupStateSnapshot, currentStatus: AuthStatusSnapshot) => void
  >();
  private readonly onContinueCb?: (
    status: AuthStatusSnapshot,
    snapshot: AuthSetupStateSnapshot,
  ) => void;
  private readonly onDismissCb?: (
    currentStatus: AuthStatusSnapshot,
    snapshot: AuthSetupStateSnapshot,
  ) => void;

  constructor(opts: AuthSetupControllerOptions) {
    this.mandatory = opts.mandatory ?? false;
    this.state = {
      authSetupOpen: opts.open ?? false,
      allowDismiss: opts.allowDismiss ?? (this.mandatory ? opts.status.configured : true),
      activeTab:
        opts.initialTab ??
        (opts.status.backend === "gemini_api" ? "api_key" : "enterprise"),
      project: (opts.status.project ?? "").trim(),
      location: normalizeLocation(opts.status.location),
      busyAction: null,
      enterpriseVerified: false,
      apiKeyVerified: false,
      feedback: { kind: "idle", message: "" },
      reason: "",
      status: { ...opts.status },
    };
    this.bridge = opts.bridge;
    this.onContinueCb = opts.onContinue;
    this.onDismissCb = opts.onDismiss;
    if (opts.onStateChange) {
      this.listeners.add(opts.onStateChange);
    }
  }

  getSnapshot(): AuthSetupStateSnapshot {
    return {
      ...this.state,
      feedback: { ...this.state.feedback },
      status: { ...this.state.status },
    };
  }

  canContinue(): boolean {
    return this.state.activeTab === "enterprise"
      ? this.state.enterpriseVerified
      : this.state.apiKeyVerified;
  }

  subscribe(
    listener: (snapshot: AuthSetupStateSnapshot, currentStatus: AuthStatusSnapshot) => void,
  ): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(): AuthSetupStateSnapshot {
    const snap = this.getSnapshot();
    for (const listener of this.listeners) {
      listener(snap, snap.status);
    }
    return snap;
  }

  open(opts?: {
    tab?: AuthSetupTab;
    allowDismiss?: boolean;
    reason?: string;
  }): AuthSetupStateSnapshot {
    this.state = {
      ...this.state,
      authSetupOpen: true,
      allowDismiss:
        opts?.allowDismiss ??
        (this.mandatory ? this.state.status.configured : true),
      activeTab: opts?.tab ?? this.state.activeTab,
      busyAction: null,
      enterpriseVerified: false,
      apiKeyVerified: false,
      feedback: { kind: "idle", message: "" },
      reason: (opts?.reason ?? "").trim(),
    };
    return this.emit();
  }

  setTab(tab: AuthSetupTab): AuthSetupStateSnapshot {
    this.state = {
      ...this.state,
      activeTab: tab,
      feedback: { kind: "idle", message: "" },
    };
    return this.emit();
  }

  setLocation(location: string): AuthSetupStateSnapshot {
    return this.setEnterpriseFields({ location });
  }

  resetLocationEdited(): void {
    this.locationEdited = false;
  }

  setEnterpriseFields(fields: {
    project?: string;
    location?: string;
  }): AuthSetupStateSnapshot {
    const nextProject =
      fields.project !== undefined ? fields.project : this.state.project;
    const nextLocation =
      fields.location !== undefined ? fields.location : this.state.location;
    if (fields.location !== undefined) {
      this.locationEdited = true;
    }
    const changed =
      nextProject !== this.state.project || nextLocation !== this.state.location;
    this.state = {
      ...this.state,
      project: nextProject,
      location: nextLocation,
      enterpriseVerified: changed ? false : this.state.enterpriseVerified,
    };
    return this.emit();
  }

  /**
   * Updates status from background/server events without ever auto-closing the
   * setup screen, even if `status.configured` becomes `true`.
   * Hydrates `location` from non-empty `status.location` while the user has not
   * manually edited the Location field (even over the `"global"` default).
   */
  receiveStatusUpdate(status: AuthStatusSnapshot): AuthSetupStateSnapshot {
    // Anti-auto-close guard: never flip authSetupOpen to false when status.configured turns true.
    // Gate enforcement: whenever status flips to unconfigured (e.g. external .env deletion),
    // revoke allowDismiss so the user cannot dismiss past the mandatory AI setup gate.
    const incomingLocation = (status.location ?? "").trim();
    const nextLocation =
      !this.locationEdited && incomingLocation.length > 0
        ? incomingLocation
        : this.state.location;
    this.state = {
      ...this.state,
      allowDismiss: this.mandatory
        ? status.configured
          ? this.state.allowDismiss
          : false
        : this.state.allowDismiss,
      status: { ...status },
      project: this.state.project || (status.project ?? "").trim(),
      location: nextLocation,
    };
    return this.emit();
  }

  /**
   * Saves Enterprise Project ID and Location via the tool bridge without probing
   * or auto-closing; resets verification so Continue stays disabled until Test passes.
   */
  async saveEnterprise(): Promise<AuthSetupStateSnapshot> {
    const project = this.state.project.trim();
    const location = normalizeLocation(this.state.location);
    if (!project) {
      this.state = {
        ...this.state,
        busyAction: null,
        enterpriseVerified: false,
        feedback: {
          kind: "error",
          message: "Enter a Google Cloud Project ID before saving.",
        },
      };
      return this.emit();
    }

    this.state = { ...this.state, busyAction: "save" };
    this.emit();

    try {
      const currentStatus = { ...this.state.status };
      const result = await this.bridge.configureEnterpriseAuth(
        { project, location },
        currentStatus,
      );
      // Save only: resets verification so Continue stays disabled until Test passes green; never auto-closes.
      this.state = {
        ...this.state,
        allowDismiss: this.mandatory
          ? result.status.configured
            ? this.state.allowDismiss
            : false
          : this.state.allowDismiss,
        busyAction: null,
        enterpriseVerified: false,
        status: { ...result.status },
        project: (result.status.project ?? project).trim(),
        location: normalizeLocation(result.status.location ?? location),
        feedback: {
          kind: "info",
          message:
            result.message ??
            "Saved project and location. Select Test to verify access.",
        },
      };
    } catch (err) {
      this.state = {
        ...this.state,
        busyAction: null,
        enterpriseVerified: false,
        feedback: {
          kind: "error",
          message:
            (err instanceof Error ? err.message : String(err)) ||
            "Could not save settings.",
        },
      };
    }
    return this.emit();
  }

  /**
   * Probes Enterprise credentials via the tool bridge without auto-closing;
   * enables Continue when verification succeeds.
   */
  async testEnterprise(): Promise<AuthSetupStateSnapshot> {
    this.state = { ...this.state, busyAction: "test" };
    this.emit();

    try {
      const currentStatus = { ...this.state.status };
      const result = await this.bridge.refreshAuth(
        { expected_backend: "gemini_enterprise" },
        currentStatus,
      );
      // Never auto-closes: enables Continue when ok === true and waits for explicit user click.
      this.state = {
        ...this.state,
        allowDismiss: this.mandatory
          ? result.status.configured
            ? this.state.allowDismiss
            : false
          : this.state.allowDismiss,
        busyAction: null,
        enterpriseVerified: result.ok,
        status: { ...result.status },
        feedback: {
          kind: result.ok ? "success" : "error",
          message:
            result.message ??
            (result.ok
              ? "Connection verified. Select Continue to proceed."
              : result.status.detail || "Connection check failed."),
        },
      };
    } catch (err) {
      this.state = {
        ...this.state,
        busyAction: null,
        enterpriseVerified: false,
        feedback: {
          kind: "error",
          message:
            (err instanceof Error ? err.message : String(err)) ||
            "Connection check failed.",
        },
      };
    }
    return this.emit();
  }

  /**
   * Refreshes and probes local API key credentials via the tool bridge without
   * auto-closing; enables Continue when verification succeeds.
   */
  async refreshApiKey(): Promise<AuthSetupStateSnapshot> {
    this.state = { ...this.state, busyAction: "refresh" };
    this.emit();

    try {
      const currentStatus = { ...this.state.status };
      const result = await this.bridge.refreshAuth(
        { expected_backend: "gemini_api" },
        currentStatus,
      );
      // Never auto-closes: enables Continue when ok === true and waits for explicit user click.
      this.state = {
        ...this.state,
        allowDismiss: this.mandatory
          ? result.status.configured
            ? this.state.allowDismiss
            : false
          : this.state.allowDismiss,
        busyAction: null,
        apiKeyVerified: result.ok,
        status: { ...result.status },
        feedback: {
          kind: result.ok ? "success" : "error",
          message:
            result.message ??
            (result.ok
              ? "API key verified. Select Continue to proceed."
              : result.status.detail || "API key check failed."),
        },
      };
    } catch (err) {
      this.state = {
        ...this.state,
        busyAction: null,
        apiKeyVerified: false,
        feedback: {
          kind: "error",
          message:
            (err instanceof Error ? err.message : String(err)) ||
            "API key check failed.",
        },
      };
    }
    return this.emit();
  }

  /** Closes the setup screen ONLY when the active tab has passed verification. */
  continueSetup(): boolean {
    if (!this.canContinue()) {
      return false;
    }
    this.state = {
      ...this.state,
      authSetupOpen: false,
      busyAction: null,
    };
    const snap = this.emit();
    this.onContinueCb?.(snap.status, snap);
    return true;
  }

  /** Dismisses the setup screen ONLY when `allowDismiss` is true. */
  dismiss(): boolean {
    if (!this.state.allowDismiss) {
      return false;
    }
    this.state = {
      ...this.state,
      authSetupOpen: false,
      busyAction: null,
    };
    const snap = this.emit();
    this.onDismissCb?.(snap.status, snap);
    return true;
  }
}

let authDialogIdCounter = 0;

function buildConfigureAISupportSection(
  doc: Document,
  controller: AuthSetupController,
  copyText?: (text: string) => Promise<void>,
  titleId?: string,
  dismissLabel = "Close",
): { root: HTMLElement; render: () => void } {
  const root = doc.createElement("section");
  root.className = "kit-auth-setup";
  root.setAttribute("aria-label", "Configure App AI");

  const card = doc.createElement("div");
  card.className = "kit-auth-card";
  root.appendChild(card);

  // Header
  const header = doc.createElement("div");
  header.className = "kit-auth-header";

  const titleWrap = doc.createElement("div");
  const title = doc.createElement("h2");
  if (titleId) {
    title.id = titleId;
  }
  title.className = "kit-auth-title";
  title.textContent = "Configure App AI";
  const subtitle = doc.createElement("p");
  subtitle.className = "kit-auth-subtitle";
  subtitle.textContent =
    "Choose Google Cloud credentials or a Gemini API key file to enable App AI features.";
  titleWrap.appendChild(title);
  titleWrap.appendChild(subtitle);
  header.appendChild(titleWrap);

  const dismissBtn = doc.createElement("button");
  dismissBtn.type = "button";
  dismissBtn.className = "kit-btn kit-btn-ghost";
  dismissBtn.textContent = dismissLabel;
  dismissBtn.addEventListener("click", () => {
    controller.dismiss();
  });
  header.appendChild(dismissBtn);
  card.appendChild(header);

  // Contextual reason banner (when opened lazily by an AI feature trigger)
  const reasonEl = doc.createElement("div");
  reasonEl.className = "kit-auth-reason";
  reasonEl.hidden = true;
  card.appendChild(reasonEl);

  // Tabs
  const tabList = doc.createElement("div");
  tabList.className = "kit-auth-tabs";
  tabList.setAttribute("role", "tablist");
  tabList.setAttribute("aria-label", "Authentication method");

  const tabEnterprise = doc.createElement("button");
  tabEnterprise.type = "button";
  tabEnterprise.id = "kit-auth-tab-enterprise";
  tabEnterprise.className = "kit-auth-tab";
  tabEnterprise.setAttribute("role", "tab");
  tabEnterprise.setAttribute("aria-controls", "kit-auth-panel-enterprise");
  tabEnterprise.textContent = "Enterprise / ADC";
  tabEnterprise.addEventListener("click", () => {
    controller.setTab("enterprise");
  });

  const tabApiKey = doc.createElement("button");
  tabApiKey.type = "button";
  tabApiKey.id = "kit-auth-tab-apikey";
  tabApiKey.className = "kit-auth-tab";
  tabApiKey.setAttribute("role", "tab");
  tabApiKey.setAttribute("aria-controls", "kit-auth-panel-apikey");
  tabApiKey.textContent = "API Key";
  tabApiKey.addEventListener("click", () => {
    controller.setTab("api_key");
  });

  tabList.appendChild(tabEnterprise);
  tabList.appendChild(tabApiKey);
  card.appendChild(tabList);

  // Feedback banner
  const feedbackEl = doc.createElement("div");
  feedbackEl.className = "kit-status";
  feedbackEl.setAttribute("role", "status");
  feedbackEl.setAttribute("aria-live", "polite");
  feedbackEl.hidden = true;
  card.appendChild(feedbackEl);

  // Tab 1: Enterprise / ADC
  const panelEnterprise = doc.createElement("div");
  panelEnterprise.id = "kit-auth-panel-enterprise";
  panelEnterprise.className = "kit-auth-panel";
  panelEnterprise.setAttribute("role", "tabpanel");
  panelEnterprise.setAttribute("aria-labelledby", tabEnterprise.id);

  const projectField = doc.createElement("div");
  projectField.className = "kit-field";
  const projectLabel = doc.createElement("label");
  projectLabel.className = "kit-label";
  projectLabel.htmlFor = "kit-auth-project";
  projectLabel.textContent = "Project ID";
  const projectInput = doc.createElement("input");
  projectInput.id = "kit-auth-project";
  projectInput.type = "text";
  projectInput.className = "kit-input";
  projectInput.placeholder = "my-gcp-project";
  projectInput.autocomplete = "off";
  projectInput.addEventListener("input", () => {
    controller.setEnterpriseFields({ project: projectInput.value });
  });
  projectField.appendChild(projectLabel);
  projectField.appendChild(projectInput);

  const locationField = doc.createElement("div");
  locationField.className = "kit-field";
  const locationLabel = doc.createElement("label");
  locationLabel.className = "kit-label";
  locationLabel.htmlFor = "kit-auth-location";
  locationLabel.textContent = "Location";
  const locationInput = doc.createElement("input");
  locationInput.id = "kit-auth-location";
  locationInput.type = "text";
  locationInput.className = "kit-input";
  locationInput.placeholder = DEFAULT_LOCATION;
  locationInput.autocomplete = "off";
  locationInput.addEventListener("input", () => {
    controller.setLocation(locationInput.value);
  });
  locationField.appendChild(locationLabel);
  locationField.appendChild(locationInput);

  const enterpriseActions = doc.createElement("div");
  enterpriseActions.className = "kit-auth-actions";

  const saveBtn = doc.createElement("button");
  saveBtn.type = "button";
  saveBtn.className = "kit-btn";
  saveBtn.textContent = "Save";
  saveBtn.addEventListener("click", () => {
    void controller.saveEnterprise();
  });

  const testBtn = doc.createElement("button");
  testBtn.type = "button";
  testBtn.className = "kit-btn";
  testBtn.textContent = "Test";
  testBtn.addEventListener("click", () => {
    void controller.testEnterprise();
  });

  const enterpriseContinueBtn = doc.createElement("button");
  enterpriseContinueBtn.type = "button";
  enterpriseContinueBtn.className = "kit-btn kit-btn-primary";
  enterpriseContinueBtn.textContent = "Continue";
  enterpriseContinueBtn.addEventListener("click", () => {
    controller.continueSetup();
  });

  enterpriseActions.appendChild(saveBtn);
  enterpriseActions.appendChild(testBtn);
  enterpriseActions.appendChild(enterpriseContinueBtn);

  panelEnterprise.appendChild(projectField);
  panelEnterprise.appendChild(locationField);
  panelEnterprise.appendChild(enterpriseActions);
  card.appendChild(panelEnterprise);

  // Tab 2: API Key (zero raw-key input fields)
  const panelApiKey = doc.createElement("div");
  panelApiKey.id = "kit-auth-panel-apikey";
  panelApiKey.className = "kit-auth-panel";
  panelApiKey.setAttribute("role", "tabpanel");
  panelApiKey.setAttribute("aria-labelledby", tabApiKey.id);

  const apiHelp = doc.createElement("p");
  apiHelp.className = "kit-auth-help";
  apiHelp.textContent =
    "Add your Gemini API key to the credentials file below, then select Refresh.";
  panelApiKey.appendChild(apiHelp);

  const pathField = doc.createElement("div");
  pathField.className = "kit-field";
  const pathLabel = doc.createElement("span");
  pathLabel.className = "kit-label";
  pathLabel.textContent = "Credentials file";
  const pathRow = doc.createElement("div");
  pathRow.className = "kit-path-row";
  const pathCode = doc.createElement("code");
  pathCode.className = "kit-code";
  const copyPathBtn = doc.createElement("button");
  copyPathBtn.type = "button";
  copyPathBtn.className = "kit-btn";
  copyPathBtn.textContent = "Copy path";
  copyPathBtn.addEventListener("click", () => {
    const envPath = controller.getSnapshot().status.envPath;
    const writer =
      copyText ??
      (async (text: string) => {
        if (
          typeof navigator === "undefined" ||
          !navigator.clipboard ||
          typeof navigator.clipboard.writeText !== "function"
        ) {
          throw new Error("Clipboard access is unavailable.");
        }
        await navigator.clipboard.writeText(text);
      });
    void writer(envPath).then(
      () => {
        copyPathBtn.textContent = "Copied";
        setTimeout(() => {
          copyPathBtn.textContent = "Copy path";
        }, 1500);
      },
      () => {
        copyPathBtn.textContent = "Copy failed";
        setTimeout(() => {
          copyPathBtn.textContent = "Copy path";
        }, 1500);
      },
    );
  });
  pathRow.appendChild(pathCode);
  pathRow.appendChild(copyPathBtn);
  pathField.appendChild(pathLabel);
  pathField.appendChild(pathRow);
  panelApiKey.appendChild(pathField);

  const snippetField = doc.createElement("div");
  snippetField.className = "kit-field";
  const snippetLabel = doc.createElement("span");
  snippetLabel.className = "kit-label";
  snippetLabel.textContent = "File contents";
  const snippetPre = doc.createElement("pre");
  snippetPre.className = "kit-code";
  snippetPre.textContent = API_KEY_ENV_SNIPPET;
  snippetField.appendChild(snippetLabel);
  snippetField.appendChild(snippetPre);
  panelApiKey.appendChild(snippetField);

  const apiKeyActions = doc.createElement("div");
  apiKeyActions.className = "kit-auth-actions";

  const refreshBtn = doc.createElement("button");
  refreshBtn.type = "button";
  refreshBtn.className = "kit-btn";
  refreshBtn.textContent = "Refresh";
  refreshBtn.addEventListener("click", () => {
    void controller.refreshApiKey();
  });

  const apiKeyContinueBtn = doc.createElement("button");
  apiKeyContinueBtn.type = "button";
  apiKeyContinueBtn.className = "kit-btn kit-btn-primary";
  apiKeyContinueBtn.textContent = "Continue";
  apiKeyContinueBtn.addEventListener("click", () => {
    controller.continueSetup();
  });

  apiKeyActions.appendChild(refreshBtn);
  apiKeyActions.appendChild(apiKeyContinueBtn);
  panelApiKey.appendChild(apiKeyActions);
  card.appendChild(panelApiKey);

  const render = (): void => {
    const snap = controller.getSnapshot();
    root.hidden = !snap.authSetupOpen;
    dismissBtn.hidden = !snap.allowDismiss;

    if (snap.reason) {
      reasonEl.hidden = false;
      reasonEl.textContent = snap.reason;
    } else {
      reasonEl.hidden = true;
      reasonEl.textContent = "";
    }

    const isEnterprise = snap.activeTab === "enterprise";
    tabEnterprise.setAttribute("aria-selected", String(isEnterprise));
    tabApiKey.setAttribute("aria-selected", String(!isEnterprise));
    panelEnterprise.hidden = !isEnterprise;
    panelApiKey.hidden = isEnterprise;

    if (projectInput.value !== snap.project) {
      projectInput.value = snap.project;
    }
    if (locationInput.value !== snap.location) {
      locationInput.value = snap.location;
    }
    pathCode.textContent = snap.status.envPath;

    const busy = snap.busyAction !== null;
    saveBtn.disabled = busy;
    saveBtn.textContent = snap.busyAction === "save" ? "Saving..." : "Save";
    testBtn.disabled = busy;
    testBtn.textContent = snap.busyAction === "test" ? "Testing..." : "Test";
    enterpriseContinueBtn.disabled = busy || !snap.enterpriseVerified;

    refreshBtn.disabled = busy;
    refreshBtn.textContent =
      snap.busyAction === "refresh" ? "Checking..." : "Refresh";
    apiKeyContinueBtn.disabled = busy || !snap.apiKeyVerified;

    if (snap.feedback.kind === "idle" || !snap.feedback.message) {
      feedbackEl.hidden = true;
      feedbackEl.textContent = "";
    } else {
      feedbackEl.hidden = false;
      feedbackEl.className = `kit-status kit-status-${snap.feedback.kind}`;
      feedbackEl.textContent = snap.feedback.message;
    }
  };

  return { root, render };
}

/**
 * Renders the centered 2-tab Configure AI support screen inside an open Shadow Root
 * (with automatic Light/Dark theme sync and graceful fallback when `attachShadow` is unavailable):
 * - Tab 1 (`Enterprise / ADC`): Project ID + Location (`global`), Save / Test / Continue
 * - Tab 2 (`API Key`): Exact `.env` path + Copy path + 2-line `.env` snippet, Refresh / Continue
 * Never renders a raw API key input field and never auto-closes before Continue.
 */
export function createConfigureAISupportView(
  opts: ConfigureAISupportViewOptions,
): ConfigureAISupportViewHandle {
  const doc = opts.document ?? document;
  const controller = opts.controller;

  const host = doc.createElement("div");
  host.className = "kit-auth-host";

  let shadowRoot: ShadowRoot | null = null;
  if (typeof host.attachShadow === "function") {
    shadowRoot = host.attachShadow({ mode: "open" });
    const styleEl = doc.createElement("style");
    styleEl.textContent = `${KIT_SHADOW_BASE_CSS}\n${KIT_PRIMITIVES_CSS}\n${KIT_AUTH_SETUP_CSS}`;
    shadowRoot.appendChild(styleEl);
  }

  const detachThemeSync = syncHostThemeAttribute(host, doc);
  const { root, render: renderSection } = buildConfigureAISupportSection(
    doc,
    controller,
    opts.copyText,
  );

  if (shadowRoot) {
    shadowRoot.appendChild(root);
  } else {
    host.appendChild(root);
  }

  const render = (): void => {
    const snap = controller.getSnapshot();
    host.hidden = !snap.authSetupOpen;
    renderSection();
  };

  const unsubscribe = controller.subscribe(() => {
    render();
  });

  render();

  return {
    element: host,
    shadowRoot,
    render,
    destroy: () => {
      unsubscribe();
      detachThemeSync();
      host.remove?.();
    },
  };
}

/**
 * Creates an on-demand Shadow-DOM native `<dialog closedby="any">` modal for
 * **Lazy AI Auth**: apps open directly into their main UI in degraded non-AI
 * mode (zero blocking first-launch wall), and open Configure AI support only
 * when the user explicitly clicks an AI feature without valid credentials or
 * chooses Configure AI support from Settings (`⌘,`).
 */
export function createConfigureAISupportDialog(
  opts: ConfigureAISupportDialogOptions,
): ConfigureAISupportDialogHandle {
  const doc = opts.document ?? document;
  const controller = opts.controller;
  const titleId = `kit-auth-dialog-title-${++authDialogIdCounter}`;

  const host = doc.createElement("div");
  host.className = "kit-auth-dialog-host";

  let shadowRoot: ShadowRoot | null = null;
  if (typeof host.attachShadow === "function") {
    shadowRoot = host.attachShadow({ mode: "open" });
    const styleEl = doc.createElement("style");
    styleEl.textContent = `${KIT_SHADOW_BASE_CSS}\n${KIT_PRIMITIVES_CSS}\n${KIT_AUTH_SETUP_CSS}`;
    shadowRoot.appendChild(styleEl);
  }

  const detachThemeSync = syncHostThemeAttribute(host, doc);

  const dialog = doc.createElement("dialog");
  dialog.className = "kit-auth-dialog";
  dialog.setAttribute("closedby", "any");
  dialog.setAttribute("aria-labelledby", titleId);

  const { root, render: renderSection } = buildConfigureAISupportSection(
    doc,
    controller,
    opts.copyText,
    titleId,
    "Cancel",
  );
  dialog.appendChild(root);

  if (shadowRoot) {
    shadowRoot.appendChild(dialog);
  } else {
    host.appendChild(dialog);
  }

  const parent =
    opts.mountParent !== undefined
      ? opts.mountParent
      : typeof doc.body !== "undefined"
        ? doc.body
        : null;
  parent?.appendChild(host);

  const modalStack = getDefaultModalStack();
  const stackEntryId = `kit-auth-dialog-${titleId}`;
  const detachFallback = attachDialogLightDismissFallback(dialog);

  const onDialogCancel = (event: Event): void => {
    if (!modalStack.isTop(stackEntryId)) {
      event.preventDefault();
    }
  };
  dialog.addEventListener("cancel", onDialogCancel);

  let pendingResolvers: Array<(result: AuthStatusSnapshot | null) => void> = [];
  const settlePending = (result: AuthStatusSnapshot | null): void => {
    if (pendingResolvers.length === 0) {
      return;
    }
    const resolvers = pendingResolvers;
    pendingResolvers = [];
    for (const resolve of resolvers) {
      resolve(result);
    }
  };

  let lastKnownOpen = controller.getSnapshot().authSetupOpen;

  const syncDialogOpenState = (): void => {
    const snap = controller.getSnapshot();
    renderSection();
    if (snap.authSetupOpen) {
      if (!dialog.open && typeof dialog.showModal === "function") {
        dismissKitTooltips(doc);
        dialog.showModal();
        modalStack.push({
          id: stackEntryId,
          dialog,
          close: () => {
            if (dialog.open) {
              dialog.close();
            }
          },
        });
      }
    } else {
      if (lastKnownOpen) {
        const succeeded = snap.status.configured && controller.canContinue();
        settlePending(succeeded ? { ...snap.status } : null);
      }
      modalStack.remove(stackEntryId);
      if (dialog.open && typeof dialog.close === "function") {
        dialog.close();
      }
    }
    lastKnownOpen = snap.authSetupOpen;
  };

  const onDialogClose = (): void => {
    modalStack.remove(stackEntryId);
    // Handle native Escape / backdrop light-dismiss cleanly back to non-AI mode.
    if (controller.getSnapshot().authSetupOpen) {
      controller.dismiss();
    }
    settlePending(null);
  };
  dialog.addEventListener("close", onDialogClose);

  const unsubscribe = controller.subscribe(() => {
    syncDialogOpenState();
  });

  syncDialogOpenState();

  const openModal = (
    openOpts: OpenConfigureAISupportOptions = {},
  ): Promise<AuthStatusSnapshot | null> => {
    return new Promise<AuthStatusSnapshot | null>((resolve) => {
      pendingResolvers.push(resolve);
      controller.open({
        tab: openOpts.tab,
        allowDismiss: true,
        reason: openOpts.reason,
      });
    });
  };

  const ensureAuth = (
    openOpts: OpenConfigureAISupportOptions = {},
  ): Promise<AuthStatusSnapshot | null> => {
    const current = controller.getSnapshot().status;
    if (current.configured) {
      return Promise.resolve({ ...current });
    }
    return openModal(openOpts);
  };

  const closeModal = (): void => {
    if (controller.getSnapshot().authSetupOpen) {
      controller.dismiss();
    }
    if (dialog.open && typeof dialog.close === "function") {
      dialog.close();
    }
    settlePending(null);
  };

  return {
    element: host,
    dialog,
    shadowRoot,
    openConfigureAISupport: openModal,
    ensureAIAuth: ensureAuth,
    close: closeModal,
    isOpen: () => Boolean(dialog.open || controller.getSnapshot().authSetupOpen),
    render: syncDialogOpenState,
    destroy: () => {
      unsubscribe();
      dialog.removeEventListener("close", onDialogClose);
      detachFallback();
      detachThemeSync();
      settlePending(null);
      if (dialog.open && typeof dialog.close === "function") {
        dialog.close();
      }
      dialog.remove?.();
      host.remove?.();
    },
  };
}

/**
 * Convenience helper to open a `ConfigureAISupportDialogHandle` on demand.
 */
export function openConfigureAISupport(
  dialog: ConfigureAISupportDialogHandle,
  opts?: OpenConfigureAISupportOptions,
): Promise<AuthStatusSnapshot | null> {
  return dialog.openConfigureAISupport(opts);
}

/**
 * Convenience helper for guarding AI feature triggers under Lazy AI Auth:
 * resolves immediately with current credentials if configured, otherwise opens
 * the Shadow-DOM Configure AI support modal on demand and resolves to `null`
 * if the user cancels back to non-AI mode.
 */
export function ensureAIAuth(
  dialog: ConfigureAISupportDialogHandle,
  opts?: OpenConfigureAISupportOptions,
): Promise<AuthStatusSnapshot | null> {
  return dialog.ensureAIAuth(opts);
}
