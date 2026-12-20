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
  /** Optional callback fired whenever the dialog opens (including via `⌘,` / `Ctrl+,`). */
  onOpen?: () => void;
  /** Optional callback fired when the dialog closes. */
  onClose?: () => void;
}

export interface SettingsDialogHandle {
  readonly dialog: HTMLDialogElement;
  readonly body: HTMLElement;
  open: () => void;
  close: () => void;
  renderAIAuthCard: (status: AuthStatusSnapshot, onConfigure: () => void) => HTMLElement;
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
    return "Local API key active.";
  }
  return "Connect Google Cloud or a local API key to enable AI features.";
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
  heading.textContent = "AI Authentication";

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
  configureBtn.textContent = "Configure AI support";
  configureBtn.addEventListener("click", () => {
    onConfigure();
  });

  actions.appendChild(configureBtn);
  card.appendChild(actions);

  return card;
}

/**
 * Creates a native `<dialog closedby="any" aria-labelledby="...">` Settings modal
 * with light-dismiss fallback, visible close button, and `⌘,` / `Ctrl+,` shortcut binding.
 */
export function createSettingsDialog(
  opts: SettingsDialogOptions = {},
): SettingsDialogHandle {
  const doc = opts.document ?? document;
  const titleId = opts.titleId ?? `kit-settings-title-${++dialogIdCounter}`;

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

  const body = doc.createElement("div");
  body.className = "kit-settings-body";
  shell.appendChild(body);
  dialog.appendChild(shell);

  const parent =
    opts.mountParent !== undefined
      ? opts.mountParent
      : typeof doc.body !== "undefined"
        ? doc.body
        : null;
  parent?.appendChild(dialog);

  const detachFallback = attachDialogLightDismissFallback(dialog);

  const onDialogClose = (): void => {
    opts.onClose?.();
  };
  dialog.addEventListener("close", onDialogClose);

  const open = (): void => {
    if (!dialog.open) {
      dialog.showModal();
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

  let authCardSlot: HTMLElement | null = null;

  const mountAIAuthCard = (
    status: AuthStatusSnapshot,
    onConfigure: () => void,
  ): HTMLElement => {
    const nextCard = renderAIAuthCard(
      status,
      () => {
        close();
        onConfigure();
      },
      doc,
    );
    if (authCardSlot && authCardSlot.parentNode === body) {
      body.replaceChild(nextCard, authCardSlot);
    } else {
      body.prepend(nextCard);
    }
    authCardSlot = nextCard;
    return nextCard;
  };

  return {
    dialog,
    body,
    open,
    close,
    renderAIAuthCard: mountAIAuthCard,
    destroy: () => {
      if (shouldBindShortcut && shortcutTarget) {
        shortcutTarget.removeEventListener("keydown", onKeyDown);
      }
      dialog.removeEventListener("close", onDialogClose);
      detachFallback();
      if (dialog.open) {
        dialog.close();
      }
      dialog.remove();
    },
  };
}
