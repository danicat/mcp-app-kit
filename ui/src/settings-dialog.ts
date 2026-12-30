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
import { syncHostThemeAttribute, type ThemePreference } from "./theme.js";

export interface SettingsThemePreviewConfig {
  /** Returns the currently committed theme preference captured when Settings opens. */
  getCurrent: () => ThemePreference;
  /** Applies a live preview theme (and restores the captured baseline on Cancel/Discard). */
  apply: (preference: ThemePreference) => void;
}

export interface SettingsScopeConfig {
  /** Whether a workspace is currently bound. When false, "This Workspace" is disabled (or hidden). */
  workspaceBound: boolean;
  /** Optional workspace display name shown in the scope hint (e.g. repository name). */
  workspaceLabel?: string;
  /** Initial active preference tier. Defaults to `"global"` (General). */
  initialScope?: SettingsScope;
  /** Hide the "This Workspace" button instead of disabling it while unbound. Defaults to `false`. */
  hideWorkspaceWhenUnbound?: boolean;
  /** Fired whenever the active preference tier changes (including automatic fallback to `"global"` when no folder is selected). */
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
  /** Optional default callback fired when the user clicks "Configure App AI". */
  onConfigureAuth?: () => void;
  /** Optional two-tier preference scope switcher (`General` / `This Workspace`). */
  scopes?: SettingsScopeConfig;
  /** Optional modal stack coordinator. Defaults to `getDefaultModalStack()`. */
  modalStack?: ModalStack;
  /** Optional callback fired whenever the dialog opens (including via `⌘,` / `Ctrl+,`). */
  onOpen?: () => void;
  /** Optional callback fired when the dialog closes. */
  onClose?: () => void;
  /**
   * Enable Pattern A transactional mode: renders a single sticky bottom `Cancel` / `Save`
   * footer strictly as the last element below scrollable body content, disables `Save` when
   * clean, prompts before discarding unsaved edits on Escape/backdrop/Close/Cancel, and
   * reverts any active live theme preview on Cancel/Discard. Defaults to `true` when `onSave`
   * is supplied, otherwise `false`.
   */
  transactional?: boolean;
  /** Primary footer button label in transactional mode. Defaults to `"Save"`. */
  saveLabel?: string;
  /** Secondary footer button label in transactional mode. Defaults to `"Cancel"`. */
  cancelLabel?: string;
  /** Atomic Save callback invoked when clicking `Save` in transactional mode. Rejections show an inline error without closing. */
  onSave?: () => void | Promise<void>;
  /** Automatically close the dialog after `onSave` resolves. Defaults to `true`. */
  closeOnSave?: boolean;
  /** Callback fired after the user cancels or confirms discarding unsaved edits (and after any live theme preview reverts). */
  onDiscard?: () => void;
  /** Live theme preview hook: captures the baseline theme on open and reverts automatically on Cancel/Discard. */
  themePreview?: SettingsThemePreviewConfig;
  /** Force-attach light-dismiss backdrop click listener even when `closedBy` exists (useful for tests). */
  forceLightDismissFallback?: boolean;
}

export interface SettingsDialogHandle {
  /** Host wrapper element (`<div class="kit-settings-host">`) mounted in the document. */
  readonly element: HTMLElement;
  /** Native `<dialog closedby="any">` element inside the Shadow Root (or fallback host). */
  readonly dialog: HTMLDialogElement;
  /** Container for app-provided custom Settings body content (slotted into the Shadow DOM dialog). */
  readonly body: HTMLElement;
  /** Sticky bottom `Cancel` / `Save` footer in transactional mode, or `null` in non-transactional mode. */
  readonly footer: HTMLElement | null;
  /** Open Shadow Root isolating modal shell & AI auth card styles, or `null` in non-Shadow-DOM mocks. */
  readonly shadowRoot: ShadowRoot | null;
  open: () => void;
  close: () => void;
  /** Requests closing the dialog, prompting before discarding unsaved edits when dirty in transactional mode. */
  requestClose: () => void;
  /** Returns whether transactional mode currently has unsaved edits. */
  isDirty: () => boolean;
  /** Sets transactional dirty state (`Save` is disabled while clean). */
  setDirty: (dirty: boolean) => void;
  /** Explicitly disables or enables `Save` in transactional mode (for example while awaiting model `Test`). */
  setSaveDisabled: (disabled: boolean, reason?: string) => void;
  /** Displays or clears an inline error banner inside the dialog. */
  setError: (message: string | null) => void;
  /** Applies a live theme preview that reverts automatically on Cancel/Discard unless saved. */
  previewTheme: (preference: ThemePreference) => void;
  /** Immediately reverts any active live theme preview back to the baseline captured on open. */
  revertThemePreview: () => void;
  /** Programmatically runs the transactional Save flow (no-op returning `false` when clean, disabled, or busy). */
  save: () => Promise<boolean>;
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
const activeTransactionalToastOffsets = new WeakMap<Document, Map<string, number>>();

function syncModalToastClearance(doc: Document): void {
  const docEl = doc.documentElement;
  if (!docEl || !docEl.style || typeof docEl.style.setProperty !== "function") {
    return;
  }
  const map = activeTransactionalToastOffsets.get(doc);
  if (!map || map.size === 0) {
    activeTransactionalToastOffsets.delete(doc);
    docEl.style.removeProperty?.("--kit-toast-modal-offset");
    return;
  }
  let maxOffset = 0;
  for (const val of map.values()) {
    if (val > maxOffset) {
      maxOffset = val;
    }
  }
  docEl.style.setProperty("--kit-toast-modal-offset", `${maxOffset}px`);
}

function setModalToastClearance(doc: Document, id: string, offsetPx: number | null): void {
  let map = activeTransactionalToastOffsets.get(doc);
  if (offsetPx === null) {
    if (!map) {
      return;
    }
    map.delete(id);
    syncModalToastClearance(doc);
    return;
  }
  if (!map) {
    map = new Map<string, number>();
    activeTransactionalToastOffsets.set(doc, map);
  }
  map.set(id, Math.max(0, Math.round(offsetPx)));
  syncModalToastClearance(doc);
}

function isDialogBackdropClick(dialog: HTMLDialogElement, event: Event): boolean {
  const mouseEvent = event as MouseEvent;
  if (mouseEvent.target !== dialog) {
    return false;
  }
  if (typeof dialog.getBoundingClientRect !== "function") {
    return false;
  }
  const rect = dialog.getBoundingClientRect();
  const isInside =
    rect.top <= mouseEvent.clientY &&
    mouseEvent.clientY <= rect.top + rect.height &&
    rect.left <= mouseEvent.clientX &&
    mouseEvent.clientX <= rect.left + rect.width;
  return !isInside;
}

function formatSettingsError(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message.trim().length > 0) {
    return err.message.trim();
  }
  if (typeof err === "string" && err.trim().length > 0) {
    return err.trim();
  }
  return fallback;
}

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
  const isTransactional = opts.transactional ?? Boolean(opts.onSave);
  const closeOnSave = opts.closeOnSave ?? true;
  const saveLabelText = opts.saveLabel?.trim() || "Save";
  const cancelLabelText = opts.cancelLabel?.trim() || "Cancel";

  let dirty = false;
  let saving = false;
  let externalSaveDisabled = false;
  let externalSaveDisabledReason = "";
  let discardPromptVisible = false;
  let toastClearanceHeld = false;
  let baselinePreviewTheme: ThemePreference | null = null;
  let hasActiveThemePreview = false;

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
        : "General preferences apply across all sessions. Select a folder to add workspace-local overrides.";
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
      if (saving) {
        return;
      }
      if (isTransactional && dirty && dialog.open && activeScope !== "global") {
        showDiscardPrompt();
        return;
      }
      applyScope("global", true);
    });

    scopeWorkspaceBtn = doc.createElement("button");
    scopeWorkspaceBtn.type = "button";
    scopeWorkspaceBtn.className = "kit-settings-scope-btn";
    scopeWorkspaceBtn.setAttribute("role", "radio");
    scopeWorkspaceBtn.setAttribute("data-kit-settings-scope", "workspace");
    scopeWorkspaceBtn.textContent = "This Workspace";
    scopeWorkspaceBtn.addEventListener("click", () => {
      if (saving || !workspaceBound) {
        return;
      }
      if (isTransactional && dirty && dialog.open && activeScope !== "workspace") {
        showDiscardPrompt();
        return;
      }
      applyScope("workspace", true);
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
  } else {
    shell.appendChild(dialogBody);
  }

  // Inline error banner (always outside scrollable body so failures stay visible above the footer)
  const errorEl = doc.createElement("div");
  errorEl.className = "kit-status kit-status-error kit-settings-error";
  errorEl.setAttribute("role", "alert");
  errorEl.setAttribute("data-kit-settings-error", "true");
  errorEl.hidden = true;
  shell.appendChild(errorEl);

  // Pattern A transactional inline unsaved-changes prompt + sticky bottom Cancel/Save footer (strictly last child)
  let discardPromptEl: HTMLElement | null = null;
  let discardKeepBtn: HTMLButtonElement | null = null;
  let discardConfirmBtn: HTMLButtonElement | null = null;
  let footerEl: HTMLElement | null = null;
  let cancelBtn: HTMLButtonElement | null = null;
  let saveBtn: HTMLButtonElement | null = null;

  if (isTransactional) {
    discardPromptEl = doc.createElement("div");
    discardPromptEl.className = "kit-settings-discard-prompt";
    discardPromptEl.setAttribute("role", "alertdialog");
    discardPromptEl.setAttribute("aria-live", "assertive");
    discardPromptEl.setAttribute("data-kit-settings-discard-prompt", "true");
    discardPromptEl.hidden = true;

    const discardText = doc.createElement("span");
    discardText.className = "kit-settings-discard-text";
    discardText.textContent = "You have unsaved changes. Discard them?";

    const discardActions = doc.createElement("div");
    discardActions.className = "kit-settings-discard-actions";

    discardKeepBtn = doc.createElement("button");
    discardKeepBtn.type = "button";
    discardKeepBtn.className = "kit-btn";
    discardKeepBtn.setAttribute("data-kit-settings-discard-action", "keep");
    discardKeepBtn.textContent = "Keep editing";

    discardConfirmBtn = doc.createElement("button");
    discardConfirmBtn.type = "button";
    discardConfirmBtn.className = "kit-btn kit-btn-danger";
    discardConfirmBtn.setAttribute("data-kit-settings-discard-action", "discard");
    discardConfirmBtn.textContent = "Discard changes";

    discardActions.appendChild(discardKeepBtn);
    discardActions.appendChild(discardConfirmBtn);
    discardPromptEl.appendChild(discardText);
    discardPromptEl.appendChild(discardActions);
    shell.appendChild(discardPromptEl);

    footerEl = doc.createElement("footer");
    footerEl.className = "kit-settings-footer";
    footerEl.setAttribute("data-kit-settings-footer", "true");

    cancelBtn = doc.createElement("button");
    cancelBtn.type = "button";
    cancelBtn.className = "kit-btn";
    cancelBtn.setAttribute("data-kit-settings-action", "cancel");
    cancelBtn.textContent = cancelLabelText;

    saveBtn = doc.createElement("button");
    saveBtn.type = "button";
    saveBtn.className = "kit-btn kit-btn-primary";
    saveBtn.setAttribute("data-kit-settings-action", "save");
    saveBtn.textContent = saveLabelText;
    saveBtn.disabled = true;

    footerEl.appendChild(cancelBtn);
    footerEl.appendChild(saveBtn);
    shell.appendChild(footerEl);
  }

  if (shadowRoot) {
    dialog.appendChild(shell);
    shadowRoot.appendChild(dialog);

    // Light-DOM container projected into `<slot>` so app-provided custom body content
    // retains access to the app's own stylesheets while the modal shell, AI card, and footer stay isolated.
    customBody = doc.createElement("div");
    customBody.className = "kit-settings-custom-body";
    host.appendChild(customBody);
  } else {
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

  const setError = (message: string | null): void => {
    const clean = message?.trim() ?? "";
    if (!clean) {
      errorEl.hidden = true;
      errorEl.textContent = "";
      return;
    }
    errorEl.textContent = clean;
    errorEl.hidden = false;
  };

  const hideDiscardPrompt = (): void => {
    discardPromptVisible = false;
    if (discardPromptEl) {
      discardPromptEl.hidden = true;
    }
  };

  const showDiscardPrompt = (): void => {
    if (!discardPromptEl) {
      return;
    }
    discardPromptVisible = true;
    discardPromptEl.hidden = false;
    discardKeepBtn?.focus?.();
  };

  const syncTransactionalControls = (): void => {
    if (!isTransactional) {
      return;
    }
    dialog.setAttribute("data-dirty", String(dirty));
    dialog.setAttribute("closedby", dirty || saving ? "closerequest" : "any");
    if (saveBtn) {
      const blocked = saving || !dirty || externalSaveDisabled;
      saveBtn.disabled = blocked;
      saveBtn.textContent = saving ? "Saving..." : saveLabelText;
      if (externalSaveDisabled && externalSaveDisabledReason) {
        saveBtn.setAttribute("data-kit-tooltip", externalSaveDisabledReason);
      } else {
        saveBtn.removeAttribute?.("data-kit-tooltip");
      }
    }
    if (cancelBtn) {
      cancelBtn.disabled = saving;
    }
    closeBtn.disabled = saving;
    if (discardKeepBtn) {
      discardKeepBtn.disabled = saving;
    }
    if (discardConfirmBtn) {
      discardConfirmBtn.disabled = saving;
    }
    if (scopeGeneralBtn) {
      scopeGeneralBtn.disabled = saving;
    }
    if (scopeWorkspaceBtn) {
      scopeWorkspaceBtn.disabled = saving || !workspaceBound;
    }
  };

  let footerResizeObserver: ResizeObserver | null = null;
  let toastResizeWin: Window | null = null;

  const measureFooterToastOffset = (): number => {
    const fallbackOffset = 92;
    if (!footerEl || typeof footerEl.getBoundingClientRect !== "function") {
      return fallbackOffset;
    }
    const win =
      doc.defaultView ?? (typeof window !== "undefined" ? window : null);
    const viewportH = win?.innerHeight ?? 0;
    if (viewportH <= 0) {
      return fallbackOffset;
    }
    const rect = footerEl.getBoundingClientRect();
    if (!rect || rect.height <= 0 || rect.top <= 0) {
      return fallbackOffset;
    }
    const rawOffset = Math.ceil(viewportH - rect.top + 8);
    const maxSafe = Math.max(fallbackOffset, viewportH - 140);
    return Math.max(fallbackOffset, Math.min(rawOffset, maxSafe));
  };

  const updateToastClearance = (): void => {
    if (!toastClearanceHeld || !isTransactional) {
      return;
    }
    setModalToastClearance(doc, stackEntryId, measureFooterToastOffset());
  };

  const acquireToastClearance = (): void => {
    if (!isTransactional) {
      return;
    }
    toastClearanceHeld = true;
    updateToastClearance();
    if (
      footerEl &&
      typeof ResizeObserver === "function" &&
      !footerResizeObserver
    ) {
      footerResizeObserver = new ResizeObserver(() => {
        updateToastClearance();
      });
      footerResizeObserver.observe(dialog);
      footerResizeObserver.observe(footerEl);
    }
    const win =
      doc.defaultView ?? (typeof window !== "undefined" ? window : null);
    if (win && !toastResizeWin) {
      toastResizeWin = win;
      win.addEventListener("resize", updateToastClearance);
    }
  };

  const releaseToastClearance = (): void => {
    if (footerResizeObserver) {
      footerResizeObserver.disconnect();
      footerResizeObserver = null;
    }
    if (toastResizeWin) {
      toastResizeWin.removeEventListener("resize", updateToastClearance);
      toastResizeWin = null;
    }
    if (toastClearanceHeld) {
      toastClearanceHeld = false;
      setModalToastClearance(doc, stackEntryId, null);
    }
  };

  const revertThemePreview = (): void => {
    if (hasActiveThemePreview && baselinePreviewTheme !== null) {
      const restore = baselinePreviewTheme;
      hasActiveThemePreview = false;
      opts.themePreview?.apply(restore);
    }
  };

  const previewTheme = (preference: ThemePreference): void => {
    if (!opts.themePreview) {
      return;
    }
    if (baselinePreviewTheme === null) {
      baselinePreviewTheme = opts.themePreview.getCurrent();
    }
    hasActiveThemePreview = true;
    opts.themePreview.apply(preference);
  };

  const closeImmediately = (): void => {
    hideDiscardPrompt();
    setError(null);
    if (dialog.open) {
      dialog.close();
    }
  };

  const discardAndClose = (): void => {
    if (saving) {
      return;
    }
    revertThemePreview();
    dirty = false;
    externalSaveDisabled = false;
    externalSaveDisabledReason = "";
    hideDiscardPrompt();
    setError(null);
    syncTransactionalControls();
    opts.onDiscard?.();
    if (dialog.open) {
      dialog.close();
    }
  };

  const requestClose = (): void => {
    if (saving || !dialog.open) {
      return;
    }
    if (isTransactional && dirty) {
      showDiscardPrompt();
      return;
    }
    revertThemePreview();
    closeImmediately();
  };

  const setDirty = (nextDirty: boolean): void => {
    dirty = Boolean(nextDirty);
    if (!dirty) {
      hideDiscardPrompt();
    }
    syncTransactionalControls();
  };

  const setSaveDisabled = (disabled: boolean, reason?: string): void => {
    externalSaveDisabled = Boolean(disabled);
    externalSaveDisabledReason = reason?.trim() ?? "";
    syncTransactionalControls();
  };

  const save = async (): Promise<boolean> => {
    if (!isTransactional || saving || !dirty || externalSaveDisabled) {
      return false;
    }
    hideDiscardPrompt();
    setError(null);
    saving = true;
    syncTransactionalControls();

    try {
      await opts.onSave?.();
      dirty = false;
      hasActiveThemePreview = false;
      if (opts.themePreview) {
        baselinePreviewTheme = opts.themePreview.getCurrent();
      }
      externalSaveDisabled = false;
      externalSaveDisabledReason = "";
      saving = false;
      syncTransactionalControls();
      if (closeOnSave && dialog.open) {
        dialog.close();
      }
      return true;
    } catch (err) {
      saving = false;
      setError(formatSettingsError(err, "Failed to save settings."));
      syncTransactionalControls();
      return false;
    }
  };

  closeBtn.addEventListener("click", () => {
    requestClose();
  });

  cancelBtn?.addEventListener("click", () => {
    requestClose();
  });

  saveBtn?.addEventListener("click", () => {
    void save();
  });

  discardKeepBtn?.addEventListener("click", () => {
    hideDiscardPrompt();
  });

  discardConfirmBtn?.addEventListener("click", () => {
    discardAndClose();
  });

  const detachFallback = isTransactional
    ? (() => {
        const onBackdropClick = (event: Event): void => {
          if (!dialog.open || !modalStack.isTop(stackEntryId)) {
            return;
          }
          if (!isDialogBackdropClick(dialog, event)) {
            return;
          }
          requestClose();
        };
        dialog.addEventListener("click", onBackdropClick);
        return () => {
          dialog.removeEventListener("click", onBackdropClick);
        };
      })()
    : attachDialogLightDismissFallback(dialog, {
        force: opts.forceLightDismissFallback,
      });

  const onDialogCancel = (event: Event): void => {
    if (!modalStack.isTop(stackEntryId)) {
      event.preventDefault();
      return;
    }
    if (isTransactional && (saving || dirty || discardPromptVisible)) {
      event.preventDefault();
      if (!saving && dirty) {
        showDiscardPrompt();
      }
    }
  };
  dialog.addEventListener("cancel", onDialogCancel);

  const onDialogClose = (): void => {
    releaseToastClearance();
    hideDiscardPrompt();
    if (hasActiveThemePreview) {
      revertThemePreview();
    }
    modalStack.remove(stackEntryId);
    opts.onClose?.();
  };
  dialog.addEventListener("close", onDialogClose);

  const open = (): void => {
    if (!dialog.open) {
      dismissKitTooltips(doc);
      hideDiscardPrompt();
      setError(null);
      dirty = false;
      externalSaveDisabled = false;
      externalSaveDisabledReason = "";
      hasActiveThemePreview = false;
      baselinePreviewTheme = opts.themePreview ? opts.themePreview.getCurrent() : null;
      syncTransactionalControls();
      dialog.showModal();
      if (isTransactional) {
        acquireToastClearance();
      }
      modalStack.push({
        id: stackEntryId,
        dialog,
        close: () => {
          requestClose();
        },
      });
      opts.onOpen?.();
    }
  };

  const close = (): void => {
    revertThemePreview();
    dirty = false;
    externalSaveDisabled = false;
    externalSaveDisabledReason = "";
    syncTransactionalControls();
    closeImmediately();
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
      if (dialog.open) {
        if (!modalStack.isTop(stackEntryId)) {
          return;
        }
        keyEvent.preventDefault();
        requestClose();
      } else {
        keyEvent.preventDefault();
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
        if (saving) {
          return;
        }
        if (isTransactional && dirty) {
          showDiscardPrompt();
          return;
        }
        closeImmediately();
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

  syncTransactionalControls();

  return {
    element: host,
    dialog,
    body: customBody,
    footer: footerEl,
    shadowRoot,
    open,
    close,
    requestClose,
    isDirty: () => dirty,
    setDirty,
    setSaveDisabled,
    setError,
    previewTheme,
    revertThemePreview,
    save,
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
      releaseToastClearance();
      revertThemePreview();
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
