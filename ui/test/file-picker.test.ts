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
  createFilePickerDialog,
  createZone1FileActions,
  formatPathWithSlashBreaks,
  splitPathBreakSegments,
  type FilePickerDirectoryListing,
  type ModalStackEntryLike,
  type ModalStackLike,
} from "../dist/file-picker.js";

interface FakeNode {
  nodeType: number;
  tagName: string;
  id: string;
  className: string;
  type: string;
  value: string;
  disabled: boolean;
  hidden: boolean;
  open: boolean;
  parentNode: FakeNode | null;
  childNodes: FakeNode[];
  children: FakeNode[];
  attributes: Map<string, string>;
  listeners: Map<string, ((event: unknown) => void)[]>;
  shadowRoot: FakeNode | null;
  textContent: string;
  setAttribute(k: string, v: string): void;
  getAttribute(k: string): string | null;
  removeAttribute(k: string): void;
  appendChild(child: FakeNode): FakeNode;
  removeChild(child: FakeNode): FakeNode;
  addEventListener(ev: string, fn: (event: unknown) => void): void;
  removeEventListener(ev: string, fn: (event: unknown) => void): void;
  dispatch(ev: string, eventObj?: Record<string, unknown>): void;
  click(): void;
  showModal(): void;
  close(): void;
  getBoundingClientRect(): { top: number; left: number; width: number; height: number };
  attachShadow(init: { mode: string }): FakeNode;
  remove(): void;
}

function createFakeDom(opts: { enableShadow?: boolean; theme?: string } = {}) {
  const docEvents: Event[] = [];
  const makeNode = (tag: string, nodeType = 1, initialText = ""): FakeNode => {
    let rawText = initialText;
    const node: FakeNode = {
      nodeType,
      tagName: tag,
      id: "",
      className: "",
      type: "",
      value: "",
      disabled: false,
      hidden: false,
      open: false,
      parentNode: null,
      childNodes: [],
      children: [],
      attributes: new Map(),
      listeners: new Map(),
      shadowRoot: null,
      get textContent() {
        if (node.nodeType === 3) {
          return rawText;
        }
        if (node.childNodes.length > 0) {
          return node.childNodes.map((c) => c.textContent).join("");
        }
        return rawText;
      },
      set textContent(v: string) {
        rawText = v;
        if (node.nodeType === 1) {
          node.childNodes = [];
          node.children = [];
        }
      },
      setAttribute(k, v) {
        node.attributes.set(k, v);
      },
      getAttribute(k) {
        return node.attributes.get(k) ?? null;
      },
      removeAttribute(k) {
        node.attributes.delete(k);
      },
      appendChild(child) {
        child.parentNode = node;
        node.childNodes.push(child);
        if (child.nodeType === 1) {
          node.children.push(child);
        }
        return child;
      },
      removeChild(child) {
        node.childNodes = node.childNodes.filter((c) => c !== child);
        node.children = node.children.filter((c) => c !== child);
        child.parentNode = null;
        return child;
      },
      addEventListener(ev, fn) {
        const list = node.listeners.get(ev) ?? [];
        list.push(fn);
        node.listeners.set(ev, list);
      },
      removeEventListener(ev, fn) {
        const list = node.listeners.get(ev) ?? [];
        node.listeners.set(
          ev,
          list.filter((item) => item !== fn),
        );
      },
      dispatch(ev, eventObj = {}) {
        const fullEvent = {
          target: node,
          defaultPrevented: false,
          propagationStopped: false,
          immediateStopped: false,
          preventDefault() {
            this.defaultPrevented = true;
          },
          stopPropagation() {
            this.propagationStopped = true;
          },
          stopImmediatePropagation() {
            this.propagationStopped = true;
            this.immediateStopped = true;
          },
          ...eventObj,
        };
        for (const fn of [...(node.listeners.get(ev) ?? [])]) {
          fn(fullEvent);
          if (fullEvent.immediateStopped) {
            break;
          }
        }
      },
      click() {
        node.dispatch("click", { target: node });
      },
      showModal() {
        node.open = true;
      },
      close() {
        if (node.open) {
          node.open = false;
          node.dispatch("close");
        }
      },
      getBoundingClientRect() {
        return { top: 100, left: 100, width: 320, height: 240 };
      },
      attachShadow(init) {
        assert.equal(init.mode, "open");
        const sr = makeNode("#shadow-root", 1);
        node.shadowRoot = sr;
        return sr;
      },
      remove() {
        if (node.parentNode) {
          node.parentNode.removeChild(node);
        }
      },
    };
    if (!opts.enableShadow) {
      delete (node as { attachShadow?: unknown }).attachShadow;
    }
    return node;
  };

  const docEl = makeNode("html");
  if (opts.theme) {
    docEl.setAttribute("data-theme", opts.theme);
  }
  const body = makeNode("body");

  const doc = {
    documentElement: docEl,
    body,
    defaultView: null,
    createElement: (tag: string) => makeNode(tag, 1),
    createElementNS: (_ns: string, tag: string) => makeNode(tag, 1),
    createTextNode: (text: string) => makeNode("#text", 3, text),
    dispatchEvent: (ev: Event) => {
      docEvents.push(ev);
      return true;
    },
  } as unknown as Document;

  return { doc, body, docEl, docEvents, makeNode };
}

function findAll(root: FakeNode, pred: (n: FakeNode) => boolean): FakeNode[] {
  const out: FakeNode[] = [];
  const visit = (n: FakeNode): void => {
    if (pred(n)) {
      out.push(n);
    }
    for (const c of n.childNodes) {
      visit(c);
    }
    if (n.shadowRoot) {
      visit(n.shadowRoot);
    }
  };
  visit(root);
  return out;
}

describe("file-picker: path slash break formatting", () => {
  it("splits POSIX and Windows paths strictly after slash separators without mid-word breaks", () => {
    assert.deepEqual(
      splitPathBreakSegments("/Users/daniela/projects/ghostwriter/story.md"),
      ["/", "Users/", "daniela/", "projects/", "ghostwriter/", "story.md"],
    );
    assert.deepEqual(
      splitPathBreakSegments("C:\\Users\\daniela\\notes.md"),
      ["C:\\", "Users\\", "daniela\\", "notes.md"],
    );
    assert.deepEqual(splitPathBreakSegments("README.md"), ["README.md"]);
    assert.deepEqual(splitPathBreakSegments(""), []);
  });

  it("inserts <wbr> strictly after each / or \\ separator in .kit-path-wrap", () => {
    const { doc } = createFakeDom();
    const raw = "/Users/daniela/projects/ghostwriter/drafts/chapter-1.md";
    const span = formatPathWithSlashBreaks(raw, doc) as unknown as FakeNode;

    assert.equal(span.className, "kit-path-wrap");
    assert.equal(span.textContent, raw);

    // Every <wbr> must immediately follow a text node ending in "/" or "\\"
    let wbrCount = 0;
    for (let i = 0; i < span.childNodes.length; i++) {
      const child = span.childNodes[i];
      if (child && child.tagName === "wbr") {
        wbrCount++;
        const prev = span.childNodes[i - 1];
        assert.ok(prev && prev.nodeType === 3);
        assert.ok(
          prev.textContent.endsWith("/") || prev.textContent.endsWith("\\"),
          `Expected <wbr> strictly after separator, got "${prev.textContent}"`,
        );
      }
    }
    assert.equal(wbrCount, 6);

    // Verify no mid-word split on "ghostwriter"
    const textPieces = span.childNodes
      .filter((n) => n.nodeType === 3)
      .map((n) => n.textContent);
    assert.ok(textPieces.includes("ghostwriter/"));

    // Windows separators also receive <wbr> strictly after each "\\"
    const winRaw = "C:\\Users\\daniela\\notes.md";
    const winSpan = formatPathWithSlashBreaks(winRaw, doc) as unknown as FakeNode;
    assert.equal(winSpan.textContent, winRaw);
    assert.equal(
      winSpan.childNodes.filter((n) => n.tagName === "wbr").length,
      3,
    );
  });
});

describe("file-picker: createZone1FileActions", () => {
  it("renders only provided callbacks by default with 18x18 monochrome SVGs and optional shortcuts", () => {
    const { doc } = createFakeDom();
    const calls: string[] = [];

    const actions = createZone1FileActions({
      onOpen: () => calls.push("open"),
      onSave: () => calls.push("save"),
      shortcuts: true,
      document: doc,
    });

    const el = actions.element as unknown as FakeNode;
    assert.equal(el.className, "kit-file-actions");
    assert.equal(el.getAttribute("role"), "group");
    assert.equal(el.getAttribute("aria-label"), "File actions");

    assert.equal(actions.buttons.new, undefined);
    assert.ok(actions.buttons.open);
    assert.ok(actions.buttons.save);

    const openBtn = actions.buttons.open as unknown as FakeNode;
    const saveBtn = actions.buttons.save as unknown as FakeNode;
    assert.equal(openBtn.getAttribute("aria-label"), "Open");
    assert.equal(openBtn.getAttribute("data-kit-tooltip"), "Open");
    assert.equal(openBtn.getAttribute("data-kit-tooltip-kbd"), "⌘O");
    assert.equal(saveBtn.getAttribute("data-kit-tooltip-kbd"), "⌘S");

    const svgs = findAll(el, (n) => n.tagName === "svg");
    assert.equal(svgs.length, 2);
    for (const svg of svgs) {
      assert.equal(svg.getAttribute("class"), "kit-icon");
      assert.equal(svg.getAttribute("width"), "18");
      assert.equal(svg.getAttribute("height"), "18");
      assert.equal(svg.getAttribute("stroke"), "currentColor");
      assert.equal(svg.getAttribute("stroke-width"), "1.75");
    }

    openBtn.click();
    saveBtn.click();
    assert.deepEqual(calls, ["open", "save"]);

    actions.setDisabled({ save: true });
    assert.equal(saveBtn.disabled, true);
    saveBtn.click();
    assert.deepEqual(calls, ["open", "save"]);

    actions.destroy();
  });

  it("renders all 3 buttons when showAll is true, disabling those without callbacks", () => {
    const { doc } = createFakeDom();
    const actions = createZone1FileActions({
      onNew: () => {},
      showAll: true,
      document: doc,
    });

    assert.ok(actions.buttons.new);
    assert.ok(actions.buttons.open);
    assert.ok(actions.buttons.save);
    assert.equal((actions.buttons.new as unknown as FakeNode).disabled, false);
    assert.equal((actions.buttons.open as unknown as FakeNode).disabled, true);
    assert.equal((actions.buttons.save as unknown as FakeNode).disabled, true);
    actions.destroy();
  });
});

describe("file-picker: createFilePickerDialog", () => {
  it("mounts in open Shadow DOM with theme sync, scope pill, directory navigation, and file open", async () => {
    const { doc, docEvents } = createFakeDom({ enableShadow: true, theme: "dark" });

    const listings: Record<string, FilePickerDirectoryListing> = {
      root: {
        currentDir: "/Users/daniela",
        parentDir: null,
        entries: [
          { name: "projects", path: "/Users/daniela/projects", kind: "directory" },
          { name: "notes.md", path: "/Users/daniela/notes.md", kind: "file", size: 512 },
        ],
      },
      "/Users/daniela/projects": {
        currentDir: "/Users/daniela/projects",
        parentDir: "/Users/daniela",
        entries: [
          {
            name: "README.md",
            path: "/Users/daniela/projects/README.md",
            kind: "file",
            size: 2048,
          },
        ],
      },
    };

    const confirmed: { path: string; mode: string; dir: string; fileName?: string }[] = [];

    const picker = createFilePickerDialog({
      mode: "open",
      workspaceBound: false,
      listDirectory: async (dirPath) => {
        const key = dirPath ?? "root";
        const listing = listings[key];
        if (!listing) {
          throw new Error(`Missing directory: ${key}`);
        }
        return listing;
      },
      onConfirm: async (targetPath, meta) => {
        confirmed.push({ path: targetPath, ...meta });
      },
      document: doc,
    });

    const host = picker.element as unknown as FakeNode;
    assert.equal(host.className, "kit-file-picker-host");
    assert.equal(host.getAttribute("data-theme"), "dark");
    assert.ok(picker.shadowRoot);
    assert.equal(picker.dialog.getAttribute("closedby"), "any");
    assert.ok(picker.dialog.getAttribute("aria-labelledby"));

    await picker.open();
    assert.equal(picker.isOpen(), true);
    assert.equal(picker.getCurrentDir(), "/Users/daniela");
    assert.ok(
      docEvents.some((e) => e.type === "kit:dismiss-tooltips"),
      "opening dialog must dispatch kit:dismiss-tooltips",
    );

    const scopePill = findAll(host, (n) => n.getAttribute("data-kit-file-picker-scope") === "true")[0];
    assert.equal(scopePill?.textContent, "Home ($HOME)");

    picker.setWorkspaceBound(true, "mcp-app-kit");
    assert.equal(scopePill?.textContent, "mcp-app-kit");

    // Up button disabled at root
    const upBtn = findAll(host, (n) => n.getAttribute("data-kit-file-picker-up") === "true")[0];
    assert.equal(upBtn?.disabled, true);

    // Click directory -> navigates into /Users/daniela/projects
    const dirItem = findAll(host, (n) => n.getAttribute("data-path") === "/Users/daniela/projects")[0];
    assert.ok(dirItem);
    dirItem.click();
    await new Promise((r) => setTimeout(r, 0));

    assert.equal(picker.getCurrentDir(), "/Users/daniela/projects");
    assert.equal(upBtn?.disabled, false);

    // Select file and click Open
    const fileItem = findAll(
      host,
      (n) => n.getAttribute("data-path") === "/Users/daniela/projects/README.md",
    )[0];
    assert.ok(fileItem);
    fileItem.click();

    const confirmBtn = findAll(
      host,
      (n) => n.getAttribute("data-kit-file-picker-confirm") === "true",
    )[0];
    assert.ok(confirmBtn);
    assert.equal(confirmBtn.disabled, false);
    confirmBtn.click();
    await new Promise((r) => setTimeout(r, 0));

    assert.deepEqual(confirmed, [
      {
        path: "/Users/daniela/projects/README.md",
        mode: "open",
        dir: "/Users/daniela/projects",
        fileName: "README.md",
      },
    ]);
    assert.equal(picker.isOpen(), false);
    picker.destroy();
  });

  it("validates filename fail-fast in save mode and renders slash-broken Saved to path confirmation", async () => {
    const { doc } = createFakeDom({ enableShadow: true });
    let confirmCalls = 0;

    const picker = createFilePickerDialog({
      mode: "save",
      workspaceBound: true,
      defaultFileName: "draft.md",
      listDirectory: async () => ({
        currentDir: "/Users/daniela/projects/ghostwriter/drafts",
        parentDir: "/Users/daniela/projects/ghostwriter",
        entries: [],
      }),
      onConfirm: async (targetPath) => {
        confirmCalls++;
        return { savedPath: targetPath };
      },
      document: doc,
    });

    await picker.open();
    const host = picker.element as unknown as FakeNode;
    const input = findAll(host, (n) => n.tagName === "input")[0];
    const confirmBtn = findAll(
      host,
      (n) => n.getAttribute("data-kit-file-picker-confirm") === "true",
    )[0];
    const statusEl = findAll(
      host,
      (n) => n.getAttribute("data-kit-file-picker-status") === "true",
    )[0];
    assert.ok(input && confirmBtn && statusEl);

    // Reject path separator and traversal fail-fast
    for (const badName of ["", "sub/file.md", "a\\b.md", "..", "foo..bar"]) {
      input.value = badName;
      confirmBtn.click();
      await new Promise((r) => setTimeout(r, 0));
      assert.equal(confirmCalls, 0);
      assert.equal(picker.isOpen(), true);
      assert.equal(statusEl.hidden, false);
      assert.match(statusEl.className, /kit-status-error/);
    }

    // Valid filename succeeds and shows Saved to <path> with <wbr> slash breaks
    input.value = "chapter-1.md";
    confirmBtn.click();
    await new Promise((r) => setTimeout(r, 0));

    assert.equal(confirmCalls, 1);
    assert.equal(statusEl.hidden, false);
    assert.match(statusEl.className, /kit-status-success/);
    assert.match(
      statusEl.textContent,
      /Saved to \/Users\/daniela\/projects\/ghostwriter\/drafts\/chapter-1\.md/,
    );
    const wbrs = findAll(statusEl, (n) => n.tagName === "wbr");
    assert.ok(wbrs.length >= 5, "Saved path confirmation must include <wbr> slash breaks");

    picker.destroy();
  });

  it("fails fast and stays open when listDirectory or onConfirm rejects", async () => {
    const { doc } = createFakeDom();
    const picker = createFilePickerDialog({
      mode: "save",
      workspaceBound: false,
      defaultFileName: "out.md",
      listDirectory: async () => {
        throw new Error("Permission denied reading /root");
      },
      onConfirm: async () => {
        throw new Error("Disk full");
      },
      document: doc,
    });

    await picker.open();
    const host = picker.element as unknown as FakeNode;
    const statusEl = findAll(
      host,
      (n) => n.getAttribute("data-kit-file-picker-status") === "true",
    )[0];
    assert.equal(picker.isOpen(), true);
    assert.equal(statusEl?.hidden, false);
    assert.match(statusEl?.className ?? "", /kit-status-error/);
    assert.match(statusEl?.textContent ?? "", /Permission denied/);
    picker.destroy();
  });

  it("participates in optional modalStack and stops event propagation on Cancel/Escape without closing parent modal", async () => {
    const { doc } = createFakeDom();
    const stack: ModalStackEntryLike[] = [];
    const modalStack: ModalStackLike = {
      push(entry) {
        stack.push(entry);
      },
      remove(id) {
        const idx = stack.findIndex((e) => e.id === id);
        if (idx >= 0) stack.splice(idx, 1);
      },
      isTop(id) {
        return stack.length > 0 && stack[stack.length - 1]?.id === id;
      },
    };

    // Push a parent modal beneath the picker
    let parentClosed = false;
    modalStack.push({
      id: "parent-settings",
      dialog: {} as HTMLDialogElement,
      close: () => {
        parentClosed = true;
      },
    });

    let cancelCount = 0;
    const picker = createFilePickerDialog({
      mode: "open",
      workspaceBound: true,
      modalStack,
      listDirectory: async () => ({
        currentDir: "/repo",
        parentDir: null,
        entries: [],
      }),
      onConfirm: async () => {},
      onCancel: () => {
        cancelCount++;
      },
      document: doc,
    });

    await picker.open();
    assert.equal(stack.length, 2);

    // Simulate another modal pushed on top of picker -> cancel event on picker must be prevented!
    modalStack.push({
      id: "child-confirm",
      dialog: {} as HTMLDialogElement,
      close: () => {},
    });
    const dialogNode = picker.dialog as unknown as FakeNode;
    let prevented = false;
    let stopped = false;
    dialogNode.dispatch("cancel", {
      preventDefault() {
        prevented = true;
      },
      stopPropagation() {
        stopped = true;
      },
    });
    assert.equal(stopped, true);
    assert.equal(prevented, true);
    assert.equal(picker.isOpen(), true);

    // Remove top child modal so picker is top again, then click Cancel
    modalStack.remove("child-confirm");
    const host = picker.element as unknown as FakeNode;
    const cancelBtn = findAll(
      host,
      (n) => n.getAttribute("data-kit-file-picker-cancel") === "true",
    )[0];
    assert.ok(cancelBtn);
    cancelBtn.click();

    assert.equal(cancelCount, 1);
    assert.equal(picker.isOpen(), false);
    assert.equal(parentClosed, false);
    assert.equal(stack.length, 1);
    assert.equal(stack[0]?.id, "parent-settings");

    picker.destroy();
  });
});
