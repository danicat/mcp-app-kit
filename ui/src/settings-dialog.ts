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

import type { AuthStatusSnapshot } from "./auth-setup.js";
import { KIT_PRIMITIVES_CSS, KIT_SHADOW_BASE_CSS } from "./embedded-styles.js";
import { dismissKitTooltips } from "./feedback.js";
import { getDefaultModalStack, type ModalStack } from "./modal.js";
import type { SettingsScope } from "./settings.js";
import { syncHostThemeAttribute } from "./theme.js";

export interface SettingsScopeConfig {
  /** Whether a workspace is currently bound. When false, "This Workspace" is disabled (or hidden). */
  workspaceBound: boolean;
  /** Optional workspace display name shown in the scope hint (e.g. repository name). */
  workspaceLabel?: string;
  /** Initial active preference tier. Defaults to `"global"` (General). */
  initialScope?: SettingsScope;
  /** Hide the "This Workspace" button instead of disabling it while unbound. Defaults to `false`. */
  hideWorkspaceWhenUnbound?: boolean;
  /** Fired whenever the active preference tier changes (including automatic fallback to `"global"` on unbind). */
  onScopeChange?: (scope: SettingsScope) => void;
}

export interface DialogLightDismissFallbackOptions {
  /** Force-attach the fallback even when `closedBy` exists on `HTMLDialogElement.prototype` (useful for tests). */
  force?: boolean;
}

export interface SettingsDialogOptions {
  /** Accessible dialog heading. Defaults to `"Settings"`. */
  title?: string;
  /** Optional custom heading ID for `aria-labelledby`. */
  titleId?: string;
  /** Mount parent element. Defaults to `document.body` if available. */
  mountParent?: HTMLElement | null;
  /** Bind the `⌘,` / `Ctrl+,` keyboard shortcut to open Settings. Defaults to `true`. */
  bindShortcut?: boolean;
  /** Event target for the keyboard shortcut listener. Defaults to `window`. */
  shortcutTarget?: EventTarget | null;
  /** Optional document override for tests. */
  document?: Document;
  /** Optional default callback fired when the user clicks "Configure AI support". */
  onConfigureAuth?: () => void;
  /** Optional two-tier preference scope switcher (`General` / `This Workspace`). */
  scopes?: SettingsScopeConfig;
  /** Optional modal stack coordinator. Defaults to `getDefaultModalStack()`. */
  modalStack?: ModalStack;
  /** Optional callback fired whenever the dialog opens (including via `⌘,` / `Ctrl+,`). */
  onOpen?: () => void;
  /** Optional callback fired when the dialog closes. */
  onClose?: () => void;
}

export interface SettingsDialogHandle {
  /** Host wrapper element (`<div class="kit-settings-host">`) mounted in the document. */
  readonly element: HTMLElement;
  /** Native `<dialog closedby="any">` element inside the Shadow Root (or fallback host). */
  readonly dialog: HTMLDialogElement;
  /** Container for app-provided custom Settings body content (slotted into the Shadow DOM dialog). */
  readonly body: HTMLElement;
  /** Open Shadow Root isolating modal shell & AI auth card styles, or `null` in non-Shadow-DOM mocks. */
  readonly shadowRoot: ShadowRoot | null;
  open: () => void;
  close: () => void;
  /** Returns the active two-tier settings scope (`"global"` or `"workspace"`). */
  getScope: () => SettingsScope;
  /** Switches the active settings scope (ignored if `"workspace"` is requested while unbound). */
  setScope: (scope: SettingsScope) => void;
  /** Updates whether a workspace is bound, enabling/disabling the `"This Workspace"` tier dynamically. */
  setWorkspaceBound: (bound: boolean, workspaceLabel?: string) => void;
  renderAIAuthCard: (status: AuthStatusSnapshot, onConfigure: () => void) => HTMLElement;
  setAuthStatus: (status: AuthStatusSnapshot, onConfigure?: () => void) => HTMLElement;
  destroy: () => void;
}

let dialogIdCounter = 0;

/**
 * Attaches the Modern Web Guidance light-dismiss backdrop click fallback for browsers
 * that do not yet support `<dialog closedby="any">`.
 */
export function attachDialogLightDismissFallback(
  dialog: HTMLDialogElement,
  opts: DialogLightDismissFallbackOptions = {},
): () => void {
  const hasNativeClosedBy =
    typeof HTMLDialogElement !== "undefined" &&
    "closedBy" in HTMLDialogElement.prototype;

  if (!opts.force && hasNativeClosedBy) {
    return () => {};
  }

  const onClick = (event: Event): void => {
    const mouseEvent = event as MouseEvent;
    // 1. Ignore clicks originating on child elements inside the dialog.
    if (mouseEvent.target !== dialog) {
      return;
    }

    // 2. Distinguish a click on the backdrop from a click inside the dialog's box.
    const rect = dialog.getBoundingClientRect();
    const isDialogContent =
      rect.top <= mouseEvent.clientY &&
      mouseEvent.clientY <= rect.top + rect.height &&
      rect.left <= mouseEvent.clientX &&
      mouseEvent.clientX <= rect.left + rect.width;

    if (isDialogContent) {
      return;
    }

    // 3. Click landed on the backdrop outside the dialog box: close it.
    dialog.close();
  };

  dialog.addEventListener("click", onClick);
  return () => {
    dialog.removeEventListener("click", onClick);
  };
}

function createCloseIcon(doc: Document): SVGSVGElement {
  const ns = "http://www.w3.org/2000/svg";
  const svg = doc.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", "18");
  svg.setAttribute("height", "18");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.75");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("class", "kit-icon");

  const line1 = doc.createElementNS(ns, "line");
  line1.setAttribute("x1", "18");
  line1.setAttribute("y1", "6");
  line1.setAttribute("x2", "6");
  line1.setAttribute("y2", "18");

  const line2 = doc.createElementNS(ns, "line");
  line2.setAttribute("x1", "6");
  line2.setAttribute("y1", "6");
  line2.setAttribute("x2", "18");
  line2.setAttribute("y2", "18");

  svg.appendChild(line1);
  svg.appendChild(line2);
  return svg;
}

function describeBackendPill(status: AuthStatusSnapshot): {
  label: string;
  tone: "success" | "warning";
} {
  if (status.configured && status.backend === "gemini_enterprise") {
    return { label: "Enterprise / ADC", tone: "success" };
  }
  if (status.configured && status.backend === "gemini_api") {
    return { label: "API Key", tone: "success" };
  }
  return { label: "Not configured", tone: "warning" };
}

function describeStatusDetail(status: AuthStatusSnapshot): string {
  if (status.detail && status.detail.trim().length > 0) {
    return status.detail.trim();
  }
  if (status.configured && status.backend === "gemini_enterprise") {
    const project = status.project?.trim();
    const location = status.location?.trim() || "global";
    return project
      ? `Project ${project} (${location}).`
      : "Google Cloud credentials active.";
  }
  if (status.configured && status.backend === "gemini_api") {
    return "Gemini API key active.";
  }
  return "Connect Google Cloud or a Gemini API key to enable App AI features.";
}

/**
 * Renders a compact `"Overridden in workspace"` indicator + `"Reset to General"`
 * action button for individual preference rows in a two-tier Settings UI.
 */
export function renderWorkspaceOverrideIndicator(
  isOverridden: boolean,
  onReset: () => void,
  doc: Document = document,
): HTMLElement {
  const row = doc.createElement("div");
  row.className = "kit-settings-override-row";
  row.hidden = !isOverridden;

  const badge = doc.createElement("span");
  badge.className = "kit-pill kit-pill-neutral kit-settings-override-badge";
  badge.textContent = "Overridden in workspace";

  const resetBtn = doc.createElement("button");
  resetBtn.type = "button";
  resetBtn.className = "kit-btn kit-btn-ghost kit-settings-reset-btn";
  resetBtn.textContent = "Reset to General";
  resetBtn.addEventListener("click", () => {
    onReset();
  });

  row.appendChild(badge);
  row.appendChild(resetBtn);
  return row;
}

/**
 * Renders the compact AI Authentication card for the Settings modal.
 */
export function renderAIAuthCard(
  status: AuthStatusSnapshot,
  onConfigure: () => void,
  doc: Document = document,
): HTMLElement {
  const card = doc.createElement("section");
  card.className = "kit-settings-card";
  card.setAttribute("data-kit-ai-auth-card", "true");

  const header = doc.createElement("div");
  header.className = "kit-settings-card-header";

  const heading = doc.createElement("h3");
  heading.className = "kit-settings-card-title";
  heading.textContent = "App AI";

  const pillMeta = describeBackendPill(status);
  const pill = doc.createElement("span");
  pill.className = `kit-pill kit-pill-${pillMeta.tone}`;
  pill.textContent = pillMeta.label;

  header.appendChild(heading);
  header.appendChild(pill);
  card.appendChild(header);

  const detail = doc.createElement("p");
  detail.className = "kit-settings-card-detail";
  detail.textContent = describeStatusDetail(status);
  card.appendChild(detail);

  const actions = doc.createElement("div");
  actions.className = "kit-settings-card-actions";

  const configureBtn = doc.createElement("button");
  configureBtn.type = "button";
  configureBtn.className = "kit-btn";
  configureBtn.textContent = "Configure App AI";
  configureBtn.addEventListener("click", () => {
    onConfigure();
  });

  actions.appendChild(configureBtn);
  card.appendChild(actions);

  return card;
}

/**
 * Creates a native `<dialog closedby="any" aria-labelledby="...">` Settings modal
 * mounted inside an open Shadow Root (with automatic Light/Dark theme sync,
 * `<slot>` projection for custom app body content, light-dismiss fallback,
 * visible close button, and `⌘,` / `Ctrl+,` shortcut binding).
 */
export function createSettingsDialog(
  opts: SettingsDialogOptions = {},
): SettingsDialogHandle {
  const doc = opts.document ?? document;
  const titleId = opts.titleId ?? `kit-settings-title-${++dialogIdCounter}`;

  const host = doc.createElement("div");
  host.className = "kit-settings-host";

  let shadowRoot: ShadowRoot | null = null;
  if (typeof host.attachShadow === "function") {
    shadowRoot = host.attachShadow({ mode: "open" });
    const styleEl = doc.createElement("style");
    styleEl.textContent = `${KIT_SHADOW_BASE_CSS}\n${KIT_PRIMITIVES_CSS}`;
    shadowRoot.appendChild(styleEl);
  }

  const detachThemeSync = syncHostThemeAttribute(host, doc);

  const dialog = doc.createElement("dialog");
  dialog.className = "kit-settings-dialog";
  dialog.setAttribute("closedby", "any");
  dialog.setAttribute("aria-labelledby", titleId);

  const shell = doc.createElement("div");
  shell.className = "kit-settings-shell";

  const header = doc.createElement("header");
  header.className = "kit-settings-header";

  const heading = doc.createElement("h2");
  heading.id = titleId;
  heading.className = "kit-settings-title";
  heading.textContent = opts.title ?? "Settings";

  const closeBtn = doc.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "kit-btn kit-btn-ghost kit-btn-icon";
  closeBtn.setAttribute("aria-label", "Close settings");
  closeBtn.appendChild(createCloseIcon(doc));
  closeBtn.addEventListener("click", () => {
    if (dialog.open) {
      dialog.close();
    }
  });

  header.appendChild(heading);
  header.appendChild(closeBtn);
  shell.appendChild(header);

  const dialogBody = doc.createElement("div");
  dialogBody.className = "kit-settings-body";

  // Optional Two-Tier Settings Scope Switcher (General / This Workspace)
  let workspaceBound = opts.scopes?.workspaceBound ?? false;
  let workspaceLabel = (opts.scopes?.workspaceLabel ?? "").trim();
  const hideWorkspaceWhenUnbound = opts.scopes?.hideWorkspaceWhenUnbound ?? false;
  let activeScope: SettingsScope =
    opts.scopes?.initialScope === "workspace" && workspaceBound
      ? "workspace"
      : "global";

  let scopeGeneralBtn: HTMLButtonElement | null = null;
  let scopeWorkspaceBtn: HTMLButtonElement | null = null;
  let scopeHintEl: HTMLParagraphElement | null = null;

  const renderScopeBar = (): void => {
    if (!scopeGeneralBtn || !scopeWorkspaceBtn || !scopeHintEl) {
      return;
    }
    if (!workspaceBound && activeScope === "workspace") {
      activeScope = "global";
    }
    const isGeneral = activeScope === "global";
    scopeGeneralBtn.setAttribute("aria-checked", String(isGeneral));
    scopeWorkspaceBtn.setAttribute("aria-checked", String(!isGeneral));
    scopeWorkspaceBtn.disabled = !workspaceBound;
    scopeWorkspaceBtn.hidden = !workspaceBound && hideWorkspaceWhenUnbound;

    if (isGeneral) {
      scopeHintEl.textContent = workspaceBound
        ? "General preferences apply across all sessions unless overridden for this workspace."
        : "General preferences apply across all sessions. Bind a workspace to add workspace-local overrides.";
    } else {
      const targetName = workspaceLabel ? ` (${workspaceLabel})` : "";
      scopeHintEl.textContent = `Workspace overrides${targetName} take precedence over General preferences and stay local to this repository.`;
    }
  };

  const applyScope = (next: SettingsScope, notify = true): void => {
    const resolved: SettingsScope =
      next === "workspace" && workspaceBound ? "workspace" : "global";
    const changed = resolved !== activeScope;
    activeScope = resolved;
    renderScopeBar();
    if (changed && notify) {
      opts.scopes?.onScopeChange?.(activeScope);
    }
  };

  if (opts.scopes) {
    const scopeWrap = doc.createElement("div");
    scopeWrap.className = "kit-settings-scope-wrap";

    const scopeBar = doc.createElement("div");
    scopeBar.className = "kit-settings-scope-bar";
    scopeBar.setAttribute("role", "radiogroup");
    scopeBar.setAttribute("aria-label", "Preference scope");

    scopeGeneralBtn = doc.createElement("button");
    scopeGeneralBtn.type = "button";
    scopeGeneralBtn.className = "kit-settings-scope-btn";
    scopeGeneralBtn.setAttribute("role", "radio");
    scopeGeneralBtn.setAttribute("data-kit-settings-scope", "global");
    scopeGeneralBtn.textContent = "General";
    scopeGeneralBtn.addEventListener("click", () => {
      applyScope("global", true);
    });

    scopeWorkspaceBtn = doc.createElement("button");
    scopeWorkspaceBtn.type = "button";
    scopeWorkspaceBtn.className = "kit-settings-scope-btn";
    scopeWorkspaceBtn.setAttribute("role", "radio");
    scopeWorkspaceBtn.setAttribute("data-kit-settings-scope", "workspace");
    scopeWorkspaceBtn.textContent = "This Workspace";
    scopeWorkspaceBtn.addEventListener("click", () => {
      if (workspaceBound) {
        applyScope("workspace", true);
      }
    });

    scopeBar.appendChild(scopeGeneralBtn);
    scopeBar.appendChild(scopeWorkspaceBtn);
    scopeWrap.appendChild(scopeBar);

    scopeHintEl = doc.createElement("p");
    scopeHintEl.className = "kit-settings-scope-hint";
    scopeWrap.appendChild(scopeHintEl);

    dialogBody.appendChild(scopeWrap);
    renderScopeBar();
  }

  const authCardContainer = doc.createElement("div");
  authCardContainer.className = "kit-settings-auth-slot";
  dialogBody.appendChild(authCardContainer);

  let customBody: HTMLElement;
  if (shadowRoot) {
    const slotEl = doc.createElement("slot");
    dialogBody.appendChild(slotEl);

    shell.appendChild(dialogBody);
    dialog.appendChild(shell);
    shadowRoot.appendChild(dialog);

    // Light-DOM container projected into `<slot>` so app-provided custom body content
    // retains access to the app's own stylesheets while the modal shell & AI card stay isolated.
    customBody = doc.createElement("div");
    customBody.className = "kit-settings-custom-body";
    host.appendChild(customBody);
  } else {
    shell.appendChild(dialogBody);
    dialog.appendChild(shell);
    host.appendChild(dialog);
    customBody = dialogBody;
  }

  const parent =
    opts.mountParent !== undefined
      ? opts.mountParent
      : typeof doc.body !== "undefined"
        ? doc.body
        : null;
  parent?.appendChild(host);

  const modalStack = opts.modalStack ?? getDefaultModalStack();
  const stackEntryId = `kit-settings-dialog-${titleId}`;

  const detachFallback = attachDialogLightDismissFallback(dialog);

  const onDialogCancel = (event: Event): void => {
    if (!modalStack.isTop(stackEntryId)) {
      event.preventDefault();
    }
  };
  dialog.addEventListener("cancel", onDialogCancel);

  const onDialogClose = (): void => {
    modalStack.remove(stackEntryId);
    opts.onClose?.();
  };
  dialog.addEventListener("close", onDialogClose);

  const open = (): void => {
    if (!dialog.open) {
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
      opts.onOpen?.();
    }
  };

  const close = (): void => {
    if (dialog.open) {
      dialog.close();
    }
  };

  const shortcutTarget =
    opts.shortcutTarget !== undefined
      ? opts.shortcutTarget
      : typeof window !== "undefined"
        ? window
        : null;

  const onKeyDown = (event: Event): void => {
    const keyEvent = event as KeyboardEvent;
    if (
      keyEvent.key === "," &&
      (keyEvent.metaKey || keyEvent.ctrlKey) &&
      !keyEvent.altKey &&
      !keyEvent.shiftKey
    ) {
      keyEvent.preventDefault();
      if (dialog.open) {
        close();
      } else {
        open();
      }
    }
  };

  const shouldBindShortcut = opts.bindShortcut ?? true;
  if (shouldBindShortcut && shortcutTarget) {
    shortcutTarget.addEventListener("keydown", onKeyDown);
  }

  let authCardEl: HTMLElement | null = null;
  let lastOnConfigure: (() => void) | undefined = opts.onConfigureAuth;

  const mountAIAuthCard = (
    status: AuthStatusSnapshot,
    onConfigure?: () => void,
  ): HTMLElement => {
    if (onConfigure) {
      lastOnConfigure = onConfigure;
    }
    const handler = lastOnConfigure;
    const nextCard = renderAIAuthCard(
      status,
      () => {
        close();
        handler?.();
      },
      doc,
    );
    if (authCardEl && authCardEl.parentNode === authCardContainer) {
      authCardContainer.replaceChild(nextCard, authCardEl);
    } else {
      authCardContainer.appendChild(nextCard);
    }
    authCardEl = nextCard;
    return nextCard;
  };

  return {
    element: host,
    dialog,
    body: customBody,
    shadowRoot,
    open,
    close,
    getScope: () => activeScope,
    setScope: (scope: SettingsScope) => {
      applyScope(scope, true);
    },
    setWorkspaceBound: (bound: boolean, nextLabel?: string) => {
      workspaceBound = bound;
      if (nextLabel !== undefined) {
        workspaceLabel = nextLabel.trim();
      }
      if (!bound && activeScope === "workspace") {
        applyScope("global", true);
      } else {
        renderScopeBar();
      }
    },
    renderAIAuthCard: (status, onConfigure) => mountAIAuthCard(status, onConfigure),
    setAuthStatus: (status, onConfigure) => mountAIAuthCard(status, onConfigure),
    destroy: () => {
      if (shouldBindShortcut && shortcutTarget) {
        shortcutTarget.removeEventListener("keydown", onKeyDown);
      }
      dialog.removeEventListener("cancel", onDialogCancel);
      dialog.removeEventListener("close", onDialogClose);
      modalStack.remove(stackEntryId);
      detachFallback();
      detachThemeSync();
      if (dialog.open) {
        dialog.close();
      }
      dialog.remove?.();
      host.remove?.();
    },
  };
}
