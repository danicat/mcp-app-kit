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

import { KIT_PRIMITIVES_CSS, KIT_SHADOW_BASE_CSS } from "./embedded-styles.js";
import { dismissKitTooltips } from "./feedback.js";
import { attachDialogLightDismissFallback } from "./settings-dialog.js";
import { syncHostThemeAttribute } from "./theme.js";

export interface ModalStackEntry {
  id: string;
  dialog: HTMLDialogElement;
  close: () => void;
  onFocusRestore?: () => void;
}

export interface StackedDialogDismissOptions {
  /** Force-attach light-dismiss backdrop click fallback even when `closedBy` exists (useful for tests). */
  forceLightDismissFallback?: boolean;
}

export type FormModalMode = "add" | "edit";

export interface FormModalRunImmediatelyConfig {
  /** Accessible checkbox label. Defaults to `"Run immediately"`. */
  label?: string;
  /** Optional short helper hint rendered beneath the checkbox row. */
  hint?: string;
  /**
   * Initial checked state. Strictly defaults to `false` so creating or editing
   * never triggers an unexpected immediate run.
   */
  defaultChecked?: boolean;
}

export interface FormModalSubmitContext {
  mode: FormModalMode;
  runImmediately: boolean;
}

export interface FormModalOptions {
  /** Accessible dialog heading text. */
  title: string;
  /** Optional custom heading ID for `aria-labelledby`. */
  titleId?: string;
  /** Optional stable modal stack entry ID. */
  id?: string;
  /** Form mode: `"add"` (enabled by default) or `"edit"` (Save disabled until dirty). Defaults to `"add"`. */
  mode?: FormModalMode;
  /** Override primary button label (defaults to `"Add"` in add mode, `"Save"` in edit mode). */
  submitLabel?: string;
  /** Override cancel button label. Defaults to `"Cancel"`. */
  cancelLabel?: string;
  /** Submit callback invoked when the primary button is clicked. Rejections show inline error without closing. */
  onSubmit: (ctx: FormModalSubmitContext) => void | Promise<void>;
  /** Automatically close the modal when `onSubmit` resolves. Defaults to `true`. */
  closeOnSubmit?: boolean;
  /** Optional "Run immediately" checkbox row rendered above the footer (`defaultChecked` defaults to `false`). */
  runImmediately?: FormModalRunImmediatelyConfig;
  /** Modal stack instance to register with. Defaults to `getDefaultModalStack()`. */
  stack?: ModalStack;
  /** Mount parent element. Defaults to `document.body` if available. */
  mountParent?: HTMLElement | null;
  /** Optional document override for unit tests. */
  document?: Document;
  /** Optional callback fired whenever the modal opens. */
  onOpen?: () => void;
  /** Optional callback fired whenever the modal closes. */
  onClose?: () => void;
  /** Force-attach light-dismiss backdrop click fallback (useful for tests). */
  forceLightDismissFallback?: boolean;
}

export interface FormModalHandle {
  /** Host wrapper element (`<div class="kit-modal-host">`) mounted in the document. */
  readonly element: HTMLElement;
  /** Native `<dialog closedby="any">` element inside the Shadow Root (or fallback host). */
  readonly dialog: HTMLDialogElement;
  /** Container (`<div class="kit-modal-custom-body">`) for app form controls, slotted into the Shadow DOM dialog. */
  readonly body: HTMLElement;
  /** Open Shadow Root isolating modal chrome, or `null` in non-Shadow-DOM mocks. */
  readonly shadowRoot: ShadowRoot | null;
  open: () => void;
  close: () => void;
  isOpen: () => boolean;
  isDirty: () => boolean;
  setDirty: (dirty: boolean) => void;
  resetDirty: () => void;
  setMode: (mode: FormModalMode, submitLabel?: string) => void;
  setSubmitDisabled: (disabled: boolean) => void;
  isRunImmediatelyChecked: () => boolean;
  setRunImmediatelyChecked: (checked: boolean) => void;
  setError: (msg: string | null) => void;
  destroy: () => void;
}

let modalIdCounter = 0;
let defaultModalStack: ModalStack | null = null;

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

function isBackdropClick(dialog: HTMLDialogElement, event: Event): boolean {
  const mouseEvent = event as MouseEvent;
  if (mouseEvent.target !== dialog) {
    return false;
  }
  const rect = dialog.getBoundingClientRect();
  const isInsideDialog =
    rect.top <= mouseEvent.clientY &&
    mouseEvent.clientY <= rect.top + rect.height &&
    rect.left <= mouseEvent.clientX &&
    mouseEvent.clientX <= rect.left + rect.width;
  return !isInsideDialog;
}

/**
 * Coordinates nested modal dialogs so Escape, backdrop clicks, and Cancel actions
 * only ever close the topmost modal and cleanly restore focus to the parent modal.
 */
export class ModalStack {
  private entries: ModalStackEntry[] = [];
  private previousFocus = new Map<string, HTMLElement | null>();

  push(entry: ModalStackEntry): void {
    if (!entry.id || entry.id.trim().length === 0) {
      throw new Error("ModalStack.push requires a non-empty entry.id.");
    }

    const existingIdx = this.entries.findIndex((item) => item.id === entry.id);
    if (existingIdx >= 0) {
      this.entries.splice(existingIdx, 1);
    } else {
      const ownerDoc =
        entry.dialog.ownerDocument ??
        (typeof document !== "undefined" ? document : null);
      const active = ownerDoc?.activeElement as HTMLElement | null | undefined;
      this.previousFocus.set(
        entry.id,
        active && typeof active.focus === "function" ? active : null,
      );
    }

    this.entries.push(entry);
    dismissKitTooltips(entry.dialog.ownerDocument ?? undefined);
  }

  remove(id: string): void {
    const idx = this.entries.findIndex((item) => item.id === id);
    if (idx < 0) {
      return;
    }

    const [removed] = this.entries.splice(idx, 1);
    const prevFocus = this.previousFocus.get(id) ?? null;
    this.previousFocus.delete(id);

    const nextTop = this.top();
    if (nextTop) {
      if (nextTop.onFocusRestore) {
        nextTop.onFocusRestore();
      } else if (typeof nextTop.dialog.focus === "function") {
        nextTop.dialog.focus();
      }
      return;
    }

    if (removed?.onFocusRestore) {
      removed.onFocusRestore();
    } else if (prevFocus && typeof prevFocus.focus === "function") {
      prevFocus.focus();
    }
  }

  isTop(id: string): boolean {
    if (this.entries.length === 0) {
      return false;
    }
    return this.entries[this.entries.length - 1]?.id === id;
  }

  top(): ModalStackEntry | null {
    if (this.entries.length === 0) {
      return null;
    }
    return this.entries[this.entries.length - 1] ?? null;
  }

  size(): number {
    return this.entries.length;
  }

  closeTop(): boolean {
    const current = this.top();
    if (!current) {
      return false;
    }
    current.close();
    // Ensure synchronous stack pop even if native <dialog> dispatches `close` asynchronously.
    this.remove(current.id);
    return true;
  }

  closeAll(): void {
    while (this.entries.length > 0) {
      const current = this.entries.pop();
      if (!current) {
        break;
      }
      this.previousFocus.delete(current.id);
      current.close();
    }
  }
}

/**
 * Returns the shared default `ModalStack` instance.
 */
export function getDefaultModalStack(): ModalStack {
  if (!defaultModalStack) {
    defaultModalStack = new ModalStack();
  }
  return defaultModalStack;
}

/**
 * Attaches Escape (`cancel`), backdrop light-dismiss, and `close` handlers to a `<dialog>`
 * so that ONLY the topmost modal in `stack` responds to Escape or backdrop clicks, and closing
 * removes `entryId` from `stack` while restoring focus to the parent modal.
 */
export function attachStackedDialogDismiss(
  dialog: HTMLDialogElement,
  entryId: string,
  stack: ModalStack,
  onClose: () => void,
  opts: StackedDialogDismissOptions = {},
): () => void {
  const onCancel = (event: Event): void => {
    event.preventDefault?.();
    if (!stack.isTop(entryId)) {
      return;
    }
    onClose();
  };

  const onBackdropGuard = (event: Event): void => {
    if (!isBackdropClick(dialog, event)) {
      return;
    }
    if (!stack.isTop(entryId)) {
      event.preventDefault?.();
      event.stopImmediatePropagation?.();
      event.stopPropagation?.();
    }
  };

  const onDialogClose = (): void => {
    stack.remove(entryId);
  };

  dialog.addEventListener("cancel", onCancel);
  // Register capture-phase guard before attaching fallback so non-top backdrop clicks are blocked first.
  dialog.addEventListener("click", onBackdropGuard, true);
  const detachFallback = attachDialogLightDismissFallback(dialog, {
    force: opts.forceLightDismissFallback,
  });
  dialog.addEventListener("close", onDialogClose);

  return () => {
    dialog.removeEventListener("cancel", onCancel);
    dialog.removeEventListener("click", onBackdropGuard, true);
    detachFallback();
    dialog.removeEventListener("close", onDialogClose);
  };
}

/**
 * Creates a standardized Shadow-DOM `<dialog closedby="any">` form modal registered on a
 * `ModalStack`, with a slotted light-DOM body, inline error banner, optional "Run immediately"
 * checkbox (defaulting strictly to `false`), and `[Cancel] [Add / Save]` dirty-tracked footer.
 */
export function createFormModal(opts: FormModalOptions): FormModalHandle {
  const doc = opts.document ?? document;
  const seq = ++modalIdCounter;
  const entryId = opts.id?.trim() || `kit-modal-${seq}`;
  const titleId = opts.titleId?.trim() || `kit-modal-title-${seq}`;
  const stack = opts.stack ?? getDefaultModalStack();

  const host = doc.createElement("div");
  host.className = "kit-modal-host";

  let shadowRoot: ShadowRoot | null = null;
  if (typeof host.attachShadow === "function") {
    shadowRoot = host.attachShadow({ mode: "open" });
    const styleEl = doc.createElement("style");
    styleEl.textContent = `${KIT_SHADOW_BASE_CSS}\n${KIT_PRIMITIVES_CSS}`;
    shadowRoot.appendChild(styleEl);
  }

  const detachThemeSync = syncHostThemeAttribute(host, doc);

  const dialog = doc.createElement("dialog");
  dialog.className = "kit-modal-dialog";
  dialog.setAttribute("closedby", "any");
  dialog.setAttribute("aria-labelledby", titleId);

  const shell = doc.createElement("div");
  shell.className = "kit-modal-shell";

  const header = doc.createElement("header");
  header.className = "kit-modal-header";

  const heading = doc.createElement("h2");
  heading.id = titleId;
  heading.className = "kit-modal-title";
  heading.textContent = opts.title;

  const closeBtn = doc.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "kit-btn kit-btn-ghost kit-btn-icon";
  closeBtn.setAttribute("aria-label", "Close");
  closeBtn.appendChild(createCloseIcon(doc));

  header.appendChild(heading);
  header.appendChild(closeBtn);
  shell.appendChild(header);

  const dialogBody = doc.createElement("div");
  dialogBody.className = "kit-modal-body";

  const errorBanner = doc.createElement("div");
  errorBanner.className = "kit-status kit-status-error kit-modal-error";
  errorBanner.setAttribute("role", "alert");
  errorBanner.hidden = true;
  dialogBody.appendChild(errorBanner);

  const customBody = doc.createElement("div");
  customBody.className = "kit-modal-custom-body";

  if (shadowRoot) {
    const slotEl = doc.createElement("slot");
    dialogBody.appendChild(slotEl);
  } else {
    dialogBody.appendChild(customBody);
  }

  shell.appendChild(dialogBody);

  let runCheckbox: HTMLInputElement | null = null;
  if (opts.runImmediately) {
    const runRow = doc.createElement("div");
    runRow.className = "kit-modal-run-row";

    const labelEl = doc.createElement("label");
    labelEl.className = "kit-modal-run-label";

    runCheckbox = doc.createElement("input");
    runCheckbox.type = "checkbox";
    runCheckbox.className = "kit-modal-run-checkbox";
    // Strictly defaults to false unless caller explicitly sets defaultChecked: true.
    runCheckbox.checked = opts.runImmediately.defaultChecked === true;

    const labelText = doc.createElement("span");
    labelText.className = "kit-modal-run-text";
    labelText.textContent = opts.runImmediately.label?.trim() || "Run immediately";

    labelEl.appendChild(runCheckbox);
    labelEl.appendChild(labelText);
    runRow.appendChild(labelEl);

    const hintText = opts.runImmediately.hint?.trim() ?? "";
    if (hintText) {
      const hintEl = doc.createElement("p");
      hintEl.className = "kit-modal-run-hint";
      hintEl.textContent = hintText;
      runRow.appendChild(hintEl);
    }

    shell.appendChild(runRow);
  }

  const footer = doc.createElement("footer");
  footer.className = "kit-modal-footer";

  const cancelBtn = doc.createElement("button");
  cancelBtn.type = "button";
  cancelBtn.className = "kit-btn";
  cancelBtn.setAttribute("data-kit-modal-action", "cancel");
  cancelBtn.textContent = opts.cancelLabel?.trim() || "Cancel";

  const submitBtn = doc.createElement("button");
  submitBtn.type = "button";
  submitBtn.className = "kit-btn kit-btn-primary";
  submitBtn.setAttribute("data-kit-modal-action", "submit");

  footer.appendChild(cancelBtn);
  footer.appendChild(submitBtn);
  shell.appendChild(footer);

  dialog.appendChild(shell);

  if (shadowRoot) {
    shadowRoot.appendChild(dialog);
    host.appendChild(customBody);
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

  let mode: FormModalMode = opts.mode ?? "add";
  let customSubmitLabel: string | undefined = opts.submitLabel;
  let dirty = false;
  let manualDisabled = false;
  let submitting = false;

  const syncSubmitButton = (): void => {
    const label = customSubmitLabel?.trim() || (mode === "edit" ? "Save" : "Add");
    submitBtn.textContent = label;
    const shouldDisable = submitting || manualDisabled || (mode === "edit" && !dirty);
    submitBtn.disabled = shouldDisable;
    submitBtn.setAttribute("aria-disabled", String(shouldDisable));
    submitBtn.setAttribute("aria-busy", String(submitting));
  };

  syncSubmitButton();

  const setError = (msg: string | null): void => {
    const clean = msg?.trim() ?? "";
    if (clean) {
      errorBanner.textContent = clean;
      errorBanner.hidden = false;
    } else {
      errorBanner.textContent = "";
      errorBanner.hidden = true;
    }
  };

  const close = (): void => {
    if (dialog.open) {
      dialog.close();
    } else {
      stack.remove(entryId);
    }
  };

  const open = (): void => {
    if (dialog.open) {
      return;
    }
    stack.push({ id: entryId, dialog, close });
    dialog.showModal();
    opts.onOpen?.();
  };

  const detachStackedDismiss = attachStackedDialogDismiss(
    dialog,
    entryId,
    stack,
    close,
    { forceLightDismissFallback: opts.forceLightDismissFallback },
  );

  const onDialogClose = (): void => {
    opts.onClose?.();
  };
  dialog.addEventListener("close", onDialogClose);

  closeBtn.addEventListener("click", close);
  cancelBtn.addEventListener("click", close);

  const markDirtyFromBody = (): void => {
    if (!dirty) {
      dirty = true;
      syncSubmitButton();
    }
  };
  customBody.addEventListener("input", markDirtyFromBody);
  customBody.addEventListener("change", markDirtyFromBody);

  const handleSubmit = async (): Promise<void> => {
    if (submitting || submitBtn.disabled) {
      return;
    }
    setError(null);
    submitting = true;
    syncSubmitButton();

    try {
      await opts.onSubmit({
        mode,
        runImmediately: Boolean(runCheckbox?.checked),
      });
      submitting = false;
      syncSubmitButton();
      if (opts.closeOnSubmit !== false) {
        close();
      }
    } catch (err) {
      submitting = false;
      syncSubmitButton();
      const message =
        err instanceof Error
          ? err.message
          : typeof err === "string"
            ? err
            : String(err);
      setError(message.trim() || "Unable to complete request. Review the form and try again.");
    }
  };

  submitBtn.addEventListener("click", () => {
    void handleSubmit();
  });

  return {
    element: host,
    dialog,
    body: customBody,
    shadowRoot,
    open,
    close,
    isOpen: () => Boolean(dialog.open),
    isDirty: () => dirty,
    setDirty: (nextDirty: boolean) => {
      dirty = Boolean(nextDirty);
      syncSubmitButton();
    },
    resetDirty: () => {
      dirty = false;
      syncSubmitButton();
    },
    setMode: (nextMode: FormModalMode, nextSubmitLabel?: string) => {
      mode = nextMode;
      customSubmitLabel = nextSubmitLabel;
      syncSubmitButton();
    },
    setSubmitDisabled: (disabled: boolean) => {
      manualDisabled = Boolean(disabled);
      syncSubmitButton();
    },
    isRunImmediatelyChecked: () => Boolean(runCheckbox?.checked),
    setRunImmediatelyChecked: (checked: boolean) => {
      if (runCheckbox) {
        runCheckbox.checked = Boolean(checked);
      }
    },
    setError,
    destroy: () => {
      customBody.removeEventListener?.("input", markDirtyFromBody);
      customBody.removeEventListener?.("change", markDirtyFromBody);
      dialog.removeEventListener("close", onDialogClose);
      detachStackedDismiss();
      detachThemeSync();
      if (dialog.open) {
        dialog.close();
      }
      stack.remove(entryId);
      dialog.remove?.();
      host.remove?.();
    },
  };
}
