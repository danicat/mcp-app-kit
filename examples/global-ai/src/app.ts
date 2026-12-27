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
  AuthSetupController,
  applyThemePreference,
  connectAndBindTheme,
  createConfigureAISupportDialog,
  createFormModal,
  createModelSelector,
  createSettingsDialog,
  getDefaultModalStack,
  initKitTooltips,
  showToast,
  type AuthBackend,
  type AuthStatusSnapshot,
  type ModelTestResult,
  type SettingsScope,
  type ThemeBindingHandle,
  type ThemePreference,
} from "@danicat/mcp-app-kit-ui";

interface ServerAuthStatus {
  configured?: boolean;
  backend?: string;
  source?: string;
  project?: string;
  location?: string;
  detail?: string;
}

interface ServerSettingsPayload {
  env_path?: string;
  env_exists?: boolean;
  auth?: ServerAuthStatus;
}

interface ServerPreferencesSnapshot {
  defaults?: Record<string, unknown>;
  global?: Record<string, unknown>;
  workspace?: Record<string, unknown>;
  effective?: Record<string, unknown>;
  overrides?: string[];
  workspace_bound?: boolean;
}

interface ServerSaveModelOutput {
  model?: string;
  scope?: string;
  reset?: boolean;
  preferences?: ServerPreferencesSnapshot;
}

interface ServerTestModelOutput {
  ok?: boolean;
  model?: string;
  latency_ms?: number;
  message?: string;
}

interface JobLogEntry {
  timestamp?: string;
  message?: string;
}

interface JobSnapshot {
  id: string;
  kind?: string;
  state: string;
  started_at?: string;
  finished_at?: string;
  error?: string;
  result?: unknown;
  logs?: JobLogEntry[];
  dropped_logs?: number;
}

interface ToolResultLike {
  isError?: boolean;
  content?: Array<{ type?: string; text?: string }>;
  structuredContent?: Record<string, unknown>;
}

const POLL_INTERVAL_MS = 400;
const DEFAULT_JOB_STEPS = 8;
const DEFAULT_AI_MODEL = "gemini-helium";
const AI_MODEL_KEY = "ai_model";

function isAuthBackend(value: unknown): value is AuthBackend {
  return value === "gemini_enterprise" || value === "gemini_api" || value === "none";
}

function toAuthStatusSnapshot(
  payload: ServerSettingsPayload | undefined,
  fallback: AuthStatusSnapshot,
): AuthStatusSnapshot {
  if (!payload || typeof payload !== "object") {
    return fallback;
  }
  const auth = payload.auth ?? {};
  const backend: AuthBackend = isAuthBackend(auth.backend) ? auth.backend : fallback.backend;
  return {
    configured: Boolean(auth.configured),
    backend,
    envPath:
      typeof payload.env_path === "string" && payload.env_path.length > 0
        ? payload.env_path
        : fallback.envPath,
    envExists:
      typeof payload.env_exists === "boolean" ? payload.env_exists : fallback.envExists,
    source: typeof auth.source === "string" ? auth.source : undefined,
    project: typeof auth.project === "string" ? auth.project : fallback.project,
    location:
      typeof auth.location === "string" && auth.location.length > 0
        ? auth.location
        : fallback.location ?? "global",
    detail:
      typeof auth.detail === "string" && auth.detail.length > 0
        ? auth.detail
        : fallback.detail,
  };
}

function extractToolText(result: ToolResultLike | undefined): string {
  if (!result || !Array.isArray(result.content)) {
    return "";
  }
  return result.content
    .filter((item) => item && item.type === "text" && typeof item.text === "string")
    .map((item) => item.text ?? "")
    .join("\n")
    .trim();
}

function describeAuthPill(status: AuthStatusSnapshot): { label: string; tone: string } {
  if (status.configured && status.backend === "gemini_enterprise") {
    return { label: "Enterprise / ADC", tone: "success" };
  }
  if (status.configured && status.backend === "gemini_api") {
    return { label: "API Key", tone: "success" };
  }
  return { label: "Not configured", tone: "warning" };
}

function describeJobPill(job: JobSnapshot | null): { label: string; tone: string } {
  if (!job) {
    return { label: "Idle", tone: "neutral" };
  }
  switch (job.state) {
    case "running":
      return { label: "Running", tone: "warning" };
    case "succeeded":
      return { label: "Succeeded", tone: "success" };
    case "cancelled":
      return { label: "Cancelled", tone: "neutral" };
    case "failed":
      return { label: "Failed", tone: "danger" };
    default:
      return { label: job.state || "Idle", tone: "neutral" };
  }
}

function formatLogLines(logs: JobLogEntry[] | undefined): string {
  if (!Array.isArray(logs) || logs.length === 0) {
    return "Waiting for job output...";
  }
  return logs
    .map((entry) => {
      const ts = entry.timestamp ? new Date(entry.timestamp).toLocaleTimeString() : "--:--:--";
      return `[${ts}] ${entry.message ?? ""}`;
    })
    .join("\n");
}

function requireElement<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) {
    throw new Error(`Missing required element #${id}`);
  }
  return el as T;
}

function bootstrap(): void {
  // Initialize managed top-layer Shadow-DOM tooltips for [data-kit-tooltip] controls.
  initKitTooltips();

  const headerAuthPill = requireElement<HTMLSpanElement>("header-auth-pill");
  const openSettingsBtn = requireElement<HTMLButtonElement>("open-settings-btn");
  const workspaceAuthSummary = requireElement<HTMLParagraphElement>("workspace-auth-summary");
  const btnWorkspaceSettings = requireElement<HTMLButtonElement>("btn-workspace-settings");
  const jobStatePill = requireElement<HTMLSpanElement>("job-state-pill");
  const jobTaskInput = requireElement<HTMLInputElement>("job-task-input");
  const btnNewTask = requireElement<HTMLButtonElement>("btn-new-task");
  const btnStartJob = requireElement<HTMLButtonElement>("btn-start-job");
  const btnCancelJob = requireElement<HTMLButtonElement>("btn-cancel-job");
  const jobFeedbackEl = requireElement<HTMLDivElement>("job-feedback");
  const jobIdLabel = requireElement<HTMLSpanElement>("job-id-label");
  const jobLogCount = requireElement<HTMLSpanElement>("job-log-count");
  const jobLogViewer = requireElement<HTMLPreElement>("job-log-viewer");
  const recentJobsSection = requireElement<HTMLDivElement>("recent-jobs-section");
  const recentJobsList = requireElement<HTMLDivElement>("recent-jobs-list");

  const app = new App(
    { name: "global-ai-example", version: "0.1.0" },
    {},
    { autoResize: false },
  );

  const modalStack = getDefaultModalStack();
  const isHosted = window.parent !== null && window.parent !== window;
  let connected = false;
  let activeJobId: string | null = null;
  let activeJob: JobSnapshot | null = null;
  let jobSummaries: JobSnapshot[] = [];
  const lastObservedJobState = new Map<string, string>();
  let jobFeedback: { kind: "idle" | "info" | "success" | "error"; message: string } = {
    kind: "idle",
    message: "",
  };
  let pollTimer: number | null = null;
  let pollInFlight = false;

  // Interactive workspace preferences managed atomically inside Pattern A Settings
  let themePreference: ThemePreference = "system";
  let draftThemePreference: ThemePreference = "system";
  let themeBinding: ThemeBindingHandle | null = null;
  let defaultJobSteps = DEFAULT_JOB_STEPS;
  let draftJobSteps = DEFAULT_JOB_STEPS;
  let autoScrollLogs = true;
  let draftAutoScrollLogs = true;

  function applyLiveTheme(next: ThemePreference): void {
    if (themeBinding) {
      themeBinding.setPreference(next);
    } else {
      applyThemePreference(next);
    }
  }

  const initialStatus: AuthStatusSnapshot = {
    configured: false,
    backend: "none",
    envPath: "Pending host connection...",
    envExists: false,
    project: "",
    location: "global",
    detail: "App AI is not configured yet. Non-AI features work immediately.",
  };

  async function callAppTool(
    name: string,
    args: Record<string, unknown> = {},
  ): Promise<ToolResultLike> {
    if (!connected) {
      throw new Error("Host connection is unavailable outside an MCP Apps host.");
    }
    const result = (await app.callServerTool({
      name,
      arguments: args,
    })) as ToolResultLike;
    return result;
  }

  // Lazy AI Auth: starts closed (`open: false`, `allowDismiss: true`) so non-AI UI works on frame 1.
  const authController: AuthSetupController = new AuthSetupController({
    status: initialStatus,
    bridge: {
      configureEnterpriseAuth: async ({ project, location }) => {
        const result = await callAppTool("app_configure_enterprise_auth", {
          project,
          location,
        });
        if (result.isError) {
          throw new Error(extractToolText(result) || "Could not save Enterprise settings.");
        }
        const status = toAuthStatusSnapshot(
          result.structuredContent as ServerSettingsPayload | undefined,
          authController.getSnapshot().status,
        );
        return {
          status,
          message: "Saved project and location. Select Test to verify access.",
        };
      },
      refreshAuth: async ({ expected_backend }) => {
        const result = await callAppTool("app_refresh_auth", {
          expected_backend,
        });
        if (result.isError) {
          const message = extractToolText(result) || "Authentication verification failed.";
          let latest: AuthStatusSnapshot = authController.getSnapshot().status;
          try {
            const settingsRes = await callAppTool("app_get_settings");
            if (!settingsRes.isError && settingsRes.structuredContent) {
              latest = toAuthStatusSnapshot(
                settingsRes.structuredContent as ServerSettingsPayload,
                latest,
              );
            }
          } catch {
            // Keep last known status when follow-up settings fetch fails.
          }
          return {
            ok: false,
            status: latest,
            message,
          };
        }
        const status = toAuthStatusSnapshot(
          result.structuredContent as ServerSettingsPayload | undefined,
          authController.getSnapshot().status,
        );
        return {
          ok: true,
          status,
          message:
            expected_backend === "gemini_enterprise"
              ? "Connection verified. Select Continue to proceed."
              : "API key verified. Select Continue to proceed.",
        };
      },
    },
    onContinue: () => {
      syncShell();
    },
    onDismiss: () => {
      syncShell();
    },
  });

  // Mount Shadow-DOM-isolated Lazy App AI modal <dialog closedby="any">
  const authDialog = createConfigureAISupportDialog({
    controller: authController,
    mountParent: document.body,
  });

  function openConfigureAppAI(reason?: string): void {
    const current = authController.getSnapshot().status;
    void authDialog.openConfigureAISupport({
      tab: current.backend === "gemini_api" ? "api_key" : "enterprise",
      reason,
    });
  }

  let pendingServerPrefs: ServerPreferencesSnapshot | null = null;

  // Mount Shadow-DOM-isolated Pattern A transactional Settings <dialog closedby="any">
  const settings = createSettingsDialog({
    title: "Settings",
    mountParent: null,
    modalStack,
    transactional: true,
    onConfigureAuth: () => openConfigureAppAI(),
    themePreview: {
      getCurrent: () => themePreference,
      apply: (pref) => applyLiveTheme(pref),
    },
    onOpen: () => {
      if (pendingServerPrefs) {
        const queued = pendingServerPrefs;
        pendingServerPrefs = null;
        applyServerPreferences(queued, true);
      } else {
        modelSelector.revert();
      }
      resetDraftPreferencesToCommitted();
    },
    onDiscard: () => {
      modelSelector.revert();
      if (pendingServerPrefs) {
        const queued = pendingServerPrefs;
        pendingServerPrefs = null;
        applyServerPreferences(queued, true);
      }
      resetDraftPreferencesToCommitted();
    },
    onSave: async () => {
      const modelDirty = modelSelector.isDirty();
      const nextModel = modelSelector.getModelId();
      if (modelDirty) {
        if (!modelSelector.canSave()) {
          throw new Error(
            modelSelector.isValid()
              ? `Run Test to verify ${nextModel} before saving.`
              : "Enter a valid model ID before saving.",
          );
        }
        const scope = settings.getScope();
        if (connected) {
          const res = await callAppTool("save_ai_model", {
            model: nextModel,
            scope,
          });
          if (res.isError) {
            throw new Error(extractToolText(res) || `Could not save model ${nextModel}.`);
          }
          const out = res.structuredContent as ServerSaveModelOutput | undefined;
          if (out?.preferences) {
            applyServerPreferences(out.preferences, true);
          }
        }
        modelSelector.markSaved(nextModel);
      }

      themePreference = draftThemePreference;
      defaultJobSteps = draftJobSteps;
      autoScrollLogs = draftAutoScrollLogs;
      applyLiveTheme(themePreference);

      showToast({
        id: "settings-saved",
        tone: "success",
        title: "Settings saved",
        message: modelDirty
          ? `Saved preferences and model ${nextModel}.`
          : "Updated workspace preferences.",
      });
    },
  });
  document.body.appendChild(settings.element);

  function extractStringSetting(
    record: Record<string, unknown> | undefined,
    key: string,
  ): string | undefined {
    const value = record?.[key];
    return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
  }

  function applyServerPreferences(
    prefs: ServerPreferencesSnapshot | undefined,
    force = false,
  ): void {
    if (!prefs || typeof prefs !== "object") {
      return;
    }
    if (!force && settings.dialog.open && modelSelector.isDirty()) {
      pendingServerPrefs = prefs;
      return;
    }
    pendingServerPrefs = null;
    const defaultModel = extractStringSetting(prefs.defaults, AI_MODEL_KEY) ?? DEFAULT_AI_MODEL;
    const globalModel = extractStringSetting(prefs.global, AI_MODEL_KEY);
    const workspaceModel = extractStringSetting(prefs.workspace, AI_MODEL_KEY);
    const workspaceBound = Boolean(prefs.workspace_bound);
    const workspaceOverridden =
      workspaceBound &&
      (Array.isArray(prefs.overrides)
        ? prefs.overrides.includes(AI_MODEL_KEY)
        : Boolean(workspaceModel));
    modelSelector.setSnapshot({
      defaultModel,
      globalModel,
      workspaceModel,
      workspaceBound,
      workspaceOverridden,
    });
  }

  function syncSettingsDirtyState(): void {
    const modelDirty = modelSelector.isDirty();
    const prefsDirty =
      draftThemePreference !== themePreference ||
      draftJobSteps !== defaultJobSteps ||
      draftAutoScrollLogs !== autoScrollLogs;
    settings.setDirty(modelDirty || prefsDirty);
    if (modelDirty && !modelSelector.canSave()) {
      settings.setSaveDisabled(
        true,
        modelSelector.isValid()
          ? "Select Test to verify the modified model ID before saving."
          : "Enter a valid model ID.",
      );
    } else {
      settings.setSaveDisabled(false);
    }
  }

  // Mount Shared App AI Model Picker in Pattern A form mode (zero presets, no duplicate Save button)
  const modelSelector = createModelSelector({
    title: "App AI Model",
    mode: "form",
    defaultModel: DEFAULT_AI_MODEL,
    description:
      "Enter any model ID. Select Test to verify the exact model before saving (zero fallback).",
    scope: settings.getScope(),
    onChange: () => {
      syncSettingsDirtyState();
    },
    onTest: async (modelId: string): Promise<ModelTestResult> => {
      const res = await callAppTool("test_ai_model", {
        model: modelId,
      });
      if (res.isError) {
        return {
          ok: false,
          message: extractToolText(res) || `Model test failed for ${modelId}.`,
        };
      }
      const out = res.structuredContent as ServerTestModelOutput | undefined;
      return {
        ok: Boolean(out?.ok),
        latencyMs: typeof out?.latency_ms === "number" ? out.latency_ms : undefined,
        message:
          typeof out?.message === "string" && out.message.trim().length > 0
            ? out.message
            : extractToolText(res) || `Verified ${modelId}.`,
      };
    },
    onResetWorkspaceOverride: async () => {
      const res = await callAppTool("save_ai_model", {
        scope: "workspace",
        reset: true,
      });
      if (res.isError) {
        throw new Error(extractToolText(res) || "Could not reset workspace model override.");
      }
      const out = res.structuredContent as ServerSaveModelOutput | undefined;
      if (out?.preferences) {
        applyServerPreferences(out.preferences);
      }
    },
  });

  // Build interactive Workspace Preferences card inside settings.body (slotted into Shadow DOM)
  const prefsCard = document.createElement("section");
  prefsCard.className = "kit-settings-card";
  prefsCard.setAttribute("aria-label", "Workspace Preferences");

  const prefsHeader = document.createElement("div");
  prefsHeader.className = "kit-settings-card-header";
  const prefsTitle = document.createElement("h3");
  prefsTitle.className = "kit-settings-card-title";
  prefsTitle.textContent = "Workspace Preferences";
  prefsHeader.appendChild(prefsTitle);
  prefsCard.appendChild(prefsHeader);

  const prefsList = document.createElement("div");
  prefsList.className = "pref-list";

  // 1. Theme override segmented control (live preview via Pattern A Settings, reverts on Cancel/Discard)
  const themeRow = document.createElement("div");
  themeRow.className = "pref-row";
  const themeLabelStack = document.createElement("div");
  themeLabelStack.className = "pref-label-stack";
  const themeLabel = document.createElement("span");
  themeLabel.id = "pref-theme-label";
  themeLabel.className = "pref-label";
  themeLabel.textContent = "Appearance";
  const themeHint = document.createElement("p");
  themeHint.className = "pref-hint";
  themeHint.textContent = "Follow the host theme or preview Light or Dark mode before saving.";
  themeLabelStack.appendChild(themeLabel);
  themeLabelStack.appendChild(themeHint);

  const themeSegmented = document.createElement("div");
  themeSegmented.className = "pref-segmented";
  themeSegmented.setAttribute("role", "group");
  themeSegmented.setAttribute("aria-labelledby", "pref-theme-label");

  const themeButtons = new Map<ThemePreference, HTMLButtonElement>();
  const themeOptions: ReadonlyArray<{ value: ThemePreference; label: string; id: string }> = [
    { value: "system", label: "System", id: "pref-theme-system" },
    { value: "light", label: "Light", id: "pref-theme-light" },
    { value: "dark", label: "Dark", id: "pref-theme-dark" },
  ];

  function renderDraftThemeButtons(active: ThemePreference): void {
    for (const [val, btn] of themeButtons) {
      btn.setAttribute("aria-pressed", String(val === active));
    }
  }

  for (const option of themeOptions) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.id = option.id;
    btn.className = "pref-segment-btn";
    btn.textContent = option.label;
    btn.setAttribute("aria-pressed", String(option.value === draftThemePreference));
    btn.addEventListener("click", () => {
      draftThemePreference = option.value;
      renderDraftThemeButtons(option.value);
      settings.previewTheme(option.value);
      syncSettingsDirtyState();
    });
    themeButtons.set(option.value, btn);
    themeSegmented.appendChild(btn);
  }

  themeRow.appendChild(themeLabelStack);
  themeRow.appendChild(themeSegmented);
  prefsList.appendChild(themeRow);

  // 2. Default background job steps selector
  const stepsRow = document.createElement("div");
  stepsRow.className = "pref-row";
  const stepsLabelStack = document.createElement("div");
  stepsLabelStack.className = "pref-label-stack";
  const stepsLabel = document.createElement("label");
  stepsLabel.className = "pref-label";
  stepsLabel.htmlFor = "pref-job-steps";
  stepsLabel.textContent = "Default job steps";
  const stepsHint = document.createElement("p");
  stepsHint.className = "pref-hint";
  stepsHint.textContent = "Number of progress steps executed by Start Job.";
  stepsLabelStack.appendChild(stepsLabel);
  stepsLabelStack.appendChild(stepsHint);

  const stepsSelect = document.createElement("select");
  stepsSelect.id = "pref-job-steps";
  stepsSelect.className = "kit-input pref-select";
  for (const item of [
    { value: 4, label: "Quick (4 steps)" },
    { value: 8, label: "Standard (8 steps)" },
    { value: 16, label: "Thorough (16 steps)" },
  ]) {
    const opt = document.createElement("option");
    opt.value = String(item.value);
    opt.textContent = item.label;
    opt.selected = item.value === defaultJobSteps;
    stepsSelect.appendChild(opt);
  }
  stepsSelect.addEventListener("change", () => {
    const parsed = Number(stepsSelect.value);
    if (Number.isInteger(parsed) && parsed >= 1 && parsed <= 50) {
      draftJobSteps = parsed;
      syncSettingsDirtyState();
    }
  });

  stepsRow.appendChild(stepsLabelStack);
  stepsRow.appendChild(stepsSelect);
  prefsList.appendChild(stepsRow);

  // 3. Auto-scroll job logs toggle
  const autoScrollRow = document.createElement("label");
  autoScrollRow.className = "pref-toggle-row";
  autoScrollRow.htmlFor = "pref-autoscroll";
  const autoScrollStack = document.createElement("div");
  autoScrollStack.className = "pref-label-stack";
  const autoScrollTitle = document.createElement("span");
  autoScrollTitle.className = "pref-label";
  autoScrollTitle.textContent = "Auto-scroll job logs";
  const autoScrollHint = document.createElement("p");
  autoScrollHint.className = "pref-hint";
  autoScrollHint.textContent = "Keep the latest log line visible while jobs stream.";
  autoScrollStack.appendChild(autoScrollTitle);
  autoScrollStack.appendChild(autoScrollHint);

  const autoScrollInput = document.createElement("input");
  autoScrollInput.id = "pref-autoscroll";
  autoScrollInput.type = "checkbox";
  autoScrollInput.className = "pref-checkbox";
  autoScrollInput.checked = autoScrollLogs;
  autoScrollInput.addEventListener("change", () => {
    draftAutoScrollLogs = autoScrollInput.checked;
    syncSettingsDirtyState();
  });

  autoScrollRow.appendChild(autoScrollStack);
  autoScrollRow.appendChild(autoScrollInput);
  prefsList.appendChild(autoScrollRow);

  prefsCard.appendChild(prefsList);

  function resetDraftPreferencesToCommitted(): void {
    draftThemePreference = themePreference;
    draftJobSteps = defaultJobSteps;
    draftAutoScrollLogs = autoScrollLogs;
    renderDraftThemeButtons(themePreference);
    stepsSelect.value = String(defaultJobSteps);
    autoScrollInput.checked = autoScrollLogs;
    syncSettingsDirtyState();
  }

  // Credentials File info card inside settings.body
  const envPathCard = document.createElement("section");
  envPathCard.className = "kit-settings-card";
  envPathCard.setAttribute("aria-label", "Credentials File");
  const envPathHeader = document.createElement("div");
  envPathHeader.className = "kit-settings-card-header";
  const envPathTitle = document.createElement("h3");
  envPathTitle.className = "kit-settings-card-title";
  envPathTitle.textContent = "Credentials File";
  envPathHeader.appendChild(envPathTitle);
  const envPathCode = document.createElement("code");
  envPathCode.className = "kit-code";
  envPathCode.textContent = initialStatus.envPath;
  envPathCard.appendChild(envPathHeader);
  envPathCard.appendChild(envPathCode);

  settings.body.appendChild(modelSelector.element);
  settings.body.appendChild(prefsCard);
  settings.body.appendChild(envPathCard);

  // Stacked Form Modal for creating a new background task (defaultChecked: false on Run immediately)
  const newTaskField = document.createElement("div");
  newTaskField.className = "kit-field";
  const newTaskLabel = document.createElement("label");
  newTaskLabel.className = "kit-label";
  newTaskLabel.htmlFor = "new-task-description";
  newTaskLabel.textContent = "Task description";
  const newTaskInput = document.createElement("input");
  newTaskInput.id = "new-task-description";
  newTaskInput.className = "kit-input";
  newTaskInput.type = "text";
  newTaskInput.placeholder = "e.g. Audit workspace notes";
  newTaskInput.autocomplete = "off";
  newTaskField.appendChild(newTaskLabel);
  newTaskField.appendChild(newTaskInput);

  const newTaskStepsField = document.createElement("div");
  newTaskStepsField.className = "kit-field";
  const newTaskStepsLabel = document.createElement("label");
  newTaskStepsLabel.className = "kit-label";
  newTaskStepsLabel.htmlFor = "new-task-steps";
  newTaskStepsLabel.textContent = "Progress steps";
  const newTaskStepsSelect = document.createElement("select");
  newTaskStepsSelect.id = "new-task-steps";
  newTaskStepsSelect.className = "kit-input";
  for (const item of [
    { value: 4, label: "Quick (4 steps)" },
    { value: 8, label: "Standard (8 steps)" },
    { value: 16, label: "Thorough (16 steps)" },
  ]) {
    const opt = document.createElement("option");
    opt.value = String(item.value);
    opt.textContent = item.label;
    opt.selected = item.value === defaultJobSteps;
    newTaskStepsSelect.appendChild(opt);
  }
  newTaskStepsField.appendChild(newTaskStepsLabel);
  newTaskStepsField.appendChild(newTaskStepsSelect);

  const newTaskModal = createFormModal({
    id: "new-task-modal",
    title: "New Task",
    mode: "add",
    stack: modalStack,
    runImmediately: {
      label: "Run immediately",
      hint: "Start streaming logs as soon as the task is added.",
      defaultChecked: false,
    },
    onOpen: () => {
      newTaskInput.value = "";
      newTaskStepsSelect.value = String(defaultJobSteps);
      newTaskModal.setRunImmediatelyChecked(false);
      newTaskModal.setError(null);
      window.setTimeout(() => newTaskInput.focus(), 0);
    },
    onSubmit: ({ runImmediately }) => {
      const nextTask = newTaskInput.value.trim();
      if (!nextTask) {
        throw new Error("Enter a task description.");
      }
      const parsedSteps = Number(newTaskStepsSelect.value);
      if (Number.isInteger(parsedSteps) && parsedSteps >= 1 && parsedSteps <= 50) {
        defaultJobSteps = parsedSteps;
        stepsSelect.value = String(parsedSteps);
      }
      jobTaskInput.value = nextTask;
      showToast({
        id: "new-task-added",
        tone: "info",
        title: "Task added",
        message: runImmediately
          ? `Added "${nextTask}" and starting now.`
          : `Added "${nextTask}". Select Start Job when ready.`,
        actions: runImmediately
          ? undefined
          : [
              {
                label: "Start Job",
                primary: true,
                onClick: (dismiss) => {
                  dismiss();
                  void startJob();
                },
              },
            ],
      });
      if (runImmediately) {
        void startJob();
      }
    },
  });
  newTaskModal.body.appendChild(newTaskField);
  newTaskModal.body.appendChild(newTaskStepsField);

  function renderSettingsModal(status: AuthStatusSnapshot): void {
    settings.setAuthStatus(status, () => openConfigureAppAI());
    envPathCode.textContent = status.envPath || "Pending host connection...";
  }

  function syncShell(): void {
    const snap = authController.getSnapshot();
    const authPill = describeAuthPill(snap.status);

    headerAuthPill.className = `kit-pill kit-pill-${authPill.tone}`;
    headerAuthPill.textContent = authPill.label;

    workspaceAuthSummary.textContent =
      snap.status.detail ||
      (snap.status.configured
        ? "App AI credentials ready."
        : "App AI is not configured yet. Non-AI features work immediately.");
    renderSettingsModal(snap.status);
  }

  function renderJobs(): void {
    const jobPill = describeJobPill(activeJob);
    jobStatePill.className = `kit-pill kit-pill-${jobPill.tone}`;
    jobStatePill.textContent = jobPill.label;

    const isRunning = activeJob?.state === "running";
    btnStartJob.disabled = isRunning;
    btnCancelJob.disabled = !activeJob || !isRunning;

    if (jobFeedback.kind === "idle" || !jobFeedback.message) {
      jobFeedbackEl.hidden = true;
      jobFeedbackEl.textContent = "";
    } else {
      jobFeedbackEl.hidden = false;
      jobFeedbackEl.className = `kit-status kit-status-${jobFeedback.kind}`;
      jobFeedbackEl.textContent = jobFeedback.message;
    }

    if (activeJob) {
      const droppedSuffix =
        activeJob.dropped_logs && activeJob.dropped_logs > 0
          ? ` (${activeJob.dropped_logs} dropped)`
          : "";
      const logCount = Array.isArray(activeJob.logs) ? activeJob.logs.length : 0;
      jobIdLabel.textContent = `${activeJob.kind || "Background job"} (${activeJob.id})`;
      jobLogCount.textContent = `${logCount} line${logCount === 1 ? "" : "s"}${droppedSuffix}`;
      jobLogViewer.textContent = formatLogLines(activeJob.logs);
      if (autoScrollLogs) {
        jobLogViewer.scrollTop = jobLogViewer.scrollHeight;
      }
    } else {
      jobIdLabel.textContent = "No job selected";
      jobLogCount.textContent = "0 lines";
      jobLogViewer.textContent =
        "Select Start Job to run a cancellable background task and stream its logs here.";
    }

    recentJobsList.textContent = "";
    if (jobSummaries.length > 0) {
      recentJobsSection.hidden = false;
      for (const summary of jobSummaries) {
        const itemBtn = document.createElement("button");
        itemBtn.type = "button";
        itemBtn.className = "job-history-item";
        if (summary.id === activeJobId) {
          itemBtn.setAttribute("aria-current", "true");
        }
        const label = document.createElement("span");
        label.className = "job-history-label";
        label.textContent = `${summary.kind || "Job"} (${summary.id})`;

        const pill = document.createElement("span");
        const meta = describeJobPill(summary);
        pill.className = `kit-pill kit-pill-${meta.tone}`;
        pill.textContent = meta.label;

        itemBtn.appendChild(label);
        itemBtn.appendChild(pill);
        itemBtn.addEventListener("click", () => {
          activeJobId = summary.id;
          void pollJobs();
        });
        recentJobsList.appendChild(itemBtn);
      }
    } else {
      recentJobsSection.hidden = true;
    }
  }

  function applyServerSettings(payload: ServerSettingsPayload | undefined): void {
    if (!payload || typeof payload !== "object") {
      return;
    }
    const prev = authController.getSnapshot();
    const nextStatus = toAuthStatusSnapshot(payload, prev.status);
    authController.receiveStatusUpdate(nextStatus);
  }

  function stopPolling(): void {
    if (pollTimer !== null) {
      window.clearInterval(pollTimer);
      pollTimer = null;
    }
  }

  function ensurePolling(): void {
    const anyRunning =
      activeJob?.state === "running" ||
      jobSummaries.some((summary) => summary.state === "running");
    if (anyRunning && pollTimer === null) {
      pollTimer = window.setInterval(() => {
        void pollJobs();
      }, POLL_INTERVAL_MS);
    } else if (!anyRunning) {
      stopPolling();
    }
  }

  function notifyJobTransition(snap: JobSnapshot): void {
    const prev = lastObservedJobState.get(snap.id);
    lastObservedJobState.set(snap.id, snap.state);
    if (prev !== "running" || snap.state === "running") {
      return;
    }
    const label = snap.kind || snap.id;
    if (snap.state === "succeeded") {
      const lineCount = Array.isArray(snap.logs) ? snap.logs.length : 0;
      showToast({
        id: `job-${snap.id}`,
        tone: "success",
        title: "Job completed",
        message: `Finished "${label}" (${lineCount} log line${lineCount === 1 ? "" : "s"}).`,
        actions: [
          {
            label: "View logs",
            onClick: (dismiss) => {
              jobLogViewer.scrollIntoView?.({ block: "nearest" });
              dismiss();
            },
          },
        ],
      });
    } else if (snap.state === "failed") {
      showToast({
        id: `job-${snap.id}`,
        tone: "danger",
        title: "Job failed",
        message: snap.error?.trim() || `Background job "${label}" failed.`,
        actions: [
          {
            label: "Retry",
            primary: true,
            onClick: (dismiss) => {
              dismiss();
              void startJob();
            },
          },
        ],
      });
    } else if (snap.state === "cancelled") {
      showToast({
        id: `job-${snap.id}`,
        tone: "warning",
        title: "Job cancelled",
        message: `Cancelled "${label}".`,
      });
    }
  }

  function showJobErrorToast(message: string): void {
    showToast({
      id: "job-error",
      tone: "danger",
      title: "Background job error",
      message,
      actions: [
        {
          label: "Open Settings",
          onClick: (dismiss) => {
            dismiss();
            settings.open();
          },
        },
      ],
    });
  }

  async function pollJobs(): Promise<void> {
    if (!connected || pollInFlight) {
      return;
    }
    pollInFlight = true;
    try {
      // Poll app_list_jobs for log-free summaries and app_job_status for full active job logs.
      const listRes = await callAppTool("app_list_jobs");
      if (listRes.isError) {
        throw new Error(extractToolText(listRes) || "Failed to list background jobs.");
      }
      const listed = (listRes.structuredContent as { jobs?: JobSnapshot[] } | undefined)?.jobs;
      jobSummaries = Array.isArray(listed) ? listed : [];
      for (const summary of jobSummaries) {
        if (summary.id !== activeJobId) {
          notifyJobTransition(summary);
        }
      }

      if (!activeJobId && jobSummaries.length > 0) {
        activeJobId = jobSummaries[0].id;
      }

      if (activeJobId) {
        const statusRes = await callAppTool("app_job_status", { id: activeJobId });
        if (statusRes.isError) {
          throw new Error(extractToolText(statusRes) || "Failed to read job status.");
        }
        const snap = statusRes.structuredContent as unknown as JobSnapshot | undefined;
        if (snap && typeof snap.id === "string") {
          activeJob = snap;
          notifyJobTransition(snap);
        }
      }

      renderJobs();
      ensurePolling();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      jobFeedback = {
        kind: "error",
        message: msg,
      };
      showJobErrorToast(msg);
      renderJobs();
      stopPolling();
    } finally {
      pollInFlight = false;
    }
  }

  async function startJob(): Promise<void> {
    // Lazy App AI auth: prompt on demand only when clicking an App AI feature without credentials.
    const verified = await authDialog.ensureAIAuth({
      reason: "Configure App AI to run background AI jobs.",
    });
    if (!verified) {
      // User cancelled cleanly back to non-AI mode.
      return;
    }

    const task = jobTaskInput.value.trim() || "Summarize workspace insights";
    jobFeedback = { kind: "info", message: `Starting "${task}"...` };
    renderJobs();
    try {
      const res = await callAppTool("app_start_job", {
        task,
        steps: defaultJobSteps,
        step_delay_ms: 450,
      });
      if (res.isError) {
        throw new Error(extractToolText(res) || "Could not start background job.");
      }
      const started = res.structuredContent as unknown as JobSnapshot | undefined;
      if (started && typeof started.id === "string") {
        activeJobId = started.id;
        activeJob = started;
        lastObservedJobState.set(started.id, started.state);
      }
      jobFeedback = { kind: "idle", message: "" };
      renderJobs();
      ensurePolling();
      await pollJobs();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      jobFeedback = {
        kind: "error",
        message: msg,
      };
      showJobErrorToast(msg);
      renderJobs();
    }
  }

  async function cancelActiveJob(): Promise<void> {
    if (!activeJobId) {
      return;
    }
    jobFeedback = { kind: "info", message: `Cancelling ${activeJobId}...` };
    renderJobs();
    try {
      const res = await callAppTool("app_cancel_job", { id: activeJobId });
      if (res.isError) {
        throw new Error(extractToolText(res) || "Could not cancel background job.");
      }
      const snap = res.structuredContent as unknown as JobSnapshot | undefined;
      if (snap && typeof snap.id === "string") {
        activeJob = snap;
      }
      jobFeedback = { kind: "info", message: `Cancellation requested for ${activeJobId}.` };
      renderJobs();
      ensurePolling();
      await pollJobs();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      jobFeedback = {
        kind: "error",
        message: msg,
      };
      showJobErrorToast(msg);
      renderJobs();
    }
  }

  authController.subscribe(() => {
    syncShell();
  });

  openSettingsBtn.addEventListener("click", () => {
    settings.open();
  });
  btnWorkspaceSettings.addEventListener("click", () => {
    settings.open();
  });
  btnNewTask.addEventListener("click", () => {
    newTaskModal.open();
  });
  btnStartJob.addEventListener("click", () => {
    void startJob();
  });
  btnCancelJob.addEventListener("click", () => {
    void cancelActiveJob();
  });

  // Register one-shot toolresult listener BEFORE connecting to avoid missing launch payloads.
  app.addEventListener("toolresult", (params) => {
    const structured = (params as ToolResultLike | undefined)?.structuredContent;
    if (!structured) {
      return;
    }
    if ("settings" in structured && structured.settings) {
      applyServerSettings(structured.settings as ServerSettingsPayload);
    }
    if ("preferences" in structured && structured.preferences) {
      applyServerPreferences(structured.preferences as ServerPreferencesSnapshot);
    }
    if ("jobs" in structured && Array.isArray(structured.jobs)) {
      jobSummaries = structured.jobs as JobSnapshot[];
      for (const summary of jobSummaries) {
        lastObservedJobState.set(summary.id, summary.state);
      }
      if (!activeJobId && jobSummaries.length > 0) {
        activeJobId = jobSummaries[0].id;
      }
      renderJobs();
      ensurePolling();
    }
  });

  app.onteardown = async () => {
    stopPolling();
    return {};
  };

  window.addEventListener("beforeunload", () => {
    stopPolling();
  });

  syncShell();
  renderJobs();

  void connectAndBindTheme(app, {
    skipConnect: !isHosted,
    themePreference,
    getThemePreference: () => themePreference,
  })
    .then(async (binding) => {
      themeBinding = binding;
      if (!isHosted) {
        return;
      }
      connected = true;
      const settingsRes = await callAppTool("app_get_settings");
      if (!settingsRes.isError && settingsRes.structuredContent) {
        applyServerSettings(settingsRes.structuredContent as ServerSettingsPayload);
      }
      const prefsRes = await callAppTool("app_get_preferences");
      if (!prefsRes.isError && prefsRes.structuredContent) {
        applyServerPreferences(prefsRes.structuredContent as ServerPreferencesSnapshot);
      }
      await pollJobs();
    })
    .catch((err) => {
      const msg = err instanceof Error ? err.message : String(err);
      jobFeedback = {
        kind: "error",
        message: msg,
      };
      showJobErrorToast(msg);
      renderJobs();
    });
}

bootstrap();
