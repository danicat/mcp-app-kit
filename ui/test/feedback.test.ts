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
  createToastRegion,
  dismissKitTooltips,
  initKitTooltips,
  KIT_DISMISS_TOOLTIPS_EVENT,
  showToast,
} from "../dist/feedback.js";
import { ModalStack } from "../dist/modal.js";

interface MockRect {
  top: number;
  left: number;
  width: number;
  height: number;
  right: number;
  bottom: number;
}

interface MockElement {
  tagName: string;
  id: string;
  className: string;
  type: string;
  textContent: string;
  hidden: boolean;
  style: Record<string, string>;
  parentNode: MockElement | null;
  parentElement: MockElement | null;
  ownerDocument: Document | null;
  shadowRoot: MockElement | null;
  children: MockElement[];
  attributes: Map<string, string>;
  listeners: Map<string, Array<{ fn: (ev: unknown) => void; capture: boolean }>>;
  rect: MockRect;
  popoverShowCalls: number;
  popoverHideCalls: number;
  popoverOpen: boolean;
  setAttribute(k: string, v: string): void;
  getAttribute(k: string): string | null;
  removeAttribute(k: string): void;
  appendChild(child: MockElement): MockElement;
  removeChild(child: MockElement): MockElement;
  addEventListener(type: string, fn: (ev: unknown) => void, capture?: boolean): void;
  removeEventListener(type: string, fn: (ev: unknown) => void, capture?: boolean): void;
  getBoundingClientRect(): MockRect;
  contains(node: unknown): boolean;
  querySelector(selector: string): MockElement | null;
  click(): void;
  remove(): void;
  attachShadow?: (init: { mode: string }) => MockElement;
  showPopover?: () => void;
  hidePopover?: () => void;
}

function createMockDom(opts: {
  withShadowDom?: boolean;
  withPopover?: boolean;
  theme?: "light" | "dark";
  viewportWidth?: number;
  viewportHeight?: number;
} = {}): {
  doc: Document;
  win: Window;
  body: MockElement;
  docEl: MockElement;
  createElement: (tag: string) => MockElement;
  emitDoc: (type: string, payload?: Record<string, unknown>) => void;
  emitWin: (type: string, payload?: Record<string, unknown>) => void;
  docEventCount: (type: string) => number;
  winEventCount: (type: string) => number;
} {
  let docRef: Document;
  const docListeners = new Map<string, Array<{ fn: (ev: unknown) => void; capture: boolean }>>();
  const winListeners = new Map<string, Array<{ fn: (ev: unknown) => void; capture: boolean }>>();

  const makeEl = (tag: string): MockElement => {
    const attrs = new Map<string, string>();
    const listeners = new Map<string, Array<{ fn: (ev: unknown) => void; capture: boolean }>>();
    const children: MockElement[] = [];

    const el: MockElement = {
      tagName: tag.toLowerCase(),
      id: "",
      className: "",
      type: "",
      textContent: "",
      hidden: false,
      style: {},
      parentNode: null,
      parentElement: null,
      ownerDocument: docRef ?? null,
      shadowRoot: null,
      children,
      attributes: attrs,
      listeners,
      rect: { top: 40, left: 40, width: 80, height: 32, right: 120, bottom: 72 },
      popoverShowCalls: 0,
      popoverHideCalls: 0,
      popoverOpen: false,
      setAttribute(k, v) {
        attrs.set(k, v);
      },
      getAttribute(k) {
        return attrs.get(k) ?? null;
      },
      removeAttribute(k) {
        attrs.delete(k);
      },
      appendChild(child) {
        child.parentNode = el;
        child.parentElement = el;
        children.push(child);
        return child;
      },
      removeChild(child) {
        const idx = children.indexOf(child);
        if (idx >= 0) {
          children.splice(idx, 1);
          child.parentNode = null;
          child.parentElement = null;
        }
        return child;
      },
      addEventListener(type, fn, capture = false) {
        const list = listeners.get(type) ?? [];
        list.push({ fn, capture: Boolean(capture) });
        listeners.set(type, list);
      },
      removeEventListener(type, fn, capture = false) {
        const list = listeners.get(type) ?? [];
        listeners.set(
          type,
          list.filter((item) => item.fn !== fn || item.capture !== Boolean(capture)),
        );
      },
      getBoundingClientRect() {
        return el.rect;
      },
      contains(node) {
        if (node === el) return true;
        for (const child of children) {
          if (child.contains(node)) return true;
        }
        return false;
      },
      querySelector(selector) {
        const cls = selector.startsWith(".") ? selector.slice(1) : "";
        for (const child of children) {
          if (cls && child.className.split(/\s+/).includes(cls)) {
            return child;
          }
          const nested = child.querySelector(selector);
          if (nested) return nested;
        }
        return null;
      },
      click() {
        for (const item of [...(listeners.get("click") ?? [])]) {
          item.fn({ type: "click", target: el });
        }
      },
      remove() {
        el.parentNode?.removeChild(el);
      },
    };

    if (opts.withShadowDom) {
      el.attachShadow = (init: { mode: string }) => {
        assert.equal(init.mode, "open");
        const sr = makeEl("#shadow-root");
        el.shadowRoot = sr;
        return sr;
      };
    }

    if (opts.withPopover) {
      el.showPopover = () => {
        el.popoverShowCalls++;
        el.popoverOpen = true;
      };
      el.hidePopover = () => {
        el.popoverHideCalls++;
        el.popoverOpen = false;
      };
    }

    return el;
  };

  const docEl = makeEl("html");
  (docEl as unknown as { clientWidth: number; clientHeight: number }).clientWidth =
    opts.viewportWidth ?? 380;
  (docEl as unknown as { clientWidth: number; clientHeight: number }).clientHeight =
    opts.viewportHeight ?? 640;
  if (opts.theme) {
    docEl.setAttribute("data-theme", opts.theme);
  }
  const body = makeEl("body");

  docRef = {
    documentElement: docEl,
    body,
    createElement: (tag: string) => makeEl(tag),
    createElementNS: (_ns: string, tag: string) => makeEl(tag),
    addEventListener(type: string, fn: (ev: unknown) => void, capture = false) {
      const list = docListeners.get(type) ?? [];
      list.push({ fn, capture: Boolean(capture) });
      docListeners.set(type, list);
    },
    removeEventListener(type: string, fn: (ev: unknown) => void, capture = false) {
      const list = docListeners.get(type) ?? [];
      docListeners.set(
        type,
        list.filter((item) => item.fn !== fn || item.capture !== Boolean(capture)),
      );
    },
    dispatchEvent(ev: { type: string }) {
      for (const item of [...(docListeners.get(ev.type) ?? [])]) {
        item.fn(ev);
      }
      return true;
    },
  } as unknown as Document;

  docEl.ownerDocument = docRef;
  body.ownerDocument = docRef;

  const win = {
    innerWidth: opts.viewportWidth ?? 380,
    innerHeight: opts.viewportHeight ?? 640,
    addEventListener(type: string, fn: (ev: unknown) => void, capture = false) {
      const list = winListeners.get(type) ?? [];
      list.push({ fn, capture: Boolean(capture) });
      winListeners.set(type, list);
    },
    removeEventListener(type: string, fn: (ev: unknown) => void, capture = false) {
      const list = winListeners.get(type) ?? [];
      winListeners.set(
        type,
        list.filter((item) => item.fn !== fn || item.capture !== Boolean(capture)),
      );
    },
  } as unknown as Window;

  return {
    doc: docRef,
    win,
    body,
    docEl,
    createElement: makeEl,
    emitDoc: (type, payload = {}) => {
      const ev = { type, ...payload };
      for (const item of [...(docListeners.get(type) ?? [])]) {
        item.fn(ev);
      }
    },
    emitWin: (type, payload = {}) => {
      const ev = { type, ...payload };
      for (const item of [...(winListeners.get(type) ?? [])]) {
        item.fn(ev);
      }
    },
    docEventCount: (type) => (docListeners.get(type) ?? []).length,
    winEventCount: (type) => (winListeners.get(type) ?? []).length,
  };
}

function findInTree(
  root: MockElement,
  predicate: (el: MockElement) => boolean,
): MockElement | null {
  if (predicate(root)) return root;
  if (root.shadowRoot) {
    const inShadow = findInTree(root.shadowRoot, predicate);
    if (inShadow) return inShadow;
  }
  for (const child of root.children) {
    const nested = findInTree(child, predicate);
    if (nested) return nested;
  }
  return null;
}

describe("Managed Top-Layer Tooltip Controller", () => {
  it("mounts Shadow DOM popover tooltip, renders kbd, and clamps coordinates at 380px viewport edges", () => {
    const dom = createMockDom({
      withShadowDom: true,
      withPopover: true,
      theme: "dark",
      viewportWidth: 380,
      viewportHeight: 640,
    });

    const controller = initKitTooltips({
      document: dom.doc,
      window: dom.win,
    });

    assert.equal(controller.element.className, "kit-tooltip-host");
    assert.ok(controller.shadowRoot);
    assert.equal(controller.element.getAttribute("data-theme"), "dark");
    assert.equal(controller.tooltip.getAttribute("role"), "tooltip");
    assert.equal(controller.tooltip.getAttribute("popover"), "manual");
    assert.equal(controller.isVisible(), false);

    // Give the tooltip a realistic rendered box size
    const tipEl = controller.tooltip as unknown as MockElement;
    tipEl.rect = { top: 0, left: 0, width: 160, height: 28, right: 160, bottom: 28 };

    // 1. Trigger near far-left edge -> left must clamp >= 8px
    const leftTrigger = dom.createElement("button");
    leftTrigger.setAttribute("data-kit-tooltip", "Open settings");
    leftTrigger.setAttribute("data-kit-tooltip-kbd", "⌘,");
    leftTrigger.rect = { top: 12, left: 2, width: 28, height: 28, right: 30, bottom: 40 };

    dom.emitDoc("pointerenter", { target: leftTrigger });
    assert.equal(controller.isVisible(), true);
    assert.equal(tipEl.popoverShowCalls, 1);

    const kbdEl = findInTree(tipEl, (el) => el.tagName === "kbd");
    assert.ok(kbdEl);
    assert.equal(kbdEl.textContent, "⌘,");

    const clampedLeft1 = parseInt(tipEl.style.left ?? "0", 10);
    assert.ok(clampedLeft1 >= 8, `expected clampedLeft >= 8, got ${clampedLeft1}`);
    assert.ok(
      clampedLeft1 + 160 <= 372,
      `expected tooltip right edge <= 372 at 380px viewport, got ${clampedLeft1 + 160}`,
    );

    // 2. Trigger near far-right + bottom edge -> clamps left <= 212 and flips to top placement
    const rightBottomTrigger = dom.createElement("button");
    rightBottomTrigger.setAttribute("data-kit-tooltip", "Deploy changes");
    rightBottomTrigger.setAttribute("data-kit-tooltip-placement", "bottom");
    rightBottomTrigger.rect = {
      top: 604,
      left: 348,
      width: 28,
      height: 28,
      right: 376,
      bottom: 632,
    };

    dom.emitDoc("focusin", { target: rightBottomTrigger });
    assert.equal(controller.isVisible(), true);
    const clampedLeft2 = parseInt(tipEl.style.left ?? "0", 10);
    const clampedTop2 = parseInt(tipEl.style.top ?? "0", 10);
    assert.ok(clampedLeft2 >= 8 && clampedLeft2 + 160 <= 372);
    assert.ok(clampedTop2 >= 8 && clampedTop2 + 28 <= 632);
    assert.equal(tipEl.getAttribute("data-kit-tooltip-actual-placement"), "top");

    // 3. Explicit top placement near top edge flips to bottom
    const topEdgeTrigger = dom.createElement("button");
    topEdgeTrigger.setAttribute("data-kit-tooltip", "Back");
    topEdgeTrigger.setAttribute("data-kit-tooltip-placement", "top");
    topEdgeTrigger.rect = { top: 4, left: 120, width: 40, height: 24, right: 160, bottom: 28 };
    controller.showFor(topEdgeTrigger as unknown as HTMLElement);
    assert.equal(tipEl.getAttribute("data-kit-tooltip-actual-placement"), "bottom");

    controller.destroy();
    assert.equal(dom.docEventCount("scroll"), 0);
    assert.equal(dom.winEventCount("blur"), 0);
  });

  it("auto-dismisses immediately on clicks, leaves, blur, scroll, keys, custom event, modal push, and showToast", () => {
    const dom = createMockDom({ withShadowDom: false, withPopover: false });
    const controller = initKitTooltips({ document: dom.doc, window: dom.win });
    const tipEl = controller.tooltip as unknown as MockElement;

    // Fallback fixed positioning when popover is unsupported
    assert.equal(tipEl.style.position, "fixed");
    assert.ok(Number(tipEl.style.zIndex) > 0);

    const trigger = dom.createElement("button");
    trigger.setAttribute("data-kit-tooltip", "Refresh");
    const childIcon = dom.createElement("span");
    trigger.appendChild(childIcon);

    const reopen = (): void => {
      dom.emitDoc("mouseover", { target: childIcon });
      assert.equal(controller.isVisible(), true);
    };

    // Moving to a child inside the trigger via mouseout does NOT dismiss
    reopen();
    dom.emitDoc("mouseout", { target: trigger, relatedTarget: childIcon });
    assert.equal(controller.isVisible(), true);

    // Leaving trigger via mouseout dismisses immediately
    dom.emitDoc("mouseout", { target: trigger, relatedTarget: dom.body });
    assert.equal(controller.isVisible(), false);

    // pointerleave dismisses immediately
    reopen();
    dom.emitDoc("pointerleave", { target: trigger, relatedTarget: dom.body });
    assert.equal(controller.isVisible(), false);

    // pointerdown, mousedown, click dismiss immediately
    for (const evType of ["pointerdown", "mousedown", "click", "focusout", "blur", "scroll"]) {
      reopen();
      dom.emitDoc(evType, { target: trigger });
      assert.equal(controller.isVisible(), false, `${evType} must immediately dismiss tooltip`);
    }

    // keydown Escape, Enter, Space dismiss immediately
    for (const key of ["Escape", "Enter", " "]) {
      reopen();
      dom.emitDoc("keydown", { key });
      assert.equal(controller.isVisible(), false, `keydown ${JSON.stringify(key)} must dismiss tooltip`);
    }

    // window blur dismisses immediately
    reopen();
    dom.emitWin("blur");
    assert.equal(controller.isVisible(), false);

    // Custom event & dismissKitTooltips(doc) dismiss immediately
    reopen();
    dom.emitDoc(KIT_DISMISS_TOOLTIPS_EVENT);
    assert.equal(controller.isVisible(), false);

    reopen();
    dismissKitTooltips(dom.doc);
    assert.equal(controller.isVisible(), false);

    // ModalStack.push dismisses immediately
    reopen();
    const stack = new ModalStack();
    const dialog = dom.createElement("dialog");
    stack.push({
      id: "m",
      dialog: dialog as unknown as HTMLDialogElement,
      close: () => {},
    });
    assert.equal(controller.isVisible(), false);

    // showToast dismisses immediately
    reopen();
    const toast = showToast(
      { tone: "info", message: "Saved.", durationMs: 0 },
      { document: dom.doc },
    );
    assert.equal(controller.isVisible(), false);
    toast.dismiss();

    controller.destroy();
  });
});

describe("Non-Clipping Scrollable Toast Controller", () => {
  it("re-promotes popover to top layer on every toast, renders scrollable body + action row, and handles dismissal", () => {
    const dom = createMockDom({
      withShadowDom: true,
      withPopover: true,
      theme: "dark",
    });

    const region = createToastRegion({ document: dom.doc });
    assert.equal(region.element.className, "kit-toast-host");
    assert.ok(region.shadowRoot);
    assert.equal(region.element.getAttribute("data-theme"), "dark");

    const regionEl = findInTree(
      region.shadowRoot as unknown as MockElement,
      (el) => el.className === "kit-toast-region",
    );
    assert.ok(regionEl);
    assert.equal(regionEl.getAttribute("popover"), "manual");
    assert.equal(regionEl.hidden, true);

    // Show sticky danger toast with multiline stack trace + actions
    let sentToAgent = 0;
    let dismissedCb = 0;
    const dangerItem = region.show({
      id: "err-1",
      tone: "danger",
      title: "Build failed",
      message: "Line 1: syntax error\nLine 2: unexpected token\nLine 3: details...",
      actions: [
        {
          label: "Send to Agent",
          primary: true,
          onClick: (dismiss) => {
            sentToAgent++;
            dismiss();
          },
        },
        {
          label: "Copy",
          onClick: () => {},
        },
      ],
      onDismiss: () => {
        dismissedCb++;
      },
    });

    assert.equal(region.count(), 1);
    assert.equal(regionEl.hidden, false);
    assert.equal(regionEl.popoverShowCalls, 1);

    const card = dangerItem.element as unknown as MockElement;
    assert.equal(card.getAttribute("role"), "alert");
    assert.equal(card.className, "kit-toast kit-toast-danger");

    // Verify header, scrollable body, and actions row are present
    const bodyEl = findInTree(card, (el) => el.className === "kit-toast-body");
    assert.ok(findInTree(card, (el) => el.className === "kit-toast-header"));
    assert.ok(bodyEl);
    assert.ok(findInTree(card, (el) => el.className === "kit-toast-actions"));
    assert.match(bodyEl.textContent, /Line 1: syntax error\nLine 2/);

    // Show second toast -> re-promotes popover (hidePopover + showPopover) so it stays above open <dialog>
    const infoItem = region.show({
      tone: "info",
      message: "Secondary toast",
      durationMs: 0,
    });
    assert.equal(region.count(), 2);
    assert.equal(regionEl.popoverHideCalls, 1);
    assert.equal(regionEl.popoverShowCalls, 2);
    assert.equal(infoItem.element.getAttribute("role"), "status");

    // Explicit dismissal removes only the dismissed toast; sticky danger toast stays open
    infoItem.dismiss();
    assert.equal(region.count(), 1);

    // Click primary action on danger toast -> invokes handler and dismisses
    const primaryBtn = findInTree(
      card,
      (el) => el.tagName === "button" && el.textContent === "Send to Agent",
    );
    assert.ok(primaryBtn);
    assert.match(primaryBtn.className, /kit-btn-primary/);
    primaryBtn.click();

    assert.equal(sentToAgent, 1);
    assert.equal(dismissedCb, 1);
    assert.equal(region.count(), 0);
    assert.equal(regionEl.hidden, true);
    assert.equal(regionEl.popoverOpen, false);

    // Test replace-by-id and clear()
    region.show({ id: "dup", tone: "warning", message: "First", durationMs: 0 });
    region.show({ id: "dup", tone: "success", message: "Second", durationMs: 0 });
    assert.equal(region.count(), 1);
    region.clear();
    assert.equal(region.count(), 0);

    region.destroy();
  });

  it("falls back to fixed positioning when Popover API is unavailable and dismisses via header × button", () => {
    const dom = createMockDom({ withShadowDom: false, withPopover: false });
    const region = createToastRegion({ document: dom.doc });
    const regionEl = findInTree(
      region.element as unknown as MockElement,
      (el) => el.className === "kit-toast-region",
    );
    assert.ok(regionEl);
    assert.equal(regionEl.getAttribute("popover"), null);
    assert.equal(regionEl.style.position, "fixed");
    assert.ok(Number(regionEl.style.zIndex) > 0);

    const item = region.show({
      tone: "warning",
      title: "Rate limit",
      message: "Retrying in 5 seconds.",
      durationMs: 0,
    });
    assert.equal(region.count(), 1);

    const dismissBtn = findInTree(
      item.element as unknown as MockElement,
      (el) => el.getAttribute("aria-label") === "Dismiss notification",
    );
    assert.ok(dismissBtn);
    dismissBtn.click();
    assert.equal(region.count(), 0);

    region.destroy();
  });

  it("deduplicates repeated identical toasts in place, enforces maxVisible eviction, and supports bottom dock offset", () => {
    const dom = createMockDom({ withShadowDom: true, withPopover: true, theme: "light" });
    // Scoped root initKitTooltips tags only that subtree, not documentElement globally
    const subtree = dom.createElement("section");
    const scopedController = initKitTooltips({
      root: subtree as unknown as HTMLElement,
      document: dom.doc,
      window: dom.win,
    });
    assert.equal(subtree.getAttribute("data-kit-tooltips-managed"), "true");
    assert.equal(dom.docEl.getAttribute("data-kit-tooltips-managed"), null);
    scopedController.destroy();
    assert.equal(subtree.getAttribute("data-kit-tooltips-managed"), null);

    const controller = initKitTooltips({ document: dom.doc, window: dom.win });
    assert.equal(dom.docEl.getAttribute("data-kit-tooltips-managed"), "true");

    // NaN or negative maxVisible safely defaults to 3
    const region = createToastRegion({
      document: dom.doc,
      bottomOffsetPx: 64,
      maxVisible: Number.NaN,
    });
    const regionEl = findInTree(
      region.shadowRoot as unknown as MockElement,
      (el) => el.className === "kit-toast-region",
    );
    assert.ok(regionEl);
    assert.equal(regionEl.getAttribute("data-kit-toast-bottom-offset"), "64");

    region.setBottomOffset(88);
    assert.equal(regionEl.getAttribute("data-kit-toast-bottom-offset"), "88");

    // Repeated identical toasts deduplicate in place with ×2 repeat counter and chain onDismiss callbacks
    const dismissOrder: string[] = [];
    const first = region.show({
      tone: "danger",
      title: "Save failed",
      message: "Disk full",
      durationMs: 0,
      onDismiss: () => dismissOrder.push("first"),
    });
    const second = region.show({
      tone: "danger",
      title: "Save failed",
      message: "Disk full",
      durationMs: 0,
      onDismiss: () => dismissOrder.push("second"),
    });
    assert.equal(region.count(), 1);
    assert.equal(second.id, first.id);
    assert.equal(first.element.getAttribute("data-kit-toast-count"), "2");
    const repeatBadge = findInTree(
      first.element as unknown as MockElement,
      (el) => el.className === "kit-toast-repeat",
    );
    assert.ok(repeatBadge);
    assert.equal(repeatBadge.hidden, false);
    assert.equal(repeatBadge.textContent, "×2");

    // Distinct toasts respect default maxVisible = 3 (evicts oldest on 4th, invoking chained onDismiss callbacks)
    const t2 = region.show({ tone: "info", message: "Two", durationMs: 0 });
    const t3 = region.show({ tone: "success", message: "Three", durationMs: 0 });
    assert.equal(region.count(), 3);
    const t4 = region.show({ tone: "warning", message: "Four", durationMs: 0 });
    assert.equal(region.count(), 3);
    assert.equal(region.dismiss(first.id), false, "Oldest toast should already be evicted");
    assert.deepEqual(dismissOrder, ["first", "second"]);
    assert.equal(region.dismiss(t2.id), true);
    assert.equal(region.dismiss(t3.id), true);
    assert.equal(region.dismiss(t4.id), true);
    assert.equal(region.count(), 0);

    region.destroy();
    controller.destroy();
    assert.equal(dom.docEl.getAttribute("data-kit-tooltips-managed"), null);
  });
});
