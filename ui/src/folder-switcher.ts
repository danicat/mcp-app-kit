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

import { KIT_DISMISS_TOOLTIPS_EVENT } from "./feedback.js";

const SVG_NS = "http://www.w3.org/2000/svg";

export const DEFAULT_RECENT_FOLDERS_STORAGE_KEY = "mcp-app-kit:recent-folders";
export const DEFAULT_MAX_RECENT_FOLDERS = 8;

export interface FolderWorktreeMeta {
  kind?: "none" | "primary" | "linked" | string;
  repoName?: string;
  branch?: string;
  isDetached?: boolean;
}

export interface FolderState {
  /** Active folder path (confined under `$HOME` via `pathguard.ResolveHomeDir`). */
  path: string;
  /** Optional user home directory used to shorten display paths (e.g. `~/projects/app`). */
  homeDir?: string;
  /** Optional display label overriding the basename or repository name. */
  label?: string;
  /** Optional Git worktree metadata for the active folder. */
  worktree?: FolderWorktreeMeta | null;
}

export interface RecentFoldersStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

export interface FolderSwitcherOptions {
  /** Initial active folder state. */
  initialFolder?: FolderState | null;
  /** Optional user home directory used for `~` path shortening. */
  homeDir?: string;
  /** Trigger label shown when no folder is selected. Defaults to `"Select folder"`. */
  placeholder?: string;
  /** Accessible label for the switcher trigger button. Defaults to `"Switch folder"`. */
  ariaLabel?: string;
  /** Label for the Browse action inside the popover. Defaults to `"Browse..."`. */
  browseLabel?: string;
  /** Placeholder for the direct path input. Defaults to `"~/projects/my-app"`. */
  pathPlaceholder?: string;
  /** Storage key for Recent folders. Defaults to `DEFAULT_RECENT_FOLDERS_STORAGE_KEY`. */
  storageKey?: string;
  /** Maximum number of Recent folders to keep. Defaults to `DEFAULT_MAX_RECENT_FOLDERS`. */
  maxRecentFolders?: number;
  /** Optional storage override (defaults to `globalThis.localStorage` when available). */
  storage?: RecentFoldersStorageLike | null;
  /** Optional initial recent folders list merged with stored entries. */
  initialRecentFolders?: readonly string[];
  /**
   * Fired when the user selects a folder from Recent folders or direct path entry.
   * Return a `FolderState` to update the active folder metadata, or throw an Error
   * to display a plain-English inline error inside the popover.
   */
  onSelectFolder: (
    folderPath: string,
  ) => Promise<FolderState | void> | FolderState | void;
  /**
   * Optional callback fired when the user clicks `"Browse..."`.
   * Return a `FolderState` or folder path string to switch to it, or `null`/`undefined` if cancelled.
   * When omitted, the `"Browse..."` button is not rendered.
   */
  onBrowse?: () =>
    | Promise<FolderState | string | null | undefined | void>
    | FolderState
    | string
    | null
    | undefined
    | void;
  /** Optional document override for unit tests. */
  document?: Document;
}

export interface FolderSwitcherHandle {
  /** Outer Zone 1 control element (`<div class="kit-folder-switcher">`). */
  readonly element: HTMLElement;
  /** Trigger pill button (`<button class="kit-folder-pill">`). */
  readonly triggerButton: HTMLButtonElement;
  /** Popover menu panel (`<div class="kit-folder-menu">`). */
  readonly menuElement: HTMLElement;
  /** Returns the current active folder state, or `null` when none is set. */
  getFolder: () => FolderState | null;
  /** Updates the active folder state (and records it in Recent folders by default). */
  setFolder: (
    folder: FolderState | null,
    opts?: { recordRecent?: boolean },
  ) => void;
  /** Returns the current list of recent folder paths (most recent first). */
  getRecentFolders: () => string[];
  /** Replaces the recent folders list and persists it to storage. */
  setRecentFolders: (paths: readonly string[]) => void;
  /** Opens the folder switcher popover. */
  open: () => void;
  /** Closes the folder switcher popover. */
  close: () => void;
  /** Returns true while the popover is open. */
  isOpen: () => boolean;
  /** Shows an inline error message inside the popover, or clears it when null/empty. */
  setError: (message: string | null) => void;
  /** Sets the busy state while a folder switch is in progress. */
  setBusy: (busy: boolean) => void;
  /** Detaches listeners and removes the control from the DOM. */
  destroy: () => void;
}

function getDefaultStorage(): RecentFoldersStorageLike | null {
  try {
    if (
      typeof globalThis !== "undefined" &&
      "localStorage" in globalThis &&
      globalThis.localStorage
    ) {
      return globalThis.localStorage;
    }
  } catch {
    // Sandboxed webviews may deny localStorage access.
  }
  return null;
}

/**
 * Normalizes a folder path by trimming whitespace and stripping redundant
 * trailing slashes while preserving root paths (`/`, `~`, `C:/`, `C:\`).
 */
export function normalizeFolderPath(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) {
    return "";
  }
  if (trimmed === "~" || trimmed === "~/" || trimmed === "~\\") {
    return "~";
  }
  if (trimmed === "/" || trimmed === "\\") {
    return trimmed;
  }
  if (/^[A-Za-z]:[/\\]+$/.test(trimmed)) {
    return `${trimmed.slice(0, 2)}${trimmed[2]}`;
  }
  return trimmed.replace(/[/\\]+$/, "");
}

/**
 * Replaces a matching leading `homeDir` prefix with `~` for compact display.
 */
export function shortenHomePath(folderPath: string, homeDir?: string): string {
  const normPath = normalizeFolderPath(folderPath);
  if (!normPath) {
    return "";
  }
  const normHome = homeDir ? normalizeFolderPath(homeDir) : "";
  if (!normHome) {
    return normPath;
  }
  const slashPath = normPath.replace(/\\/g, "/");
  const slashHome = normHome.replace(/\\/g, "/");
  if (slashPath === slashHome) {
    return "~";
  }
  if (slashPath.startsWith(`${slashHome}/`)) {
    return `~/${slashPath.slice(slashHome.length + 1)}`;
  }
  return normPath;
}

/**
 * Formats a compact, plain-English display label for the active folder:
 * - explicit `label` when provided,
 * - `repoName · branch` for linked Git worktrees (or `repoName` for primary repos),
 * - `~` when the folder is the user's home directory,
 * - otherwise the folder's final path segment.
 */
export function formatFolderDisplayName(
  folder: FolderState | string | null | undefined,
  homeDir?: string,
): string {
  if (!folder) {
    return "";
  }
  if (typeof folder === "string") {
    const short = shortenHomePath(folder, homeDir);
    if (!short || short === "~" || short === "/") {
      return short;
    }
    const parts = short.replace(/\\/g, "/").split("/").filter(Boolean);
    return parts[parts.length - 1] ?? short;
  }

  const explicit = folder.label?.trim();
  if (explicit) {
    return explicit;
  }

  const wt = folder.worktree;
  const repoName = wt?.repoName?.trim();
  if (repoName) {
    const branch = wt?.branch?.trim();
    if (wt?.kind === "linked" && branch) {
      return `${repoName} · ${branch}`;
    }
    return repoName;
  }

  const effectiveHome = folder.homeDir ?? homeDir;
  const short = shortenHomePath(folder.path, effectiveHome);
  if (!short || short === "~" || short === "/") {
    return short;
  }
  const parts = short.replace(/\\/g, "/").split("/").filter(Boolean);
  return parts[parts.length - 1] ?? short;
}

function dedupeFolderPaths(
  paths: readonly string[],
  maxItems: number,
): string[] {
  const limit = Math.max(1, maxItems);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of paths) {
    if (typeof raw !== "string") {
      continue;
    }
    const norm = normalizeFolderPath(raw);
    if (!norm || seen.has(norm)) {
      continue;
    }
    seen.add(norm);
    out.push(norm);
    if (out.length >= limit) {
      break;
    }
  }
  return out;
}

/**
 * Reads the persisted recent folders list from storage (most recent first).
 */
export function loadRecentFolders(
  storageKey = DEFAULT_RECENT_FOLDERS_STORAGE_KEY,
  storage: RecentFoldersStorageLike | null = getDefaultStorage(),
  maxItems = DEFAULT_MAX_RECENT_FOLDERS,
): string[] {
  if (!storage) {
    return [];
  }
  try {
    const raw = storage.getItem(storageKey);
    if (!raw) {
      return [];
    }
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return [];
    }
    return dedupeFolderPaths(
      parsed.filter((item): item is string => typeof item === "string"),
      maxItems,
    );
  } catch {
    return [];
  }
}

/**
 * Deduplicates and persists a list of recent folder paths to storage.
 */
export function saveRecentFolders(
  paths: readonly string[],
  storageKey = DEFAULT_RECENT_FOLDERS_STORAGE_KEY,
  storage: RecentFoldersStorageLike | null = getDefaultStorage(),
  maxItems = DEFAULT_MAX_RECENT_FOLDERS,
): string[] {
  const clean = dedupeFolderPaths(paths, maxItems);
  if (storage) {
    try {
      storage.setItem(storageKey, JSON.stringify(clean));
    } catch {
      // Ignore storage quota or sandbox restrictions.
    }
  }
  return clean;
}

/**
 * Prepends `folderPath` to the persisted recent folders list, deduplicating
 * and capping at `maxItems`.
 */
export function addRecentFolder(
  folderPath: string,
  storageKey = DEFAULT_RECENT_FOLDERS_STORAGE_KEY,
  storage: RecentFoldersStorageLike | null = getDefaultStorage(),
  maxItems = DEFAULT_MAX_RECENT_FOLDERS,
): string[] {
  const norm = normalizeFolderPath(folderPath);
  const existing = loadRecentFolders(storageKey, storage, maxItems);
  if (!norm) {
    return existing;
  }
  return saveRecentFolders([norm, ...existing], storageKey, storage, maxItems);
}

/**
 * Removes `folderPath` from the persisted recent folders list.
 */
export function removeRecentFolder(
  folderPath: string,
  storageKey = DEFAULT_RECENT_FOLDERS_STORAGE_KEY,
  storage: RecentFoldersStorageLike | null = getDefaultStorage(),
): string[] {
  const norm = normalizeFolderPath(folderPath);
  const existing = loadRecentFolders(storageKey, storage, Number.MAX_SAFE_INTEGER);
  if (!norm) {
    return existing;
  }
  const next = existing.filter((p) => p !== norm);
  return saveRecentFolders(next, storageKey, storage, Math.max(next.length, 1));
}

function createFolderIcon(doc: Document): SVGElement {
  const svg = doc.createElementNS(SVG_NS, "svg");
  svg.setAttribute("class", "kit-folder-icon");
  svg.setAttribute("width", "14");
  svg.setAttribute("height", "14");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("fill", "none");
  svg.setAttribute("aria-hidden", "true");

  const path = doc.createElementNS(SVG_NS, "path");
  path.setAttribute(
    "d",
    "M2 4.25A1.25 1.25 0 0 1 3.25 3h3.1c.35 0 .68.15.91.41l.83.93c.23.26.56.41.91.41h3.75A1.25 1.25 0 0 1 14 6v5.75A1.25 1.25 0 0 1 12.75 13h-9.5A1.25 1.25 0 0 1 2 11.75V4.25Z",
  );
  path.setAttribute("stroke", "currentColor");
  path.setAttribute("stroke-width", "1.35");
  path.setAttribute("stroke-linejoin", "round");
  svg.appendChild(path);
  return svg;
}

function createChevronIcon(doc: Document): SVGElement {
  const svg = doc.createElementNS(SVG_NS, "svg");
  svg.setAttribute("class", "kit-folder-chevron");
  svg.setAttribute("width", "12");
  svg.setAttribute("height", "12");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("fill", "none");
  svg.setAttribute("aria-hidden", "true");

  const path = doc.createElementNS(SVG_NS, "path");
  path.setAttribute("d", "M4 6.25 8 10.25 12 6.25");
  path.setAttribute("stroke", "currentColor");
  path.setAttribute("stroke-width", "1.5");
  path.setAttribute("stroke-linecap", "round");
  path.setAttribute("stroke-linejoin", "round");
  svg.appendChild(path);
  return svg;
}

function clearChildren(el: HTMLElement): void {
  while (el.firstChild) {
    el.removeChild(el.firstChild);
  }
}

/**
 * Creates a shared Zone 1 top-bar Folder Switcher control supporting:
 * - active folder display pill (shortened `$HOME` / repository / linked worktree label),
 * - direct path entry (confined under `$HOME` by the server's `pathguard.ResolveHomeDir`),
 * - `"Browse..."` button wired to a server-backed folder picker, and
 * - a persisted local Recent folders list with quick switching and item removal.
 */
export function createFolderSwitcher(
  opts: FolderSwitcherOptions,
): FolderSwitcherHandle {
  const doc = opts.document ?? document;
  const storageKey = opts.storageKey?.trim() || DEFAULT_RECENT_FOLDERS_STORAGE_KEY;
  const maxRecent = opts.maxRecentFolders ?? DEFAULT_MAX_RECENT_FOLDERS;
  const storage =
    opts.storage !== undefined ? opts.storage : getDefaultStorage();
  const placeholder = opts.placeholder?.trim() || "Select folder";
  const ariaLabel = opts.ariaLabel?.trim() || "Switch folder";
  const browseLabel = opts.browseLabel?.trim() || "Browse...";
  const pathPlaceholder = opts.pathPlaceholder?.trim() || "~/projects/my-app";

  let homeDir = opts.homeDir ? normalizeFolderPath(opts.homeDir) : "";
  let currentFolder: FolderState | null = opts.initialFolder
    ? {
        ...opts.initialFolder,
        path: normalizeFolderPath(opts.initialFolder.path),
      }
    : null;
  if (currentFolder?.homeDir && !homeDir) {
    homeDir = normalizeFolderPath(currentFolder.homeDir);
  }

  let recentFolders: string[] = dedupeFolderPaths(
    [
      ...(currentFolder?.path ? [currentFolder.path] : []),
      ...(opts.initialRecentFolders ?? []),
      ...loadRecentFolders(storageKey, storage, maxRecent),
    ],
    maxRecent,
  );
  if (recentFolders.length > 0) {
    recentFolders = saveRecentFolders(recentFolders, storageKey, storage, maxRecent);
  }

  let openState = false;
  let busyState = false;

  const root = doc.createElement("div");
  root.className = "kit-folder-switcher";
  root.setAttribute("data-kit-folder-switcher", "true");

  // Trigger pill button
  const triggerBtn = doc.createElement("button");
  triggerBtn.type = "button";
  triggerBtn.className = "kit-folder-pill";
  triggerBtn.setAttribute("aria-haspopup", "dialog");
  triggerBtn.setAttribute("aria-expanded", "false");
  triggerBtn.setAttribute("aria-label", ariaLabel);

  const pillLabel = doc.createElement("span");
  pillLabel.className = "kit-folder-pill-label";

  triggerBtn.appendChild(createFolderIcon(doc));
  triggerBtn.appendChild(pillLabel);
  triggerBtn.appendChild(createChevronIcon(doc));
  root.appendChild(triggerBtn);

  // Popover menu
  const menu = doc.createElement("div");
  menu.className = "kit-folder-menu";
  menu.setAttribute("role", "dialog");
  menu.setAttribute("aria-label", ariaLabel);
  menu.hidden = true;

  // Direct path entry form
  const pathForm = doc.createElement("form");
  pathForm.className = "kit-folder-path-form";

  const pathInput = doc.createElement("input");
  pathInput.type = "text";
  pathInput.className = "kit-input kit-folder-path-input";
  pathInput.placeholder = pathPlaceholder;
  pathInput.setAttribute("aria-label", "Folder path");
  pathInput.autocomplete = "off";
  pathInput.spellcheck = false;

  const openPathBtn = doc.createElement("button");
  openPathBtn.type = "submit";
  openPathBtn.className = "kit-btn kit-btn-primary kit-folder-go-btn";
  openPathBtn.textContent = "Open";

  pathForm.appendChild(pathInput);
  pathForm.appendChild(openPathBtn);
  menu.appendChild(pathForm);

  // Optional Browse... action
  let browseBtn: HTMLButtonElement | null = null;
  if (opts.onBrowse) {
    browseBtn = doc.createElement("button");
    browseBtn.type = "button";
    browseBtn.className = "kit-btn kit-btn-secondary kit-folder-browse-btn";
    browseBtn.appendChild(createFolderIcon(doc));
    const browseText = doc.createElement("span");
    browseText.textContent = browseLabel;
    browseBtn.appendChild(browseText);
    menu.appendChild(browseBtn);
  }

  // Inline error alert
  const errorEl = doc.createElement("div");
  errorEl.className = "kit-folder-error";
  errorEl.setAttribute("role", "alert");
  errorEl.hidden = true;
  menu.appendChild(errorEl);

  // Recent folders list
  const recentSection = doc.createElement("div");
  recentSection.className = "kit-folder-recent-section";

  const recentHeading = doc.createElement("div");
  recentHeading.className = "kit-folder-section-label";
  recentHeading.textContent = "Recent";
  recentSection.appendChild(recentHeading);

  const recentList = doc.createElement("div");
  recentList.className = "kit-folder-recent-list";
  recentList.setAttribute("role", "list");
  recentSection.appendChild(recentList);

  menu.appendChild(recentSection);
  root.appendChild(menu);

  const setError = (message: string | null): void => {
    const clean = message?.trim() ?? "";
    errorEl.textContent = clean;
    errorEl.hidden = clean.length === 0;
  };

  const setBusy = (busy: boolean): void => {
    busyState = busy;
    triggerBtn.disabled = busy;
    pathInput.disabled = busy;
    openPathBtn.disabled = busy;
    if (browseBtn) {
      browseBtn.disabled = busy;
    }
    root.setAttribute("aria-busy", String(busy));
  };

  const syncTrigger = (): void => {
    const effectiveHome = currentFolder?.homeDir ?? homeDir;
    const label =
      (currentFolder?.path
        ? formatFolderDisplayName(currentFolder, effectiveHome)
        : "") || placeholder;
    pillLabel.textContent = label;
    const fullPath = currentFolder?.path
      ? shortenHomePath(currentFolder.path, effectiveHome)
      : "";
    triggerBtn.setAttribute(
      "data-folder-path",
      currentFolder?.path ?? "",
    );
    triggerBtn.setAttribute(
      "aria-label",
      fullPath ? `${ariaLabel}: ${fullPath}` : ariaLabel,
    );
  };

  const renderRecentList = (): void => {
    clearChildren(recentList);
    if (recentFolders.length === 0) {
      const emptyEl = doc.createElement("p");
      emptyEl.className = "kit-folder-recent-empty";
      emptyEl.textContent = "No recent folders yet.";
      recentList.appendChild(emptyEl);
      return;
    }

    const activePath = currentFolder?.path
      ? normalizeFolderPath(currentFolder.path)
      : "";
    const effectiveHome = currentFolder?.homeDir ?? homeDir;

    for (const folderPath of recentFolders) {
      const row = doc.createElement("div");
      row.className = "kit-folder-recent-row";
      row.setAttribute("role", "listitem");

      const itemBtn = doc.createElement("button");
      itemBtn.type = "button";
      itemBtn.className = "kit-folder-recent-item";
      const isActive = Boolean(activePath) && folderPath === activePath;
      if (isActive) {
        itemBtn.setAttribute("aria-current", "true");
        itemBtn.className = "kit-folder-recent-item kit-folder-recent-item-active";
      }

      const nameEl = doc.createElement("span");
      nameEl.className = "kit-folder-recent-name";
      nameEl.textContent = formatFolderDisplayName(folderPath, effectiveHome);

      const pathEl = doc.createElement("span");
      pathEl.className = "kit-folder-recent-path";
      pathEl.textContent = shortenHomePath(folderPath, effectiveHome);

      itemBtn.appendChild(nameEl);
      itemBtn.appendChild(pathEl);
      itemBtn.addEventListener("click", () => {
        void handleSelectPath(folderPath);
      });

      const removeBtn = doc.createElement("button");
      removeBtn.type = "button";
      removeBtn.className = "kit-folder-recent-remove";
      removeBtn.setAttribute(
        "aria-label",
        `Remove ${shortenHomePath(folderPath, effectiveHome)} from recent folders`,
      );
      removeBtn.textContent = "×";
      removeBtn.addEventListener("click", (ev) => {
        ev.stopPropagation?.();
        const normTarget = normalizeFolderPath(folderPath);
        recentFolders = saveRecentFolders(
          recentFolders.filter((p) => p !== normTarget),
          storageKey,
          storage,
          maxRecent,
        );
        renderRecentList();
      });

      row.appendChild(itemBtn);
      row.appendChild(removeBtn);
      recentList.appendChild(row);
    }
  };

  const applyFolderState = (
    next: FolderState | null,
    recordRecent = true,
  ): void => {
    if (next && normalizeFolderPath(next.path)) {
      const norm = normalizeFolderPath(next.path);
      if (next.homeDir) {
        homeDir = normalizeFolderPath(next.homeDir);
      }
      currentFolder = {
        ...next,
        path: norm,
        homeDir: next.homeDir ?? (homeDir || undefined),
      };
      if (recordRecent) {
        recentFolders = saveRecentFolders(
          [norm, ...recentFolders],
          storageKey,
          storage,
          maxRecent,
        );
      }
    } else {
      currentFolder = null;
    }
    syncTrigger();
    renderRecentList();
  };

  const clampMenuToViewport = (): void => {
    if (!menu.style || typeof menu.getBoundingClientRect !== "function") {
      return;
    }
    menu.style.transform = "";
    const viewportWidth =
      doc.defaultView?.innerWidth || doc.documentElement?.clientWidth || 0;
    if (!viewportWidth) {
      return;
    }
    const margin = 12;
    const rect = menu.getBoundingClientRect();
    let dx = 0;
    if (rect.right > viewportWidth - margin) {
      dx = viewportWidth - margin - rect.right;
    } else if (rect.left < margin) {
      dx = margin - rect.left;
    }
    if (dx !== 0) {
      menu.style.transform = `translateX(${Math.round(dx)}px)`;
    }
  };

  const close = (): void => {
    if (!openState) {
      return;
    }
    openState = false;
    menu.hidden = true;
    if (menu.style) {
      menu.style.transform = "";
    }
    triggerBtn.setAttribute("aria-expanded", "false");
    setError(null);
  };

  const open = (): void => {
    if (openState || busyState) {
      return;
    }
    try {
      doc.dispatchEvent?.(new Event(KIT_DISMISS_TOOLTIPS_EVENT));
    } catch {
      // Ignore in minimal mock documents.
    }
    openState = true;
    menu.hidden = false;
    triggerBtn.setAttribute("aria-expanded", "true");
    setError(null);
    const effectiveHome = currentFolder?.homeDir ?? homeDir;
    pathInput.value = currentFolder?.path
      ? shortenHomePath(currentFolder.path, effectiveHome)
      : "";
    renderRecentList();
    clampMenuToViewport();
    pathInput.focus?.();
  };

  const handleSelectPath = async (rawPath: string): Promise<void> => {
    if (busyState) {
      return;
    }
    const candidate = normalizeFolderPath(rawPath);
    if (!candidate) {
      setError("Enter a folder path under your home directory.");
      return;
    }
    setError(null);
    setBusy(true);
    try {
      const resolved = await opts.onSelectFolder(candidate);
      if (resolved && resolved.path) {
        applyFolderState(resolved, true);
      } else {
        applyFolderState(
          {
            path: candidate,
            homeDir: homeDir || undefined,
          },
          true,
        );
      }
      close();
    } catch (err) {
      const msg =
        err instanceof Error && err.message.trim()
          ? err.message.trim()
          : "Could not open that folder. Check the path and try again.";
      setError(msg);
    } finally {
      setBusy(false);
    }
  };

  const handleBrowse = async (): Promise<void> => {
    if (!opts.onBrowse || busyState) {
      return;
    }
    setError(null);
    setBusy(true);
    try {
      const picked = await opts.onBrowse();
      if (!picked) {
        return;
      }
      if (typeof picked === "string") {
        const norm = normalizeFolderPath(picked);
        if (norm) {
          applyFolderState(
            {
              path: norm,
              homeDir: homeDir || undefined,
            },
            true,
          );
          close();
        }
        return;
      }
      if (picked.path) {
        applyFolderState(picked, true);
        close();
      }
    } catch (err) {
      const msg =
        err instanceof Error && err.message.trim()
          ? err.message.trim()
          : "Could not browse folders. Try entering a path directly.";
      setError(msg);
    } finally {
      setBusy(false);
    }
  };

  const onTriggerClick = (): void => {
    if (openState) {
      close();
    } else {
      open();
    }
  };

  const onFormSubmit = (ev: Event): void => {
    ev.preventDefault?.();
    void handleSelectPath(pathInput.value);
  };

  const onBrowseClick = (): void => {
    void handleBrowse();
  };

  const onDocumentPointerDown = (ev: Event): void => {
    if (!openState) {
      return;
    }
    const target = ev.target as Node | null;
    if (target && root.contains?.(target)) {
      return;
    }
    close();
  };

  const onDocumentKeyDown = (ev: KeyboardEvent): void => {
    if (!openState) {
      return;
    }
    if (ev.key === "Escape") {
      ev.preventDefault?.();
      close();
      triggerBtn.focus?.();
    }
  };

  triggerBtn.addEventListener("click", onTriggerClick);
  pathForm.addEventListener("submit", onFormSubmit);
  browseBtn?.addEventListener("click", onBrowseClick);
  doc.addEventListener?.("pointerdown", onDocumentPointerDown);
  doc.addEventListener?.("keydown", onDocumentKeyDown);

  syncTrigger();
  renderRecentList();

  return {
    element: root,
    triggerButton: triggerBtn,
    menuElement: menu,
    getFolder: () => (currentFolder ? { ...currentFolder } : null),
    setFolder: (folder, setOpts) => {
      applyFolderState(folder, setOpts?.recordRecent ?? true);
    },
    getRecentFolders: () => [...recentFolders],
    setRecentFolders: (paths) => {
      recentFolders = saveRecentFolders(paths, storageKey, storage, maxRecent);
      renderRecentList();
    },
    open,
    close,
    isOpen: () => openState,
    setError,
    setBusy,
    destroy: () => {
      triggerBtn.removeEventListener("click", onTriggerClick);
      pathForm.removeEventListener("submit", onFormSubmit);
      browseBtn?.removeEventListener("click", onBrowseClick);
      doc.removeEventListener?.("pointerdown", onDocumentPointerDown);
      doc.removeEventListener?.("keydown", onDocumentKeyDown);
      root.remove?.();
    },
  };
}
