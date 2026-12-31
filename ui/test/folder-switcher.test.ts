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
import { KIT_PRIMITIVES_CSS } from "../dist/embedded-styles.js";
import {
  addRecentFolder,
  createFolderSwitcher,
  formatFolderDisplayName,
  loadRecentFolders,
  normalizeFolderPath,
  removeRecentFolder,
  saveRecentFolders,
  shortenHomePath,
  type RecentFoldersStorageLike,
} from "../dist/folder-switcher.js";

class MockStorage implements RecentFoldersStorageLike {
  private readonly map = new Map<string, string>();
  getItem(key: string): string | null {
    return this.map.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.map.set(key, value);
  }
  removeItem(key: string): void {
    this.map.delete(key);
  }
}

class MockElement {
  readonly tagName: string;
  className = "";
  textContent = "";
  value = "";
  placeholder = "";
  autocomplete = "";
  spellcheck = false;
  hidden = false;
  disabled = false;
  type = "";
  parentNode: MockElement | null = null;
  readonly children: MockElement[] = [];
  readonly attributes = new Map<string, string>();
  readonly listeners = new Map<string, Array<(event: unknown) => void>>();
  focused = false;

  constructor(tagName: string) {
    this.tagName = tagName;
  }

  get firstChild(): MockElement | null {
    return this.children[0] ?? null;
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
    if (name === "class") {
      this.className = value;
    }
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  removeAttribute(name: string): void {
    this.attributes.delete(name);
  }

  appendChild(child: MockElement): MockElement {
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  removeChild(child: MockElement): MockElement {
    const idx = this.children.indexOf(child);
    if (idx >= 0) {
      this.children.splice(idx, 1);
      child.parentNode = null;
    }
    return child;
  }

  remove(): void {
    this.parentNode?.removeChild(this);
  }

  contains(target: unknown): boolean {
    if (target === this) return true;
    return this.children.some((c) => c.contains(target));
  }

  focus(): void {
    this.focused = true;
  }

  addEventListener(type: string, fn: (event: unknown) => void): void {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }

  removeEventListener(type: string, fn: (event: unknown) => void): void {
    const list = this.listeners.get(type);
    if (!list) return;
    const idx = list.indexOf(fn);
    if (idx >= 0) list.splice(idx, 1);
  }

  dispatch(type: string, event: Record<string, unknown> = {}): void {
    const ev = {
      type,
      target: this,
      preventDefault: () => {},
      stopPropagation: () => {},
      ...event,
    };
    for (const fn of [...(this.listeners.get(type) ?? [])]) {
      fn(ev);
    }
  }

  click(): void {
    this.dispatch("click");
  }

  hasClass(token: string): boolean {
    return this.className.split(/\s+/).includes(token);
  }

  findByClass(token: string): MockElement | null {
    for (const child of this.children) {
      if (child.hasClass(token)) return child;
      const nested = child.findByClass(token);
      if (nested) return nested;
    }
    return null;
  }

  findAllByClass(token: string, out: MockElement[] = []): MockElement[] {
    for (const child of this.children) {
      if (child.hasClass(token)) out.push(child);
      child.findAllByClass(token, out);
    }
    return out;
  }
}

function createMockDocument() {
  const documentElement = new MockElement("html");
  const body = new MockElement("body");
  documentElement.appendChild(body);
  const docListeners = new Map<string, Array<(event: unknown) => void>>();

  const doc = {
    documentElement,
    body,
    createElement: (tag: string) => new MockElement(tag),
    createElementNS: (_ns: string, tag: string) => new MockElement(tag),
    addEventListener: (type: string, fn: (event: unknown) => void) => {
      const list = docListeners.get(type) ?? [];
      list.push(fn);
      docListeners.set(type, list);
    },
    removeEventListener: (type: string, fn: (event: unknown) => void) => {
      const list = docListeners.get(type);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    },
    dispatchEvent: (ev: Event) => {
      for (const fn of [...(docListeners.get(ev.type) ?? [])]) {
        fn(ev);
      }
      return true;
    },
    fire: (type: string, ev: Record<string, unknown> = {}) => {
      for (const fn of [...(docListeners.get(type) ?? [])]) {
        fn({ type, preventDefault: () => {}, ...ev });
      }
    },
  };

  return doc as unknown as Document & {
    fire: (type: string, ev?: Record<string, unknown>) => void;
  };
}

describe("folder-switcher path & recent storage helpers", () => {
  it("normalizes and shortens home paths cleanly", () => {
    assert.equal(normalizeFolderPath("  /Users/dev/app///  "), "/Users/dev/app");
    assert.equal(normalizeFolderPath("~/"), "~");
    assert.equal(normalizeFolderPath("/"), "/");
    assert.equal(normalizeFolderPath("C:\\"), "C:\\");

    assert.equal(shortenHomePath("/Users/dev", "/Users/dev"), "~");
    assert.equal(
      shortenHomePath("/Users/dev/projects/kit", "/Users/dev"),
      "~/projects/kit",
    );
    assert.equal(shortenHomePath("/opt/other", "/Users/dev"), "/opt/other");
  });

  it("formats display labels for explicit label, primary repo, linked worktree, and home", () => {
    assert.equal(
      formatFolderDisplayName({ path: "/Users/dev/p", label: "Custom" }),
      "Custom",
    );
    assert.equal(
      formatFolderDisplayName({
        path: "/Users/dev/kit",
        worktree: { kind: "primary", repoName: "mcp-app-kit", branch: "main" },
      }),
      "mcp-app-kit",
    );
    assert.equal(
      formatFolderDisplayName({
        path: "/Users/dev/wt/T-0403",
        worktree: {
          kind: "linked",
          repoName: "mcp-app-kit",
          branch: "tabby/T-0403",
        },
      }),
      "mcp-app-kit · tabby/T-0403",
    );
    assert.equal(
      formatFolderDisplayName(
        { path: "/Users/dev", homeDir: "/Users/dev" },
        "/Users/dev",
      ),
      "~",
    );
    assert.equal(
      formatFolderDisplayName("/Users/dev/projects/demo", "/Users/dev"),
      "demo",
    );
  });

  it("deduplicates, caps, and removes recent folders in storage", () => {
    const storage = new MockStorage();
    saveRecentFolders(
      ["/Users/dev/a/", "/Users/dev/b", "/Users/dev/a", "/Users/dev/c"],
      "test:recent",
      storage,
      3,
    );
    assert.deepEqual(loadRecentFolders("test:recent", storage, 3), [
      "/Users/dev/a",
      "/Users/dev/b",
      "/Users/dev/c",
    ]);

    addRecentFolder("/Users/dev/d", "test:recent", storage, 3);
    assert.deepEqual(loadRecentFolders("test:recent", storage, 3), [
      "/Users/dev/d",
      "/Users/dev/a",
      "/Users/dev/b",
    ]);

    removeRecentFolder("/Users/dev/a", "test:recent", storage);
    assert.deepEqual(loadRecentFolders("test:recent", storage, 3), [
      "/Users/dev/d",
      "/Users/dev/b",
    ]);
  });
});

describe("createFolderSwitcher UI control", () => {
  it("opens popover, supports direct path entry, Browse..., recent folders, and Escape", async () => {
    const doc = createMockDocument();
    const storage = new MockStorage();
    const selectedPaths: string[] = [];

    const switcher = createFolderSwitcher({
      document: doc,
      storage,
      homeDir: "/Users/dev",
      initialFolder: { path: "/Users/dev/projects/alpha", homeDir: "/Users/dev" },
      onSelectFolder: async (folderPath) => {
        selectedPaths.push(folderPath);
        if (folderPath.includes(".ssh")) {
          throw new Error("Access to ~/.ssh is blocked.");
        }
        return {
          path: folderPath.replace(/^~/, "/Users/dev"),
          homeDir: "/Users/dev",
        };
      },
      onBrowse: async () => ({
        path: "/Users/dev/projects/gamma",
        homeDir: "/Users/dev",
        worktree: { kind: "linked", repoName: "gamma", branch: "feat/ui" },
      }),
    });

    const root = switcher.element as unknown as MockElement;
    const trigger = switcher.triggerButton as unknown as MockElement;
    const menu = switcher.menuElement as unknown as MockElement;

    assert.equal(switcher.isOpen(), false);
    assert.equal(menu.hidden, true);
    assert.equal(trigger.findByClass("kit-folder-pill-label")?.textContent, "alpha");

    // Open popover
    trigger.click();
    assert.equal(switcher.isOpen(), true);
    assert.equal(menu.hidden, false);
    assert.equal(trigger.getAttribute("aria-expanded"), "true");

    // Direct path entry error stays open with role="alert"
    const form = menu.findByClass("kit-folder-path-form")!;
    const input = menu.findByClass("kit-folder-path-input")!;
    const errorEl = menu.findByClass("kit-folder-error")!;
    input.value = "~/.ssh";
    form.dispatch("submit");
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(switcher.isOpen(), true);
    assert.equal(errorEl.hidden, false);
    assert.match(errorEl.textContent, /\.ssh/);

    // Direct path entry success updates label, recent list, and closes popover
    input.value = "~/projects/beta";
    form.dispatch("submit");
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(switcher.isOpen(), false);
    assert.equal(trigger.findByClass("kit-folder-pill-label")?.textContent, "beta");
    assert.deepEqual(switcher.getRecentFolders(), [
      "/Users/dev/projects/beta",
      "/Users/dev/projects/alpha",
    ]);

    // Browse... button invokes onBrowse and updates linked worktree label
    trigger.click();
    const browseBtn = menu.findByClass("kit-folder-browse-btn")!;
    assert.ok(browseBtn);
    browseBtn.click();
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(switcher.isOpen(), false);
    assert.equal(
      trigger.findByClass("kit-folder-pill-label")?.textContent,
      "gamma · feat/ui",
    );
    assert.deepEqual(switcher.getRecentFolders(), [
      "/Users/dev/projects/gamma",
      "/Users/dev/projects/beta",
      "/Users/dev/projects/alpha",
    ]);

    // Remove a recent folder and dismiss via Escape
    trigger.click();
    const removeButtons = menu.findAllByClass("kit-folder-recent-remove");
    assert.equal(removeButtons.length, 3);
    removeButtons[1]!.click();
    assert.deepEqual(switcher.getRecentFolders(), [
      "/Users/dev/projects/gamma",
      "/Users/dev/projects/alpha",
    ]);

    doc.fire("keydown", { key: "Escape" });
    assert.equal(switcher.isOpen(), false);
    assert.ok(selectedPaths.includes("~/projects/beta"));

    switcher.destroy();
  });

  it("preserves in-memory recent folders when storage is null (sandboxed webview)", async () => {
    const doc = createMockDocument();

    const switcher = createFolderSwitcher({
      document: doc,
      storage: null,
      homeDir: "/Users/dev",
      initialFolder: { path: "/Users/dev/projects/alpha", homeDir: "/Users/dev" },
      initialRecentFolders: ["/Users/dev/projects/legacy"],
      onSelectFolder: async (folderPath) => ({
        path: folderPath.replace(/^~/, "/Users/dev"),
        homeDir: "/Users/dev",
      }),
      onBrowse: async () => ({
        path: "/Users/dev/projects/gamma",
        homeDir: "/Users/dev",
      }),
    });

    const trigger = switcher.triggerButton as unknown as MockElement;
    const menu = switcher.menuElement as unknown as MockElement;

    assert.deepEqual(switcher.getRecentFolders(), [
      "/Users/dev/projects/alpha",
      "/Users/dev/projects/legacy",
    ]);

    // Selecting via direct path prepends without wiping existing entries
    trigger.click();
    const form = menu.findByClass("kit-folder-path-form")!;
    const input = menu.findByClass("kit-folder-path-input")!;
    input.value = "~/projects/beta";
    form.dispatch("submit");
    await new Promise((r) => setTimeout(r, 0));
    assert.deepEqual(switcher.getRecentFolders(), [
      "/Users/dev/projects/beta",
      "/Users/dev/projects/alpha",
      "/Users/dev/projects/legacy",
    ]);

    // Selecting via Browse... prepends without wiping existing entries
    trigger.click();
    menu.findByClass("kit-folder-browse-btn")!.click();
    await new Promise((r) => setTimeout(r, 0));
    assert.deepEqual(switcher.getRecentFolders(), [
      "/Users/dev/projects/gamma",
      "/Users/dev/projects/beta",
      "/Users/dev/projects/alpha",
      "/Users/dev/projects/legacy",
    ]);

    // Removing one recent folder keeps all other in-memory entries intact
    trigger.click();
    const removeButtons = menu.findAllByClass("kit-folder-recent-remove");
    assert.equal(removeButtons.length, 4);
    removeButtons[1]!.click();
    assert.deepEqual(switcher.getRecentFolders(), [
      "/Users/dev/projects/gamma",
      "/Users/dev/projects/alpha",
      "/Users/dev/projects/legacy",
    ]);

    switcher.destroy();
  });

  it("embeds accessible token-based Folder Switcher CSS and retires bind/connect CSS", () => {
    assert.match(KIT_PRIMITIVES_CSS, /\.kit-folder-switcher\b/);
    assert.match(KIT_PRIMITIVES_CSS, /\.kit-folder-pill\b/);
    assert.match(KIT_PRIMITIVES_CSS, /\.kit-folder-menu\b/);
    assert.match(
      KIT_PRIMITIVES_CSS,
      /\.kit-folder-menu\s*\{[^}]*right:\s*0;[^}]*left:\s*auto;/s,
    );
    assert.match(KIT_PRIMITIVES_CSS, /\.kit-folder-recent-item\b/);
    assert.match(KIT_PRIMITIVES_CSS, /var\(--ui-surface-highest\)/);
    assert.match(KIT_PRIMITIVES_CSS, /var\(--ui-text\)/);
    assert.match(KIT_PRIMITIVES_CSS, /var\(--ui-border\)/);

    assert.doesNotMatch(KIT_PRIMITIVES_CSS, /\.kit-bind-toolbar\b/);
    assert.doesNotMatch(KIT_PRIMITIVES_CSS, /\.kit-bind-lock-overlay\b/);
    assert.doesNotMatch(KIT_PRIMITIVES_CSS, /\.kit-connect-card\b/);
  });
});
