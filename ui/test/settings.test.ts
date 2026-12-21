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
  applySettingsPatch,
  getScopedSettingValue,
  isWorkspaceOverridden,
  resetWorkspaceOverrideKey,
  resolveEffectiveSettings,
} from "../dist/settings.js";
import {
  createSettingsDialog,
  renderWorkspaceOverrideIndicator,
} from "../dist/settings-dialog.js";

interface DemoPrefs extends Record<string, unknown> {
  theme: "host" | "light" | "dark";
  showHidden: boolean;
  toolbarDensity: "compact" | "comfortable";
}

const DEFAULTS: DemoPrefs = {
  theme: "host",
  showHidden: false,
  toolbarDensity: "compact",
};

describe("two-tier settings (General + Workspace Override)", () => {
  it("merges defaults <- global <- workspace and computes overrides accurately", () => {
    const unbound = resolveEffectiveSettings(
      DEFAULTS,
      { theme: "dark" },
      { theme: "light", showHidden: true },
      { workspaceBound: false },
    );
    assert.equal(unbound.workspaceBound, false);
    assert.equal(unbound.effective.theme, "dark");
    assert.equal(unbound.effective.showHidden, false);
    assert.deepEqual(unbound.overrides, []);

    const bound = resolveEffectiveSettings(
      DEFAULTS,
      { theme: "dark", toolbarDensity: "comfortable" },
      { theme: "light", showHidden: true },
      {
        workspaceBound: true,
        globalPath: "/data/settings.json",
        workspacePath: "/repo/.demo/settings.json",
      },
    );
    assert.equal(bound.workspaceBound, true);
    assert.equal(bound.effective.theme, "light");
    assert.equal(bound.effective.showHidden, true);
    assert.equal(bound.effective.toolbarDensity, "comfortable");
    assert.deepEqual(bound.overrides, ["showHidden", "theme"]);

    assert.equal(getScopedSettingValue(bound, "global", "theme"), "dark");
    assert.equal(getScopedSettingValue(bound, "workspace", "theme"), "light");
    assert.equal(getScopedSettingValue(bound, "workspace", "toolbarDensity"), "comfortable");
    assert.equal(isWorkspaceOverridden(bound, "theme"), true);
    assert.equal(isWorkspaceOverridden(bound, "toolbarDensity"), false);
  });

  it("applies scoped patches, resets local overrides back to General, and fails fast on unbound workspace writes", () => {
    const unbound = resolveEffectiveSettings(DEFAULTS, {}, {}, { workspaceBound: false });
    assert.throws(
      () => applySettingsPatch(unbound, "workspace", { theme: "dark" }),
      /no workspace is bound/i,
    );

    let snap = resolveEffectiveSettings(DEFAULTS, {}, {}, { workspaceBound: true });
    snap = applySettingsPatch(snap, "global", { theme: "dark" });
    assert.equal(snap.effective.theme, "dark");
    assert.deepEqual(snap.overrides, []);

    snap = applySettingsPatch(snap, "workspace", { theme: "light", showHidden: true });
    assert.equal(snap.effective.theme, "light");
    assert.equal(snap.effective.showHidden, true);
    assert.deepEqual(snap.overrides, ["showHidden", "theme"]);

    snap = resetWorkspaceOverrideKey(snap, "theme");
    assert.equal(snap.effective.theme, "dark");
    assert.equal(snap.effective.showHidden, true);
    assert.deepEqual(snap.overrides, ["showHidden"]);
  });

  it("wires General / This Workspace scope switcher inside Shadow-DOM Settings dialog", () => {
    const scopeEvents: string[] = [];
    const created: Array<Record<string, unknown>> = [];

    const makeEl = (tag: string): Record<string, unknown> => {
      const attrs = new Map<string, string>();
      const listeners = new Map<string, Array<(ev: unknown) => void>>();
      const children: unknown[] = [];
      const el: Record<string, unknown> = {
        tagName: tag.toUpperCase(),
        id: "",
        className: "",
        type: "",
        textContent: "",
        hidden: false,
        disabled: false,
        open: false,
        children,
        setAttribute(k: string, v: string) {
          attrs.set(k, v);
        },
        getAttribute(k: string) {
          return attrs.get(k) ?? null;
        },
        removeAttribute(k: string) {
          attrs.delete(k);
        },
        appendChild(child: unknown) {
          children.push(child);
          return child;
        },
        addEventListener(type: string, fn: (ev: unknown) => void) {
          const list = listeners.get(type) ?? [];
          list.push(fn);
          listeners.set(type, list);
        },
        removeEventListener(type: string, fn: (ev: unknown) => void) {
          const list = listeners.get(type) ?? [];
          const idx = list.indexOf(fn);
          if (idx >= 0) list.splice(idx, 1);
        },
        click() {
          if (this.disabled) return;
          for (const fn of listeners.get("click") ?? []) {
            fn({});
          }
        },
        showModal() {
          this.open = true;
        },
        close() {
          this.open = false;
        },
        getBoundingClientRect() {
          return { top: 0, left: 0, width: 400, height: 300 };
        },
        remove() {},
      };
      created.push(el);
      return el;
    };

    const fakeDoc = {
      documentElement: makeEl("html"),
      body: makeEl("body"),
      createElement: (tag: string) => makeEl(tag),
      createElementNS: (_ns: string, tag: string) => makeEl(tag),
    } as unknown as Document;

    const handle = createSettingsDialog({
      document: fakeDoc,
      bindShortcut: false,
      scopes: {
        workspaceBound: false,
        onScopeChange: (scope) => {
          scopeEvents.push(scope);
        },
      },
    });

    const generalBtn = created.find(
      (e) => (e.getAttribute as (k: string) => string | null)("data-kit-settings-scope") === "global",
    )!;
    const workspaceBtn = created.find(
      (e) => (e.getAttribute as (k: string) => string | null)("data-kit-settings-scope") === "workspace",
    )!;

    // Unbound: starts on General, This Workspace disabled, setScope("workspace") ignored
    assert.equal(handle.getScope(), "global");
    assert.equal(workspaceBtn.disabled, true);
    handle.setScope("workspace");
    assert.equal(handle.getScope(), "global");

    // Bind workspace -> This Workspace enabled and clickable
    handle.setWorkspaceBound(true, "paint-studio");
    assert.equal(workspaceBtn.disabled, false);
    (workspaceBtn.click as () => void)();
    assert.equal(handle.getScope(), "workspace");
    assert.deepEqual(scopeEvents, ["workspace"]);

    // Unbind workspace -> automatically reverts to General and notifies onScopeChange
    handle.setWorkspaceBound(false);
    assert.equal(handle.getScope(), "global");
    assert.equal(workspaceBtn.disabled, true);
    assert.deepEqual(scopeEvents, ["workspace", "global"]);

    // Override indicator helper renders Reset button and fires callback
    let resetFired = false;
    const indicator = renderWorkspaceOverrideIndicator(
      true,
      () => {
        resetFired = true;
      },
      fakeDoc,
    ) as unknown as { hidden: boolean; children: Array<{ click?: () => void }> };
    assert.equal(indicator.hidden, false);
    indicator.children[1]?.click?.();
    assert.equal(resetFired, true);
    assert.ok(generalBtn);

    handle.destroy();
  });
});
