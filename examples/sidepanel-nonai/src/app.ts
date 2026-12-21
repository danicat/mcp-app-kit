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
  applyTheme,
  connectAndBindTheme,
  createInlineNoticeBanner,
  createSettingsDialog,
  createWorkspaceBindControl,
  formatUnboundEnvelope,
  generateBindToken,
  getScopedSettingValue,
  isWorkspaceOverridden,
  renderWorkspaceOverrideIndicator,
  resetWorkspaceOverrideKey,
  resolveEffectiveSettings,
  showDraftRecoveryBanner,
  type BindWaitBurstResult,
  type BoundWorkspacePayload,
  type SettingsScope,
  type ThemeMode,
  type TwoTierSettingsSnapshot,
  type WorkspaceBindControlHandle,
} from "@danicat/mcp-app-kit-ui";

const APP_NAME = "Sidepanel Example";
const APP_VERSION = "0.2.2";
const ENTRYPOINT_TOOL = "open_sidepanel";
const RESOURCE_URI = "ui://sidepanel-nonai-example/app.html";
const DEFAULT_SCRATCH_FILE = "notes.md";
const DEFAULT_SCRATCH_URI = "sidepanel://scratch/local/notes.md";
const DEFAULT_SCRATCH_CONTENT =
  "# Scratchpad\n\nStart drafting notes here — no workspace binding required.\n\nClick **Bind to Workspace** in the header whenever you want to browse files in a repository.\n";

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

interface WorkspacePayload extends BoundWorkspacePayload {
  workspace: string;
  target?: string;
  worktree?: WorktreeInfo;
  files?: FileEntry[];
  status?: string;
  reason?: string;
  bind_error?: string;
  scratch_session_id?: string;
  scratch_file?: string;
  scratch_uri?: string;
  scratch_content?: string;
}

interface SidepanelPrefs extends Record<string, unknown> {
  show_hidden: boolean;
  theme: "host" | ThemeMode;
}

const DEFAULT_PREFS: SidepanelPrefs = {
  show_hidden: false,
  theme: "host",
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

interface AppState {
  workspace: string;
  relPath: string;
  worktree: WorktreeInfo;
  entries: FileEntry[];
  selectedPath: string;
  filterQuery: string;
  includeHidden: boolean;
  scratchSessionId: string;
  scratchFile: string;
  scratchUri: string;
  scratchDirty: boolean;
  scratchSaving: boolean;
  hostTheme: ThemeMode;
  themeOverride: "host" | ThemeMode;
  prefs: TwoTierSettingsSnapshot<SidepanelPrefs>;
  canSendMessage: boolean;
  canUpdateContext: boolean;
}

const state: AppState = {
  workspace: "",
  relPath: ".",
  worktree: { kind: "none" },
  entries: [],
  selectedPath: "",
  filterQuery: "",
  includeHidden: false,
  scratchSessionId: "",
  scratchFile: DEFAULT_SCRATCH_FILE,
  scratchUri: DEFAULT_SCRATCH_URI,
  scratchDirty: false,
  scratchSaving: false,
  hostTheme: "light",
  themeOverride: "host",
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
const appShellEl = requireEl<HTMLDivElement>("app-shell");
const workspaceTitleEl = requireEl<HTMLSpanElement>("workspace-title");
const bindControlMountEl = requireEl<HTMLDivElement>("bind-control-mount");
const bindErrorSlotEl = requireEl<HTMLDivElement>("bind-error-slot");
const noticeBannerMountEl = requireEl<HTMLDivElement>("notice-banner-mount");
const refreshBtnEl = requireEl<HTMLButtonElement>("refresh-btn");
const settingsBtnEl = requireEl<HTMLButtonElement>("settings-btn");

const scratchStripEl = requireEl<HTMLDivElement>("scratch-strip");
const scratchUriPillEl = requireEl<HTMLSpanElement>("scratch-uri-pill");
const scratchUriTextEl = requireEl<HTMLSpanElement>("scratch-uri-text");
const scratchStatePillEl = requireEl<HTMLSpanElement>("scratch-state-pill");

const boundStripEl = requireEl<HTMLDivElement>("bound-strip");
const filterInputEl = requireEl<HTMLInputElement>("filter-input");
const fileCountPillEl = requireEl<HTMLSpanElement>("file-count-pill");

const scratchViewEl = requireEl<HTMLElement>("scratch-view");
const scratchFileTitleEl = requireEl<HTMLHeadingElement>("scratch-file-title");
const scratchSaveBtnEl = requireEl<HTMLButtonElement>("scratch-save-btn");
const scratchStatusEl = requireEl<HTMLDivElement>("scratch-status");
const scratchEditorEl = requireEl<HTMLTextAreaElement>("scratch-editor");
const scratchStatsEl = requireEl<HTMLSpanElement>("scratch-stats");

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
    return formatUnboundEnvelope(
      note || `Review scratchpad notes (${state.scratchFile}).`,
      {
        appName: APP_NAME,
        contextType,
        mode: "scratch-resource",
        resourceUri: state.scratchUri,
        context: state.scratchSessionId
          ? `scratch_session=${state.scratchSessionId}`
          : undefined,
      },
    );
  }

  const lines: string[] = [`[${APP_NAME} · ${contextType}]`];
  if (note) {
    lines.push(note);
  }
  if (state.selectedPath) {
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

// App-only wait tool bridge for Zone 1 Bind to Workspace handshake
async function callWaitBindTool(
  params: { bind_token: string; timeout_ms: number },
  signal: AbortSignal,
): Promise<BindWaitBurstResult<WorkspacePayload>> {
  const res = await app.callServerTool(
    {
      name: "app_wait_bind",
      arguments: {
        bind_token: params.bind_token,
        timeout_ms: params.timeout_ms,
      },
    },
    { signal },
  );
  if (res.isError) {
    return {
      status: "error",
      message: extractToolText(res.content) || "Workspace connection failed.",
    };
  }
  const sc = res.structuredContent as WorkspacePayload | undefined;
  if (sc && sc.status === "rejected") {
    return {
      status: "rejected",
      reason:
        sc.reason ||
        sc.bind_error ||
        "No active workspace is attached to this conversation.",
    };
  }
  if (sc && sc.status === "bound" && sc.workspace) {
    return { status: "bound", payload: sc };
  }
  return { status: "pending" };
}

// Zone 1 VS Code-style non-mandatory Workspace Bind Control (v0.2.1 with bind rejection)
const bindControl: WorkspaceBindControlHandle<WorkspacePayload> =
  createWorkspaceBindControl<WorkspacePayload>({
    appName: APP_NAME,
    entrypointTool: ENTRYPOINT_TOOL,
    canSendMessage: state.canSendMessage,
    unboundMode: "scratch-resource",
    lockTarget: appShellEl,
    overlayParent: document.body,
    errorContainer: bindErrorSlotEl,
    allowRebind: true,
    generateToken: () => generateBindToken(),
    sendMessage: async (text) =>
      app.sendMessage({
        role: "user",
        content: [{ type: "text", text }],
      }),
    callWaitTool: callWaitBindTool,
    onBound: (payload) => {
      applyBoundPayload(payload);
    },
  });
bindControlMountEl.appendChild(bindControl.element);
if (bindControl.overlay.parentNode !== document.body) {
  document.body.appendChild(bindControl.overlay);
}

// Shadow-DOM Native Settings <dialog closedby="any"> with Two-Tier Scope Switcher (General / This Workspace)
const settingsDialog = createSettingsDialog({
  title: "Settings",
  mountParent: document.body,
  scopes: {
    workspaceBound: false,
    onScopeChange: () => {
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
  "Working in an isolated scratchpad session. Bind to a workspace anytime to browse repository files.";
wsCard.appendChild(settingsWsDetailEl);

const settingsWsPathEl = document.createElement("code");
settingsWsPathEl.className = "kit-code";
settingsWsPathEl.textContent = state.scratchUri;
wsCard.appendChild(settingsWsPathEl);

const wsCardActions = document.createElement("div");
wsCardActions.className = "kit-settings-card-actions";

const settingsBindBtnEl = document.createElement("button");
settingsBindBtnEl.type = "button";
settingsBindBtnEl.className = "kit-btn kit-btn-primary";
settingsBindBtnEl.textContent = "Bind to Workspace";

const settingsDisconnectBtnEl = document.createElement("button");
settingsDisconnectBtnEl.type = "button";
settingsDisconnectBtnEl.className = "kit-btn";
settingsDisconnectBtnEl.textContent = "Return to Scratchpad";
settingsDisconnectBtnEl.hidden = true;

wsCardActions.appendChild(settingsBindBtnEl);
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
  ["host", "Match host"],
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

function applyEffectivePrefs(): void {
  const eff = state.prefs.effective;
  state.includeHidden = Boolean(eff.show_hidden);
  state.themeOverride =
    eff.theme === "light" || eff.theme === "dark" ? eff.theme : "host";
  if (state.themeOverride !== "host") {
    applyTheme(state.themeOverride);
  }
}

function syncSettingsPrefsUI(): void {
  const scope = settingsDialog.getScope();
  settingsHiddenToggleEl.checked = Boolean(
    getScopedSettingValue(state.prefs, scope, "show_hidden"),
  );
  const scopedTheme = getScopedSettingValue(state.prefs, scope, "theme");
  settingsThemeSelectEl.value =
    scopedTheme === "light" || scopedTheme === "dark" ? scopedTheme : "host";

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
}

async function savePreferencePatch(
  scope: SettingsScope,
  patch: Partial<SidepanelPrefs>,
): Promise<void> {
  state.prefs = applySettingsPatch(state.prefs, scope, patch);
  applyEffectivePrefs();
  syncSettingsPrefsUI();
  if (inHostIframe) {
    try {
      const res = await app.callServerTool({
        name: "app_save_settings",
        arguments: {
          scope,
          workspace: state.workspace,
          patch,
        },
      });
      if (!res.isError && res.structuredContent) {
        hydratePrefsFromServer(res.structuredContent as Record<string, unknown>);
      }
    } catch {
      // Keep local preview state when host tool call is unavailable.
    }
  }
  if (state.workspace && "show_hidden" in patch) {
    void loadDirectory(state.relPath);
  }
}

async function resetPreferenceKey(key: keyof SidepanelPrefs & string): Promise<void> {
  if (!state.prefs.workspaceBound) return;
  state.prefs = resetWorkspaceOverrideKey(state.prefs, key);
  applyEffectivePrefs();
  syncSettingsPrefsUI();
  if (inHostIframe && state.workspace) {
    try {
      const res = await app.callServerTool({
        name: "app_reset_workspace_setting",
        arguments: {
          workspace: state.workspace,
          key,
        },
      });
      if (!res.isError && res.structuredContent) {
        hydratePrefsFromServer(res.structuredContent as Record<string, unknown>);
      }
    } catch {
      // Keep local preview state when host tool call is unavailable.
    }
  }
  if (state.workspace && key === "show_hidden") {
    void loadDirectory(state.relPath);
  }
}

function hydratePrefsFromServer(raw: Record<string, unknown>): void {
  const globalObj = (raw.global as Partial<SidepanelPrefs> | undefined) ?? {};
  const wsObj = (raw.workspace as Partial<SidepanelPrefs> | undefined) ?? {};
  const wsBound = Boolean(raw.workspace_bound ?? state.workspace);
  state.prefs = resolveEffectiveSettings(DEFAULT_PREFS, globalObj, wsObj, {
    workspaceBound: wsBound,
    globalPath: typeof raw.global_path === "string" ? raw.global_path : undefined,
    workspacePath: typeof raw.workspace_path === "string" ? raw.workspace_path : undefined,
  });
  applyEffectivePrefs();
  syncSettingsPrefsUI();
}

// Render UI
function render(): void {
  const isBound = Boolean(state.workspace);

  refreshBtnEl.hidden = !isBound;
  scratchStripEl.hidden = isBound;
  boundStripEl.hidden = !isBound;
  scratchViewEl.hidden = isBound;
  boundViewEl.hidden = !isBound;

  dockAttachBtnEl.disabled = !state.canUpdateContext;
  dockSendBtnEl.disabled = !state.canSendMessage;

  if (!isBound) {
    workspaceTitleEl.textContent = APP_NAME;
    scratchFileTitleEl.textContent = state.scratchFile;
    scratchUriTextEl.textContent = state.scratchUri;
    scratchUriPillEl.title = state.scratchUri;

    if (state.scratchSaving) {
      scratchStatePillEl.textContent = "Saving...";
      scratchStatePillEl.className = "kit-pill kit-pill-neutral";
      scratchSaveBtnEl.disabled = true;
    } else if (state.scratchDirty) {
      scratchStatePillEl.textContent = "Unsaved";
      scratchStatePillEl.className = "kit-pill kit-pill-warning";
      scratchSaveBtnEl.disabled = false;
    } else {
      scratchStatePillEl.textContent = "Scratchpad";
      scratchStatePillEl.className = "kit-pill kit-pill-success";
      scratchSaveBtnEl.disabled = false;
    }

    updateScratchStats();
    dockTargetEl.textContent = state.scratchUri;

    settingsWsPillEl.textContent = "Scratchpad";
    settingsWsPillEl.className = "kit-pill kit-pill-success";
    settingsWsDetailEl.textContent =
      "Editing an isolated session scratchpad. Bind to a workspace anytime to browse repository files.";
    settingsWsPathEl.textContent = state.scratchUri;
    settingsBindBtnEl.textContent = "Bind to Workspace";
    settingsBindBtnEl.disabled = !state.canSendMessage;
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

  dockTargetEl.textContent = state.selectedPath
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
  settingsBindBtnEl.textContent = "Switch Workspace";
  settingsBindBtnEl.disabled = !state.canSendMessage;
  settingsDisconnectBtnEl.hidden = false;
}

function applyBoundPayload(payload: WorkspacePayload): void {
  if (!payload.workspace) return;
  setStageError("");
  setScratchStatus("", "");

  state.workspace = payload.workspace;
  state.worktree = payload.worktree ?? { kind: "none" };
  state.relPath = ".";
  state.selectedPath = payload.target ?? "";

  const repoName = state.worktree.repo_name || basenameOfPath(state.workspace);
  bindControl.setState({
    bound: true,
    workspace: state.workspace,
    repoName,
    branch: state.worktree.branch,
    isLinkedWorktree: state.worktree.kind === "linked",
  });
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
  state.workspace = "";
  state.relPath = ".";
  state.entries = [];
  state.selectedPath = "";
  state.scratchSessionId = payload.scratch_session_id ?? "";
  state.scratchFile = payload.scratch_file || DEFAULT_SCRATCH_FILE;
  state.scratchUri = payload.scratch_uri || DEFAULT_SCRATCH_URI;
  if (typeof payload.scratch_content === "string") {
    scratchEditorEl.value = payload.scratch_content;
  }
  state.scratchDirty = false;
  setScratchStatus("", "");
  setStageError("");
  bindControl.setState({ bound: false });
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
  if (sc.status === "rejected" || sc.bind_error) {
    bindControl.failBind(
      sc.bind_error ||
        sc.reason ||
        "No active workspace is attached to this conversation.",
    );
    return;
  }
  if (sc.workspace) {
    if (bindControl.isBinding() || !bindControl.getState().bound) {
      bindControl.notifyExternalBound(sc);
    } else {
      applyBoundPayload(sc);
    }
  } else if (sc.scratch_session_id || sc.scratch_uri) {
    applyScratchPayload(sc);
  }
}

async function saveScratch(): Promise<void> {
  if (state.scratchSaving) return;
  setScratchStatus("", "");

  if (!state.scratchSessionId) {
    state.scratchDirty = false;
    setScratchStatus(
      "info",
      "Updated local preview buffer. Open via an MCP host to persist to an isolated scratch resource.",
    );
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
      setScratchStatus(
        "error",
        extractToolText(res.content) || "Could not save scratchpad file.",
      );
      return;
    }
    const sc = res.structuredContent as SaveScratchPayload | undefined;
    const savedUri = sc?.uri || sc?.file?.uri || state.scratchUri;
    state.scratchUri = savedUri;
    state.scratchDirty = false;
    setScratchStatus("success", `Saved ${savedUri}`);
  } catch (err) {
    setScratchStatus(
      "error",
      err instanceof Error ? err.message : "Could not save scratchpad file.",
    );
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
      setStageError(extractToolText(res.content) || "Could not list workspace directory.");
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
    setStageError(err instanceof Error ? err.message : String(err));
  }
}

// Scratchpad interactions
scratchEditorEl.addEventListener("input", () => {
  state.scratchDirty = true;
  setScratchStatus("", "");
  render();
});

scratchEditorEl.addEventListener("keydown", (event) => {
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
    event.preventDefault();
    void saveScratch();
  }
});

scratchSaveBtnEl.addEventListener("click", () => {
  void saveScratch();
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
    setDockFeedback("error", err instanceof Error ? err.message : "Could not attach context.");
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
    setDockFeedback("error", err instanceof Error ? err.message : "Could not send message.");
  }
});

// Settings interactions (Two-Tier: General / This Workspace)
settingsHiddenToggleEl.addEventListener("change", () => {
  void savePreferencePatch(settingsDialog.getScope(), {
    show_hidden: settingsHiddenToggleEl.checked,
  });
});

settingsThemeSelectEl.addEventListener("change", () => {
  const value = settingsThemeSelectEl.value;
  const nextPref: "host" | ThemeMode =
    value === "light" || value === "dark" ? value : "host";
  void savePreferencePatch(settingsDialog.getScope(), { theme: nextPref });
  if (nextPref === "host") {
    applyTheme(state.hostTheme);
  }
});

settingsBindBtnEl.addEventListener("click", () => {
  if (!state.canSendMessage) return;
  settingsDialog.close();
  void bindControl.startBind();
});

settingsDisconnectBtnEl.addEventListener("click", () => {
  bindControl.cancelBind();
  state.workspace = "";
  state.relPath = ".";
  state.entries = [];
  state.selectedPath = "";
  state.filterQuery = "";
  filterInputEl.value = "";
  setDockFeedback("", "");
  setStageError("");
  bindControl.setState({ bound: false });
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

const noticeBanner = createInlineNoticeBanner();
noticeBannerMountEl.appendChild(noticeBanner.element);

// Expose demo hooks for deterministic real-Chromium visual QA state capture
(
  globalThis as unknown as {
    __sidepanelDemo?: {
      simulateBindRejected: (reason?: string) => void;
      simulateDraftRecoveryBanner: () => void;
      simulateWorkspaceOverrideSettings: () => void;
    };
  }
).__sidepanelDemo = {
  simulateBindRejected: (
    reason = "No active workspace is attached to this conversation. Open a project folder or continue in unbound scratchpad mode.",
  ) => {
    bindControl.failBind(reason);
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
        },
        onDismiss: () => {
          setScratchStatus("", "");
        },
      },
    );
  },
  simulateWorkspaceOverrideSettings: () => {
    state.workspace = "/workspace/demo-repo";
    settingsDialog.setWorkspaceBound(true, "demo-repo");
    state.prefs = resolveEffectiveSettings(
      DEFAULT_PREFS,
      { theme: "dark", show_hidden: false },
      { show_hidden: true },
      { workspaceBound: true },
    );
    settingsDialog.setScope("workspace");
    syncSettingsPrefsUI();
    settingsDialog.open();
  },
};

// Boot & host handshake via @danicat/mcp-app-kit-ui connectAndBindTheme + ext-apps App
async function init(): Promise<void> {
  syncSettingsPrefsUI();
  render();

  app.addEventListener("toolresult", (params) => {
    handleToolResult(params);
  });

  try {
    await connectAndBindTheme(app, {
      skipConnect: !inHostIframe,
      onChange: (ctx) => {
        if (ctx.theme === "light" || ctx.theme === "dark") {
          state.hostTheme = ctx.theme;
        }
        if (state.themeOverride !== "host") {
          applyTheme(state.themeOverride);
        }
      },
    });

    if (inHostIframe) {
      const caps = app.getHostCapabilities();
      state.canSendMessage = Boolean(caps?.message);
      state.canUpdateContext = Boolean(caps?.updateModelContext);
      bindControl.setCanSendMessage(state.canSendMessage);
      render();
    }
  } catch {
    render();
  }
}

void init();
