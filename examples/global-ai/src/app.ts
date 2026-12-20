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
  connectAndBindTheme,
  createConfigureAISupportView,
  createSettingsDialog,
  renderAIAuthCard,
  type AuthBackend,
  type AuthStatusSnapshot,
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
  const headerAuthPill = requireElement<HTMLSpanElement>("header-auth-pill");
  const openSettingsBtn = requireElement<HTMLButtonElement>("open-settings-btn");
  const authSetupMount = requireElement<HTMLDivElement>("auth-setup-mount");
  const workspaceView = requireElement<HTMLElement>("workspace-view");
  const workspaceAuthSummary = requireElement<HTMLParagraphElement>("workspace-auth-summary");
  const btnWorkspaceSettings = requireElement<HTMLButtonElement>("btn-workspace-settings");
  const jobStatePill = requireElement<HTMLSpanElement>("job-state-pill");
  const jobTaskInput = requireElement<HTMLInputElement>("job-task-input");
  const btnStartJob = requireElement<HTMLButtonElement>("btn-start-job");
  const btnCancelJob = requireElement<HTMLButtonElement>("btn-cancel-job");
  const jobFeedbackEl = requireElement<HTMLDivElement>("job-feedback");
  const jobIdLabel = requireElement<HTMLSpanElement>("job-id-label");
  const jobLogCount = requireElement<HTMLSpanElement>("job-log-count");
  const jobLogViewer = requireElement<HTMLPreElement>("job-log-viewer");
  const recentJobsSection = requireElement<HTMLDivElement>("recent-jobs-section");
  const recentJobsList = requireElement<HTMLDivElement>("recent-jobs-list");

  // Replace the static shell dialog with the kit's native <dialog closedby="any"> controller.
  document.getElementById("settings-dialog")?.remove();

  const app = new App(
    { name: "global-ai-example", version: "0.1.0" },
    {},
    { autoResize: false },
  );

  const isHosted = window.parent !== null && window.parent !== window;
  let connected = false;
  let initialAuthHydrated = false;
  let activeJobId: string | null = null;
  let activeJob: JobSnapshot | null = null;
  let jobSummaries: JobSnapshot[] = [];
  let jobFeedback: { kind: "idle" | "info" | "success" | "error"; message: string } = {
    kind: "idle",
    message: "",
  };
  let pollTimer: number | null = null;
  let pollInFlight = false;

  const initialStatus: AuthStatusSnapshot = {
    configured: false,
    backend: "none",
    envPath: "Pending host connection...",
    envExists: false,
    project: "",
    location: "global",
    detail: "AI authentication is not configured.",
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

  const authController: AuthSetupController = new AuthSetupController({
    status: initialStatus,
    open: true,
    allowDismiss: false,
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

  const authSetupView = createConfigureAISupportView({
    controller: authController,
  });
  authSetupMount.appendChild(authSetupView.element);

  const settingsDialog = createSettingsDialog({
    title: "Settings",
    mountParent: document.body,
  });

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

  let authCardNode: HTMLElement | null = null;
  settingsDialog.body.appendChild(envPathCard);

  function openConfigureAISupport(): void {
    const current = authController.getSnapshot().status;
    authController.open({
      allowDismiss: current.configured,
      tab: current.backend === "gemini_api" ? "api_key" : "enterprise",
    });
  }

  function renderSettingsModal(status: AuthStatusSnapshot): void {
    const nextCard = renderAIAuthCard(status, () => {
      settingsDialog.close();
      openConfigureAISupport();
    });
    if (authCardNode && authCardNode.parentNode === settingsDialog.body) {
      settingsDialog.body.replaceChild(nextCard, authCardNode);
    } else {
      settingsDialog.body.prepend(nextCard);
    }
    authCardNode = nextCard;
    envPathCode.textContent = status.envPath || "Pending host connection...";
  }

  function syncShell(): void {
    const snap = authController.getSnapshot();
    const authPill = describeAuthPill(snap.status);

    headerAuthPill.className = `kit-pill kit-pill-${authPill.tone}`;
    headerAuthPill.textContent = authPill.label;

    authSetupMount.hidden = !snap.authSetupOpen;
    workspaceView.hidden = snap.authSetupOpen;

    workspaceAuthSummary.textContent = snap.status.detail || "AI credentials ready.";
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
      jobLogViewer.scrollTop = jobLogViewer.scrollHeight;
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

    if (!initialAuthHydrated) {
      initialAuthHydrated = true;
      if (
        nextStatus.configured &&
        prev.busyAction === null &&
        prev.feedback.kind === "idle"
      ) {
        authController.open({
          allowDismiss: true,
          tab: nextStatus.backend === "gemini_api" ? "api_key" : "enterprise",
        });
        authController.dismiss();
      }
    }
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
        }
      }

      renderJobs();
      ensurePolling();
    } catch (err) {
      jobFeedback = {
        kind: "error",
        message: err instanceof Error ? err.message : String(err),
      };
      renderJobs();
      stopPolling();
    } finally {
      pollInFlight = false;
    }
  }

  async function startJob(): Promise<void> {
    const task = jobTaskInput.value.trim() || "Summarize workspace insights";
    jobFeedback = { kind: "info", message: `Starting "${task}"...` };
    renderJobs();
    try {
      const res = await callAppTool("app_start_job", {
        task,
        steps: 8,
        step_delay_ms: 450,
      });
      if (res.isError) {
        throw new Error(extractToolText(res) || "Could not start background job.");
      }
      const started = res.structuredContent as unknown as JobSnapshot | undefined;
      if (started && typeof started.id === "string") {
        activeJobId = started.id;
        activeJob = started;
      }
      jobFeedback = { kind: "idle", message: "" };
      renderJobs();
      ensurePolling();
      await pollJobs();
    } catch (err) {
      jobFeedback = {
        kind: "error",
        message: err instanceof Error ? err.message : String(err),
      };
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
      jobFeedback = {
        kind: "error",
        message: err instanceof Error ? err.message : String(err),
      };
      renderJobs();
    }
  }

  authController.subscribe(() => {
    syncShell();
  });

  openSettingsBtn.addEventListener("click", () => {
    settingsDialog.open();
  });
  btnWorkspaceSettings.addEventListener("click", () => {
    settingsDialog.open();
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
    if ("jobs" in structured && Array.isArray(structured.jobs)) {
      jobSummaries = structured.jobs as JobSnapshot[];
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

  void connectAndBindTheme(app, { skipConnect: !isHosted })
    .then(async () => {
      if (!isHosted) {
        return;
      }
      connected = true;
      const settingsRes = await callAppTool("app_get_settings");
      if (!settingsRes.isError && settingsRes.structuredContent) {
        applyServerSettings(settingsRes.structuredContent as ServerSettingsPayload);
      }
      await pollJobs();
    })
    .catch((err) => {
      jobFeedback = {
        kind: "error",
        message: err instanceof Error ? err.message : String(err),
      };
      renderJobs();
    });
}

bootstrap();
