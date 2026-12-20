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
  applyTheme,
  BindAbortedError,
  connectAndBindTheme,
  createConnectWorkspaceView,
  createSettingsDialog,
  formatConnectMessage,
  generateBindToken,
  waitForBindToken,
  type BindWaitBurstResult,
  type BoundWorkspacePayload,
  type ConnectWorkspaceViewHandle,
  type ThemeMode,
} from "@danicat/mcp-app-kit-ui";

const APP_NAME = "Sidepanel Example";
const APP_VERSION = "0.1.0";
const ENTRYPOINT_TOOL = "open_sidepanel";
const RESOURCE_URI = "ui://sidepanel-nonai-example/app.html";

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
  needs_workspace?: boolean;
  target?: string;
  worktree?: WorktreeInfo;
  files?: FileEntry[];
  status?: string;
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
  hostTheme: ThemeMode;
  themeOverride: "host" | ThemeMode;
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
  hostTheme: "light",
  themeOverride: "host",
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

// Zone 1, 2, 3, 4 DOM refs
const workspaceTitleEl = requireEl<HTMLSpanElement>("workspace-title");
const worktreeIndicatorEl = requireEl<HTMLDivElement>("worktree-indicator");
const worktreeBtnEl = requireEl<HTMLButtonElement>("worktree-btn");
const worktreeTooltipEl = requireEl<HTMLDivElement>("worktree-tooltip");
const refreshBtnEl = requireEl<HTMLButtonElement>("refresh-btn");
const settingsBtnEl = requireEl<HTMLButtonElement>("settings-btn");

const filterInputEl = requireEl<HTMLInputElement>("filter-input");
const fileCountPillEl = requireEl<HTMLSpanElement>("file-count-pill");

const unboundMountEl = requireEl<HTMLDivElement>("unbound-mount");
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

// MCP Apps SDK client
const app = new App({ name: APP_NAME, version: APP_VERSION }, {});
const inHostIframe =
  typeof window !== "undefined" &&
  window.parent !== undefined &&
  window.parent !== window;

// Native Settings <dialog closedby="any"> from @danicat/mcp-app-kit-ui
const settingsDialog = createSettingsDialog({ title: "Settings" });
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
wsCardTitle.textContent = "Workspace Connection";

const settingsWsPillEl = document.createElement("span");
settingsWsPillEl.className = "kit-pill kit-pill-warning";
settingsWsPillEl.textContent = "Unbound";

wsCardHeader.appendChild(wsCardTitle);
wsCardHeader.appendChild(settingsWsPillEl);
wsCard.appendChild(wsCardHeader);

const settingsWsDetailEl = document.createElement("p");
settingsWsDetailEl.className = "kit-settings-card-detail";
settingsWsDetailEl.textContent = "Not connected to a workspace yet.";
wsCard.appendChild(settingsWsDetailEl);

const settingsWsPathEl = document.createElement("code");
settingsWsPathEl.className = "kit-code";
settingsWsPathEl.hidden = true;
wsCard.appendChild(settingsWsPathEl);

const settingsWsStatusEl = document.createElement("div");
settingsWsStatusEl.className = "kit-status kit-status-error";
settingsWsStatusEl.setAttribute("role", "status");
settingsWsStatusEl.hidden = true;
wsCard.appendChild(settingsWsStatusEl);

const wsCardActions = document.createElement("div");
wsCardActions.className = "kit-settings-card-actions";

const settingsReconnectBtnEl = document.createElement("button");
settingsReconnectBtnEl.type = "button";
settingsReconnectBtnEl.className = "kit-btn";
settingsReconnectBtnEl.textContent = "Reconnect Workspace";
settingsReconnectBtnEl.hidden = true;

const settingsDisconnectBtnEl = document.createElement("button");
settingsDisconnectBtnEl.type = "button";
settingsDisconnectBtnEl.className = "kit-btn";
settingsDisconnectBtnEl.textContent = "Disconnect Workspace";
settingsDisconnectBtnEl.hidden = true;

wsCardActions.appendChild(settingsReconnectBtnEl);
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
displayCard.appendChild(themeField);
settingsDialog.body.appendChild(displayCard);

// Tooltip hover & focus visibility
function showWorktreeTooltip(): void {
  worktreeTooltipEl.hidden = false;
}

function hideWorktreeTooltip(): void {
  worktreeTooltipEl.hidden = true;
}

worktreeBtnEl.addEventListener("mouseenter", showWorktreeTooltip);
worktreeBtnEl.addEventListener("mouseleave", hideWorktreeTooltip);
worktreeBtnEl.addEventListener("focus", showWorktreeTooltip);
worktreeBtnEl.addEventListener("blur", hideWorktreeTooltip);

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

function formatBytes(bytes: number): string {
  if (typeof bytes !== "number" || bytes < 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatDockEnvelope(contextType: string): string {
  const lines: string[] = [`[${APP_NAME} · ${contextType}]`];
  const note = dockNoteEl.value.trim();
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
  if (state.workspace) {
    lines.push(`Context: workspace=${state.workspace}`);
  }
  return lines.join("\n");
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

function setSettingsWsError(text: string): void {
  if (!text) {
    settingsWsStatusEl.hidden = true;
    settingsWsStatusEl.textContent = "";
    return;
  }
  settingsWsStatusEl.textContent = text;
  settingsWsStatusEl.hidden = false;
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

// App-only wait tool bridge for Connect Workspace & Reconnect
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
  if (sc && sc.status === "bound" && sc.workspace) {
    return { status: "bound", payload: sc };
  }
  return { status: "pending" };
}

// Zone 3 Unbound Connect Workspace view via @danicat/mcp-app-kit-ui
let connectView: ConnectWorkspaceViewHandle<WorkspacePayload> | null = null;
let reconnectAbort: AbortController | null = null;

function mountConnectView(): void {
  connectView?.destroy();
  unboundMountEl.textContent = "";
  connectView = createConnectWorkspaceView<WorkspacePayload>({
    appName: APP_NAME,
    entrypointTool: ENTRYPOINT_TOOL,
    canSendMessage: state.canSendMessage,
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
  unboundMountEl.appendChild(connectView.element);
}

// Render UI
function render(): void {
  const isBound = Boolean(state.workspace);
  unboundMountEl.hidden = isBound;
  boundViewEl.hidden = !isBound;
  refreshBtnEl.disabled = !isBound;
  filterInputEl.disabled = !isBound;
  dockNoteEl.disabled = !isBound;

  if (!isBound) {
    workspaceTitleEl.textContent = APP_NAME;
    worktreeIndicatorEl.hidden = true;
    fileCountPillEl.textContent = "Unbound";
    fileCountPillEl.className = "kit-pill kit-pill-neutral";

    dockTargetEl.textContent = "Connect a workspace to browse files";
    dockAttachBtnEl.disabled = true;
    dockSendBtnEl.disabled = true;

    settingsWsPillEl.textContent = "Unbound";
    settingsWsPillEl.className = "kit-pill kit-pill-warning";
    settingsWsDetailEl.textContent = "Not connected to a workspace yet.";
    settingsWsPathEl.hidden = true;
    settingsReconnectBtnEl.hidden = true;
    settingsDisconnectBtnEl.hidden = true;
    return;
  }

  const parts = state.workspace.replace(/[\\/]+$/, "").split(/[\\/]/);
  const baseName = parts[parts.length - 1] || state.workspace;
  workspaceTitleEl.textContent = state.worktree.repo_name || baseName;

  const isLinked = state.worktree.kind === "linked";
  worktreeIndicatorEl.hidden = !isLinked;
  if (isLinked) {
    const branch = state.worktree.branch || "detached";
    worktreeTooltipEl.textContent = `Linked worktree: ${branch}`;
  }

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
  dockAttachBtnEl.disabled = !state.canUpdateContext;
  dockSendBtnEl.disabled = !state.canSendMessage;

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
  settingsWsPathEl.hidden = false;
  settingsReconnectBtnEl.hidden = !state.canSendMessage;
  settingsDisconnectBtnEl.hidden = false;
}

function applyBoundPayload(payload: WorkspacePayload): void {
  if (!payload.workspace) return;
  reconnectAbort?.abort();
  reconnectAbort = null;
  setStageError("");
  setSettingsWsError("");

  state.workspace = payload.workspace;
  state.worktree = payload.worktree ?? { kind: "none" };
  state.relPath = ".";
  state.selectedPath = payload.target ?? "";
  if (Array.isArray(payload.files)) {
    state.entries = payload.files;
    render();
  } else {
    render();
    void loadDirectory(".");
  }
}

function handleToolResult(params: { structuredContent?: unknown }): void {
  const sc = params.structuredContent as WorkspacePayload | undefined;
  if (!sc || typeof sc !== "object") return;
  if (sc.workspace && !sc.needs_workspace) {
    if (connectView && connectView.getState() !== "bound") {
      connectView.notifyExternalBound(sc);
    } else {
      applyBoundPayload(sc);
    }
  } else if (sc.needs_workspace) {
    state.workspace = "";
    state.entries = [];
    mountConnectView();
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

// Zone 1, 2, 3, 4 & Settings interactions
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

dockAttachBtnEl.addEventListener("click", async () => {
  if (!state.canUpdateContext || !state.workspace) return;
  setDockFeedback("", "");
  try {
    const text = formatDockEnvelope("Context");
    await app.updateModelContext({
      content: [{ type: "text", text }],
    });
    setDockFeedback("success", "Attached selection to model context.");
  } catch (err) {
    setDockFeedback("error", err instanceof Error ? err.message : "Could not attach context.");
  }
});

dockSendBtnEl.addEventListener("click", async () => {
  if (!state.canSendMessage || !state.workspace) return;
  setDockFeedback("", "");
  try {
    const text = formatDockEnvelope("Selection");
    const res = await app.sendMessage({
      role: "user",
      content: [{ type: "text", text }],
    });
    if (res.isError) {
      throw new Error("Host rejected the chat message.");
    }
    dockNoteEl.value = "";
    setDockFeedback("success", "Sent selection to chat.");
  } catch (err) {
    setDockFeedback("error", err instanceof Error ? err.message : "Could not send message.");
  }
});

settingsHiddenToggleEl.addEventListener("change", () => {
  state.includeHidden = settingsHiddenToggleEl.checked;
  if (state.workspace) {
    void loadDirectory(state.relPath);
  }
});

settingsThemeSelectEl.addEventListener("change", () => {
  const value = settingsThemeSelectEl.value;
  state.themeOverride = value === "light" || value === "dark" ? value : "host";
  const nextTheme = state.themeOverride === "host" ? state.hostTheme : state.themeOverride;
  applyTheme(nextTheme);
});

settingsReconnectBtnEl.addEventListener("click", async () => {
  if (!state.canSendMessage) return;
  reconnectAbort?.abort();
  const controller = new AbortController();
  reconnectAbort = controller;
  setSettingsWsError("");
  settingsReconnectBtnEl.disabled = true;
  settingsReconnectBtnEl.textContent = "Reconnecting...";

  try {
    const token = generateBindToken();
    const message = formatConnectMessage(APP_NAME, ENTRYPOINT_TOOL, token);
    const sendRes = await app.sendMessage({
      role: "user",
      content: [{ type: "text", text: message }],
    });
    if (sendRes.isError) {
      throw new Error("Could not send the reconnect request to chat.");
    }
    const payload = await waitForBindToken<WorkspacePayload>({
      token,
      callWaitTool: callWaitBindTool,
      signal: controller.signal,
    });
    applyBoundPayload(payload);
    settingsDialog.close();
  } catch (err) {
    if (!(err instanceof BindAbortedError)) {
      setSettingsWsError(err instanceof Error ? err.message : "Workspace reconnect failed.");
    }
  } finally {
    if (reconnectAbort === controller) {
      reconnectAbort = null;
    }
    settingsReconnectBtnEl.disabled = false;
    settingsReconnectBtnEl.textContent = "Reconnect Workspace";
  }
});

settingsDisconnectBtnEl.addEventListener("click", () => {
  reconnectAbort?.abort();
  reconnectAbort = null;
  state.workspace = "";
  state.relPath = ".";
  state.entries = [];
  state.selectedPath = "";
  state.filterQuery = "";
  filterInputEl.value = "";
  setDockFeedback("", "");
  setSettingsWsError("");
  settingsDialog.close();
  mountConnectView();
  render();
});

// Boot & host handshake via @danicat/mcp-app-kit-ui connectAndBindTheme + ext-apps App
async function init(): Promise<void> {
  mountConnectView();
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
      if (!state.workspace) {
        if (connectView) {
          connectView.setCanSendMessage(state.canSendMessage);
        } else {
          mountConnectView();
        }
      }
      render();
    }
  } catch {
    render();
  }
}

void init();
