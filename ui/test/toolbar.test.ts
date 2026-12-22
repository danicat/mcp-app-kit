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
  createResponsiveToolbar,
  createToolbarLayoutSetting,
  isToolbarLayout,
  type ToolbarLayout,
} from "../dist/toolbar.js";

interface FakeEl {
  tagName: string;
  className: string;
  type: string;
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
  click(): void;
  remove(): void;
}

function createFakeDocument() {
  const makeEl = (tag: string): FakeEl => {
    const el: FakeEl = {
      tagName: tag,
      className: "",
      type: "",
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
      click() {
        for (const fn of [...(el.listeners.get("click") ?? [])]) {
          fn({ target: el });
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

describe("toolbar: createResponsiveToolbar", () => {
  it("defaults to wrap, toggles data-layout cleanly, appends nodes, and fails fast on invalid layout", () => {
    const doc = createFakeDocument();
    assert.equal(isToolbarLayout("wrap"), true);
    assert.equal(isToolbarLayout("scroll"), true);
    assert.equal(isToolbarLayout("grid"), false);

    const toolbar = createResponsiveToolbar({
      ariaLabel: "Editor actions",
      document: doc,
    });

    const el = toolbar.element as unknown as FakeEl;
    assert.equal(el.className, "kit-toolbar");
    assert.equal(el.getAttribute("role"), "toolbar");
    assert.equal(el.getAttribute("aria-label"), "Editor actions");
    assert.equal(el.getAttribute("data-layout"), "wrap");
    assert.equal(toolbar.getLayout(), "wrap");

    toolbar.setLayout("scroll");
    assert.equal(toolbar.getLayout(), "scroll");
    assert.equal(el.getAttribute("data-layout"), "scroll");

    const btnA = doc.createElement("button");
    const btnB = doc.createElement("button");
    toolbar.append(btnA, btnB);
    assert.equal(el.children.length, 2);

    assert.throws(
      () => toolbar.setLayout("stack" as unknown as ToolbarLayout),
      /Invalid toolbar layout/,
    );

    toolbar.destroy();
  });
});

describe("toolbar: createToolbarLayoutSetting", () => {
  it("renders Tool bar layout radiogroup (Wrap | Scroll) with card and bare variants", () => {
    const doc = createFakeDocument();
    const changes: { layout: ToolbarLayout; scope: string }[] = [];

    const setting = createToolbarLayoutSetting({
      onChange: (layout, scope) => {
        changes.push({ layout, scope });
      },
      document: doc,
    });

    const root = setting.element as unknown as FakeEl;
    assert.equal(root.tagName, "section");
    assert.equal(root.className, "kit-settings-card kit-toolbar-setting");

    const radioGroup = findAll(root, (n) => n.getAttribute("role") === "radiogroup")[0];
    const wrapBtn = findAll(root, (n) => n.getAttribute("data-layout-option") === "wrap")[0];
    const scrollBtn = findAll(root, (n) => n.getAttribute("data-layout-option") === "scroll")[0];

    assert.ok(radioGroup && wrapBtn && scrollBtn);
    assert.equal(radioGroup.getAttribute("aria-label"), "Tool bar layout");
    assert.equal(wrapBtn.getAttribute("aria-checked"), "true");
    assert.equal(scrollBtn.getAttribute("aria-checked"), "false");
    assert.equal(setting.getLayout(), "wrap");

    scrollBtn.click();
    assert.equal(setting.getLayout(), "scroll");
    assert.equal(wrapBtn.getAttribute("aria-checked"), "false");
    assert.equal(scrollBtn.getAttribute("aria-checked"), "true");
    assert.deepEqual(changes, [{ layout: "scroll", scope: "global" }]);

    // Programmatic setLayout updates UI without firing onChange
    setting.setLayout("wrap");
    assert.equal(setting.getLayout(), "wrap");
    assert.equal(wrapBtn.getAttribute("aria-checked"), "true");
    assert.equal(changes.length, 1);

    setting.destroy();

    // Bare variant renders .kit-toolbar-setting-row
    const bareSetting = createToolbarLayoutSetting({
      bare: true,
      initialLayout: "scroll",
      document: doc,
    });
    const bareRoot = bareSetting.element as unknown as FakeEl;
    assert.equal(bareRoot.tagName, "div");
    assert.equal(bareRoot.className, "kit-toolbar-setting-row");
    assert.equal(bareSetting.getLayout(), "scroll");
    bareSetting.destroy();
  });

  it("supports two-tier General / This Workspace overrides and Reset to General", async () => {
    const doc = createFakeDocument();
    let resetCalls = 0;
    const changes: { layout: ToolbarLayout; scope: string }[] = [];

    const setting = createToolbarLayoutSetting({
      scope: "global",
      snapshot: {
        globalLayout: "wrap",
        workspaceLayout: "scroll",
        workspaceBound: true,
      },
      onChange: (layout, scope) => {
        changes.push({ layout, scope });
      },
      onResetWorkspaceOverride: async () => {
        resetCalls++;
      },
      document: doc,
    });

    const root = setting.element as unknown as FakeEl;
    const overrideRow = findAll(
      root,
      (n) => n.className === "kit-settings-override-row",
    )[0];
    const resetBtn = findAll(
      root,
      (n) => n.className.includes("kit-settings-reset-btn"),
    )[0];
    const wrapBtn = findAll(root, (n) => n.getAttribute("data-layout-option") === "wrap")[0];

    assert.ok(overrideRow && resetBtn && wrapBtn);
    assert.equal(setting.getLayout(), "wrap");
    assert.equal(overrideRow.hidden, false);

    // Switch to workspace scope -> reflects workspace override ("scroll")
    setting.setScope("workspace");
    assert.equal(setting.getLayout(), "scroll");

    // Click Reset to General -> reverts workspace override and shows global ("wrap")
    resetBtn.click();
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(resetCalls, 1);
    assert.equal(overrideRow.hidden, true);
    assert.equal(setting.getLayout(), "wrap");

    // Click Wrap in workspace scope -> creates explicit workspace override
    wrapBtn.click();
    assert.equal(overrideRow.hidden, false);
    assert.deepEqual(changes, [{ layout: "wrap", scope: "workspace" }]);

    // setSnapshot updates state cleanly
    setting.setSnapshot({
      globalLayout: "scroll",
      workspaceBound: true,
    });
    assert.equal(setting.getLayout(), "scroll");
    assert.equal(overrideRow.hidden, true);

    setting.destroy();
  });
});
