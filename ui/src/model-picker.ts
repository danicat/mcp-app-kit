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

import type { SettingsScope } from "./settings.js";
import { renderWorkspaceOverrideIndicator } from "./settings-dialog.js";

const MAX_MODEL_ID_LENGTH = 256;

export type ModelSelectorMode = "standalone" | "form";

export interface ModelSelectorChangeState {
  /** Normalized current value in the text input. */
  modelId: string;
  /** True when the current input differs from the last saved/baseline model ID. */
  dirty: boolean;
  /** True when the current input passes `isValidModelId`. */
  valid: boolean;
  /** True when the current input does not require a passing `Test` (either unmodified or verified by `onTest`). */
  verified: boolean;
  /** True when the model can safely be saved (`!busy && valid && verified`). */
  canSave: boolean;
}

export interface ModelTestResult {
  ok: boolean;
  message?: string;
  latencyMs?: number;
}

export interface ModelSelectorSnapshot {
  /** Model ID saved at the `"global"` tier, if any. */
  globalModel?: string;
  /** Model ID saved at the `"workspace"` tier, if any. */
  workspaceModel?: string;
  /** Explicit override indicator flag; derived from `workspaceBound && Boolean(workspaceModel)` if omitted. */
  workspaceOverridden?: boolean;
  /** Whether a workspace is currently bound. */
  workspaceBound?: boolean;
  /** Optional updated default model hint. */
  defaultModel?: string;
}

export interface ModelSelectorOptions {
  /** Card title. Defaults to `"App AI Model"`. */
  title?: string;
  /**
   * Layout mode:
   * - `"standalone"` (default): renders inline `Test` + `Save` actions inside the card.
   * - `"form"`: embeds cleanly inside a Pattern A transactional Settings dialog with NO
   *   internal `Save` button (keeps the open model input + inline read-only `Test` button).
   */
  mode?: ModelSelectorMode;
  /** Default model identifier displayed as a hint (never silently substituted for user input). */
  defaultModel: string;
  /** Initial model identifier when no `snapshot` is supplied. */
  initialModel?: string;
  /** Active two-tier settings scope. Defaults to `"global"`. */
  scope?: SettingsScope;
  /** Optional initial two-tier settings snapshot. */
  snapshot?: ModelSelectorSnapshot;
  /** Explicit Save callback invoked with the validated trimmed `modelId` and active `scope` (required in `"standalone"` mode; optional in `"form"` mode). */
  onSave?: (modelId: string, scope: SettingsScope) => Promise<void> | void;
  /** Fired whenever the entered model ID or its dirty/valid/verified state changes (for Pattern A form integration). */
  onChange?: (modelId: string, state: ModelSelectorChangeState) => void;
  /**
   * Optional live Test callback invoked against the exact entered `modelId` with zero fallback.
   * When provided, a modified model ID must pass `onTest` before `Save` is enabled or allowed.
   */
  onTest?: (
    modelId: string,
  ) => Promise<ModelTestResult | void> | ModelTestResult | void;
  /** Optional callback fired when the user clicks `"Reset to General"`. */
  onResetWorkspaceOverride?: () => Promise<void> | void;
  /** Optional helper copy below the heading. */
  description?: string;
  /** Optional document override for unit tests. */
  document?: Document;
}

export interface ModelSelectorHandle {
  /** Root card element (`<section class="kit-settings-card kit-model-picker">`). */
  readonly element: HTMLElement;
  /** Returns the current normalized model ID from the input. */
  getModelId: () => string;
  /** Returns whether the entered model differs from the saved/baseline value. */
  isDirty: () => boolean;
  /** Returns whether the entered model passes `isValidModelId`. */
  isValid: () => boolean;
  /** Returns whether the entered model is either unmodified or verified by live `onTest`. */
  isVerified: () => boolean;
  /** Returns whether the current model is valid, verified, and idle for saving. */
  canSave: () => boolean;
  /** Updates the model ID input programmatically. */
  setModelId: (id: string) => void;
  /** Marks a model ID as saved (used by parent transactional Settings dialogs after atomic Save). */
  markSaved: (modelId?: string) => void;
  /** Reverts the input and verification state back to the last saved/baseline model ID. */
  revert: () => void;
  /** Updates the active preference scope (`"global"` or `"workspace"`) and refreshes displayed value. */
  setScope: (scope: SettingsScope) => void;
  /** Updates the two-tier settings snapshot and refreshes displayed value and workspace override badge. */
  setSnapshot: (snap: ModelSelectorSnapshot) => void;
  /** Runs the live test callback against the exact current model ID (fails fast on invalid input). */
  testCurrentModel: () => Promise<ModelTestResult>;
  /** Saves the current model ID via `onSave` (fails fast on invalid or unverified modified input). */
  saveCurrentModel: () => Promise<boolean>;
  /** Detaches listeners and removes the card element from the DOM. */
  destroy: () => void;
}

let modelInputCounter = 0;

/**
 * Trims surrounding whitespace from a model identifier without altering internal characters.
 */
export function normalizeModelId(raw: string): string {
  return raw.trim();
}

/**
 * Validates any custom model identifier string (e.g. `my-model`,
 * `models/my-model`, `publishers/google/models/my-model`, or
 * fine-tuned IDs). Rejects empty strings, internal whitespace, control chars,
 * `?`, `#`, `..`, or lengths above 256 characters.
 */
export function isValidModelId(raw: string): boolean {
  const id = normalizeModelId(raw);
  if (id.length === 0 || id.length > MAX_MODEL_ID_LENGTH) {
    return false;
  }
  if (/\s/.test(id)) {
    return false;
  }
  if (/[\x00-\x1f\x7f]/.test(id)) {
    return false;
  }
  if (id.includes("?") || id.includes("#") || id.includes("..")) {
    return false;
  }
  return true;
}

function formatModelError(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message.trim().length > 0) {
    return err.message.trim();
  }
  if (typeof err === "string" && err.trim().length > 0) {
    return err.trim();
  }
  return fallback;
}

function invalidModelReason(raw: string): string {
  const id = normalizeModelId(raw);
  if (id.length === 0) {
    return "Enter a model ID.";
  }
  if (id.length > MAX_MODEL_ID_LENGTH) {
    return `Model ID must be ${MAX_MODEL_ID_LENGTH} characters or fewer.`;
  }
  if (/\s/.test(id)) {
    return "Model ID cannot contain whitespace.";
  }
  if (/[\x00-\x1f\x7f]/.test(id)) {
    return "Model ID cannot contain control characters.";
  }
  if (id.includes("?") || id.includes("#")) {
    return "Model ID cannot contain '?' or '#'.";
  }
  if (id.includes("..")) {
    return "Model ID cannot contain '..'.";
  }
  return "Enter a valid model ID.";
}

/**
 * Creates a shared App AI Model Picker section (`.kit-settings-card.kit-model-picker`)
 * designed to mount inside `createSettingsDialog().body`, with a single default hint,
 * an open free-text custom model ID input, two-tier workspace override indicator,
 * zero-fallback live Test, and explicit Save (gated on a passing live Test whenever
 * `onTest` is provided and the model ID has been modified).
 */
export function createModelSelector(
  opts: ModelSelectorOptions,
): ModelSelectorHandle {
  const mode: ModelSelectorMode = opts.mode ?? "standalone";
  if (mode === "standalone" && !opts.onSave) {
    throw new Error(
      'createModelSelector requires onSave in "standalone" mode (pass mode: "form" when embedded inside a transactional Settings dialog).',
    );
  }

  const doc = opts.document ?? document;
  const inputId = `kit-model-picker-input-${++modelInputCounter}`;

  let defaultModel = normalizeModelId(opts.defaultModel);
  let activeScope: SettingsScope = opts.scope ?? "global";
  let snapshot: ModelSelectorSnapshot | null = opts.snapshot
    ? { ...opts.snapshot }
    : null;
  let busy = false;
  let lastVerifiedModel: string | null = null;

  const resolveScopedModel = (): string => {
    if (snapshot) {
      if (activeScope === "workspace" && snapshot.workspaceBound) {
        if (snapshot.workspaceModel && snapshot.workspaceModel.trim().length > 0) {
          return normalizeModelId(snapshot.workspaceModel);
        }
      }
      if (snapshot.globalModel && snapshot.globalModel.trim().length > 0) {
        return normalizeModelId(snapshot.globalModel);
      }
      return defaultModel;
    }
    if (opts.initialModel !== undefined && opts.initialModel.trim().length > 0) {
      return normalizeModelId(opts.initialModel);
    }
    return defaultModel;
  };

  let savedModel = resolveScopedModel();

  const needsVerification = (modelId: string): boolean => {
    if (!opts.onTest) {
      return false;
    }
    return modelId !== savedModel && lastVerifiedModel !== modelId;
  };

  const isCurrentlyOverridden = (): boolean => {
    if (!snapshot || !snapshot.workspaceBound) {
      return false;
    }
    if (snapshot.workspaceOverridden !== undefined) {
      return snapshot.workspaceOverridden;
    }
    return Boolean(
      snapshot.workspaceModel && snapshot.workspaceModel.trim().length > 0,
    );
  };

  const card = doc.createElement("section");
  card.className = "kit-settings-card kit-model-picker";
  card.setAttribute("data-kit-model-picker", "true");
  card.setAttribute("data-kit-model-mode", mode);

  // Header
  const header = doc.createElement("div");
  header.className = "kit-settings-card-header";

  const heading = doc.createElement("h3");
  heading.className = "kit-settings-card-title";
  heading.textContent = opts.title?.trim() || "App AI Model";

  const scopeBadge = doc.createElement("span");
  scopeBadge.className = "kit-pill kit-pill-neutral kit-model-scope-badge";
  scopeBadge.setAttribute("data-kit-model-scope-badge", "true");

  header.appendChild(heading);
  header.appendChild(scopeBadge);
  card.appendChild(header);

  // Default hint + optional description
  const hintEl = doc.createElement("p");
  hintEl.className = "kit-settings-card-detail kit-model-default-hint";
  card.appendChild(hintEl);

  // Open free-text custom model ID input
  const field = doc.createElement("div");
  field.className = "kit-field";

  const label = doc.createElement("label");
  label.className = "kit-label";
  label.setAttribute("for", inputId);
  label.textContent = "Custom model ID";

  const input = doc.createElement("input");
  input.id = inputId;
  input.type = "text";
  input.className = "kit-input kit-model-input";
  input.setAttribute("autocomplete", "off");
  input.setAttribute("spellcheck", "false");
  input.placeholder = defaultModel;
  input.value = resolveScopedModel();

  field.appendChild(label);
  field.appendChild(input);
  card.appendChild(field);

  // Two-tier workspace override indicator
  const handleResetOverride = (): void => {
    if (busy || !opts.onResetWorkspaceOverride) {
      return;
    }
    void (async () => {
      busy = true;
      syncControls();
      notifyChange();
      try {
        await opts.onResetWorkspaceOverride?.();
        if (snapshot) {
          snapshot = {
            ...snapshot,
            workspaceModel: undefined,
            workspaceOverridden: false,
          };
          savedModel = resolveScopedModel();
          input.value = savedModel;
          lastVerifiedModel = null;
        }
        setStatus("info", "Workspace model override reset to General.");
      } catch (err) {
        setStatus(
          "error",
          formatModelError(err, "Failed to reset workspace model override."),
        );
      } finally {
        busy = false;
        syncControls();
        notifyChange();
      }
    })();
  };

  const overrideRow = renderWorkspaceOverrideIndicator(
    isCurrentlyOverridden(),
    handleResetOverride,
    doc,
  );
  card.appendChild(overrideRow);

  // Inline feedback status region
  const statusEl = doc.createElement("div");
  statusEl.className = "kit-status";
  statusEl.setAttribute("role", "status");
  statusEl.setAttribute("aria-live", "polite");
  statusEl.setAttribute("data-kit-model-status", "true");
  statusEl.hidden = true;
  card.appendChild(statusEl);

  // Action buttons: inline Test (+ Save in standalone mode only)
  const actions = doc.createElement("div");
  actions.className = "kit-settings-card-actions kit-model-actions";

  let testBtn: HTMLButtonElement | null = null;
  if (opts.onTest) {
    testBtn = doc.createElement("button");
    testBtn.type = "button";
    testBtn.className = "kit-btn";
    testBtn.setAttribute("data-kit-model-action", "test");
    testBtn.textContent = "Test";
    actions.appendChild(testBtn);
  }

  let saveBtn: HTMLButtonElement | null = null;
  if (mode === "standalone") {
    saveBtn = doc.createElement("button");
    saveBtn.type = "button";
    saveBtn.className = "kit-btn kit-btn-primary";
    saveBtn.setAttribute("data-kit-model-action", "save");
    saveBtn.textContent = "Save";
    actions.appendChild(saveBtn);
  }

  if (testBtn || saveBtn) {
    card.appendChild(actions);
  }

  const setStatus = (
    tone: "info" | "success" | "error",
    message: string,
  ): void => {
    statusEl.className = `kit-status kit-status-${tone}`;
    statusEl.setAttribute("role", tone === "error" ? "alert" : "status");
    statusEl.textContent = message;
    statusEl.hidden = false;
  };

  const clearStatus = (): void => {
    statusEl.className = "kit-status";
    statusEl.textContent = "";
    statusEl.hidden = true;
  };

  const syncHeaderAndHint = (): void => {
    scopeBadge.textContent =
      activeScope === "workspace" ? "This Workspace" : "General";
    scopeBadge.setAttribute("data-scope", activeScope);

    const hintParts: string[] = [];
    if (opts.description && opts.description.trim().length > 0) {
      hintParts.push(opts.description.trim());
    }
    hintParts.push(`Default: ${defaultModel}`);
    hintEl.textContent = hintParts.join(" ");
    input.placeholder = defaultModel;
  };

  const buildChangeState = (): ModelSelectorChangeState => {
    const current = normalizeModelId(input.value);
    const valid = isValidModelId(current);
    const verified = !needsVerification(current);
    return {
      modelId: current,
      dirty: current !== savedModel,
      valid,
      verified,
      canSave: !busy && valid && verified,
    };
  };

  const notifyChange = (): void => {
    if (!opts.onChange) {
      return;
    }
    const state = buildChangeState();
    opts.onChange(state.modelId, state);
  };

  const syncControls = (): void => {
    const current = normalizeModelId(input.value);
    const valid = isValidModelId(current);

    input.disabled = busy;
    if (saveBtn) {
      saveBtn.disabled = busy || !valid || needsVerification(current);
    }
    if (testBtn) {
      testBtn.disabled = busy || !valid;
    }

    overrideRow.hidden = !isCurrentlyOverridden();
  };

  const saveCurrentModel = async (): Promise<boolean> => {
    if (busy) {
      return false;
    }
    if (!opts.onSave) {
      setStatus("error", "Save handler is managed by the parent Settings dialog.");
      return false;
    }
    const modelId = normalizeModelId(input.value);
    if (!isValidModelId(modelId)) {
      setStatus("error", invalidModelReason(input.value));
      syncControls();
      return false;
    }
    if (needsVerification(modelId)) {
      setStatus("error", `Run Test to verify ${modelId} before saving.`);
      syncControls();
      return false;
    }

    busy = true;
    syncControls();
    notifyChange();
    setStatus("info", `Saving ${modelId}...`);

    try {
      await opts.onSave(modelId, activeScope);
      input.value = modelId;
      savedModel = modelId;
      if (snapshot) {
        if (activeScope === "workspace" && snapshot.workspaceBound) {
          snapshot = {
            ...snapshot,
            workspaceModel: modelId,
            workspaceOverridden: true,
          };
        } else {
          snapshot = {
            ...snapshot,
            globalModel: modelId,
          };
        }
      }
      setStatus(
        "success",
        `Saved ${modelId} for ${activeScope === "workspace" ? "This Workspace" : "General"}.`,
      );
      return true;
    } catch (err) {
      setStatus(
        "error",
        formatModelError(err, `Failed to save model ${modelId}.`),
      );
      return false;
    } finally {
      busy = false;
      syncControls();
      notifyChange();
    }
  };

  const testCurrentModel = async (): Promise<ModelTestResult> => {
    if (busy) {
      return { ok: false, message: "Another model action is already running." };
    }
    if (!opts.onTest) {
      const msg = "Live model testing is not configured.";
      setStatus("error", msg);
      return { ok: false, message: msg };
    }

    const modelId = normalizeModelId(input.value);
    if (!isValidModelId(modelId)) {
      const msg = invalidModelReason(input.value);
      setStatus("error", msg);
      syncControls();
      return { ok: false, message: msg };
    }

    busy = true;
    syncControls();
    notifyChange();
    setStatus("info", `Testing ${modelId}...`);

    try {
      const rawResult = await opts.onTest(modelId);
      const result: ModelTestResult =
        rawResult && typeof rawResult === "object"
          ? rawResult
          : { ok: true };

      if (!result.ok) {
        lastVerifiedModel = null;
        const failureMsg =
          result.message?.trim() ||
          `Model test failed for ${modelId}. Verify the model ID and permissions.`;
        setStatus("error", failureMsg);
        return { ok: false, message: failureMsg, latencyMs: result.latencyMs };
      }

      lastVerifiedModel = modelId;
      const latencySuffix =
        result.latencyMs !== undefined && Number.isFinite(result.latencyMs)
          ? ` (${Math.round(result.latencyMs)} ms)`
          : "";
      const successMsg =
        result.message?.trim() || `Verified ${modelId}${latencySuffix}.`;
      setStatus("success", successMsg);
      return { ok: true, message: successMsg, latencyMs: result.latencyMs };
    } catch (err) {
      lastVerifiedModel = null;
      const failureMsg = formatModelError(
        err,
        `Model test failed for ${modelId}.`,
      );
      setStatus("error", failureMsg);
      return { ok: false, message: failureMsg };
    } finally {
      busy = false;
      syncControls();
      notifyChange();
    }
  };

  const onInput = (): void => {
    const raw = input.value;
    if (!isValidModelId(raw)) {
      setStatus("error", invalidModelReason(raw));
    } else if (needsVerification(normalizeModelId(raw))) {
      setStatus("info", "Select Test to verify this model before saving.");
    } else if (
      statusEl.className.includes("kit-status-error") ||
      statusEl.className.includes("kit-status-info")
    ) {
      clearStatus();
    }
    syncControls();
    notifyChange();
  };
  input.addEventListener("input", onInput);

  const onSaveClick = (): void => {
    void saveCurrentModel();
  };
  saveBtn?.addEventListener("click", onSaveClick);

  const onTestClick = (): void => {
    void testCurrentModel();
  };
  testBtn?.addEventListener("click", onTestClick);

  syncHeaderAndHint();
  syncControls();

  return {
    element: card,
    getModelId: () => normalizeModelId(input.value),
    isDirty: () => normalizeModelId(input.value) !== savedModel,
    isValid: () => isValidModelId(input.value),
    isVerified: () => !needsVerification(normalizeModelId(input.value)),
    canSave: () => buildChangeState().canSave,
    setModelId: (id: string) => {
      input.value = normalizeModelId(id);
      clearStatus();
      syncControls();
      notifyChange();
    },
    markSaved: (modelId?: string) => {
      const nextSaved = normalizeModelId(modelId ?? input.value);
      if (nextSaved.length > 0) {
        savedModel = nextSaved;
        input.value = nextSaved;
        if (snapshot) {
          if (activeScope === "workspace" && snapshot.workspaceBound) {
            snapshot = {
              ...snapshot,
              workspaceModel: nextSaved,
              workspaceOverridden: true,
            };
          } else {
            snapshot = {
              ...snapshot,
              globalModel: nextSaved,
            };
          }
        }
      }
      lastVerifiedModel = null;
      clearStatus();
      syncControls();
      notifyChange();
    },
    revert: () => {
      input.value = savedModel;
      lastVerifiedModel = null;
      clearStatus();
      syncControls();
      notifyChange();
    },
    setScope: (scope: SettingsScope) => {
      activeScope = scope;
      lastVerifiedModel = null;
      if (snapshot) {
        savedModel = resolveScopedModel();
        input.value = savedModel;
      }
      clearStatus();
      syncHeaderAndHint();
      syncControls();
      notifyChange();
    },
    setSnapshot: (snap: ModelSelectorSnapshot) => {
      snapshot = { ...snap };
      if (snap.defaultModel && snap.defaultModel.trim().length > 0) {
        defaultModel = normalizeModelId(snap.defaultModel);
      }
      savedModel = resolveScopedModel();
      input.value = savedModel;
      lastVerifiedModel = null;
      clearStatus();
      syncHeaderAndHint();
      syncControls();
      notifyChange();
    },
    testCurrentModel,
    saveCurrentModel,
    destroy: () => {
      input.removeEventListener("input", onInput);
      saveBtn?.removeEventListener("click", onSaveClick);
      testBtn?.removeEventListener("click", onTestClick);
      card.remove?.();
    },
  };
}
