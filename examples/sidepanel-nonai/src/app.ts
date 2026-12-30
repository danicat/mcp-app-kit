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

import { App } from "@modelcontextprotocol/ext-apps";
import {
  applySettingsPatch,
  applyThemePreference,
  connectAndBindTheme,
  createFilePickerDialog,
  createFolderSwitcher,
  createInlineNoticeBanner,
  createResponsiveToolbar,
  createSettingsDialog,
  createToolbarLayoutSetting,
  createZone1FileActions,
  getScopedSettingValue,
  initKitTooltips,
  isToolbarLayout,
  isWorkspaceOverridden,
  renderWorkspaceOverrideIndicator,
  resetWorkspaceOverrideKey,
  resolveEffectiveSettings,
  showDraftRecoveryBanner,
  showToast,
  type FilePickerDirectoryListing,
  type FilePickerEntry,
  type FolderState,
  type FolderSwitcherHandle,
  type SettingsScope,
  type ThemeBindingHandle,
  type ThemePreference,
  type ToolbarLayout,
  type ToolbarLayoutSnapshot,
  type TwoTierSettingsSnapshot,
} from "@danicat/mcp-app-kit-ui";

const APP_NAME = "Sidepanel Example";
const APP_VERSION = "0.1.0";
const RESOURCE_URI = "ui://sidepanel-nonai-example/app.html";
const DEFAULT_SCRATCH_FILE = "notes.md";
const DEFAULT_SCRATCH_URI = "sidepanel://scratch/local/notes.md";
const DEFAULT_SCRATCH_CONTENT =
  "# Scratchpad\n\nStart drafting notes here right away.\n\nUse the **Folder Switcher** in the header whenever you want to browse files in any folder under your home directory.\n";

interface FileEntry {
  name: string;
  rel_path: string;
  is_dir: boolean;
  size: number;
}

interface WorktreeInfo {
  kind: "none" | "primary" | "linked";
  root?: string;
  common_dir?: string;
  repo_name?: string;
  branch?: string;
}

interface WorkspacePayload {
  workspace: string;
  home_dir?: string;
  target?: string;
  worktree?: WorktreeInfo;
  files?: FileEntry[];
  scratch_session_id?: string;
  scratch_file?: string;
  scratch_uri?: string;
  scratch_content?: string;
}

interface SidepanelPrefs extends Record<string, unknown> {
  show_hidden: boolean;
  theme: ThemePreference;
  toolbar_layout: ToolbarLayout;
}

const DEFAULT_PREFS: SidepanelPrefs = {
  show_hidden: false,
  theme: "system",
  toolbar_layout: "wrap",
};

interface SaveScratchPayload {
  uri?: string;
  file?: {
    session_id?: string;
    name?: string;
    uri?: string;
    mime_type?: string;
    size?: number;
  };
}

interface ListFilesPayload {
  workspace?: string;
  path?: string;
  worktree?: WorktreeInfo;
  entries?: FileEntry[];
}

interface PickerEntryPayload {
  name: string;
  path: string;
  kind: "directory" | "file";
  size?: number;
  modified_at?: string;
}

interface ListPickerDirPayload {
  current_dir?: string;
  parent_dir?: string;
  root_label?: string;
  entries?: PickerEntryPayload[];
}

interface OpenPickerFilePayload {
  path?: string;
  name?: string;
  content?: string;
  size?: number;
}

interface SavePickerFilePayload {
  saved_path?: string;
  name?: string;
  size?: number;
}

interface AppState {
  workspace: string;
  homeDir: string;
  relPath: string;
  worktree: WorktreeInfo;
  entries: FileEntry[];
  selectedPath: string;
  filterQuery: string;
  includeHidden: boolean;
  boundViewMode: "files" | "editor";
  activeDiskPath: string;
  scratchSessionId: string;
  scratchFile: string;
  scratchUri: string;
  scratchDirty: boolean;
  scratchSaving: boolean;
  themeOverride: ThemePreference;
  prefs: TwoTierSettingsSnapshot<SidepanelPrefs>;
  canSendMessage: boolean;
  canUpdateContext: boolean;
}

const state: AppState = {
  workspace: "",
  homeDir: "",
  relPath: ".",
  worktree: { kind: "none" },
  entries: [],
  selectedPath: "",
  filterQuery: "",
  includeHidden: false,
  boundViewMode: "files",
  activeDiskPath: "",
  scratchSessionId: "",
  scratchFile: DEFAULT_SCRATCH_FILE,
  scratchUri: DEFAULT_SCRATCH_URI,
  scratchDirty: false,
  scratchSaving: false,
  themeOverride: "system",
  prefs: resolveEffectiveSettings(DEFAULT_PREFS, {}, {}, { workspaceBound: false }),
  canSendMessage: false,
  canUpdateContext: false,
};

function requireEl<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) {
    throw new Error(`Missing required DOM element #${id}`);
  }
  return el as T;
}

// Shell & Zone 1, 2, 3, 4 DOM refs
const workspaceTitleEl = requireEl<HTMLSpanElement>("workspace-title");
const fileActionsMountEl = requireEl<HTMLDivElement>("file-actions-mount");
const folderSwitcherMountEl = requireEl<HTMLDivElement>("folder-switcher-mount");
const refreshBtnEl = requireEl<HTMLButtonElement>("refresh-btn");
const settingsBtnEl = requireEl<HTMLButtonElement>("settings-btn");
const zoneStripEl = requireEl<HTMLDivElement>("zone-strip");

const scratchViewEl = requireEl<HTMLElement>("scratch-view");
const scratchFileTitleEl = requireEl<HTMLHeadingElement>("scratch-file-title");
const scratchSaveBtnEl = requireEl<HTMLButtonElement>("scratch-save-btn");
const scratchStatusEl = requireEl<HTMLDivElement>("scratch-status");
const scratchEditorEl = requireEl<HTMLTextAreaElement>("scratch-editor");
const scratchStatsEl = requireEl<HTMLSpanElement>("scratch-stats");
const scratchScopeLabelEl = requireEl<HTMLSpanElement>("scratch-scope-label");

const boundViewEl = requireEl<HTMLElement>("bound-view");
const currentPathEl = requireEl<HTMLSpanElement>("current-path");
const upBtnEl = requireEl<HTMLButtonElement>("up-btn");
const stageStatusEl = requireEl<HTMLDivElement>("stage-status");
const fileListEl = requireEl<HTMLUListElement>("file-list");
const emptyStateEl = requireEl<HTMLParagraphElement>("empty-state");

const dockTargetEl = requireEl<HTMLSpanElement>("dock-target");
const dockAttachBtnEl = requireEl<HTMLButtonElement>("dock-attach-btn");
const dockSendBtnEl = requireEl<HTMLButtonElement>("dock-send-btn");
const dockNoteEl = requireEl<HTMLInputElement>("dock-note");
const dockFeedbackEl = requireEl<HTMLDivElement>("dock-feedback");

// Pre-populate scratchpad immediately so {} and standalone renders are usable on frame 1
scratchEditorEl.value = DEFAULT_SCRATCH_CONTENT;

// MCP Apps SDK client
const app = new App({ name: APP_NAME, version: APP_VERSION }, {});
const inHostIframe =
  typeof window !== "undefined" &&
  window.parent !== undefined &&
  window.parent !== window;

// Helpers
function extractToolText(content: unknown): string {
  if (!Array.isArray(content)) {
    return "";
  }
  for (const item of content) {
    if (
      item &&
      typeof item === "object" &&
      "type" in item &&
      item.type === "text" &&
      "text" in item &&
      typeof item.text === "string"
    ) {
      return item.text;
    }
  }
  return "";
}

function basenameOfPath(workspacePath: string): string {
  const trimmed = workspacePath.replace(/[\\/]+$/, "");
  if (!trimmed) return APP_NAME;
  const parts = trimmed.split(/[\\/]/);
  return parts[parts.length - 1] || trimmed;
}

function formatBytes(bytes: number): string {
  if (typeof bytes !== "number" || bytes < 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function updateScratchStats(): void {
  const text = scratchEditorEl.value;
  const words = text.trim() ? text.trim().split(/\s+/).length : 0;
  const chars = text.length;
  scratchStatsEl.textContent = `${words} word${words === 1 ? "" : "s"} · ${chars} char${chars === 1 ? "" : "s"}`;
}

function formatDockEnvelope(contextType: string): string {
  const note = dockNoteEl.value.trim();
  if (!state.workspace) {
    const lines: string[] = [
      `[${APP_NAME} · ${contextType}]`,
      note || `Review scratchpad notes (${state.scratchFile}).`,
      `Resource: ${state.scratchUri}`,
    ];
    if (state.scratchSessionId) {
      lines.push(`Context: scratch_session=${state.scratchSessionId}`);
    }
    return lines.join("\n");
  }

  const lines: string[] = [`[${APP_NAME} · ${contextType}]`];
  if (note) {
    lines.push(note);
  }
  if (state.activeDiskPath && state.boundViewMode === "editor") {
    lines.push(`File: ${state.activeDiskPath}`);
  } else if (state.selectedPath) {
    lines.push(`File: ${state.selectedPath}`);
  } else if (state.relPath && state.relPath !== ".") {
    lines.push(`File: ${state.relPath}`);
  }
  if (state.worktree.kind === "linked" && state.worktree.branch) {
    lines.push(`Worktree: ${state.worktree.branch} (linked)`);
  }
  lines.push(`Resource: ${RESOURCE_URI}`);
  lines.push(`Context: workspace=${state.workspace}`);
  return lines.join("\n");
}

function setScratchStatus(tone: "info" | "success" | "error" | "", text: string): void {
  if (!text) {
    scratchStatusEl.hidden = true;
    scratchStatusEl.textContent = "";
    return;
  }
  scratchStatusEl.className = `kit-status kit-status-${tone || "info"}`;
  scratchStatusEl.textContent = text;
  scratchStatusEl.hidden = false;
}

function setDockFeedback(tone: "info" | "success" | "error" | "", text: string): void {
  if (!text) {
    dockFeedbackEl.hidden = true;
    dockFeedbackEl.textContent = "";
    return;
  }
  dockFeedbackEl.className = `kit-status kit-status-${tone || "info"}`;
  dockFeedbackEl.textContent = text;
  dockFeedbackEl.hidden = false;
}

function setStageError(text: string): void {
  if (!text) {
    stageStatusEl.hidden = true;
    stageStatusEl.textContent = "";
    return;
  }
  stageStatusEl.textContent = text;
  stageStatusEl.hidden = false;
}

function createEntryIcon(isDir: boolean): SVGSVGElement {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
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

  if (isDir) {
    const p = document.createElementNS(ns, "path");
    p.setAttribute(
      "d",
      "M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z",
    );
    svg.appendChild(p);
  } else {
    const p = document.createElementNS(ns, "path");
    p.setAttribute("d", "M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z");
    const poly = document.createElementNS(ns, "polyline");
    poly.setAttribute("points", "14 2 14 8 20 8");
    svg.appendChild(p);
    svg.appendChild(poly);
  }
  return svg;
}

// Zone 2: Responsive Toolbar (Wrap | Scroll)
const scratchUriPillEl = document.createElement("span");
scratchUriPillEl.id = "scratch-uri-pill";
scratchUriPillEl.className = "kit-pill kit-pill-neutral sp-uri-pill";
scratchUriPillEl.setAttribute("data-kit-tooltip", "Active note location");
const scratchUriTextEl = document.createElement("span");
scratchUriTextEl.id = "scratch-uri-text";
scratchUriTextEl.className = "sp-uri-text";
scratchUriTextEl.textContent = DEFAULT_SCRATCH_URI;
scratchUriPillEl.appendChild(scratchUriTextEl);

const scratchStatePillEl = document.createElement("span");
scratchStatePillEl.id = "scratch-state-pill";
scratchStatePillEl.className = "kit-pill kit-pill-success";
scratchStatePillEl.textContent = "Scratchpad";

const toolbarOpenBtnEl = document.createElement("button");
toolbarOpenBtnEl.id = "toolbar-open-btn";
toolbarOpenBtnEl.type = "button";
toolbarOpenBtnEl.className = "kit-btn sp-toolbar-btn";
toolbarOpenBtnEl.textContent = "Open File";

const toolbarSaveAsBtnEl = document.createElement("button");
toolbarSaveAsBtnEl.id = "toolbar-save-as-btn";
toolbarSaveAsBtnEl.type = "button";
toolbarSaveAsBtnEl.className = "kit-btn sp-toolbar-btn";
toolbarSaveAsBtnEl.textContent = "Save As";

const filterInputEl = document.createElement("input");
filterInputEl.id = "filter-input";
filterInputEl.type = "search";
filterInputEl.className = "kit-input sp-strip-input";
filterInputEl.placeholder = "Filter files...";
filterInputEl.setAttribute("aria-label", "Filter files");
filterInputEl.hidden = true;

const fileCountPillEl = document.createElement("span");
fileCountPillEl.id = "file-count-pill";
fileCountPillEl.className = "kit-pill kit-pill-success";
fileCountPillEl.textContent = "0 items";
fileCountPillEl.hidden = true;

const toolbarFilesBtnEl = document.createElement("button");
toolbarFilesBtnEl.id = "toolbar-files-btn";
toolbarFilesBtnEl.type = "button";
toolbarFilesBtnEl.className = "kit-btn sp-toolbar-btn";
toolbarFilesBtnEl.textContent = "Files";
toolbarFilesBtnEl.setAttribute("aria-pressed", "true");
toolbarFilesBtnEl.hidden = true;

const toolbarEditorBtnEl = document.createElement("button");
toolbarEditorBtnEl.id = "toolbar-editor-btn";
toolbarEditorBtnEl.type = "button";
toolbarEditorBtnEl.className = "kit-btn sp-toolbar-btn";
toolbarEditorBtnEl.textContent = "Editor";
toolbarEditorBtnEl.setAttribute("aria-pressed", "false");
toolbarEditorBtnEl.hidden = true;

const contextToolbar = createResponsiveToolbar({
  layout: "wrap",
  ariaLabel: "Context toolbar",
  children: [
    scratchUriPillEl,
    scratchStatePillEl,
    filterInputEl,
    fileCountPillEl,
    toolbarFilesBtnEl,
    toolbarEditorBtnEl,
    toolbarOpenBtnEl,
    toolbarSaveAsBtnEl,
  ],
});
zoneStripEl.appendChild(contextToolbar.element);

// Server-backed File Picker Dialog (Open & Save As, zero <a download>, zero mock listings)
async function listPickerDirectoryFromServer(
  dirPath: string | null,
): Promise<FilePickerDirectoryListing> {
  if (!inHostIframe) {
    throw new Error(
      "Connect to an MCP host to browse local files under $HOME or your active workspace.",
    );
  }
  const res = await app.callServerTool({
    name: "list_picker_dir",
    arguments: {
      workspace: state.workspace,
      dir: dirPath ?? "",
      include_hidden: state.includeHidden,
    },
  });
  if (res.isError) {
    throw new Error(extractToolText(res.content) || "Could not list directory.");
  }
  const sc = res.structuredContent as ListPickerDirPayload | undefined;
  if (!sc || typeof sc.current_dir !== "string") {
    throw new Error("Server returned an invalid directory listing.");
  }
  const entries: FilePickerEntry[] = Array.isArray(sc.entries)
    ? sc.entries.map((entry) => ({
        name: entry.name,
        path: entry.path,
        kind: entry.kind === "directory" ? "directory" : "file",
        size: entry.size,
        modifiedAt: entry.modified_at,
      }))
    : [];
  return {
    currentDir: sc.current_dir,
    parentDir: sc.parent_dir || null,
    rootLabel: sc.root_label,
    entries,
  };
}

const filePicker = createFilePickerDialog({
  workspaceBound: false,
  defaultFileName: DEFAULT_SCRATCH_FILE,
  mountParent: document.body,
  listDirectory: listPickerDirectoryFromServer,
  onConfirm: async (targetPath, meta) => {
    if (!inHostIframe) {
      throw new Error(
        "Connect to an MCP host to open or save files on disk.",
      );
    }

    if (meta.mode === "open") {
      const res = await app.callServerTool({
        name: "open_picker_file",
        arguments: {
          workspace: state.workspace,
          path: targetPath,
        },
      });
      if (res.isError) {
        const errMsg = extractToolText(res.content) || "Could not open file.";
        showToast({ tone: "danger", title: "Open failed", message: errMsg });
        throw new Error(errMsg);
      }
      const sc = res.structuredContent as OpenPickerFilePayload | undefined;
      const openedPath = sc?.path || targetPath;
      const openedName = sc?.name || basenameOfPath(openedPath);
      scratchEditorEl.value = typeof sc?.content === "string" ? sc.content : "";
      state.activeDiskPath = openedPath;
      state.scratchFile = openedName;
      state.scratchDirty = false;
      if (state.workspace) {
        state.boundViewMode = "editor";
      }
      setScratchStatus("success", `Opened ${openedPath}`);
      showToast({
        tone: "success",
        title: "File opened",
        message: openedPath,
      });
      render();
      return { message: `Opened ${openedPath}` };
    }

    const res = await app.callServerTool({
      name: "save_picker_file",
      arguments: {
        workspace: state.workspace,
        path: targetPath,
        content: scratchEditorEl.value,
      },
    });
    if (res.isError) {
      const errMsg = extractToolText(res.content) || "Could not save file.";
      showToast({ tone: "danger", title: "Save failed", message: errMsg });
      throw new Error(errMsg);
    }
    const sc = res.structuredContent as SavePickerFilePayload | undefined;
    const savedPath = sc?.saved_path || targetPath;
    const savedName = sc?.name || basenameOfPath(savedPath);
    state.activeDiskPath = savedPath;
    state.scratchFile = savedName;
    state.scratchDirty = false;
    setScratchStatus("success", `Saved ${savedPath}`);
    showToast({
      tone: "success",
      title: "File saved",
      message: savedPath,
    });
    if (state.workspace) {
      void loadDirectory(state.relPath);
    }
    render();
    return { savedPath, message: "Saved atomically to disk." };
  },
});

function handleNewDocument(): void {
  state.activeDiskPath = "";
  state.scratchFile = DEFAULT_SCRATCH_FILE;
  scratchEditorEl.value = "";
  state.scratchDirty = true;
  if (state.workspace) {
    state.boundViewMode = "editor";
  }
  setScratchStatus("info", "Started a new blank note.");
  showToast({
    tone: "info",
    title: "New note",
    message: "Started a blank note ready to edit or save.",
  });
  render();
  scratchEditorEl.focus();
}

function handleOpenPicker(): void {
  void filePicker.open({
    mode: "open",
    title: "Open File",
  });
}

function handleSaveAsPicker(): void {
  void filePicker.open({
    mode: "save",
    title: "Save As",
    defaultFileName: state.scratchFile || DEFAULT_SCRATCH_FILE,
  });
}

async function saveActiveDiskFile(): Promise<void> {
  if (!state.activeDiskPath || state.scratchSaving) return;
  if (!inHostIframe) {
    const errMsg = "Connect to an MCP host to save files to disk.";
    setScratchStatus("error", errMsg);
    showToast({ tone: "danger", title: "Save failed", message: errMsg });
    return;
  }

  state.scratchSaving = true;
  render();
  try {
    const res = await app.callServerTool({
      name: "save_picker_file",
      arguments: {
        workspace: state.workspace,
        path: state.activeDiskPath,
        content: scratchEditorEl.value,
      },
    });
    if (res.isError) {
      const errMsg = extractToolText(res.content) || "Could not save file.";
      setScratchStatus("error", errMsg);
      showToast({ tone: "danger", title: "Save failed", message: errMsg });
      return;
    }
    const sc = res.structuredContent as SavePickerFilePayload | undefined;
    const savedPath = sc?.saved_path || state.activeDiskPath;
    state.activeDiskPath = savedPath;
    state.scratchDirty = false;
    setScratchStatus("success", `Saved ${savedPath}`);
    showToast({
      tone: "success",
      title: "File saved",
      message: savedPath,
    });
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : "Could not save file.";
    setScratchStatus("error", errMsg);
    showToast({ tone: "danger", title: "Save failed", message: errMsg });
  } finally {
    state.scratchSaving = false;
    render();
  }
}

function handleZone1Save(): void {
  if (state.activeDiskPath) {
    void saveActiveDiskFile();
    return;
  }
  handleSaveAsPicker();
}

// Zone 1 File Actions group (New · Open · Save) with shortcuts and managed tooltips
const fileActions = createZone1FileActions({
  onNew: handleNewDocument,
  onOpen: handleOpenPicker,
  onSave: handleZone1Save,
  shortcuts: true,
});
fileActionsMountEl.appendChild(fileActions.element);

// Reusable Zone 1 inline notice banner (used for draft recovery notices)
const noticeBanner = createInlineNoticeBanner();
const headerEl = document.querySelector<HTMLElement>(".kit-zone-header");
if (headerEl?.parentNode) {
  const noticeSlot = document.createElement("div");
  noticeSlot.className = "kit-notice-banner-slot";
  noticeSlot.hidden = true;
  noticeSlot.appendChild(noticeBanner.element);
  headerEl.parentNode.insertBefore(noticeSlot, headerEl.nextSibling);
  const syncSlot = (): void => {
    noticeSlot.hidden = !noticeBanner.isVisible();
  };
  const origShow = noticeBanner.show.bind(noticeBanner);
  const origHide = noticeBanner.hide.bind(noticeBanner);
  noticeBanner.show = (nextState) => {
    origShow(nextState);
    syncSlot();
  };
  noticeBanner.hide = () => {
    origHide();
    syncSlot();
  };
}

// Server-backed $HOME folder selection helper for the shared Folder Switcher
async function selectFolderOnServer(folderPath: string): Promise<FolderState> {
  if (!inHostIframe) {
    const simulated: WorkspacePayload = {
      workspace: folderPath,
      home_dir: state.homeDir || undefined,
      worktree: { kind: "none" },
      files: [],
    };
    applyFolderPayload(simulated);
    return {
      path: folderPath,
      homeDir: state.homeDir || undefined,
    };
  }
  const res = await app.callServerTool({
    name: "app_select_folder",
    arguments: {
      path: folderPath,
      include_hidden: state.includeHidden,
    },
  });
  if (res.isError) {
    throw new Error(extractToolText(res.content) || "Could not open folder.");
  }
  const sc = (res.structuredContent ?? {}) as WorkspacePayload;
  if (!sc.workspace) {
    throw new Error("Server returned an empty folder path.");
  }
  applyFolderPayload(sc);
  return {
    path: sc.workspace,
    homeDir: sc.home_dir || state.homeDir || undefined,
    worktree: sc.worktree
      ? {
          kind: sc.worktree.kind,
          repoName: sc.worktree.repo_name,
          branch: sc.worktree.branch,
        }
      : undefined,
  };
}

// Dedicated $HOME-rooted folder browser dialog for the Folder Switcher's "Browse..." action
let pendingFolderBrowseResolve: ((value: FolderState | null) => void) | null = null;
const folderBrowserDialog = createFilePickerDialog({
  mode: "folder",
  title: "Choose Folder",
  workspaceBound: false,
  mountParent: document.body,
  listDirectory: async (dirPath) => {
    if (!inHostIframe) {
      throw new Error("Open in an MCP host to browse local folders under $HOME.");
    }
    const res = await app.callServerTool({
      name: "list_picker_dir",
      arguments: {
        workspace: "",
        dir: dirPath ?? "",
        include_hidden: state.includeHidden,
      },
    });
    if (res.isError) {
      throw new Error(extractToolText(res.content) || "Failed to list directory.");
    }
    const sc = (res.structuredContent ?? {}) as PickerListPayload;
    return {
      currentDir: sc.current_dir || dirPath || "",
      parentDir: sc.parent_dir || null,
      rootLabel: sc.root_label || "Home ($HOME)",
      entries: (sc.entries ?? []).map((entry): FilePickerEntry => ({
        name: entry.name,
        path: entry.path,
        kind: entry.kind,
        size: entry.size,
        modifiedAt: entry.modified_at,
      })),
    };
  },
  onConfirm: async (targetPath) => {
    const selected = await selectFolderOnServer(targetPath);
    const resolve = pendingFolderBrowseResolve;
    pendingFolderBrowseResolve = null;
    resolve?.(selected);
  },
  onClose: () => {
    const resolve = pendingFolderBrowseResolve;
    pendingFolderBrowseResolve = null;
    resolve?.(null);
  },
});
if (folderBrowserDialog.element.parentNode !== document.body) {
  document.body.appendChild(folderBrowserDialog.element);
}

// Zone 1 Shared Folder Switcher (Browse... + direct path + Recent folders)
const folderSwitcher: FolderSwitcherHandle = createFolderSwitcher({
  placeholder: "Select folder",
  ariaLabel: "Switch folder",
  onSelectFolder: async (folderPath) => selectFolderOnServer(folderPath),
  onBrowse: () =>
    new Promise<FolderState | null>((resolve) => {
      pendingFolderBrowseResolve = resolve;
      void folderBrowserDialog.open({
        mode: "folder",
        initialDir: state.workspace || state.homeDir || null,
      });
    }),
});
folderSwitcherMountEl.appendChild(folderSwitcher.element);

let draftShowHidden = false;
let draftTheme: ThemePreference = "system";
let draftToolbarLayout: ToolbarLayout = "wrap";

function applyLiveTheme(next: ThemePreference): void {
  if (themeBinding) {
    themeBinding.setPreference(next);
  } else {
    applyThemePreference(next);
  }
}

function getScopedCommittedValues(scope: SettingsScope): SidepanelPrefs {
  const showHidden = Boolean(getScopedSettingValue(state.prefs, scope, "show_hidden"));
  const scopedTheme = getScopedSettingValue(state.prefs, scope, "theme");
  const theme: ThemePreference =
    scopedTheme === "light" || scopedTheme === "dark" ? scopedTheme : "system";
  const scopedLayout = getScopedSettingValue(state.prefs, scope, "toolbar_layout");
  const toolbarLayout: ToolbarLayout = isToolbarLayout(scopedLayout) ? scopedLayout : "wrap";
  return {
    show_hidden: showHidden,
    theme,
    toolbar_layout: toolbarLayout,
  };
}

function syncSettingsDirtyState(): void {
  const committed = getScopedCommittedValues(settingsDialog.getScope());
  const dirty =
    draftShowHidden !== committed.show_hidden ||
    draftTheme !== committed.theme ||
    draftToolbarLayout !== committed.toolbar_layout;
  settingsDialog.setDirty(dirty);
}

// Shadow-DOM Pattern A Transactional Settings <dialog closedby="any"> with Two-Tier Scope Switcher
const settingsDialog = createSettingsDialog({
  title: "Settings",
  mountParent: document.body,
  transactional: true,
  themePreview: {
    getCurrent: () => state.themeOverride,
    apply: (pref) => applyLiveTheme(pref),
  },
  onOpen: () => {
    syncSettingsPrefsUI();
  },
  onDiscard: () => {
    applyEffectivePrefs();
    syncSettingsPrefsUI();
  },
  onSave: async () => {
    const scope = settingsDialog.getScope();
    const committed = getScopedCommittedValues(scope);
    const patch: Partial<SidepanelPrefs> = {};
    if (draftShowHidden !== committed.show_hidden) {
      patch.show_hidden = draftShowHidden;
    }
    if (draftTheme !== committed.theme) {
      patch.theme = draftTheme;
    }
    if (draftToolbarLayout !== committed.toolbar_layout) {
      patch.toolbar_layout = draftToolbarLayout;
    }
    if (Object.keys(patch).length > 0) {
      await savePreferencePatch(scope, patch);
    }
    showToast({
      id: "sidepanel-settings-saved",
      tone: "success",
      title: "Settings saved",
      message: `Saved ${scope === "workspace" ? "workspace" : "general"} preferences.`,
    });
  },
  scopes: {
    workspaceBound: false,
    onScopeChange: () => {
      settingsDialog.revertThemePreview();
      applyEffectivePrefs();
      syncSettingsPrefsUI();
    },
  },
});
if (settingsDialog.element.parentNode !== document.body) {
  document.body.appendChild(settingsDialog.element);
}
settingsBtnEl.addEventListener("click", () => {
  settingsDialog.open();
});

// Build Settings modal cards inside settingsDialog.body
const wsCard = document.createElement("section");
wsCard.className = "kit-settings-card";

const wsCardHeader = document.createElement("div");
wsCardHeader.className = "kit-settings-card-header";

const wsCardTitle = document.createElement("h3");
wsCardTitle.className = "kit-settings-card-title";
wsCardTitle.textContent = "Workspace & Scratchpad";

const settingsWsPillEl = document.createElement("span");
settingsWsPillEl.className = "kit-pill kit-pill-success";
settingsWsPillEl.textContent = "Scratchpad";

wsCardHeader.appendChild(wsCardTitle);
wsCardHeader.appendChild(settingsWsPillEl);
wsCard.appendChild(wsCardHeader);

const settingsWsDetailEl = document.createElement("p");
settingsWsDetailEl.className = "kit-settings-card-detail";
settingsWsDetailEl.textContent =
  "Working in an isolated scratchpad session. Choose any folder under your home directory to browse files.";
wsCard.appendChild(settingsWsDetailEl);

const settingsWsPathEl = document.createElement("code");
settingsWsPathEl.className = "kit-code";
settingsWsPathEl.textContent = state.scratchUri;
wsCard.appendChild(settingsWsPathEl);

const wsCardActions = document.createElement("div");
wsCardActions.className = "kit-settings-card-actions";

const settingsSwitchFolderBtnEl = document.createElement("button");
settingsSwitchFolderBtnEl.type = "button";
settingsSwitchFolderBtnEl.className = "kit-btn kit-btn-primary";
settingsSwitchFolderBtnEl.textContent = "Choose Folder";

const settingsDisconnectBtnEl = document.createElement("button");
settingsDisconnectBtnEl.type = "button";
settingsDisconnectBtnEl.className = "kit-btn";
settingsDisconnectBtnEl.textContent = "Return to Scratchpad";
settingsDisconnectBtnEl.hidden = true;

wsCardActions.appendChild(settingsSwitchFolderBtnEl);
wsCardActions.appendChild(settingsDisconnectBtnEl);
wsCard.appendChild(wsCardActions);
settingsDialog.body.appendChild(wsCard);

const displayCard = document.createElement("section");
displayCard.className = "kit-settings-card";

const displayCardHeader = document.createElement("div");
displayCardHeader.className = "kit-settings-card-header";

const displayCardTitle = document.createElement("h3");
displayCardTitle.className = "kit-settings-card-title";
displayCardTitle.textContent = "Display";
displayCardHeader.appendChild(displayCardTitle);
displayCard.appendChild(displayCardHeader);

const hiddenLabel = document.createElement("label");
hiddenLabel.className = "sp-check-row";
const settingsHiddenToggleEl = document.createElement("input");
settingsHiddenToggleEl.type = "checkbox";
const hiddenLabelText = document.createElement("span");
hiddenLabelText.textContent = "Show hidden files";
hiddenLabel.appendChild(settingsHiddenToggleEl);
hiddenLabel.appendChild(hiddenLabelText);
displayCard.appendChild(hiddenLabel);

const hiddenOverrideSlot = document.createElement("div");
displayCard.appendChild(hiddenOverrideSlot);

const themeField = document.createElement("div");
themeField.className = "kit-field";
const themeLabel = document.createElement("label");
themeLabel.className = "kit-label";
themeLabel.htmlFor = "settings-theme-select";
themeLabel.textContent = "Theme";

const settingsThemeSelectEl = document.createElement("select");
settingsThemeSelectEl.id = "settings-theme-select";
settingsThemeSelectEl.className = "kit-input";
for (const [value, label] of [
  ["system", "System"],
  ["light", "Light"],
  ["dark", "Dark"],
] as const) {
  const opt = document.createElement("option");
  opt.value = value;
  opt.textContent = label;
  settingsThemeSelectEl.appendChild(opt);
}
themeField.appendChild(themeLabel);
themeField.appendChild(settingsThemeSelectEl);
const themeOverrideSlot = document.createElement("div");
themeField.appendChild(themeOverrideSlot);
displayCard.appendChild(themeField);
settingsDialog.body.appendChild(displayCard);

function buildToolbarLayoutSnapshot(): ToolbarLayoutSnapshot {
  const globalVal = state.prefs.global.toolbar_layout;
  const workspaceVal = state.prefs.workspace.toolbar_layout;
  return {
    globalLayout: isToolbarLayout(globalVal) ? globalVal : undefined,
    workspaceLayout: isToolbarLayout(workspaceVal) ? workspaceVal : undefined,
    workspaceBound: state.prefs.workspaceBound,
    workspaceOverridden: isWorkspaceOverridden(state.prefs, "toolbar_layout"),
    defaultLayout: "wrap",
  };
}

// Built-in Appearance setting: Tool bar layout (Wrap | Scroll), two-tier General / This Workspace
const toolbarLayoutSetting = createToolbarLayoutSetting({
  defaultLayout: "wrap",
  scope: settingsDialog.getScope(),
  snapshot: buildToolbarLayoutSnapshot(),
  onChange: (layout) => {
    draftToolbarLayout = layout;
    contextToolbar.setLayout(layout);
    syncSettingsDirtyState();
  },
  onResetWorkspaceOverride: () => {
    void resetPreferenceKey("toolbar_layout");
  },
});
settingsDialog.body.appendChild(toolbarLayoutSetting.element);

let themeBinding: ThemeBindingHandle | null = null;

function applyEffectivePrefs(): void {
  const eff = state.prefs.effective;
  state.includeHidden = Boolean(eff.show_hidden);
  state.themeOverride =
    eff.theme === "light" || eff.theme === "dark" ? eff.theme : "system";
  if (themeBinding) {
    themeBinding.setPreference(state.themeOverride);
  } else {
    applyThemePreference(state.themeOverride);
  }
  const nextLayout: ToolbarLayout = isToolbarLayout(eff.toolbar_layout)
    ? eff.toolbar_layout
    : "wrap";
  contextToolbar.setLayout(nextLayout);
}

function syncSettingsPrefsUI(): void {
  const scope = settingsDialog.getScope();
  const committed = getScopedCommittedValues(scope);
  draftShowHidden = committed.show_hidden;
  draftTheme = committed.theme;
  draftToolbarLayout = committed.toolbar_layout;

  settingsHiddenToggleEl.checked = draftShowHidden;
  settingsThemeSelectEl.value = draftTheme;

  hiddenOverrideSlot.textContent = "";
  hiddenOverrideSlot.appendChild(
    renderWorkspaceOverrideIndicator(
      scope === "workspace" && isWorkspaceOverridden(state.prefs, "show_hidden"),
      () => {
        void resetPreferenceKey("show_hidden");
      },
    ),
  );

  themeOverrideSlot.textContent = "";
  themeOverrideSlot.appendChild(
    renderWorkspaceOverrideIndicator(
      scope === "workspace" && isWorkspaceOverridden(state.prefs, "theme"),
      () => {
        void resetPreferenceKey("theme");
      },
    ),
  );

  toolbarLayoutSetting.setScope(scope);
  toolbarLayoutSetting.setSnapshot(buildToolbarLayoutSnapshot());
  syncSettingsDirtyState();
}

async function savePreferencePatch(
  scope: SettingsScope,
  patch: Partial<SidepanelPrefs>,
): Promise<void> {
  if (inHostIframe) {
    const res = await app.callServerTool({
      name: "app_save_settings",
      arguments: {
        scope,
        workspace: state.workspace,
        patch,
      },
    });
    if (res.isError) {
      throw new Error(extractToolText(res.content) || "Could not persist settings.");
    }
    if (res.structuredContent) {
      hydratePrefsFromServer(res.structuredContent as Record<string, unknown>, true);
    } else {
      state.prefs = applySettingsPatch(state.prefs, scope, patch);
      applyEffectivePrefs();
      syncSettingsPrefsUI();
    }
  } else {
    state.prefs = applySettingsPatch(state.prefs, scope, patch);
    applyEffectivePrefs();
    syncSettingsPrefsUI();
  }
  if (state.workspace && "show_hidden" in patch) {
    void loadDirectory(state.relPath);
  }
}

async function resetPreferenceKey(key: keyof SidepanelPrefs & string): Promise<void> {
  if (!state.prefs.workspaceBound) return;
  try {
    if (inHostIframe && state.workspace) {
      const res = await app.callServerTool({
        name: "app_reset_workspace_setting",
        arguments: {
          workspace: state.workspace,
          key,
        },
      });
      if (res.isError) {
        throw new Error(extractToolText(res.content) || "Could not reset workspace setting.");
      }
      if (res.structuredContent) {
        const raw = res.structuredContent as Record<string, unknown>;
        const globalObj = (raw.global as Partial<SidepanelPrefs> | undefined) ?? {};
        const wsObj = (raw.workspace as Partial<SidepanelPrefs> | undefined) ?? {};
        const wsBound = Boolean(raw.workspace_bound ?? state.workspace);
        state.prefs = resolveEffectiveSettings(DEFAULT_PREFS, globalObj, wsObj, {
          workspaceBound: wsBound,
          globalPath: typeof raw.global_path === "string" ? raw.global_path : undefined,
          workspacePath: typeof raw.workspace_path === "string" ? raw.workspace_path : undefined,
        });
      } else {
        state.prefs = resetWorkspaceOverrideKey(state.prefs, key);
      }
    } else {
      state.prefs = resetWorkspaceOverrideKey(state.prefs, key);
    }

    // Update only the reset key's committed state, override indicator, and draft control so unrelated unsaved edits remain intact
    const scope = settingsDialog.getScope();
    const committed = getScopedCommittedValues(scope);
    if (key === "show_hidden") {
      state.includeHidden = Boolean(state.prefs.effective.show_hidden);
      draftShowHidden = committed.show_hidden;
      settingsHiddenToggleEl.checked = draftShowHidden;
      hiddenOverrideSlot.textContent = "";
      hiddenOverrideSlot.appendChild(
        renderWorkspaceOverrideIndicator(
          scope === "workspace" && isWorkspaceOverridden(state.prefs, "show_hidden"),
          () => {
            void resetPreferenceKey("show_hidden");
          },
        ),
      );
    } else if (key === "theme") {
      const effTheme = state.prefs.effective.theme;
      state.themeOverride =
        effTheme === "light" || effTheme === "dark" ? effTheme : "system";
      draftTheme = committed.theme;
      settingsThemeSelectEl.value = draftTheme;
      applyLiveTheme(state.themeOverride);
      themeOverrideSlot.textContent = "";
      themeOverrideSlot.appendChild(
        renderWorkspaceOverrideIndicator(
          scope === "workspace" && isWorkspaceOverridden(state.prefs, "theme"),
          () => {
            void resetPreferenceKey("theme");
          },
        ),
      );
    } else if (key === "toolbar_layout") {
      draftToolbarLayout = committed.toolbar_layout;
      contextToolbar.setLayout(draftToolbarLayout);
      toolbarLayoutSetting.setSnapshot(buildToolbarLayoutSnapshot());
    }
    syncSettingsDirtyState();

    if (state.workspace && key === "show_hidden") {
      void loadDirectory(state.relPath);
    }
  } catch (err) {
    showToast({
      tone: "danger",
      title: "Settings error",
      message: err instanceof Error ? err.message : "Could not reset workspace setting.",
    });
  }
}

function hydratePrefsFromServer(raw: Record<string, unknown>, force = false): void {
  const globalObj = (raw.global as Partial<SidepanelPrefs> | undefined) ?? {};
  const wsObj = (raw.workspace as Partial<SidepanelPrefs> | undefined) ?? {};
  const wsBound = Boolean(raw.workspace_bound ?? state.workspace);
  state.prefs = resolveEffectiveSettings(DEFAULT_PREFS, globalObj, wsObj, {
    workspaceBound: wsBound,
    globalPath: typeof raw.global_path === "string" ? raw.global_path : undefined,
    workspacePath: typeof raw.workspace_path === "string" ? raw.workspace_path : undefined,
  });
  if (!force && settingsDialog.dialog.open && settingsDialog.isDirty()) {
    return;
  }
  applyEffectivePrefs();
  syncSettingsPrefsUI();
}

// Render UI
function render(): void {
  const isBound = Boolean(state.workspace);
  const showEditor = !isBound || state.boundViewMode === "editor";

  refreshBtnEl.hidden = !isBound;

  scratchUriPillEl.hidden = isBound && !showEditor;
  scratchStatePillEl.hidden = isBound && !showEditor;
  filterInputEl.hidden = !isBound || showEditor;
  fileCountPillEl.hidden = !isBound || showEditor;
  toolbarFilesBtnEl.hidden = !isBound;
  toolbarEditorBtnEl.hidden = !isBound;
  toolbarFilesBtnEl.setAttribute("aria-pressed", String(!showEditor));
  toolbarEditorBtnEl.setAttribute("aria-pressed", String(showEditor));

  scratchViewEl.hidden = !showEditor;
  boundViewEl.hidden = showEditor;

  dockAttachBtnEl.disabled = !state.canUpdateContext;
  dockSendBtnEl.disabled = !state.canSendMessage;

  if (showEditor) {
    const activeLocation = state.activeDiskPath || state.scratchUri;
    scratchFileTitleEl.textContent = state.scratchFile;
    scratchUriTextEl.textContent = activeLocation;
    scratchUriPillEl.setAttribute("data-kit-tooltip", activeLocation);
    scratchScopeLabelEl.textContent = state.activeDiskPath
      ? state.activeDiskPath
      : "Isolated session scratchpad";

    if (state.scratchSaving) {
      scratchStatePillEl.textContent = "Saving...";
      scratchStatePillEl.className = "kit-pill kit-pill-neutral";
      scratchSaveBtnEl.disabled = true;
    } else if (state.scratchDirty) {
      scratchStatePillEl.textContent = "Unsaved";
      scratchStatePillEl.className = "kit-pill kit-pill-warning";
      scratchSaveBtnEl.disabled = false;
    } else {
      scratchStatePillEl.textContent = state.activeDiskPath ? "Saved" : "Scratchpad";
      scratchStatePillEl.className = "kit-pill kit-pill-success";
      scratchSaveBtnEl.disabled = false;
    }

    updateScratchStats();
  }

  if (!isBound) {
    workspaceTitleEl.textContent = APP_NAME;
    dockTargetEl.textContent = state.activeDiskPath || state.scratchUri;

    settingsWsPillEl.textContent = "Scratchpad";
    settingsWsPillEl.className = "kit-pill kit-pill-success";
    settingsWsDetailEl.textContent =
      "Editing an isolated session scratchpad. Choose any folder under your home directory to browse files.";
    settingsWsPathEl.textContent = state.activeDiskPath || state.scratchUri;
    settingsSwitchFolderBtnEl.textContent = "Choose Folder";
    settingsDisconnectBtnEl.hidden = true;
    return;
  }

  const baseName = basenameOfPath(state.workspace);
  workspaceTitleEl.textContent = state.worktree.repo_name || baseName;

  currentPathEl.textContent = state.relPath === "." ? "/" : `/${state.relPath}`;
  upBtnEl.hidden = state.relPath === ".";

  const query = state.filterQuery.trim().toLowerCase();
  const visible = query
    ? state.entries.filter((item) => item.name.toLowerCase().includes(query))
    : state.entries;

  fileCountPillEl.textContent = `${visible.length} item${visible.length === 1 ? "" : "s"}`;
  fileCountPillEl.className = "kit-pill kit-pill-success";

  fileListEl.textContent = "";
  for (const item of visible) {
    const li = document.createElement("li");
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "sp-file-row";
    btn.setAttribute("role", "option");
    btn.setAttribute("aria-selected", String(state.selectedPath === item.rel_path));

    const main = document.createElement("span");
    main.className = "sp-file-main";
    main.appendChild(createEntryIcon(item.is_dir));

    const nameSpan = document.createElement("span");
    nameSpan.className = "sp-file-name";
    nameSpan.textContent = item.is_dir ? `${item.name}/` : item.name;
    main.appendChild(nameSpan);

    const meta = document.createElement("span");
    meta.className = "sp-file-meta";
    meta.textContent = item.is_dir ? "dir" : formatBytes(item.size);

    btn.appendChild(main);
    btn.appendChild(meta);
    btn.addEventListener("click", () => {
      if (item.is_dir) {
        void loadDirectory(item.rel_path);
      } else {
        state.selectedPath = state.selectedPath === item.rel_path ? "" : item.rel_path;
        setDockFeedback("", "");
        render();
      }
    });
    li.appendChild(btn);
    fileListEl.appendChild(li);
  }

  emptyStateEl.hidden = visible.length > 0;

  dockTargetEl.textContent =
    showEditor && state.activeDiskPath
      ? state.activeDiskPath
      : state.selectedPath
        ? state.selectedPath
        : state.relPath === "."
          ? "Workspace root"
          : state.relPath;

  const isLinked = state.worktree.kind === "linked";
  settingsWsPillEl.textContent = isLinked ? "Linked worktree" : "Connected";
  settingsWsPillEl.className = "kit-pill kit-pill-success";
  if (isLinked) {
    settingsWsDetailEl.textContent = `Branch ${state.worktree.branch || "detached"} (linked worktree).`;
  } else if (state.worktree.kind === "primary") {
    settingsWsDetailEl.textContent = `Branch ${state.worktree.branch || "detached"} (primary checkout).`;
  } else {
    settingsWsDetailEl.textContent = "Connected to local workspace folder.";
  }
  settingsWsPathEl.textContent = state.workspace;
  settingsSwitchFolderBtnEl.textContent = "Switch Folder";
  settingsDisconnectBtnEl.hidden = false;
}

function applyFolderPayload(payload: WorkspacePayload): void {
  if (payload.home_dir) {
    state.homeDir = payload.home_dir;
  }
  if (!payload.workspace) return;
  setStageError("");
  setScratchStatus("", "");

  state.workspace = payload.workspace;
  state.worktree = payload.worktree ?? { kind: "none" };
  state.relPath = ".";
  state.selectedPath = payload.target ?? "";
  state.boundViewMode = "files";

  const repoName = state.worktree.repo_name || basenameOfPath(state.workspace);
  folderSwitcher.setFolder({
    path: state.workspace,
    homeDir: state.homeDir || undefined,
    worktree: {
      kind: state.worktree.kind,
      repoName: state.worktree.repo_name,
      branch: state.worktree.branch,
    },
  });
  filePicker.setWorkspaceBound(true, repoName);
  settingsDialog.setWorkspaceBound(true, repoName);
  state.prefs = resolveEffectiveSettings(
    DEFAULT_PREFS,
    state.prefs.global,
    state.prefs.workspace,
    { workspaceBound: true },
  );
  syncSettingsPrefsUI();
  if (inHostIframe) {
    void app
      .callServerTool({
        name: "app_get_settings",
        arguments: { workspace: state.workspace },
      })
      .then((res) => {
        if (!res.isError && res.structuredContent) {
          hydratePrefsFromServer(res.structuredContent as Record<string, unknown>);
        }
      })
      .catch(() => {});
  }

  if (Array.isArray(payload.files)) {
    state.entries = payload.files;
    render();
  } else {
    render();
    void loadDirectory(".");
  }
}

function applyScratchPayload(payload: WorkspacePayload): void {
  if (payload.home_dir) {
    state.homeDir = payload.home_dir;
  }
  state.workspace = "";
  state.relPath = ".";
  state.entries = [];
  state.selectedPath = "";
  state.boundViewMode = "files";
  state.activeDiskPath = "";
  state.scratchSessionId = payload.scratch_session_id ?? "";
  state.scratchFile = payload.scratch_file || DEFAULT_SCRATCH_FILE;
  state.scratchUri = payload.scratch_uri || DEFAULT_SCRATCH_URI;
  if (typeof payload.scratch_content === "string") {
    scratchEditorEl.value = payload.scratch_content;
  }
  state.scratchDirty = false;
  setScratchStatus("", "");
  setStageError("");
  folderSwitcher.setFolder(null, { recordRecent: false });
  filePicker.setWorkspaceBound(false);
  settingsDialog.setWorkspaceBound(false);
  state.prefs = resolveEffectiveSettings(
    DEFAULT_PREFS,
    state.prefs.global,
    {},
    { workspaceBound: false },
  );
  syncSettingsPrefsUI();
  render();
}

function handleToolResult(params: { structuredContent?: unknown }): void {
  const sc = params.structuredContent as WorkspacePayload | undefined;
  if (!sc || typeof sc !== "object") return;
  if (sc.workspace) {
    applyFolderPayload(sc);
  } else if (sc.scratch_session_id || sc.scratch_uri) {
    applyScratchPayload(sc);
  }
}

async function saveScratch(): Promise<void> {
  if (state.scratchSaving) return;
  setScratchStatus("", "");

  if (state.activeDiskPath) {
    await saveActiveDiskFile();
    return;
  }

  if (!state.scratchSessionId) {
    state.scratchDirty = false;
    const msg =
      "Updated local preview buffer. Open via an MCP host to persist to an isolated scratch resource.";
    setScratchStatus("info", msg);
    showToast({
      tone: "info",
      title: "Preview buffer updated",
      message: msg,
    });
    render();
    return;
  }

  state.scratchSaving = true;
  render();
  try {
    const res = await app.callServerTool({
      name: "app_save_scratch",
      arguments: {
        session_id: state.scratchSessionId,
        name: state.scratchFile,
        content: scratchEditorEl.value,
      },
    });
    if (res.isError) {
      const errMsg = extractToolText(res.content) || "Could not save scratchpad file.";
      setScratchStatus("error", errMsg);
      showToast({ tone: "danger", title: "Save failed", message: errMsg });
      return;
    }
    const sc = res.structuredContent as SaveScratchPayload | undefined;
    const savedUri = sc?.uri || sc?.file?.uri || state.scratchUri;
    state.scratchUri = savedUri;
    state.scratchDirty = false;
    setScratchStatus("success", `Saved ${savedUri}`);
    showToast({
      tone: "success",
      title: "Scratchpad saved",
      message: savedUri,
    });
  } catch (err) {
    const errMsg =
      err instanceof Error ? err.message : "Could not save scratchpad file.";
    setScratchStatus("error", errMsg);
    showToast({ tone: "danger", title: "Save failed", message: errMsg });
  } finally {
    state.scratchSaving = false;
    render();
  }
}

async function loadDirectory(relPath: string): Promise<void> {
  if (!state.workspace) return;
  setStageError("");
  try {
    const res = await app.callServerTool({
      name: "app_list_files",
      arguments: {
        workspace: state.workspace,
        path: relPath,
        include_hidden: state.includeHidden,
      },
    });
    if (res.isError) {
      const errMsg = extractToolText(res.content) || "Could not list workspace directory.";
      setStageError(errMsg);
      showToast({ tone: "danger", title: "Directory error", message: errMsg });
      return;
    }
    const sc = res.structuredContent as ListFilesPayload | undefined;
    if (sc) {
      state.relPath = sc.path || ".";
      state.entries = Array.isArray(sc.entries) ? sc.entries : [];
      if (sc.worktree) {
        state.worktree = sc.worktree;
      }
      state.selectedPath = "";
      render();
    }
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    setStageError(errMsg);
    showToast({ tone: "danger", title: "Directory error", message: errMsg });
  }
}

// Toolbar & Scratchpad interactions
toolbarOpenBtnEl.addEventListener("click", handleOpenPicker);
toolbarSaveAsBtnEl.addEventListener("click", handleSaveAsPicker);
toolbarFilesBtnEl.addEventListener("click", () => {
  state.boundViewMode = "files";
  render();
});
toolbarEditorBtnEl.addEventListener("click", () => {
  state.boundViewMode = "editor";
  render();
});

scratchEditorEl.addEventListener("input", () => {
  state.scratchDirty = true;
  setScratchStatus("", "");
  render();
});

scratchSaveBtnEl.addEventListener("click", () => {
  void saveScratch();
});

// Keyboard shortcuts for Zone 1 file actions (⌘N / ⌘O / ⌘S)
window.addEventListener("keydown", (event) => {
  if (!(event.metaKey || event.ctrlKey) || event.altKey) {
    return;
  }
  if (settingsDialog.dialog.open || filePicker.isOpen()) {
    return;
  }
  const key = event.key.toLowerCase();
  if (key === "n") {
    event.preventDefault();
    handleNewDocument();
  } else if (key === "o") {
    event.preventDefault();
    handleOpenPicker();
  } else if (key === "s") {
    event.preventDefault();
    if (event.shiftKey) {
      handleSaveAsPicker();
    } else if (state.activeDiskPath) {
      void saveActiveDiskFile();
    } else {
      void saveScratch();
    }
  }
});

// Workspace browser interactions
refreshBtnEl.addEventListener("click", () => {
  void loadDirectory(state.relPath);
});

upBtnEl.addEventListener("click", () => {
  if (state.relPath === ".") return;
  const segments = state.relPath.split("/").filter(Boolean);
  segments.pop();
  void loadDirectory(segments.length > 0 ? segments.join("/") : ".");
});

filterInputEl.addEventListener("input", () => {
  state.filterQuery = filterInputEl.value;
  render();
});

// Zone 4 Agent Dock interactions (works in both scratch-resource and bound modes)
dockAttachBtnEl.addEventListener("click", async () => {
  if (!state.canUpdateContext) return;
  setDockFeedback("", "");
  try {
    const text = formatDockEnvelope("Context");
    await app.updateModelContext({
      content: [{ type: "text", text }],
    });
    setDockFeedback(
      "success",
      state.workspace
        ? "Attached workspace selection to model context."
        : "Attached scratchpad resource to model context.",
    );
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : "Could not attach context.";
    setDockFeedback("error", errMsg);
    showToast({ tone: "danger", title: "Context attach failed", message: errMsg });
  }
});

dockSendBtnEl.addEventListener("click", async () => {
  if (!state.canSendMessage) return;
  setDockFeedback("", "");
  try {
    const text = formatDockEnvelope(state.workspace ? "Selection" : "Scratchpad");
    const res = await app.sendMessage({
      role: "user",
      content: [{ type: "text", text }],
    });
    if (res.isError) {
      throw new Error("Host rejected the chat message.");
    }
    dockNoteEl.value = "";
    setDockFeedback(
      "success",
      state.workspace ? "Sent selection to chat." : "Sent scratchpad reference to chat.",
    );
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : "Could not send message.";
    setDockFeedback("error", errMsg);
    showToast({ tone: "danger", title: "Send failed", message: errMsg });
  }
});

// Settings interactions (Pattern A transactional: draft until bottom Save, live preview reverts on Cancel/Discard)
settingsHiddenToggleEl.addEventListener("change", () => {
  draftShowHidden = settingsHiddenToggleEl.checked;
  syncSettingsDirtyState();
});

settingsThemeSelectEl.addEventListener("change", () => {
  const value = settingsThemeSelectEl.value;
  const nextPref: ThemePreference =
    value === "light" || value === "dark" ? value : "system";
  draftTheme = nextPref;
  settingsDialog.previewTheme(nextPref);
  syncSettingsDirtyState();
});

settingsSwitchFolderBtnEl.addEventListener("click", () => {
  if (settingsDialog.isDirty()) {
    settingsDialog.requestClose();
    return;
  }
  settingsDialog.close();
  folderSwitcher.open();
});

settingsDisconnectBtnEl.addEventListener("click", () => {
  state.workspace = "";
  state.relPath = ".";
  state.entries = [];
  state.selectedPath = "";
  state.filterQuery = "";
  state.boundViewMode = "files";
  filterInputEl.value = "";
  setDockFeedback("", "");
  setStageError("");
  folderSwitcher.setFolder(null, { recordRecent: false });
  filePicker.setWorkspaceBound(false);
  settingsDialog.setWorkspaceBound(false);
  state.prefs = resolveEffectiveSettings(
    DEFAULT_PREFS,
    state.prefs.global,
    {},
    { workspaceBound: false },
  );
  syncSettingsPrefsUI();
  settingsDialog.close();
  render();
});

// Expose demo hooks for deterministic visual QA state capture
(
  globalThis as unknown as {
    __sidepanelDemo?: {
      openFolderSwitcher: () => void;
      simulateDraftRecoveryBanner: () => void;
      simulateWorkspaceOverrideSettings: () => void;
    };
  }
).__sidepanelDemo = {
  openFolderSwitcher: () => {
    folderSwitcher.open();
  },
  simulateDraftRecoveryBanner: () => {
    showDraftRecoveryBanner(
      noticeBanner,
      {
        name: "notes.md",
        scope: state.workspace ? "workspace" : "unbound",
        workspace: state.workspace || undefined,
      },
      {
        onOpen: () => {
          setScratchStatus("info", "Recovered unsaved draft (notes.md).");
          showToast({
            tone: "success",
            title: "Draft recovered",
            message: "Restored unsaved draft notes.md.",
          });
        },
        onDismiss: () => {
          setScratchStatus("", "");
        },
      },
    );
  },
  simulateWorkspaceOverrideSettings: () => {
    state.workspace = "/workspace/demo-repo";
    folderSwitcher.setFolder({ path: state.workspace, label: "demo-repo" });
    filePicker.setWorkspaceBound(true, "demo-repo");
    settingsDialog.setWorkspaceBound(true, "demo-repo");
    state.prefs = resolveEffectiveSettings(
      DEFAULT_PREFS,
      { theme: "dark", show_hidden: false, toolbar_layout: "wrap" },
      { show_hidden: true, toolbar_layout: "scroll" },
      { workspaceBound: true },
    );
    applyEffectivePrefs();
    settingsDialog.setScope("workspace");
    syncSettingsPrefsUI();
    settingsDialog.open();
  },
};

function syncToastDockClearance(): void {
  const dock = document.querySelector<HTMLElement>(".kit-zone-dock");
  const height = dock ? Math.ceil(dock.getBoundingClientRect().height) : 0;
  document.documentElement.style.setProperty("--kit-toast-bottom-offset", `${height}px`);
}

// Boot & host handshake via @danicat/mcp-app-kit-ui connectAndBindTheme + ext-apps App
async function init(): Promise<void> {
  initKitTooltips();
  applyEffectivePrefs();
  syncSettingsPrefsUI();
  render();
  syncToastDockClearance();
  const dockEl = document.querySelector<HTMLElement>(".kit-zone-dock");
  if (dockEl && typeof ResizeObserver === "function") {
    new ResizeObserver(() => syncToastDockClearance()).observe(dockEl);
  }
  window.addEventListener("resize", syncToastDockClearance);

  app.addEventListener("toolresult", (params) => {
    handleToolResult(params);
  });

  try {
    themeBinding = await connectAndBindTheme(app, {
      skipConnect: !inHostIframe,
      themePreference: state.themeOverride,
      getThemePreference: () => state.themeOverride,
    });

    if (inHostIframe) {
      const caps = app.getHostCapabilities();
      state.canSendMessage = Boolean(caps?.message);
      state.canUpdateContext = Boolean(caps?.updateModelContext);
      render();
    }
  } catch {
    render();
  }
}

void init();
