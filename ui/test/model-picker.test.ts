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
    assert.equal(normalizeModelId("  fake-model-alpha \n"), "fake-model-alpha");
    for (const valid of [
      "fake-model-alpha",
      "fake-model-beta",
      "fake-model-gamma",
      "models/fake-model-beta",
      "publishers/google/models/fake-model-gamma",
      "projects/acme/locations/us-central1/endpoints/1234567890",
      "tunedModels/custom-story-writer-v2",
      "vendor/example-model:latest",
      "example-model@20260101",
    ]) {
      assert.equal(isValidModelId(valid), true, `expected valid: ${valid}`);
    }
  });

  it("rejects empty, internal whitespace, control chars, ?, #, .., and > 256 chars", () => {
    for (const invalid of [
      "",
      "   ",
      "fake model",
      "fake-model\tfast",
      "fake-model\nfast",
      "fake-model\x00fast",
      "models/fake?key=1",
      "models/fake#frag",
      "models/../secret",
      "a".repeat(257),
    ]) {
      assert.equal(isValidModelId(invalid), false, `expected invalid: ${JSON.stringify(invalid)}`);
    }
  });
});

describe("model-picker: createModelSelector", () => {
  it("renders zero preset buttons, enforces live Test before Save on modified IDs, and fails fast with zero fallback", async () => {
    const doc = createFakeDocument();
    const saved: { id: string; scope: string }[] = [];
    const tested: string[] = [];

    const selector = createModelSelector({
      defaultModel: "fake-model-alpha",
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
    const presetButtons = findAll(root, (n) => n.className.includes("kit-model-preset"));

    assert.ok(input && saveBtn && testBtn && statusEl);
    assert.equal(presetButtons.length, 0, "expected zero hardcoded model preset buttons");
    assert.equal(selector.getModelId(), "fake-model-alpha");
    assert.equal(saveBtn.disabled, false);
    assert.equal(testBtn.disabled, false);

    // Enter modified custom model ID -> Save is blocked until live Test verifies the exact ID
    input.value = "  publishers/example/models/fake-model-gamma  ";
    input.emit("input");
    assert.equal(saveBtn.disabled, true, "Save must stay disabled until modified model passes Test");
    assert.equal(testBtn.disabled, false);
    assert.equal(await selector.saveCurrentModel(), false, "saveCurrentModel must fail fast before Test");
    assert.equal(saved.length, 0);

    // Live Test verifies exact normalized model ID and unlocks Save
    const testRes = await selector.testCurrentModel();
    assert.equal(testRes.ok, true);
    assert.deepEqual(tested, ["publishers/example/models/fake-model-gamma"]);
    assert.equal(saveBtn.disabled, false, "Save must unlock after passing Test");
    assert.match(statusEl.className, /kit-status-success/);
    assert.match(statusEl.textContent, /Verified publishers\/example\/models\/fake-model-gamma \(142 ms\)/);

    // Save passes exact normalized model ID and active scope
    const saveOk = await selector.saveCurrentModel();
    assert.equal(saveOk, true);
    assert.deepEqual(saved, [
      { id: "publishers/example/models/fake-model-gamma", scope: "global" },
    ]);

    // Failed live test shows exact error without altering user input or unlocking Save
    input.value = "bad-custom-model";
    input.emit("input");
    assert.equal(saveBtn.disabled, true);
    const failRes = await selector.testCurrentModel();
    assert.equal(failRes.ok, false);
    assert.deepEqual(tested, [
      "publishers/example/models/fake-model-gamma",
      "bad-custom-model",
    ]);
    assert.equal(selector.getModelId(), "bad-custom-model");
    assert.equal(saveBtn.disabled, true, "Save must stay disabled after failed Test");
    assert.match(statusEl.className, /kit-status-error/);
    assert.match(statusEl.textContent, /404 NOT_FOUND/);
    assert.equal(await selector.saveCurrentModel(), false);
    assert.equal(saved.length, 1);
    assert.match(statusEl.textContent, /Run Test to verify bad-custom-model before saving/);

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
      defaultModel: "fake-model-alpha",
      scope: "global",
      snapshot: {
        globalModel: "fake-model-alpha",
        workspaceModel: "fake-model-beta",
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
    assert.equal(selector.getModelId(), "fake-model-alpha");
    assert.equal(overrideRow.hidden, false);

    // Switch to workspace scope -> displays workspace override value
    selector.setScope("workspace");
    assert.equal(scopeBadge.textContent, "This Workspace");
    assert.equal(selector.getModelId(), "fake-model-beta");

    // Click "Reset to General" -> calls callback, clears override, falls back to global value
    resetBtn.click();
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(resetCalls, 1);
    assert.equal(overrideRow.hidden, true);
    assert.equal(selector.getModelId(), "fake-model-alpha");

    // setSnapshot updates state cleanly
    selector.setSnapshot({
      globalModel: "fake-model-alpha",
      workspaceModel: "tunedModels/repo-model",
      workspaceBound: true,
    });
    assert.equal(selector.getModelId(), "tunedModels/repo-model");
    assert.equal(overrideRow.hidden, false);

    selector.destroy();
  });

  it("supports mode: 'form' with zero internal Save button, zero presets, and onChange Test-before-Save gating", async () => {
    const doc = createFakeDocument();
    const events: Array<{ id: string; dirty: boolean; valid: boolean; verified: boolean; canSave: boolean }> = [];
    const tested: string[] = [];

    const selector = createModelSelector({
      mode: "form",
      defaultModel: "fake-model-alpha",
      onChange: (modelId, st) => {
        events.push({
          id: modelId,
          dirty: st.dirty,
          valid: st.valid,
          verified: st.verified,
          canSave: st.canSave,
        });
      },
      onTest: async (modelId) => {
        tested.push(modelId);
        if (modelId === "fake-broken-model") {
          return { ok: false, message: "404 NOT_FOUND" };
        }
        return { ok: true, latencyMs: 55 };
      },
      document: doc,
    });

    const root = selector.element as unknown as FakeEl;
    assert.equal(root.getAttribute("data-kit-model-mode"), "form");
    assert.equal(findAll(root, (n) => n.getAttribute("data-kit-model-action") === "save").length, 0);
    assert.equal(findAll(root, (n) => n.className.includes("kit-model-preset")).length, 0);
    const testBtn = findAll(root, (n) => n.getAttribute("data-kit-model-action") === "test")[0];
    const input = findAll(root, (n) => n.tagName === "input")[0];
    assert.ok(testBtn && input);

    // Initial state: clean & valid
    assert.equal(selector.isDirty(), false);
    assert.equal(selector.canSave(), true);

    // Modifying model ID marks dirty & unverified (canSave=false) until live Test passes
    input.value = "fake-model-beta";
    input.emit("input");
    assert.equal(selector.isDirty(), true);
    assert.equal(selector.isVerified(), false);
    assert.equal(selector.canSave(), false);
    assert.equal(events[events.length - 1]?.canSave, false);

    // Running live Test passes -> unlocks canSave=true and notifies parent Settings form
    const res = await selector.testCurrentModel();
    assert.equal(res.ok, true);
    assert.deepEqual(tested, ["fake-model-beta"]);
    assert.equal(selector.isVerified(), true);
    assert.equal(selector.canSave(), true);
    assert.equal(events[events.length - 1]?.canSave, true);

    // Parent Settings calls markSaved() after atomic Save -> clean again
    selector.markSaved("fake-model-beta");
    assert.equal(selector.isDirty(), false);
    assert.equal(selector.getModelId(), "fake-model-beta");

    // Failed Test on another edit keeps canSave=false, and revert() restores saved model
    input.value = "fake-broken-model";
    input.emit("input");
    const fail = await selector.testCurrentModel();
    assert.equal(fail.ok, false);
    assert.equal(selector.canSave(), false);

    selector.revert();
    assert.equal(selector.getModelId(), "fake-model-beta");
    assert.equal(selector.isDirty(), false);

    // Standalone mode without onSave fails fast
    assert.throws(() =>
      createModelSelector({
        defaultModel: "fake-model-alpha",
        document: doc,
      }),
    );

    selector.destroy();
  });
});
