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
  attachDialogLightDismissFallback,
  createSettingsDialog,
  renderAIAuthCard,
  renderWorkspaceOverrideIndicator,
} from "../dist/settings-dialog.js";

interface FakeDialog {
  tagName: string;
  className: string;
  open: boolean;
  attributes: Map<string, string>;
  listeners: Map<string, ((event: unknown) => void)[]>;
  children: unknown[];
  showModalCalls: number;
  closeCalls: number;
  setAttribute(name: string, value: string): void;
  getAttribute(name: string): string | null;
  addEventListener(event: string, fn: (event: unknown) => void): void;
  removeEventListener(event: string, fn: (event: unknown) => void): void;
  appendChild(child: unknown): unknown;
  getBoundingClientRect(): { top: number; left: number; width: number; height: number };
  showModal(): void;
  close(): void;
  remove(): void;
  emit(event: string, payload: unknown): void;
}

function createFakeDialog(): FakeDialog {
  const dialog: FakeDialog = {
    tagName: "dialog",
    className: "",
    open: false,
    attributes: new Map(),
    listeners: new Map(),
    children: [],
    showModalCalls: 0,
    closeCalls: 0,
    setAttribute(name, value) {
      this.attributes.set(name, value);
    },
    getAttribute(name) {
      return this.attributes.get(name) ?? null;
    },
    addEventListener(event, fn) {
      const list = this.listeners.get(event) ?? [];
      list.push(fn);
      this.listeners.set(event, list);
    },
    removeEventListener(event, fn) {
      const list = this.listeners.get(event) ?? [];
      this.listeners.set(
        event,
        list.filter((item) => item !== fn),
      );
    },
    appendChild(child) {
      this.children.push(child);
      return child;
    },
    getBoundingClientRect() {
      return { top: 100, left: 100, width: 300, height: 200 };
    },
    showModal() {
      this.open = true;
      this.showModalCalls++;
    },
    close() {
      this.open = false;
      this.closeCalls++;
      this.emit("close", {});
    },
    remove() {},
    emit(event, payload) {
      for (const fn of this.listeners.get(event) ?? []) {
        fn(payload);
      }
    },
  };
  return dialog;
}

describe("settings-dialog", () => {
  it("closes only on backdrop clicks outside getBoundingClientRect() in fallback mode", () => {
    const dialog = createFakeDialog();
    dialog.showModal();

    const detach = attachDialogLightDismissFallback(
      dialog as unknown as HTMLDialogElement,
      { force: true },
    );

    // 1. Click on child element inside dialog -> must NOT close
    dialog.emit("click", { target: {}, clientX: 10, clientY: 10 });
    assert.equal(dialog.open, true);
    assert.equal(dialog.closeCalls, 0);

    // 2. Click on dialog element itself INSIDE bounding box (padding/background) -> must NOT close
    dialog.emit("click", { target: dialog, clientX: 250, clientY: 200 });
    assert.equal(dialog.open, true);
    assert.equal(dialog.closeCalls, 0);

    // 3. Click on dialog element itself OUTSIDE bounding box (backdrop) -> MUST close
    dialog.emit("click", { target: dialog, clientX: 20, clientY: 20 });
    assert.equal(dialog.open, false);
    assert.equal(dialog.closeCalls, 1);

    detach();
  });

  it("skips fallback listener when HTMLDialogElement.prototype already supports closedBy", () => {
    const prevDescriptor = Object.getOwnPropertyDescriptor(
      globalThis,
      "HTMLDialogElement",
    );
    try {
      Object.defineProperty(globalThis, "HTMLDialogElement", {
        configurable: true,
        value: { prototype: { closedBy: "any" } },
      });

      const dialog = createFakeDialog();
      attachDialogLightDismissFallback(dialog as unknown as HTMLDialogElement);
      assert.equal(dialog.listeners.get("click")?.length ?? 0, 0);
    } finally {
      if (prevDescriptor) {
        Object.defineProperty(globalThis, "HTMLDialogElement", prevDescriptor);
      } else {
        delete (globalThis as Record<string, unknown>).HTMLDialogElement;
      }
    }
  });

  it("creates <dialog closedby=\"any\" aria-labelledby=\"...\"> with Cmd/Ctrl+, shortcut and clean AI card copy", () => {
    const dialog = createFakeDialog();
    const keyListeners: ((e: unknown) => void)[] = [];
    const textNodes: string[] = [];
    let configuredClicks = 0;

    const makeEl = (tag: string): Record<string, unknown> => {
      if (tag === "dialog") {
        return dialog as unknown as Record<string, unknown>;
      }
      const attrs = new Map<string, string>();
      const listeners = new Map<string, (() => void)[]>();
      const children: unknown[] = [];
      let text = "";
      const el: Record<string, unknown> = {
        tagName: tag,
        id: "",
        className: "",
        type: "",
        parentNode: null,
        get textContent() {
          return text;
        },
        set textContent(val: string) {
          text = val;
          textNodes.push(val);
        },
        setAttribute(k: string, v: string) {
          attrs.set(k, v);
        },
        getAttribute(k: string) {
          return attrs.get(k) ?? null;
        },
        appendChild(child: Record<string, unknown>) {
          child.parentNode = el;
          children.push(child);
          return child;
        },
        prepend(child: Record<string, unknown>) {
          child.parentNode = el;
          children.unshift(child);
        },
        replaceChild(next: Record<string, unknown>, prev: Record<string, unknown>) {
          const idx = children.indexOf(prev);
          if (idx >= 0) {
            next.parentNode = el;
            children[idx] = next;
          }
        },
        addEventListener(ev: string, fn: () => void) {
          const list = listeners.get(ev) ?? [];
          list.push(fn);
          listeners.set(ev, list);
        },
        click() {
          for (const fn of listeners.get("click") ?? []) {
            fn();
          }
        },
        children,
      };
      return el;
    };

    const fakeDoc = {
      body: makeEl("body"),
      createElement: (tag: string) => makeEl(tag),
      createElementNS: (_ns: string, tag: string) => makeEl(tag),
    } as unknown as Document;

    const fakeWindow = {
      addEventListener(ev: string, fn: (e: unknown) => void) {
        if (ev === "keydown") keyListeners.push(fn);
      },
      removeEventListener(ev: string, fn: (e: unknown) => void) {
        if (ev === "keydown") {
          const idx = keyListeners.indexOf(fn);
          if (idx >= 0) keyListeners.splice(idx, 1);
        }
      },
    } as unknown as EventTarget;

    let openCalls = 0;
    let closeCalls = 0;

    const handle = createSettingsDialog({
      title: "Settings",
      titleId: "settings-heading",
      document: fakeDoc,
      shortcutTarget: fakeWindow,
      onOpen() {
        openCalls++;
      },
      onClose() {
        closeCalls++;
      },
    });

    assert.equal(handle.element.className, "kit-settings-host");
    assert.equal(handle.shadowRoot, null);
    assert.equal(dialog.getAttribute("closedby"), "any");
    assert.equal(dialog.getAttribute("aria-labelledby"), "settings-heading");
    assert.equal(openCalls, 0);

    // Cmd+, opens via showModal() and fires onOpen
    let prevented = false;
    keyListeners[0]?.({
      key: ",",
      metaKey: true,
      ctrlKey: false,
      altKey: false,
      shiftKey: false,
      preventDefault() {
        prevented = true;
      },
    });
    assert.equal(prevented, true);
    assert.equal(dialog.open, true);
    assert.equal(dialog.showModalCalls, 1);
    assert.equal(openCalls, 1);

    // Calling open() while already open does NOT double-fire onOpen
    handle.open();
    assert.equal(openCalls, 1);

    // Close then reopen programmatically -> fires onClose and onOpen
    handle.close();
    assert.equal(closeCalls, 1);
    handle.open();
    assert.equal(openCalls, 2);

    // Render AI Authentication card and verify zero forbidden meta-commentary words
    const card = handle.renderAIAuthCard(
      {
        configured: true,
        backend: "gemini_enterprise",
        envPath: "/tmp/example/.env",
        project: "acme-cloud",
        location: "global",
      },
      () => {
        configuredClicks++;
      },
    );
    assert.ok(card);
    const renderedCopy = textNodes.join(" ");
    assert.match(renderedCopy, /App AI/);
    assert.match(renderedCopy, /Enterprise \/ ADC/);
    assert.match(renderedCopy, /Configure App AI/);
    assert.doesNotMatch(
      renderedCopy,
      /Layer 1|Read-Only|mode 0600|never stored through this UI|Local AI|Local Gemini|local API key/i,
    );

    // setAuthStatus updates the card while preserving onConfigure callback
    const updatedCard = handle.setAuthStatus({
      configured: true,
      backend: "gemini_api",
      envPath: "/tmp/example/.env",
    });
    assert.ok(updatedCard);
    assert.match(textNodes.join(" "), /API Key/);

    // Standalone renderAIAuthCard smoke check
    const standalone = renderAIAuthCard(
      { configured: false, backend: "none", envPath: "/tmp/example/.env" },
      () => {
        configuredClicks++;
      },
      fakeDoc,
    );
    assert.ok(standalone);
    assert.equal(configuredClicks, 0);

    handle.destroy();
    assert.equal(keyListeners.length, 0);
  });

  it("mounts modal shell and AI card inside open Shadow DOM with <slot> for custom body and theme sync", () => {
    const dialog = createFakeDialog();

    const makeEl = (tag: string): Record<string, unknown> => {
      if (tag === "dialog") {
        return dialog as unknown as Record<string, unknown>;
      }
      const attrs = new Map<string, string>();
      const children: unknown[] = [];
      const el: Record<string, unknown> = {
        tagName: tag,
        id: "",
        className: "",
        type: "",
        textContent: "",
        parentNode: null,
        children,
        shadowRoot: null,
        setAttribute(k: string, v: string) {
          attrs.set(k, v);
        },
        getAttribute(k: string) {
          return attrs.get(k) ?? null;
        },
        removeAttribute(k: string) {
          attrs.delete(k);
        },
        appendChild(child: Record<string, unknown>) {
          child.parentNode = el;
          children.push(child);
          return child;
        },
        replaceChild(next: Record<string, unknown>, prev: Record<string, unknown>) {
          const idx = children.indexOf(prev);
          if (idx >= 0) {
            next.parentNode = el;
            children[idx] = next;
          }
        },
        addEventListener() {},
        remove() {},
        attachShadow(init: { mode: string }) {
          assert.equal(init.mode, "open");
          const sr = makeEl("#shadow-root");
          el.shadowRoot = sr;
          return sr;
        },
      };
      return el;
    };

    const docEl = makeEl("html");
    (docEl.setAttribute as (k: string, v: string) => void)("data-theme", "dark");

    const fakeDoc = {
      documentElement: docEl,
      body: makeEl("body"),
      createElement: (tag: string) => makeEl(tag),
      createElementNS: (_ns: string, tag: string) => makeEl(tag),
    } as unknown as Document;

    const handle = createSettingsDialog({
      title: "Preferences",
      document: fakeDoc,
      bindShortcut: false,
    });

    assert.ok(handle.shadowRoot, "settings dialog should attach open Shadow Root");
    assert.equal(handle.element.getAttribute("data-theme"), "dark");

    const shadowChildren = (handle.shadowRoot as unknown as { children: Record<string, unknown>[] }).children;
    const styleEl = shadowChildren.find((c) => c.tagName === "style");
    assert.ok(styleEl);
    const css = String(styleEl.textContent);
    assert.match(css, /position:\s*fixed;/);
    assert.match(css, /inset:\s*0;/);
    assert.match(css, /margin:\s*auto;/);
    assert.doesNotMatch(css, /@layer\s+kit/);
    assert.ok(shadowChildren.includes(dialog as unknown as Record<string, unknown>));

    // Custom body container lives in light DOM on host so it projects into <slot>
    const hostChildren = (handle.element as unknown as { children: unknown[] }).children;
    assert.ok(hostChildren.includes(handle.body));
    assert.equal(handle.body.className, "kit-settings-custom-body");

    handle.destroy();
  });
});
