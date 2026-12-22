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

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  createModelSelector,
  isValidModelId,
  normalizeModelId,
} from "../dist/model-picker.js";

interface FakeEl {
  tagName: string;
  id: string;
  className: string;
  type: string;
  value: string;
  placeholder: string;
  disabled: boolean;
  hidden: boolean;
  textContent: string;
  parentNode: FakeEl | null;
  children: FakeEl[];
  attributes: Map<string, string>;
  listeners: Map<string, ((ev: unknown) => void)[]>;
  setAttribute(k: string, v: string): void;
  getAttribute(k: string): string | null;
  appendChild(child: FakeEl): FakeEl;
  addEventListener(ev: string, fn: (ev: unknown) => void): void;
  removeEventListener(ev: string, fn: (ev: unknown) => void): void;
  emit(ev: string): void;
  click(): void;
  remove(): void;
}

function createFakeDocument() {
  const makeEl = (tag: string): FakeEl => {
    const el: FakeEl = {
      tagName: tag,
      id: "",
      className: "",
      type: "",
      value: "",
      placeholder: "",
      disabled: false,
      hidden: false,
      textContent: "",
      parentNode: null,
      children: [],
      attributes: new Map(),
      listeners: new Map(),
      setAttribute(k, v) {
        el.attributes.set(k, v);
      },
      getAttribute(k) {
        return el.attributes.get(k) ?? null;
      },
      appendChild(child) {
        child.parentNode = el;
        el.children.push(child);
        return child;
      },
      addEventListener(ev, fn) {
        const list = el.listeners.get(ev) ?? [];
        list.push(fn);
        el.listeners.set(ev, list);
      },
      removeEventListener(ev, fn) {
        const list = el.listeners.get(ev) ?? [];
        el.listeners.set(
          ev,
          list.filter((item) => item !== fn),
        );
      },
      emit(ev) {
        for (const fn of [...(el.listeners.get(ev) ?? [])]) {
          fn({ target: el });
        }
      },
      click() {
        if (!el.disabled) {
          el.emit("click");
        }
      },
      remove() {},
    };
    return el;
  };

  return {
    createElement: (tag: string) => makeEl(tag),
  } as unknown as Document;
}

function findAll(root: FakeEl, pred: (el: FakeEl) => boolean): FakeEl[] {
  const out: FakeEl[] = [];
  const visit = (n: FakeEl): void => {
    if (pred(n)) {
      out.push(n);
    }
    for (const c of n.children) {
      visit(c);
    }
  };
  visit(root);
  return out;
}

describe("model-picker: validation helpers", () => {
  it("accepts standard, resource-qualified, and custom fine-tuned model IDs", () => {
    assert.equal(normalizeModelId("  gemini-2.5-flash \n"), "gemini-2.5-flash");
    for (const valid of [
      "gemini-2.5-flash",
      "gemini-2.5-pro",
      "models/gemini-2.5-flash",
      "publishers/google/models/gemini-2.5-pro",
      "projects/acme/locations/us-central1/endpoints/1234567890",
      "tunedModels/custom-story-writer-v2",
      "meta/llama-3.3-70b:latest",
      "claude-sonnet-4-5@20250929",
    ]) {
      assert.equal(isValidModelId(valid), true, `expected valid: ${valid}`);
    }
  });

  it("rejects empty, internal whitespace, control chars, ?, #, .., and > 256 chars", () => {
    for (const invalid of [
      "",
      "   ",
      "gemini 2.5 flash",
      "gemini-2.5\tflash",
      "gemini-2.5\nflash",
      "gemini-2.5\x00flash",
      "models/gemini?key=1",
      "models/gemini#frag",
      "models/../secret",
      "a".repeat(257),
    ]) {
      assert.equal(isValidModelId(invalid), false, `expected invalid: ${JSON.stringify(invalid)}`);
    }
  });
});

describe("model-picker: createModelSelector", () => {
  it("supports preset pills, custom free-text model IDs, explicit Save, and zero-fallback Test", async () => {
    const doc = createFakeDocument();
    const saved: { id: string; scope: string }[] = [];
    const tested: string[] = [];

    const selector = createModelSelector({
      defaultModel: "gemini-2.5-flash",
      presets: [
        { id: "gemini-2.5-flash", label: "Flash" },
        { id: "gemini-2.5-pro", label: "Pro" },
      ],
      onSave: async (modelId, scope) => {
        saved.push({ id: modelId, scope });
      },
      onTest: async (modelId) => {
        tested.push(modelId);
        if (modelId === "bad-custom-model") {
          return { ok: false, message: "404 NOT_FOUND: bad-custom-model does not exist." };
        }
        return { ok: true, latencyMs: 142 };
      },
      document: doc,
    });

    const root = selector.element as unknown as FakeEl;
    assert.match(root.className, /kit-settings-card/);
    assert.match(root.className, /kit-model-picker/);

    const input = findAll(root, (n) => n.tagName === "input")[0];
    const saveBtn = findAll(root, (n) => n.getAttribute("data-kit-model-action") === "save")[0];
    const testBtn = findAll(root, (n) => n.getAttribute("data-kit-model-action") === "test")[0];
    const statusEl = findAll(root, (n) => n.getAttribute("data-kit-model-status") === "true")[0];
    const proPreset = findAll(root, (n) => n.getAttribute("data-model-id") === "gemini-2.5-pro")[0];
    const flashPreset = findAll(root, (n) => n.getAttribute("data-model-id") === "gemini-2.5-flash")[0];

    assert.ok(input && saveBtn && testBtn && statusEl && proPreset && flashPreset);
    assert.equal(selector.getModelId(), "gemini-2.5-flash");
    assert.equal(flashPreset.getAttribute("aria-pressed"), "true");
    assert.equal(proPreset.getAttribute("aria-pressed"), "false");

    // Click preset pill -> updates input & aria-pressed
    proPreset.click();
    assert.equal(selector.getModelId(), "gemini-2.5-pro");
    assert.equal(proPreset.getAttribute("aria-pressed"), "true");
    assert.equal(flashPreset.getAttribute("aria-pressed"), "false");

    // Enter arbitrary custom model ID -> unhighlights presets, tests EXACT model ID
    input.value = "  publishers/google/models/gemini-2.5-pro  ";
    input.emit("input");
    assert.equal(proPreset.getAttribute("aria-pressed"), "false");

    const testRes = await selector.testCurrentModel();
    assert.equal(testRes.ok, true);
    assert.deepEqual(tested, ["publishers/google/models/gemini-2.5-pro"]);
    assert.match(statusEl.className, /kit-status-success/);
    assert.match(statusEl.textContent, /Verified publishers\/google\/models\/gemini-2\.5-pro \(142 ms\)/);

    // Save passes exact normalized model ID and active scope
    const saveOk = await selector.saveCurrentModel();
    assert.equal(saveOk, true);
    assert.deepEqual(saved, [
      { id: "publishers/google/models/gemini-2.5-pro", scope: "global" },
    ]);

    // Failed live test shows exact error without altering user input or falling back
    input.value = "bad-custom-model";
    input.emit("input");
    const failRes = await selector.testCurrentModel();
    assert.equal(failRes.ok, false);
    assert.deepEqual(tested, [
      "publishers/google/models/gemini-2.5-pro",
      "bad-custom-model",
    ]);
    assert.equal(selector.getModelId(), "bad-custom-model");
    assert.match(statusEl.className, /kit-status-error/);
    assert.match(statusEl.textContent, /404 NOT_FOUND/);

    // Invalid input fails fast without invoking onSave or onTest
    input.value = "invalid model with spaces";
    input.emit("input");
    assert.equal(saveBtn.disabled, true);
    assert.equal(testBtn.disabled, true);
    assert.equal(await selector.saveCurrentModel(), false);
    assert.equal(saved.length, 1);

    selector.destroy();
  });

  it("integrates two-tier General / This Workspace scope switching and workspace override reset", async () => {
    const doc = createFakeDocument();
    let resetCalls = 0;

    const selector = createModelSelector({
      defaultModel: "gemini-2.5-flash",
      scope: "global",
      snapshot: {
        globalModel: "gemini-2.5-flash",
        workspaceModel: "gemini-2.5-pro",
        workspaceBound: true,
      },
      onSave: async () => {},
      onResetWorkspaceOverride: async () => {
        resetCalls++;
      },
      document: doc,
    });

    const root = selector.element as unknown as FakeEl;
    const scopeBadge = findAll(
      root,
      (n) => n.getAttribute("data-kit-model-scope-badge") === "true",
    )[0];
    const overrideRow = findAll(
      root,
      (n) => n.className === "kit-settings-override-row",
    )[0];
    const resetBtn = findAll(
      root,
      (n) => n.className.includes("kit-settings-reset-btn"),
    )[0];

    assert.ok(scopeBadge && overrideRow && resetBtn);
    assert.equal(scopeBadge.textContent, "General");
    assert.equal(selector.getModelId(), "gemini-2.5-flash");
    assert.equal(overrideRow.hidden, false);

    // Switch to workspace scope -> displays workspace override value
    selector.setScope("workspace");
    assert.equal(scopeBadge.textContent, "This Workspace");
    assert.equal(selector.getModelId(), "gemini-2.5-pro");

    // Click "Reset to General" -> calls callback, clears override, falls back to global value
    resetBtn.click();
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(resetCalls, 1);
    assert.equal(overrideRow.hidden, true);
    assert.equal(selector.getModelId(), "gemini-2.5-flash");

    // setSnapshot updates state cleanly
    selector.setSnapshot({
      globalModel: "gemini-2.5-flash",
      workspaceModel: "tunedModels/repo-model",
      workspaceBound: true,
    });
    assert.equal(selector.getModelId(), "tunedModels/repo-model");
    assert.equal(overrideRow.hidden, false);

    selector.destroy();
  });
});
