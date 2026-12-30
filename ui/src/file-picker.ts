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
import { getDefaultModalStack } from "./modal.js";
import { attachDialogLightDismissFallback } from "./settings-dialog.js";
import { syncHostThemeAttribute } from "./theme.js";

const SVG_NS = "http://www.w3.org/2000/svg";

export interface ModalStackEntryLike {
  id: string;
  dialog: HTMLDialogElement;
  close: () => void;
}

export interface ModalStackLike {
  push(entry: ModalStackEntryLike): void;
  remove(id: string): void;
  isTop(id: string): boolean;
}

export interface Zone1FileActionsShortcuts {
  new?: string;
  open?: string;
  save?: string;
}

export interface Zone1FileActionsDisabledPatch {
  new?: boolean;
  open?: boolean;
  save?: boolean;
}

export interface Zone1FileActionsOptions {
  /** Callback fired when the user clicks New. */
  onNew?: () => void;
  /** Callback fired when the user clicks Open. */
  onOpen?: () => void;
  /** Callback fired when the user clicks Save. */
  onSave?: () => void;
  /** Render all 3 buttons even when a callback is omitted (omitted callbacks start disabled). Defaults to `false`. */
  showAll?: boolean;
  /** Optional shortcut hints (`true` uses `"⌘N"`, `"⌘O"`, `"⌘S"`, or pass custom strings per action). */
  shortcuts?: Zone1FileActionsShortcuts | boolean;
  /** Optional initial disabled states per button. */
  disabled?: Zone1FileActionsDisabledPatch;
  /** Accessible group label. Defaults to `"File actions"`. */
  ariaLabel?: string;
  /** Optional document override for unit tests. */
  document?: Document;
}

export interface Zone1FileActionsHandle {
  /** Outer button-group element (`<div class="kit-file-actions" role="group">`). */
  readonly element: HTMLElement;
  /** Rendered action buttons keyed by action name. */
  readonly buttons: {
    new?: HTMLButtonElement;
    open?: HTMLButtonElement;
    save?: HTMLButtonElement;
  };
  /** Updates disabled states for any subset of rendered buttons. */
  setDisabled: (patch: Zone1FileActionsDisabledPatch) => void;
  /** Detaches listeners and removes the group element from the DOM. */
  destroy: () => void;
}

export type FilePickerMode = "open" | "save" | "export" | "folder";

export interface FilePickerEntry {
  name: string;
  path: string;
  kind: "directory" | "file";
  size?: number;
  modifiedAt?: string;
}

export interface FilePickerDirectoryListing {
  currentDir: string;
  parentDir?: string | null;
  rootLabel?: string;
  entries: readonly FilePickerEntry[];
}

export interface FilePickerConfirmMeta {
  mode: FilePickerMode;
  dir: string;
  fileName?: string;
}

export interface FilePickerConfirmResult {
  savedPath?: string;
  message?: string;
}

export interface FilePickerOpenOptions {
  mode?: FilePickerMode;
  initialDir?: string | null;
  defaultFileName?: string;
  title?: string;
}

export interface FilePickerDialogOptions {
  /** Initial dialog mode. Defaults to `"open"`. */
  mode?: FilePickerMode;
  /** Optional custom dialog heading. Defaults to `"Open File"`, `"Save As"`, or `"Export"`. */
  title?: string;
  /** Optional custom heading ID for `aria-labelledby`. */
  titleId?: string;
  /** Whether a workspace is bound (`false` displays `"Home ($HOME)"`, `true` displays `"Workspace"` or `workspaceLabel`). */
  workspaceBound: boolean;
  /** Optional workspace display label when `workspaceBound` is `true`. */
  workspaceLabel?: string;
  /** Default filename pre-filled in `"save"` / `"export"` mode. */
  defaultFileName?: string;
  /** Server-backed directory listing callback. Never falls back to mock listings. */
  listDirectory: (dirPath: string | null) => Promise<FilePickerDirectoryListing>;
  /** Server-backed open/save/export confirmation callback. */
  onConfirm: (
    targetPath: string,
    meta: FilePickerConfirmMeta,
  ) => Promise<FilePickerConfirmResult | void>;
  /** Optional callback fired when the user cancels via Cancel button or Escape. */
  onCancel?: () => void;
  /** Optional callback fired whenever the dialog closes. */
  onClose?: () => void;
  /** Optional modal stack coordinator for nested stack-safe modals. */
  modalStack?: ModalStackLike;
  /** Whether to close automatically on confirm. Defaults to `true` for `"open"` and `false` for `"save"`/`"export"` so saved-path confirmation stays visible. */
  autoCloseOnConfirm?: boolean;
  /** Mount parent element. Defaults to `document.body` when available. */
  mountParent?: HTMLElement | null;
  /** Optional document override for unit tests. */
  document?: Document;
}

export interface FilePickerDialogHandle {
  /** Host wrapper element (`<div class="kit-file-picker-host">`). */
  readonly element: HTMLElement;
  /** Native `<dialog closedby="any">` element inside the Shadow Root (or fallback host). */
  readonly dialog: HTMLDialogElement;
  /** Open Shadow Root isolating picker styles, or `null` in non-Shadow-DOM mocks. */
  readonly shadowRoot: ShadowRoot | null;
  /** Opens the picker and loads the initial directory listing. */
  open: (openOpts?: FilePickerOpenOptions) => Promise<void>;
  /** Closes only this picker dialog. */
  close: () => void;
  /** Returns true while the picker dialog is open. */
  isOpen: () => boolean;
  /** Updates the workspace scope pill dynamically (`"Home ($HOME)"` vs `"Workspace"` / label). */
  setWorkspaceBound: (bound: boolean, label?: string) => void;
  /** Returns the current directory path reported by `listDirectory`. */
  getCurrentDir: () => string;
  /** Cleans up listeners, modal-stack membership, and removes the host element. */
  destroy: () => void;
}

const DEFAULT_SHORTCUTS: Required<Zone1FileActionsShortcuts> = {
  new: "⌘N",
  open: "⌘O",
  save: "⌘S",
};

const KIT_FILE_PICKER_CSS = `
dialog.kit-file-picker-dialog {
  box-sizing: border-box;
  position: fixed;
  inset: 0;
  margin: auto;
  padding: 0;
  width: min(560px, calc(100vw - 24px));
  max-width: calc(100vw - 24px);
  height: fit-content;
  max-height: calc(100vh - 32px);
  border: var(--ui-border-width) solid var(--ui-border);
  border-radius: 16px;
  background-color: var(--ui-surface-highest);
  color: var(--ui-text);
  font-family: var(--ui-font-sans);
  font-size: 14px;
  line-height: 1.45;
  box-shadow: var(--ui-shadow-lg);
  overflow: hidden;
}

dialog.kit-file-picker-dialog:not([open]) {
  display: none;
}

dialog.kit-file-picker-dialog::backdrop {
  background-color: var(--ui-backdrop);
  backdrop-filter: blur(2px);
}

.kit-file-picker-shell {
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  max-height: calc(100vh - 32px);
  background-color: var(--ui-surface-highest);
  color: var(--ui-text);
  min-width: 0;
}

.kit-file-picker-header {
  box-sizing: border-box;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 14px 18px;
  border-bottom: var(--ui-border-width) solid var(--ui-border-subtle);
  min-width: 0;
}

.kit-file-picker-header-main {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  min-width: 0;
}

.kit-file-picker-body {
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 16px 18px;
  overflow: auto;
  min-width: 0;
}

.kit-file-picker-pathbar {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 10px;
  border-radius: 8px;
  border: var(--ui-border-width) solid var(--ui-border-subtle);
  background-color: var(--ui-surface);
  min-width: 0;
}

.kit-file-picker-path {
  flex: 1 1 auto;
  min-width: 0;
  font-family: var(--ui-font-mono);
  font-size: 12px;
  line-height: 1.45;
  color: var(--ui-text);
}

.kit-path-wrap {
  overflow-wrap: normal;
  word-break: normal;
  white-space: normal;
}

.kit-file-picker-list {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-height: 140px;
  max-height: 260px;
  overflow-y: auto;
  padding: 6px;
  border-radius: 10px;
  border: var(--ui-border-width) solid var(--ui-border-subtle);
  background-color: var(--ui-surface);
  min-width: 0;
}

.kit-file-picker-item {
  box-sizing: border-box;
  appearance: none;
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  min-height: 34px;
  padding: 6px 10px;
  border: var(--ui-border-width) solid transparent;
  border-radius: 7px;
  background-color: transparent;
  color: var(--ui-text);
  font-family: var(--ui-font-sans);
  font-size: 13px;
  line-height: 1.35;
  text-align: left;
  cursor: pointer;
  min-width: 0;
}

.kit-file-picker-item:hover {
  background-color: var(--ui-card-bg);
  border-color: var(--ui-border-subtle);
}

.kit-file-picker-item:focus-visible {
  outline: 2px solid var(--ui-ring, var(--_kit-ring));
  outline-offset: 1px;
}

.kit-file-picker-item[aria-selected="true"] {
  background-color: var(--ui-info-bg);
  color: var(--ui-info-fg);
  border-color: var(--ui-info-border);
  font-weight: 600;
}

.kit-file-picker-item-name {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.kit-file-picker-item-meta {
  flex: 0 0 auto;
  font-size: 11px;
  color: var(--ui-text-secondary);
}

.kit-file-picker-empty {
  margin: 0;
  padding: 20px 12px;
  text-align: center;
  font-size: 13px;
  color: var(--ui-text-secondary);
}

.kit-file-picker-footer {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  padding: 12px 18px;
  border-top: var(--ui-border-width) solid var(--ui-border-subtle);
  background-color: var(--ui-surface-highest);
}
`;

let pickerIdCounter = 0;

/**
 * Pure helper that splits a filesystem path strictly after `/` and `\` separators
 * so callers can insert `<wbr>` break opportunities without breaking words mid-segment.
 */
export function splitPathBreakSegments(rawPath: string): string[] {
  if (!rawPath) {
    return [];
  }
  const matches = rawPath.match(/[^/\\]*[/\\]|[^/\\]+/g);
  return matches ? [...matches] : [rawPath];
}

/**
 * Formats a filesystem path into a `<span class="kit-path-wrap">` element with
 * `<wbr>` elements inserted strictly after each `/` or `\` separator so narrow
 * viewports wrap cleanly on directory boundaries and never break mid-word.
 */
export function formatPathWithSlashBreaks(
  rawPath: string,
  doc: Document = document,
): HTMLElement {
  const span = doc.createElement("span");
  span.className = "kit-path-wrap";

  const segments = splitPathBreakSegments(rawPath);
  for (const segment of segments) {
    if (typeof doc.createTextNode === "function") {
      span.appendChild(doc.createTextNode(segment));
    } else {
      const textFallback = doc.createElement("span");
      textFallback.textContent = segment;
      span.appendChild(textFallback);
    }

    if (segment.endsWith("/") || segment.endsWith("\\")) {
      span.appendChild(doc.createElement("wbr"));
    }
  }

  return span;
}

function createSvgIcon(
  doc: Document,
  children: readonly { tag: string; attrs: Record<string, string> }[],
): SVGSVGElement {
  const svg = doc.createElementNS(SVG_NS, "svg");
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

  for (const child of children) {
    const el = doc.createElementNS(SVG_NS, child.tag);
    for (const [k, v] of Object.entries(child.attrs)) {
      el.setAttribute(k, v);
    }
    svg.appendChild(el);
  }
  return svg;
}

function createNewIcon(doc: Document): SVGSVGElement {
  return createSvgIcon(doc, [
    {
      tag: "path",
      attrs: {
        d: "M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z",
      },
    },
    { tag: "polyline", attrs: { points: "14 2 14 8 20 8" } },
    { tag: "line", attrs: { x1: "12", y1: "18", x2: "12", y2: "12" } },
    { tag: "line", attrs: { x1: "9", y1: "15", x2: "15", y2: "15" } },
  ]);
}

function createOpenIcon(doc: Document): SVGSVGElement {
  return createSvgIcon(doc, [
    {
      tag: "path",
      attrs: {
        d: "M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z",
      },
    },
  ]);
}

function createSaveIcon(doc: Document): SVGSVGElement {
  return createSvgIcon(doc, [
    {
      tag: "path",
      attrs: {
        d: "M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z",
      },
    },
    { tag: "polyline", attrs: { points: "17 21 17 13 7 13 7 21" } },
    { tag: "polyline", attrs: { points: "7 3 7 8 15 8" } },
  ]);
}

function createCloseIcon(doc: Document): SVGSVGElement {
  return createSvgIcon(doc, [
    { tag: "line", attrs: { x1: "18", y1: "6", x2: "6", y2: "18" } },
    { tag: "line", attrs: { x1: "6", y1: "6", x2: "18", y2: "18" } },
  ]);
}

function createFileIcon(doc: Document): SVGSVGElement {
  return createSvgIcon(doc, [
    {
      tag: "path",
      attrs: {
        d: "M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z",
      },
    },
    { tag: "polyline", attrs: { points: "14 2 14 8 20 8" } },
  ]);
}

/**
 * Renders the standard Zone 1 File-Actions icon button group (`New`, `Open`, `Save`)
 * with crisp 18x18 monochrome inline SVGs and `data-kit-tooltip` metadata.
 */
export function createZone1FileActions(
  opts: Zone1FileActionsOptions = {},
): Zone1FileActionsHandle {
  const doc = opts.document ?? document;
  const group = doc.createElement("div");
  group.className = "kit-file-actions";
  group.setAttribute("role", "group");
  group.setAttribute("aria-label", opts.ariaLabel ?? "File actions");

  const resolvedShortcuts: Zone1FileActionsShortcuts =
    opts.shortcuts === true
      ? DEFAULT_SHORTCUTS
      : opts.shortcuts && typeof opts.shortcuts === "object"
        ? opts.shortcuts
        : {};

  const buttons: {
    new?: HTMLButtonElement;
    open?: HTMLButtonElement;
    save?: HTMLButtonElement;
  } = {};

  const cleanups: (() => void)[] = [];

  const specs: {
    key: "new" | "open" | "save";
    label: string;
    callback?: () => void;
    shortcut?: string;
    createIcon: (d: Document) => SVGSVGElement;
  }[] = [
    {
      key: "new",
      label: "New",
      callback: opts.onNew,
      shortcut: resolvedShortcuts.new,
      createIcon: createNewIcon,
    },
    {
      key: "open",
      label: "Open",
      callback: opts.onOpen,
      shortcut: resolvedShortcuts.open,
      createIcon: createOpenIcon,
    },
    {
      key: "save",
      label: "Save",
      callback: opts.onSave,
      shortcut: resolvedShortcuts.save,
      createIcon: createSaveIcon,
    },
  ];

  for (const spec of specs) {
    if (!opts.showAll && !spec.callback) {
      continue;
    }

    const btn = doc.createElement("button");
    btn.type = "button";
    btn.className = "kit-btn kit-btn-ghost kit-btn-icon kit-file-action-btn";
    btn.setAttribute("aria-label", spec.label);
    btn.setAttribute("data-kit-file-action", spec.key);
    btn.setAttribute("data-kit-tooltip", spec.label);
    if (spec.shortcut && spec.shortcut.trim().length > 0) {
      btn.setAttribute("data-kit-tooltip-kbd", spec.shortcut.trim());
    }
    btn.appendChild(spec.createIcon(doc));

    const initialDisabled =
      opts.disabled?.[spec.key] !== undefined
        ? Boolean(opts.disabled[spec.key])
        : !spec.callback;
    btn.disabled = initialDisabled;

    const onClick = (): void => {
      if (btn.disabled) {
        return;
      }
      spec.callback?.();
    };
    btn.addEventListener("click", onClick);
    cleanups.push(() => {
      btn.removeEventListener?.("click", onClick);
    });

    buttons[spec.key] = btn;
    group.appendChild(btn);
  }

  return {
    element: group,
    buttons,
    setDisabled: (patch: Zone1FileActionsDisabledPatch) => {
      if (patch.new !== undefined && buttons.new) {
        buttons.new.disabled = patch.new;
      }
      if (patch.open !== undefined && buttons.open) {
        buttons.open.disabled = patch.open;
      }
      if (patch.save !== undefined && buttons.save) {
        buttons.save.disabled = patch.save;
      }
    },
    destroy: () => {
      for (const fn of cleanups) {
        fn();
      }
      cleanups.length = 0;
      group.remove?.();
    },
  };
}

function clearChildren(el: HTMLElement): void {
  const nodeWithChildren = el as unknown as {
    childNodes?: ArrayLike<Node>;
    children?: ArrayLike<Element>;
  };
  const list = nodeWithChildren.childNodes ?? nodeWithChildren.children;
  if (!list) {
    el.textContent = "";
    return;
  }
  while (list.length > 0) {
    const prevLen = list.length;
    const last = list[prevLen - 1] as { remove?: () => void } | undefined;
    if (typeof el.removeChild === "function" && last) {
      el.removeChild(last as unknown as Node);
    } else if (last && typeof last.remove === "function") {
      last.remove();
    } else {
      break;
    }
    if (list.length >= prevLen) {
      break;
    }
  }
}

function defaultTitleForMode(mode: FilePickerMode): string {
  switch (mode) {
    case "save":
      return "Save As";
    case "export":
      return "Export";
    case "folder":
      return "Choose Folder";
    case "open":
    default:
      return "Open File";
  }
}

function confirmLabelForMode(mode: FilePickerMode): string {
  switch (mode) {
    case "save":
      return "Save";
    case "export":
      return "Export";
    case "folder":
      return "Select Folder";
    case "open":
    default:
      return "Open";
  }
}

function validateFileName(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) {
    return "Enter a file name.";
  }
  if (trimmed.includes("/") || trimmed.includes("\\")) {
    return "File name cannot contain path separators (/ or \\).";
  }
  if (trimmed === "." || trimmed === ".." || trimmed.includes("..")) {
    return "File name cannot contain '..'.";
  }
  if (/[\x00-\x1f\x7f]/.test(trimmed)) {
    return "File name contains invalid control characters.";
  }
  return null;
}

function joinDirAndFile(dir: string, fileName: string): string {
  if (!dir) {
    return fileName;
  }
  const sep = dir.includes("\\") && !dir.includes("/") ? "\\" : "/";
  if (dir.endsWith("/") || dir.endsWith("\\")) {
    return `${dir}${fileName}`;
  }
  return `${dir}${sep}${fileName}`;
}

function formatByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) {
    return "";
  }
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message.trim().length > 0) {
    return err.message.trim();
  }
  if (typeof err === "string" && err.trim().length > 0) {
    return err.trim();
  }
  return fallback;
}

function dispatchDismissTooltips(doc: Document): void {
  if (typeof CustomEvent !== "function") {
    return;
  }
  if (typeof doc.dispatchEvent === "function") {
    doc.dispatchEvent(new CustomEvent("kit:dismiss-tooltips"));
  }
  const win =
    (doc as { defaultView?: Window | null }).defaultView ??
    (typeof window !== "undefined" ? window : null);
  if (win && typeof win.dispatchEvent === "function") {
    win.dispatchEvent(new CustomEvent("kit:dismiss-tooltips"));
  }
}

/**
 * Creates a shared, Shadow-DOM-isolated, stack-safe `<dialog closedby="any">`
 * File Picker supporting `"open"`, `"save"`, and `"export"` modes strictly routed
 * through server callbacks (`listDirectory` & `onConfirm`) with zero `<a download>`
 * and zero silent fallbacks.
 */
export function createFilePickerDialog(
  opts: FilePickerDialogOptions,
): FilePickerDialogHandle {
  const doc = opts.document ?? document;
  const modalStack: ModalStackLike = opts.modalStack ?? getDefaultModalStack();
  const instanceNum = ++pickerIdCounter;
  const modalId = `kit-file-picker-${instanceNum}`;
  const titleId = opts.titleId ?? `kit-file-picker-title-${instanceNum}`;
  const fileNameInputId = `kit-file-picker-filename-${instanceNum}`;

  let mode: FilePickerMode = opts.mode ?? "open";
  let customTitle: string | undefined = opts.title;
  let workspaceBound = opts.workspaceBound;
  let workspaceLabel = (opts.workspaceLabel ?? "").trim();
  let currentDir = "";
  let currentParentDir: string | null = null;
  let selectedFilePath: string | null = null;
  let selectedFileName: string | undefined = undefined;
  let entries: readonly FilePickerEntry[] = [];
  let loading = false;
  let submitting = false;
  let loadSeq = 0;

  const host = doc.createElement("div");
  host.className = "kit-file-picker-host";

  let shadowRoot: ShadowRoot | null = null;
  if (typeof host.attachShadow === "function") {
    shadowRoot = host.attachShadow({ mode: "open" });
    const styleEl = doc.createElement("style");
    styleEl.textContent = `${KIT_SHADOW_BASE_CSS}\n${KIT_PRIMITIVES_CSS}\n${KIT_FILE_PICKER_CSS}`;
    shadowRoot.appendChild(styleEl);
  }

  const detachThemeSync = syncHostThemeAttribute(host, doc);

  const dialog = doc.createElement("dialog");
  dialog.className = "kit-file-picker-dialog";
  dialog.setAttribute("closedby", "any");
  dialog.setAttribute("aria-labelledby", titleId);

  const shell = doc.createElement("div");
  shell.className = "kit-file-picker-shell";

  // Header
  const header = doc.createElement("header");
  header.className = "kit-file-picker-header";

  const headerMain = doc.createElement("div");
  headerMain.className = "kit-file-picker-header-main";

  const heading = doc.createElement("h2");
  heading.id = titleId;
  heading.className = "kit-settings-title";

  const scopePill = doc.createElement("span");
  scopePill.className = "kit-pill kit-pill-neutral kit-file-picker-scope";
  scopePill.setAttribute("data-kit-file-picker-scope", "true");

  headerMain.appendChild(heading);
  headerMain.appendChild(scopePill);

  const closeBtn = doc.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "kit-btn kit-btn-ghost kit-btn-icon";
  closeBtn.setAttribute("aria-label", "Close file picker");
  closeBtn.appendChild(createCloseIcon(doc));

  header.appendChild(headerMain);
  header.appendChild(closeBtn);
  shell.appendChild(header);

  // Body
  const body = doc.createElement("div");
  body.className = "kit-file-picker-body";

  // Path bar
  const pathBar = doc.createElement("div");
  pathBar.className = "kit-file-picker-pathbar";

  const upBtn = doc.createElement("button");
  upBtn.type = "button";
  upBtn.className = "kit-btn kit-btn-ghost kit-file-picker-up";
  upBtn.setAttribute("aria-label", "Parent directory");
  upBtn.setAttribute("data-kit-file-picker-up", "true");
  upBtn.textContent = "Up";
  upBtn.disabled = true;

  const pathDisplay = doc.createElement("div");
  pathDisplay.className = "kit-file-picker-path";
  pathDisplay.setAttribute("data-kit-file-picker-path", "true");

  pathBar.appendChild(upBtn);
  pathBar.appendChild(pathDisplay);
  body.appendChild(pathBar);

  // Directory & file listbox
  const listEl = doc.createElement("div");
  listEl.className = "kit-file-picker-list";
  listEl.setAttribute("role", "listbox");
  listEl.setAttribute("aria-label", "Directory contents");
  body.appendChild(listEl);

  // Filename input (save / export mode)
  const fileNameField = doc.createElement("div");
  fileNameField.className = "kit-field kit-file-picker-filename-field";

  const fileNameLabel = doc.createElement("label");
  fileNameLabel.className = "kit-label";
  fileNameLabel.setAttribute("for", fileNameInputId);
  fileNameLabel.textContent = "File name";

  const fileNameInput = doc.createElement("input");
  fileNameInput.id = fileNameInputId;
  fileNameInput.type = "text";
  fileNameInput.className = "kit-input kit-file-picker-filename-input";
  fileNameInput.setAttribute("autocomplete", "off");
  fileNameInput.setAttribute("spellcheck", "false");
  fileNameInput.value = opts.defaultFileName ?? "";

  fileNameField.appendChild(fileNameLabel);
  fileNameField.appendChild(fileNameInput);
  body.appendChild(fileNameField);

  // Inline feedback status region
  const statusEl = doc.createElement("div");
  statusEl.className = "kit-status";
  statusEl.setAttribute("role", "status");
  statusEl.setAttribute("aria-live", "polite");
  statusEl.setAttribute("data-kit-file-picker-status", "true");
  statusEl.hidden = true;
  body.appendChild(statusEl);

  shell.appendChild(body);

  // Footer
  const footer = doc.createElement("footer");
  footer.className = "kit-file-picker-footer";

  const cancelBtn = doc.createElement("button");
  cancelBtn.type = "button";
  cancelBtn.className = "kit-btn kit-btn-ghost";
  cancelBtn.setAttribute("data-kit-file-picker-cancel", "true");
  cancelBtn.textContent = "Cancel";

  const confirmBtn = doc.createElement("button");
  confirmBtn.type = "button";
  confirmBtn.className = "kit-btn kit-btn-primary";
  confirmBtn.setAttribute("data-kit-file-picker-confirm", "true");

  footer.appendChild(cancelBtn);
  footer.appendChild(confirmBtn);
  shell.appendChild(footer);

  dialog.appendChild(shell);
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

  const renderScopePill = (): void => {
    scopePill.textContent = workspaceBound
      ? workspaceLabel || "Workspace"
      : "Home ($HOME)";
    scopePill.setAttribute(
      "data-scope",
      workspaceBound ? "workspace" : "home",
    );
  };

  const setStatusText = (
    tone: "info" | "success" | "error",
    message: string,
  ): void => {
    clearChildren(statusEl);
    statusEl.className = `kit-status kit-status-${tone}`;
    statusEl.setAttribute("role", tone === "error" ? "alert" : "status");
    statusEl.textContent = message;
    statusEl.hidden = false;
  };

  const setSavedPathStatus = (
    savedPath: string,
    extraMessage?: string,
  ): void => {
    clearChildren(statusEl);
    statusEl.className = "kit-status kit-status-success";
    statusEl.setAttribute("role", "status");

    const prefix = extraMessage?.trim()
      ? `${extraMessage.trim()} (`
      : "Saved to ";
    if (typeof doc.createTextNode === "function") {
      statusEl.appendChild(doc.createTextNode(prefix));
    } else {
      const prefixEl = doc.createElement("span");
      prefixEl.textContent = prefix;
      statusEl.appendChild(prefixEl);
    }

    statusEl.appendChild(formatPathWithSlashBreaks(savedPath, doc));

    if (extraMessage?.trim()) {
      if (typeof doc.createTextNode === "function") {
        statusEl.appendChild(doc.createTextNode(")"));
      } else {
        const suffixEl = doc.createElement("span");
        suffixEl.textContent = ")";
        statusEl.appendChild(suffixEl);
      }
    }

    statusEl.hidden = false;
  };

  const clearStatus = (): void => {
    clearChildren(statusEl);
    statusEl.className = "kit-status";
    statusEl.hidden = true;
  };

  const renderPathBar = (): void => {
    clearChildren(pathDisplay);
    if (currentDir) {
      pathDisplay.appendChild(formatPathWithSlashBreaks(currentDir, doc));
    }
    upBtn.disabled = loading || submitting || !currentParentDir;
  };

  const syncModeUI = (): void => {
    heading.textContent = customTitle?.trim() || defaultTitleForMode(mode);
    confirmBtn.textContent = confirmLabelForMode(mode);
    fileNameField.hidden = mode === "open" || mode === "folder";
    renderScopePill();
    syncActionState();
  };

  const syncActionState = (): void => {
    upBtn.disabled = loading || submitting || !currentParentDir;
    if (loading || submitting) {
      confirmBtn.disabled = true;
      return;
    }
    if (mode === "open") {
      confirmBtn.disabled = !selectedFilePath;
    } else {
      confirmBtn.disabled = !currentDir;
    }
  };

  const renderEntries = (): void => {
    clearChildren(listEl);

    if (loading) {
      const msg = doc.createElement("p");
      msg.className = "kit-file-picker-empty";
      msg.textContent = "Loading directory...";
      listEl.appendChild(msg);
      return;
    }

    const visibleEntries =
      mode === "folder"
        ? entries.filter((e) => e.kind === "directory")
        : entries;

    if (visibleEntries.length === 0) {
      const msg = doc.createElement("p");
      msg.className = "kit-file-picker-empty";
      msg.textContent =
        mode === "folder"
          ? "No subfolders here. Click Select Folder to open this folder."
          : "This folder is empty.";
      listEl.appendChild(msg);
      return;
    }

    for (const entry of visibleEntries) {
      const item = doc.createElement("button");
      item.type = "button";
      item.className = "kit-file-picker-item";
      item.setAttribute("role", "option");
      item.setAttribute("data-kind", entry.kind);
      item.setAttribute("data-path", entry.path);

      const isSelected =
        entry.kind === "file" && selectedFilePath === entry.path;
      item.setAttribute("aria-selected", String(isSelected));

      item.appendChild(
        entry.kind === "directory" ? createOpenIcon(doc) : createFileIcon(doc),
      );

      const nameEl = doc.createElement("span");
      nameEl.className = "kit-file-picker-item-name";
      nameEl.textContent = entry.name;
      item.appendChild(nameEl);

      if (entry.kind === "file" && entry.size !== undefined) {
        const metaEl = doc.createElement("span");
        metaEl.className = "kit-file-picker-item-meta";
        metaEl.textContent = formatByteSize(entry.size);
        item.appendChild(metaEl);
      }

      item.addEventListener("click", () => {
        if (loading || submitting) {
          return;
        }
        if (entry.kind === "directory") {
          void loadDirectory(entry.path);
          return;
        }
        selectedFilePath = entry.path;
        selectedFileName = entry.name;
        if (mode === "save" || mode === "export") {
          fileNameInput.value = entry.name;
        }
        clearStatus();
        renderEntries();
        syncActionState();
      });

      listEl.appendChild(item);
    }
  };

  const loadDirectory = async (dirPath: string | null): Promise<void> => {
    const seq = ++loadSeq;
    loading = true;
    selectedFilePath = null;
    selectedFileName = undefined;
    clearStatus();
    renderPathBar();
    renderEntries();
    syncActionState();

    try {
      const listing = await opts.listDirectory(dirPath);
      if (seq !== loadSeq) {
        return;
      }
      currentDir = listing.currentDir;
      currentParentDir =
        listing.parentDir && listing.parentDir.trim().length > 0
          ? listing.parentDir
          : null;
      entries = listing.entries;
      loading = false;
      renderPathBar();
      renderEntries();
      syncActionState();
    } catch (err) {
      if (seq !== loadSeq) {
        return;
      }
      loading = false;
      entries = [];
      renderPathBar();
      renderEntries();
      syncActionState();
      setStatusText(
        "error",
        formatErrorMessage(err, "Failed to read directory."),
      );
    }
  };

  const close = (): void => {
    if (dialog.open) {
      dialog.close();
    }
    opts.modalStack?.remove(modalId);
  };

  const handleConfirm = async (): Promise<void> => {
    if (loading || submitting) {
      return;
    }

    let targetPath: string;
    let fileName: string | undefined;

    if (mode === "open") {
      if (!selectedFilePath) {
        setStatusText("error", "Select a file to open.");
        return;
      }
      targetPath = selectedFilePath;
      fileName = selectedFileName;
    } else if (mode === "folder") {
      if (!currentDir) {
        setStatusText("error", "Select a folder.");
        return;
      }
      targetPath = currentDir;
    } else {
      const rawName = fileNameInput.value;
      const errMsg = validateFileName(rawName);
      if (errMsg) {
        setStatusText("error", errMsg);
        return;
      }
      fileName = rawName.trim();
      targetPath = joinDirAndFile(currentDir, fileName);
    }

    submitting = true;
    syncActionState();
    setStatusText(
      "info",
      mode === "open"
        ? "Opening file..."
        : mode === "folder"
          ? "Opening folder..."
          : "Saving file...",
    );

    try {
      const result = await opts.onConfirm(targetPath, {
        mode,
        dir: currentDir,
        fileName,
      });
      submitting = false;
      syncActionState();

      if (mode === "save" || mode === "export") {
        const confirmedPath = result?.savedPath?.trim() || targetPath;
        setSavedPathStatus(confirmedPath, result?.message);
      } else if (result?.savedPath?.trim()) {
        setSavedPathStatus(result.savedPath.trim(), result.message);
      } else if (result?.message?.trim()) {
        setStatusText("success", result.message.trim());
      } else {
        clearStatus();
      }

      const shouldAutoClose =
        opts.autoCloseOnConfirm !== undefined
          ? opts.autoCloseOnConfirm
          : mode === "open" || mode === "folder";
      if (shouldAutoClose) {
        close();
      }
    } catch (err) {
      submitting = false;
      syncActionState();
      setStatusText(
        "error",
        formatErrorMessage(
          err,
          mode === "open"
            ? "Failed to open file."
            : mode === "folder"
              ? "Failed to select folder."
              : "Failed to save file.",
        ),
      );
    }
  };

  // Stack-safe isolation listeners (registered before light-dismiss fallback)
  const onDialogClick = (event: Event): void => {
    event.stopPropagation();
    if (!modalStack.isTop(modalId)) {
      if (typeof event.stopImmediatePropagation === "function") {
        event.stopImmediatePropagation();
      }
    }
  };

  const onDialogCancel = (event: Event): void => {
    event.stopPropagation();
    if (!modalStack.isTop(modalId)) {
      event.preventDefault();
      return;
    }
    opts.onCancel?.();
  };

  const onDialogClose = (): void => {
    modalStack.remove(modalId);
    opts.onClose?.();
  };

  dialog.addEventListener("click", onDialogClick);
  const detachFallback = attachDialogLightDismissFallback(dialog);
  dialog.addEventListener("cancel", onDialogCancel);
  dialog.addEventListener("close", onDialogClose);

  const onCloseBtnClick = (event: Event): void => {
    event.stopPropagation();
    opts.onCancel?.();
    close();
  };
  closeBtn.addEventListener("click", onCloseBtnClick);

  const onCancelBtnClick = (event: Event): void => {
    event.stopPropagation();
    opts.onCancel?.();
    close();
  };
  cancelBtn.addEventListener("click", onCancelBtnClick);

  const onConfirmBtnClick = (event: Event): void => {
    event.stopPropagation();
    void handleConfirm();
  };
  confirmBtn.addEventListener("click", onConfirmBtnClick);

  const onUpBtnClick = (event: Event): void => {
    event.stopPropagation();
    if (currentParentDir && !loading && !submitting) {
      void loadDirectory(currentParentDir);
    }
  };
  upBtn.addEventListener("click", onUpBtnClick);

  const onFileNameInput = (): void => {
    if (statusEl.className.includes("kit-status-error")) {
      clearStatus();
    }
    syncActionState();
  };
  fileNameInput.addEventListener("input", onFileNameInput);

  const onFileNameKeyDown = (event: Event): void => {
    const keyEvent = event as KeyboardEvent;
    if (keyEvent.key === "Enter") {
      keyEvent.preventDefault();
      keyEvent.stopPropagation();
      void handleConfirm();
    }
  };
  fileNameInput.addEventListener("keydown", onFileNameKeyDown);

  syncModeUI();

  const open = async (openOpts?: FilePickerOpenOptions): Promise<void> => {
    if (openOpts?.mode) {
      mode = openOpts.mode;
    }
    if (openOpts?.title !== undefined) {
      customTitle = openOpts.title;
    } else if (openOpts?.mode) {
      customTitle = opts.title;
    }
    if (openOpts?.defaultFileName !== undefined) {
      fileNameInput.value = openOpts.defaultFileName;
    } else if (opts.defaultFileName !== undefined && !fileNameInput.value) {
      fileNameInput.value = opts.defaultFileName;
    }

    syncModeUI();
    dispatchDismissTooltips(doc);

    if (!dialog.open) {
      dialog.showModal();
    }
    modalStack.push({
      id: modalId,
      dialog,
      close,
    });

    await loadDirectory(openOpts?.initialDir ?? null);
  };

  return {
    element: host,
    dialog,
    shadowRoot,
    open,
    close,
    isOpen: () => Boolean(dialog.open),
    setWorkspaceBound: (bound: boolean, label?: string) => {
      workspaceBound = bound;
      if (label !== undefined) {
        workspaceLabel = label.trim();
      }
      renderScopePill();
    },
    getCurrentDir: () => currentDir,
    destroy: () => {
      dialog.removeEventListener("click", onDialogClick);
      dialog.removeEventListener("cancel", onDialogCancel);
      dialog.removeEventListener("close", onDialogClose);
      closeBtn.removeEventListener("click", onCloseBtnClick);
      cancelBtn.removeEventListener("click", onCancelBtnClick);
      confirmBtn.removeEventListener("click", onConfirmBtnClick);
      upBtn.removeEventListener("click", onUpBtnClick);
      fileNameInput.removeEventListener("input", onFileNameInput);
      fileNameInput.removeEventListener("keydown", onFileNameKeyDown);
      detachFallback();
      detachThemeSync();
      close();
      dialog.remove?.();
      host.remove?.();
    },
  };
}
