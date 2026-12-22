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

export interface ModelPreset {
  /** Exact model identifier filled into the custom input on click. */
  id: string;
  /** Optional display label for the preset pill. Defaults to `id`. */
  label?: string;
  /** Optional tooltip description shown on hover/focus. */
  description?: string;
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
  /** Default model identifier displayed as a hint (never silently substituted for user input). */
  defaultModel: string;
  /** Initial model identifier when no `snapshot` is supplied. */
  initialModel?: string;
  /** Optional quick-select preset pills. */
  presets?: readonly ModelPreset[];
  /** Active two-tier settings scope. Defaults to `"global"`. */
  scope?: SettingsScope;
  /** Optional initial two-tier settings snapshot. */
  snapshot?: ModelSelectorSnapshot;
  /** Explicit Save callback invoked with the validated trimmed `modelId` and active `scope`. */
  onSave: (modelId: string, scope: SettingsScope) => Promise<void> | void;
  /** Optional live Test callback invoked against the exact entered `modelId` with zero fallback. */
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
  /** Updates the model ID input and preset pill highlights programmatically. */
  setModelId: (id: string) => void;
  /** Updates the active preference scope (`"global"` or `"workspace"`) and refreshes displayed value. */
  setScope: (scope: SettingsScope) => void;
  /** Updates the two-tier settings snapshot and refreshes displayed value and workspace override badge. */
  setSnapshot: (snap: ModelSelectorSnapshot) => void;
  /** Runs the live test callback against the exact current model ID (fails fast on invalid input). */
  testCurrentModel: () => Promise<ModelTestResult>;
  /** Saves the current model ID via `onSave` (fails fast on invalid input). */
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
 * Validates any custom model identifier string (e.g. `gemini-2.5-flash`,
 * `models/gemini-2.5-flash`, `publishers/google/models/gemini-2.5-pro`, or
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
 * designed to mount inside `createSettingsDialog().body`, with quick preset pills,
 * an open free-text custom model ID input, two-tier workspace override indicator,
 * explicit Save, and zero-fallback live Test.
 */
export function createModelSelector(
  opts: ModelSelectorOptions,
): ModelSelectorHandle {
  const doc = opts.document ?? document;
  const inputId = `kit-model-picker-input-${++modelInputCounter}`;

  let defaultModel = normalizeModelId(opts.defaultModel);
  let activeScope: SettingsScope = opts.scope ?? "global";
  let snapshot: ModelSelectorSnapshot | null = opts.snapshot
    ? { ...opts.snapshot }
    : null;
  let busy = false;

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

  // Quick preset pills
  const presetButtons: { id: string; button: HTMLButtonElement; cleanup: () => void }[] =
    [];
  if (opts.presets && opts.presets.length > 0) {
    const presetsGroup = doc.createElement("div");
    presetsGroup.className = "kit-model-presets";
    presetsGroup.setAttribute("role", "group");
    presetsGroup.setAttribute("aria-label", "Model presets");

    for (const preset of opts.presets) {
      const normalizedPresetId = normalizeModelId(preset.id);
      const btn = doc.createElement("button");
      btn.type = "button";
      btn.className = "kit-btn kit-model-preset-btn";
      btn.setAttribute("data-model-id", normalizedPresetId);
      btn.setAttribute("aria-pressed", "false");
      btn.textContent = preset.label?.trim() || normalizedPresetId;
      if (preset.description && preset.description.trim().length > 0) {
        btn.setAttribute("data-kit-tooltip", preset.description.trim());
      }

      const onClick = (): void => {
        if (busy) {
          return;
        }
        input.value = normalizedPresetId;
        clearStatus();
        syncControls();
      };
      btn.addEventListener("click", onClick);
      presetButtons.push({
        id: normalizedPresetId,
        button: btn,
        cleanup: () => btn.removeEventListener("click", onClick),
      });
      presetsGroup.appendChild(btn);
    }

    card.appendChild(presetsGroup);
  }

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
      try {
        await opts.onResetWorkspaceOverride?.();
        if (snapshot) {
          snapshot = {
            ...snapshot,
            workspaceModel: undefined,
            workspaceOverridden: false,
          };
          input.value = resolveScopedModel();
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

  // Action buttons: Test + Save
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

  const saveBtn = doc.createElement("button");
  saveBtn.type = "button";
  saveBtn.className = "kit-btn kit-btn-primary";
  saveBtn.setAttribute("data-kit-model-action", "save");
  saveBtn.textContent = "Save";
  actions.appendChild(saveBtn);

  card.appendChild(actions);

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

  const syncControls = (): void => {
    const current = normalizeModelId(input.value);
    const valid = isValidModelId(current);

    for (const preset of presetButtons) {
      preset.button.setAttribute("aria-pressed", String(preset.id === current));
      preset.button.disabled = busy;
    }

    input.disabled = busy;
    saveBtn.disabled = busy || !valid;
    if (testBtn) {
      testBtn.disabled = busy || !valid;
    }

    overrideRow.hidden = !isCurrentlyOverridden();
  };

  const saveCurrentModel = async (): Promise<boolean> => {
    if (busy) {
      return false;
    }
    const modelId = normalizeModelId(input.value);
    if (!isValidModelId(modelId)) {
      setStatus("error", invalidModelReason(input.value));
      syncControls();
      return false;
    }

    busy = true;
    syncControls();
    setStatus("info", `Saving ${modelId}...`);

    try {
      await opts.onSave(modelId, activeScope);
      input.value = modelId;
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
    setStatus("info", `Testing ${modelId}...`);

    try {
      const rawResult = await opts.onTest(modelId);
      const result: ModelTestResult =
        rawResult && typeof rawResult === "object"
          ? rawResult
          : { ok: true };

      if (!result.ok) {
        const failureMsg =
          result.message?.trim() ||
          `Model test failed for ${modelId}. Verify the model ID and permissions.`;
        setStatus("error", failureMsg);
        return { ok: false, message: failureMsg, latencyMs: result.latencyMs };
      }

      const latencySuffix =
        result.latencyMs !== undefined && Number.isFinite(result.latencyMs)
          ? ` (${Math.round(result.latencyMs)} ms)`
          : "";
      const successMsg =
        result.message?.trim() || `Verified ${modelId}${latencySuffix}.`;
      setStatus("success", successMsg);
      return { ok: true, message: successMsg, latencyMs: result.latencyMs };
    } catch (err) {
      const failureMsg = formatModelError(
        err,
        `Model test failed for ${modelId}.`,
      );
      setStatus("error", failureMsg);
      return { ok: false, message: failureMsg };
    } finally {
      busy = false;
      syncControls();
    }
  };

  const onInput = (): void => {
    const raw = input.value;
    if (!isValidModelId(raw)) {
      setStatus("error", invalidModelReason(raw));
    } else if (statusEl.className.includes("kit-status-error")) {
      clearStatus();
    }
    syncControls();
  };
  input.addEventListener("input", onInput);

  const onSaveClick = (): void => {
    void saveCurrentModel();
  };
  saveBtn.addEventListener("click", onSaveClick);

  const onTestClick = (): void => {
    void testCurrentModel();
  };
  testBtn?.addEventListener("click", onTestClick);

  syncHeaderAndHint();
  syncControls();

  return {
    element: card,
    getModelId: () => normalizeModelId(input.value),
    setModelId: (id: string) => {
      input.value = normalizeModelId(id);
      clearStatus();
      syncControls();
    },
    setScope: (scope: SettingsScope) => {
      activeScope = scope;
      if (snapshot) {
        input.value = resolveScopedModel();
      }
      clearStatus();
      syncHeaderAndHint();
      syncControls();
    },
    setSnapshot: (snap: ModelSelectorSnapshot) => {
      snapshot = { ...snap };
      if (snap.defaultModel && snap.defaultModel.trim().length > 0) {
        defaultModel = normalizeModelId(snap.defaultModel);
      }
      input.value = resolveScopedModel();
      clearStatus();
      syncHeaderAndHint();
      syncControls();
    },
    testCurrentModel,
    saveCurrentModel,
    destroy: () => {
      input.removeEventListener("input", onInput);
      saveBtn.removeEventListener("click", onSaveClick);
      testBtn?.removeEventListener("click", onTestClick);
      for (const p of presetButtons) {
        p.cleanup();
      }
      presetButtons.length = 0;
      card.remove?.();
    },
  };
}
