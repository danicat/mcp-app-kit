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
import { initKitTooltips } from "../dist/feedback.js";
import {
  attachStackedDialogDismiss,
  createFormModal,
  getDefaultModalStack,
  ModalStack,
} from "../dist/modal.js";

interface MockEvent {
  type?: string;
  target?: unknown;
  clientX?: number;
  clientY?: number;
  defaultPrevented: boolean;
  immediatePropagationStopped: boolean;
  propagationStopped: boolean;
  preventDefault(): void;
  stopImmediatePropagation(): void;
  stopPropagation(): void;
}

function makeMockEvent(init: Partial<MockEvent> = {}): MockEvent {
  const ev: MockEvent = {
    type: init.type ?? "",
    target: init.target,
    clientX: init.clientX,
    clientY: init.clientY,
    defaultPrevented: false,
    immediatePropagationStopped: false,
    propagationStopped: false,
    preventDefault() {
      ev.defaultPrevented = true;
    },
    stopImmediatePropagation() {
      ev.immediatePropagationStopped = true;
    },
    stopPropagation() {
      ev.propagationStopped = true;
    },
  };
  return ev;
}

interface MockElement {
  tagName: string;
  id: string;
  className: string;
  type: string;
  textContent: string;
  hidden: boolean;
  disabled: boolean;
  checked: boolean;
  open: boolean;
  style: Record<string, string>;
  parentNode: MockElement | null;
  ownerDocument: Document | null;
  shadowRoot: MockElement | null;
  children: MockElement[];
  attributes: Map<string, string>;
  listeners: Map<string, Array<{ fn: (ev: unknown) => void; capture: boolean }>>;
  focusCalls: number;
  showModalCalls: number;
  closeCalls: number;
  setAttribute(k: string, v: string): void;
  getAttribute(k: string): string | null;
  removeAttribute(k: string): void;
  appendChild(child: MockElement): MockElement;
  removeChild(child: MockElement): MockElement;
  addEventListener(type: string, fn: (ev: unknown) => void, capture?: boolean): void;
  removeEventListener(type: string, fn: (ev: unknown) => void, capture?: boolean): void;
  dispatchEvent(ev: MockEvent): boolean;
  getBoundingClientRect(): { top: number; left: number; width: number; height: number; right: number; bottom: number };
  showModal(): void;
  close(): void;
  focus(): void;
  click(): void;
  remove(): void;
  attachShadow?: (init: { mode: string }) => MockElement;
  emit(type: string, payload?: Partial<MockEvent>): MockEvent;
}

function createMockEnvironment(opts: {
  withShadowDom?: boolean;
  theme?: "light" | "dark";
} = {}): {
  doc: Document;
  created: MockElement[];
  body: MockElement;
  docEl: MockElement;
  setActiveElement: (el: MockElement | null) => void;
  createElement: (tag: string) => MockElement;
} {
  const created: MockElement[] = [];
  let activeElement: MockElement | null = null;
  let docRef: Document;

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
      disabled: false,
      checked: false,
      open: false,
      style: {},
      parentNode: null,
      ownerDocument: null,
      shadowRoot: null,
      children,
      attributes: attrs,
      listeners,
      focusCalls: 0,
      showModalCalls: 0,
      closeCalls: 0,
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
        children.push(child);
        return child;
      },
      removeChild(child) {
        const idx = children.indexOf(child);
        if (idx >= 0) {
          children.splice(idx, 1);
          child.parentNode = null;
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
      dispatchEvent(ev) {
        const list = [...(listeners.get(ev.type ?? "") ?? [])];
        for (const item of list) {
          if (ev.immediatePropagationStopped) {
            break;
          }
          item.fn(ev);
        }
        return !ev.defaultPrevented;
      },
      getBoundingClientRect() {
        return { top: 100, left: 100, width: 300, height: 200, right: 400, bottom: 300 };
      },
      showModal() {
        el.open = true;
        el.showModalCalls++;
      },
      close() {
        el.open = false;
        el.closeCalls++;
        el.emit("close");
      },
      focus() {
        el.focusCalls++;
        activeElement = el;
      },
      click() {
        if (el.disabled) {
          return;
        }
        el.emit("click", { target: el });
      },
      remove() {
        el.parentNode?.removeChild(el);
      },
      emit(type, payload = {}) {
        const ev = makeMockEvent({ type, target: el, ...payload });
        el.dispatchEvent(ev);
        return ev;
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

    el.ownerDocument = docRef ?? null;
    created.push(el);
    return el;
  };

  const docListeners = new Map<string, Array<(ev: unknown) => void>>();
  const docEl = makeEl("html");
  if (opts.theme) {
    docEl.setAttribute("data-theme", opts.theme);
  }
  const body = makeEl("body");

  docRef = {
    documentElement: docEl,
    body,
    get activeElement() {
      return activeElement;
    },
    createElement: (tag: string) => makeEl(tag),
    createElementNS: (_ns: string, tag: string) => makeEl(tag),
    addEventListener(type: string, fn: (ev: unknown) => void) {
      const list = docListeners.get(type) ?? [];
      list.push(fn);
      docListeners.set(type, list);
    },
    removeEventListener(type: string, fn: (ev: unknown) => void) {
      const list = docListeners.get(type) ?? [];
      docListeners.set(
        type,
        list.filter((item) => item !== fn),
      );
    },
    dispatchEvent(ev: { type: string }) {
      for (const fn of [...(docListeners.get(ev.type) ?? [])]) {
        fn(ev);
      }
      return true;
    },
  } as unknown as Document;

  docEl.ownerDocument = docRef;
  body.ownerDocument = docRef;

  return {
    doc: docRef,
    created,
    body,
    docEl,
    setActiveElement: (el) => {
      activeElement = el;
    },
    createElement: makeEl,
  };
}

function findInTree(
  root: MockElement,
  predicate: (el: MockElement) => boolean,
): MockElement | null {
  if (predicate(root)) {
    return root;
  }
  if (root.shadowRoot) {
    const foundInShadow = findInTree(root.shadowRoot, predicate);
    if (foundInShadow) {
      return foundInShadow;
    }
  }
  for (const child of root.children) {
    const found = findInTree(child, predicate);
    if (found) {
      return found;
    }
  }
  return null;
}

describe("ModalStack", () => {
  it("tracks LIFO order, deduplicates pushes, restores focus, and dismisses active tooltips", () => {
    const env = createMockEnvironment();
    const stack = new ModalStack();

    const triggerBtn = env.createElement("button");
    triggerBtn.setAttribute("data-kit-tooltip", "Open modal");
    env.setActiveElement(triggerBtn);

    const tooltips = initKitTooltips({ document: env.doc, window: null });
    tooltips.showFor(triggerBtn as unknown as HTMLElement);
    assert.equal(tooltips.isVisible(), true);

    assert.throws(() => {
      stack.push({
        id: "   ",
        dialog: env.createElement("dialog") as unknown as HTMLDialogElement,
        close: () => {},
      });
    }, /non-empty entry\.id/);

    const parentDialog = env.createElement("dialog");
    const childDialog = env.createElement("dialog");
    const closedOrder: string[] = [];
    let customRestoreCalls = 0;

    stack.push({
      id: "parent",
      dialog: parentDialog as unknown as HTMLDialogElement,
      close: () => {
        closedOrder.push("parent");
        parentDialog.close();
      },
      onFocusRestore: () => {
        customRestoreCalls++;
      },
    });

    // Pushing onto ModalStack must immediately dismiss active managed tooltips
    assert.equal(tooltips.isVisible(), false);
    assert.equal(stack.size(), 1);
    assert.equal(stack.isTop("parent"), true);
    assert.equal(stack.top()?.id, "parent");

    stack.push({
      id: "child",
      dialog: childDialog as unknown as HTMLDialogElement,
      close: () => {
        closedOrder.push("child");
        childDialog.close();
      },
    });

    assert.equal(stack.size(), 2);
    assert.equal(stack.isTop("parent"), false);
    assert.equal(stack.isTop("child"), true);

    // Deduplicate: pushing "parent" again moves it to the top without increasing size
    stack.push({
      id: "parent",
      dialog: parentDialog as unknown as HTMLDialogElement,
      close: () => {
        closedOrder.push("parent");
        parentDialog.close();
      },
      onFocusRestore: () => {
        customRestoreCalls++;
      },
    });
    assert.equal(stack.size(), 2);
    assert.equal(stack.isTop("parent"), true);

    // Put child back on top and verify closeTop() closes ONLY child and restores parent focus
    stack.push({
      id: "child",
      dialog: childDialog as unknown as HTMLDialogElement,
      close: () => {
        closedOrder.push("child");
        childDialog.close();
      },
    });
    assert.equal(stack.closeTop(), true);
    assert.deepEqual(closedOrder, ["child"]);
    assert.equal(stack.size(), 1);
    assert.equal(stack.isTop("parent"), true);
    assert.equal(customRestoreCalls, 1);

    // Closing final modal restores focus via onFocusRestore or previous activeElement
    stack.remove("parent");
    assert.equal(stack.size(), 0);
    assert.equal(stack.top(), null);
    assert.equal(stack.closeTop(), false);
    assert.equal(customRestoreCalls, 2);

    // Verify default previousFocus restoration when no custom onFocusRestore is supplied
    const standaloneDialog = env.createElement("dialog");
    env.setActiveElement(triggerBtn);
    const prevFocusCount = triggerBtn.focusCalls;
    stack.push({
      id: "standalone",
      dialog: standaloneDialog as unknown as HTMLDialogElement,
      close: () => standaloneDialog.close(),
    });
    stack.remove("standalone");
    assert.equal(triggerBtn.focusCalls, prevFocusCount + 1);

    // Verify closeAll closes all modals top-to-bottom
    const allClosed: string[] = [];
    stack.push({
      id: "m1",
      dialog: env.createElement("dialog") as unknown as HTMLDialogElement,
      close: () => allClosed.push("m1"),
    });
    stack.push({
      id: "m2",
      dialog: env.createElement("dialog") as unknown as HTMLDialogElement,
      close: () => allClosed.push("m2"),
    });
    stack.closeAll();
    assert.deepEqual(allClosed, ["m2", "m1"]);
    assert.equal(stack.size(), 0);

    // Shared default stack singleton
    assert.equal(getDefaultModalStack(), getDefaultModalStack());

    tooltips.destroy();
  });
});

describe("attachStackedDialogDismiss", () => {
  it("guards Escape and backdrop clicks so only the topmost modal closes and focus restores to parent", () => {
    const env = createMockEnvironment();
    const stack = new ModalStack();

    const parentDialog = env.createElement("dialog");
    const childDialog = env.createElement("dialog");

    parentDialog.showModal();
    stack.push({
      id: "parent",
      dialog: parentDialog as unknown as HTMLDialogElement,
      close: () => parentDialog.close(),
    });
    const detachParent = attachStackedDialogDismiss(
      parentDialog as unknown as HTMLDialogElement,
      "parent",
      stack,
      () => parentDialog.close(),
      { forceLightDismissFallback: true },
    );

    childDialog.showModal();
    stack.push({
      id: "child",
      dialog: childDialog as unknown as HTMLDialogElement,
      close: () => childDialog.close(),
    });
    const detachChild = attachStackedDialogDismiss(
      childDialog as unknown as HTMLDialogElement,
      "child",
      stack,
      () => childDialog.close(),
      { forceLightDismissFallback: true },
    );

    // 1. Escape (`cancel`) targeting non-top parent must be prevented and NOT close parent
    const parentCancelEv = parentDialog.emit("cancel");
    assert.equal(parentCancelEv.defaultPrevented, true);
    assert.equal(parentDialog.open, true);
    assert.equal(stack.size(), 2);

    // 2. Backdrop click targeting non-top parent must be blocked and NOT close parent
    const parentBackdropEv = parentDialog.emit("click", {
      target: parentDialog,
      clientX: 10,
      clientY: 10,
    });
    assert.equal(parentBackdropEv.defaultPrevented, true);
    assert.equal(parentBackdropEv.immediatePropagationStopped, true);
    assert.equal(parentDialog.open, true);

    // 3. Click INSIDE child dialog box must NOT close child
    childDialog.emit("click", {
      target: childDialog,
      clientX: 200,
      clientY: 180,
    });
    assert.equal(childDialog.open, true);

    // 4. Escape (`cancel`) on topmost child closes ONLY child and restores focus to parent
    const focusBefore = parentDialog.focusCalls;
    childDialog.emit("cancel");
    assert.equal(childDialog.open, false);
    assert.equal(parentDialog.open, true);
    assert.equal(stack.isTop("parent"), true);
    assert.equal(parentDialog.focusCalls, focusBefore + 1);

    // 5. Re-open child and dismiss via backdrop click -> closes ONLY child
    childDialog.showModal();
    stack.push({
      id: "child",
      dialog: childDialog as unknown as HTMLDialogElement,
      close: () => childDialog.close(),
    });
    childDialog.emit("click", {
      target: childDialog,
      clientX: 5,
      clientY: 5,
    });
    assert.equal(childDialog.open, false);
    assert.equal(parentDialog.open, true);
    assert.equal(stack.isTop("parent"), true);

    // 6. Now parent IS top: Escape closes parent cleanly
    parentDialog.emit("cancel");
    assert.equal(parentDialog.open, false);
    assert.equal(stack.size(), 0);

    detachChild();
    detachParent();
  });
});

describe("createFormModal", () => {
  it("mounts inside open Shadow DOM with theme sync, <slot>, and default add-mode submit lifecycle", async () => {
    const env = createMockEnvironment({ withShadowDom: true, theme: "dark" });
    const stack = new ModalStack();
    const submitted: Array<{ mode: string; runImmediately: boolean }> = [];
    let resolveSubmit: (() => void) | null = null;
    let openCount = 0;
    let closeCount = 0;

    const modal = createFormModal({
      title: "Add routine",
      document: env.doc,
      stack,
      runImmediately: {
        label: "Run right away",
        hint: "Starts one execution immediately after saving.",
      },
      onOpen: () => openCount++,
      onClose: () => closeCount++,
      onSubmit: (ctx) =>
        new Promise<void>((resolve) => {
          submitted.push(ctx);
          resolveSubmit = resolve;
        }),
    });

    assert.equal(modal.element.className, "kit-modal-host");
    assert.ok(modal.shadowRoot, "must attach open Shadow Root");
    assert.equal(modal.element.getAttribute("data-theme"), "dark");
    assert.equal(modal.dialog.getAttribute("closedby"), "any");
    assert.ok(modal.dialog.getAttribute("aria-labelledby"));
    assert.equal(modal.body.className, "kit-modal-custom-body");

    // Verify Shadow DOM style includes base tokens + primitives
    const shadowRootEl = modal.shadowRoot as unknown as MockElement;
    const styleEl = findInTree(shadowRootEl, (el) => el.tagName === "style");
    assert.ok(styleEl);
    assert.match(styleEl.textContent, /--ui-surface-highest/);
    assert.match(styleEl.textContent, /\.kit-btn-primary/);

    // Verify light-DOM custom body is mounted on host for <slot> projection
    assert.ok(
      (modal.element as unknown as MockElement).children.includes(
        modal.body as unknown as MockElement,
      ),
    );

    // Verify runImmediately strictly defaults to false!
    assert.equal(modal.isRunImmediatelyChecked(), false);
    const runCheckbox = findInTree(
      shadowRootEl,
      (el) => el.tagName === "input" && el.type === "checkbox",
    );
    assert.ok(runCheckbox);
    assert.equal(runCheckbox.checked, false);

    // Verify Add mode starts enabled with "Add" label
    const submitBtn = findInTree(
      shadowRootEl,
      (el) => el.getAttribute("data-kit-modal-action") === "submit",
    );
    assert.ok(submitBtn);
    assert.equal(submitBtn.textContent, "Add");
    assert.equal(submitBtn.disabled, false);

    // Open modal
    modal.open();
    assert.equal(modal.isOpen(), true);
    assert.equal(openCount, 1);
    assert.equal(stack.size(), 1);

    // Toggle runImmediately and submit -> button disables while pending, closes on resolve
    modal.setRunImmediatelyChecked(true);
    assert.equal(modal.isRunImmediatelyChecked(), true);
    submitBtn.click();
    assert.equal(submitBtn.disabled, true);
    assert.equal(submitBtn.getAttribute("aria-busy"), "true");
    assert.deepEqual(submitted, [{ mode: "add", runImmediately: true }]);

    assert.ok(resolveSubmit);
    (resolveSubmit as () => void)();
    await new Promise((r) => setTimeout(r, 0));

    assert.equal(modal.isOpen(), false);
    assert.equal(closeCount, 1);
    assert.equal(stack.size(), 0);

    modal.destroy();
  });

  it("enforces edit-mode dirty tracking, inline error banner on failure, and isolated nested Cancel", async () => {
    const env = createMockEnvironment({ withShadowDom: true, theme: "light" });
    const stack = new ModalStack();

    // Parent modal
    const parent = createFormModal({
      title: "Parent Settings",
      document: env.doc,
      stack,
      onSubmit: () => {},
    });

    // Child edit modal that rejects first submit then succeeds
    let attempt = 0;
    const child = createFormModal({
      title: "Edit Schedule",
      mode: "edit",
      document: env.doc,
      stack,
      closeOnSubmit: false,
      onSubmit: async () => {
        attempt++;
        if (attempt === 1) {
          throw new Error("Cron expression must have 5 fields.");
        }
      },
    });

    const childShadow = child.shadowRoot as unknown as MockElement;
    const submitBtn = findInTree(
      childShadow,
      (el) => el.getAttribute("data-kit-modal-action") === "submit",
    );
    const cancelBtn = findInTree(
      childShadow,
      (el) => el.getAttribute("data-kit-modal-action") === "cancel",
    );
    const errorEl = findInTree(
      childShadow,
      (el) => el.className.includes("kit-status-error"),
    );
    assert.ok(submitBtn && cancelBtn && errorEl);

    // Edit mode starts with Save disabled and hidden error banner
    assert.equal(submitBtn.textContent, "Save");
    assert.equal(submitBtn.disabled, true);
    assert.equal(child.isDirty(), false);
    assert.equal(errorEl.hidden, true);

    // Automatic input event inside body marks dirty and enables Save
    (child.body as unknown as MockElement).emit("input");
    assert.equal(child.isDirty(), true);
    assert.equal(submitBtn.disabled, false);

    // resetDirty() disables Save again; change event re-enables it
    child.resetDirty();
    assert.equal(child.isDirty(), false);
    assert.equal(submitBtn.disabled, true);
    (child.body as unknown as MockElement).emit("change");
    assert.equal(child.isDirty(), true);
    assert.equal(submitBtn.disabled, false);

    // Manual setSubmitDisabled overrides dirty state
    child.setSubmitDisabled(true);
    assert.equal(submitBtn.disabled, true);
    child.setSubmitDisabled(false);
    assert.equal(submitBtn.disabled, false);

    // Open parent then child
    parent.open();
    child.open();
    assert.equal(stack.size(), 2);

    // First submit rejects -> modal stays open and displays inline error banner
    submitBtn.click();
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(child.isOpen(), true);
    assert.equal(errorEl.hidden, false);
    assert.equal(errorEl.textContent, "Cron expression must have 5 fields.");
    assert.equal(submitBtn.disabled, false);

    // Second submit resolves with closeOnSubmit: false -> clears error, keeps modal open
    submitBtn.click();
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(child.isOpen(), true);
    assert.equal(errorEl.hidden, true);
    assert.equal(errorEl.textContent, "");

    // setMode switches label & dirty gate
    child.resetDirty();
    child.setMode("add", "Create");
    assert.equal(submitBtn.textContent, "Create");
    assert.equal(submitBtn.disabled, false);
    child.setMode("edit");
    assert.equal(submitBtn.textContent, "Save");
    assert.equal(submitBtn.disabled, true);

    // Clicking Cancel on child closes ONLY child, leaving parent open!
    cancelBtn.click();
    assert.equal(child.isOpen(), false);
    assert.equal(parent.isOpen(), true);
    assert.equal(stack.size(), 1);
    assert.equal(stack.isTop(stack.top()!.id), true);

    child.destroy();
    parent.destroy();
    assert.equal(stack.size(), 0);
  });
});
