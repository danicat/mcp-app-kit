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
import type { App } from "@modelcontextprotocol/ext-apps";
import {
  applyHostContext,
  applyTheme,
  applyThemePreference,
  clearHostThemeVariables,
  connectAndBindTheme,
  syncHostThemeAttribute,
  type HostAppLike,
  type HostContextLike,
  type ThemePreference,
} from "../dist/theme.js";

// Compile-time structural compatibility check against real @modelcontextprotocol/ext-apps App.
function _verifyExtAppsCompatibility(app: App): Promise<() => void> {
  return connectAndBindTheme(app);
}
void _verifyExtAppsCompatibility;

function createFakeRoot(): {
  element: HTMLElement;
  attributes: Map<string, string>;
  styles: Map<string, string>;
  headStyles: { attr: string; textContent: string; removed: boolean }[];
  colorScheme: string;
} {
  const attributes = new Map<string, string>();
  const styles = new Map<string, string>();
  const headStyles: { attr: string; textContent: string; removed: boolean }[] = [];
  const state = { colorScheme: "" };
  const styleProxy = {
    get colorScheme(): string {
      return state.colorScheme;
    },
    set colorScheme(v: string) {
      state.colorScheme = v;
    },
    get length(): number {
      return styles.size;
    },
    item(index: number): string {
      return Array.from(styles.keys())[index] ?? "";
    },
    setProperty(key: string, value: string): void {
      styles.set(key, value);
    },
    removeProperty(key: string): string {
      const prev = styles.get(key) ?? "";
      styles.delete(key);
      return prev;
    },
  };
  const fakeDoc = {
    head: {
      querySelector(selector: string) {
        if (!selector.includes("data-kit-host-fonts")) return null;
        return headStyles.find((s) => !s.removed) ?? null;
      },
      appendChild(node: { attr: string; textContent: string; removed: boolean }) {
        headStyles.push(node);
        return node;
      },
    },
    createElement() {
      const node = {
        attr: "",
        textContent: "",
        removed: false,
        setAttribute(k: string) {
          this.attr = k;
        },
        remove() {
          this.removed = true;
        },
      };
      return node;
    },
  };
  const element = {
    ownerDocument: fakeDoc,
    setAttribute(name: string, value: string): void {
      attributes.set(name, value);
    },
    getAttribute(name: string): string | null {
      return attributes.get(name) ?? null;
    },
    removeAttribute(name: string): void {
      attributes.delete(name);
    },
    style: styleProxy,
  } as unknown as HTMLElement;

  return {
    element,
    attributes,
    styles,
    headStyles,
    get colorScheme() {
      return state.colorScheme;
    },
  };
}

describe("theme", () => {
  it("applies explicit light/dark data-theme, color-scheme, and host CSS variables", () => {
    const root = createFakeRoot();
    applyTheme(
      "dark",
      {
        "--color-background-primary": "#0f172a",
        "--color-text-primary": "#f8fafc",
        "not-a-var": "ignored",
      },
      root.element,
    );

    assert.equal(root.attributes.get("data-theme"), "dark");
    assert.equal(root.colorScheme, "dark");
    assert.equal(root.styles.get("--color-background-primary"), "#0f172a");
    assert.equal(root.styles.get("--color-text-primary"), "#f8fafc");
    assert.equal(root.styles.has("not-a-var"), false);

    applyTheme("light", { "--color-background-primary": "" }, root.element);
    assert.equal(root.attributes.get("data-theme"), "light");
    assert.equal(root.colorScheme, "light");
    assert.equal(root.styles.has("--color-background-primary"), false);
  });

  it("syncs data-theme from documentElement onto Shadow DOM host elements", () => {
    const docRoot = createFakeRoot();
    const shadowHost = createFakeRoot();
    const fakeDoc = { documentElement: docRoot.element } as unknown as Document;

    docRoot.element.setAttribute("data-theme", "dark");
    const detach = syncHostThemeAttribute(shadowHost.element, fakeDoc);
    assert.equal(shadowHost.attributes.get("data-theme"), "dark");
    detach();

    docRoot.element.removeAttribute("data-theme");
    const detach2 = syncHostThemeAttribute(shadowHost.element, fakeDoc);
    assert.equal(shadowHost.attributes.has("data-theme"), false);
    detach2();
  });

  it("registers hostcontextchanged before connect() and updates on runtime changes", async () => {
    const root = createFakeRoot();
    const events: string[] = [];
    const listeners = new Set<(ctx: HostContextLike) => void>();

    const fakeApp: HostAppLike = {
      addEventListener(event, handler) {
        events.push(`listen:${event}`);
        listeners.add(handler);
      },
      removeEventListener(event, handler) {
        events.push(`unlisten:${event}`);
        listeners.delete(handler);
      },
      async connect() {
        events.push("connect");
      },
      getHostContext() {
        return {
          theme: "light",
          styles: {
            variables: { "--color-background-primary": "#ffffff" },
          },
        };
      },
    };

    const cleanup = await connectAndBindTheme(fakeApp, { root: root.element });
    assert.deepEqual(events, ["listen:hostcontextchanged", "connect"]);
    assert.equal(root.attributes.get("data-theme"), "light");
    assert.equal(root.colorScheme, "light");

    for (const listener of listeners) {
      listener({
        theme: "dark",
        styles: { variables: { "--color-background-primary": "#111318" } },
      });
    }
    assert.equal(root.attributes.get("data-theme"), "dark");
    assert.equal(root.colorScheme, "dark");
    assert.equal(root.styles.get("--color-background-primary"), "#111318");

    cleanup();
    assert.equal(listeners.size, 0);
  });

  it("falls back to chaining onhostcontextchanged when addEventListener is absent", async () => {
    const root = createFakeRoot();
    const seenPrevious: ThemeModeOrUndefined[] = [];
    type ThemeModeOrUndefined = "light" | "dark" | undefined;

    const fakeApp: HostAppLike = {
      onhostcontextchanged(ctx) {
        seenPrevious.push(ctx.theme);
      },
      async connect() {},
      getHostContext() {
        return { theme: "dark" };
      },
    };

    const cleanup = await connectAndBindTheme(fakeApp, { root: root.element });
    assert.equal(root.attributes.get("data-theme"), "dark");

    fakeApp.onhostcontextchanged?.({ theme: "light" });
    assert.deepEqual(seenPrevious, ["light"]);
    assert.equal(root.attributes.get("data-theme"), "light");

    cleanup();
    fakeApp.onhostcontextchanged?.({ theme: "dark" });
    assert.deepEqual(seenPrevious, ["light", "dark"]);
    assert.equal(root.attributes.get("data-theme"), "light");
  });

  it("strips prior host inline --color-* vars and host fonts on explicit Dark/Light override", () => {
    const root = createFakeRoot();
    // Simulate a Light host applying bright inline color variables + host fonts CSS.
    applyHostContext(
      {
        theme: "light",
        styles: {
          variables: {
            "--color-background-primary": "#ffffff",
            "--color-text-primary": "#0f172a",
            "--color-border-primary": "#cbd5e1",
          },
          css: { fonts: "body { font-family: HostSans; }" },
        },
      },
      root.element,
      "system",
    );
    // Simulate an externally injected --color-* token + an unrelated app custom variable.
    root.element.style.setProperty("--color-custom-host", "#eeeeee");
    root.element.style.setProperty("--app-pane-width", "420px");

    assert.equal(root.styles.get("--color-background-primary"), "#ffffff");
    assert.equal(root.headStyles.filter((s) => !s.removed).length, 1);

    // Explicit Dark override via applyTheme("dark") strips every host inline --color-* var and host font tag.
    applyTheme("dark", undefined, root.element);
    assert.equal(root.attributes.get("data-theme"), "dark");
    assert.equal(root.colorScheme, "dark");
    assert.equal(root.styles.has("--color-background-primary"), false);
    assert.equal(root.styles.has("--color-text-primary"), false);
    assert.equal(root.styles.has("--color-border-primary"), false);
    assert.equal(root.styles.has("--color-custom-host"), false);
    assert.equal(root.styles.get("--app-pane-width"), "420px");
    assert.equal(root.headStyles.filter((s) => !s.removed).length, 0);

    // Direct applyHostContext with explicit "light" preference ignores Dark host color tokens.
    applyHostContext(
      {
        theme: "dark",
        styles: {
          variables: {
            "--color-background-primary": "#111318",
            "--color-text-primary": "#f1f5f9",
          },
          css: { fonts: "body { font-family: DarkHost; }" },
        },
      },
      root.element,
      "light",
    );
    assert.equal(root.attributes.get("data-theme"), "light");
    assert.equal(root.colorScheme, "light");
    assert.equal(root.styles.has("--color-background-primary"), false);
    assert.equal(root.styles.has("--color-text-primary"), false);
    assert.equal(root.headStyles.filter((s) => !s.removed).length, 0);

    // Explicit clearHostThemeVariables also clears externally injected --color-* properties.
    root.element.style.setProperty("--color-background-secondary", "#000000");
    clearHostThemeVariables(root.element);
    assert.equal(root.styles.has("--color-background-secondary"), false);
    assert.equal(root.styles.get("--app-pane-width"), "420px");
  });

  it("isolates explicit Dark/Light overrides in connectAndBindTheme and replays host context on System", async () => {
    const root = createFakeRoot();
    const listeners = new Set<(ctx: HostContextLike) => void>();
    let observedChanges = 0;

    const lightHostCtx: HostContextLike = {
      theme: "light",
      styles: {
        variables: {
          "--color-background-primary": "#ffffff",
          "--color-text-primary": "#0f172a",
        },
        css: { fonts: "/* light-host-font */" },
      },
    };
    const darkHostCtx: HostContextLike = {
      theme: "dark",
      styles: {
        variables: {
          "--color-background-primary": "#111318",
          "--color-text-primary": "#f1f5f9",
        },
        css: { fonts: "/* dark-host-font */" },
      },
    };

    const fakeApp: HostAppLike = {
      addEventListener(_event, handler) {
        listeners.add(handler);
      },
      removeEventListener(_event, handler) {
        listeners.delete(handler);
      },
      async connect() {},
      getHostContext() {
        return lightHostCtx;
      },
    };

    const binding = await connectAndBindTheme(fakeApp, {
      root: root.element,
      onChange: () => {
        observedChanges++;
      },
    });

    // Starts in System mode: Light host tokens are applied.
    assert.equal(binding.getPreference(), "system");
    assert.equal(root.attributes.get("data-theme"), "light");
    assert.equal(root.styles.get("--color-background-primary"), "#ffffff");
    assert.equal(root.headStyles.filter((s) => !s.removed).length, 1);

    // Switch to explicit Dark Mode inside the Light host -> strips all Light host vars and fonts.
    binding.setPreference("dark");
    assert.equal(binding.getPreference(), "dark");
    assert.equal(root.attributes.get("data-theme"), "dark");
    assert.equal(root.colorScheme, "dark");
    assert.equal(root.styles.has("--color-background-primary"), false);
    assert.equal(root.styles.has("--color-text-primary"), false);
    assert.equal(root.headStyles.filter((s) => !s.removed).length, 0);

    // Late hostcontextchanged from the Light host must NOT bleed back onto explicit Dark Mode.
    for (const listener of listeners) {
      listener({
        theme: "light",
        styles: {
          variables: { "--color-background-primary": "#fefefe", "--color-text-primary": "#000000" },
          css: { fonts: "/* late-light-font */" },
        },
      });
    }
    assert.equal(observedChanges, 2);
    assert.equal(root.attributes.get("data-theme"), "dark");
    assert.equal(root.styles.has("--color-background-primary"), false);
    assert.equal(root.headStyles.filter((s) => !s.removed).length, 0);

    // Switch back to System mode -> immediately replays the latest cached host context.
    binding.setPreference("system");
    assert.equal(root.attributes.get("data-theme"), "light");
    assert.equal(root.styles.get("--color-background-primary"), "#fefefe");
    assert.equal(root.headStyles.filter((s) => !s.removed).length, 1);

    // Now simulate Dark host + explicit Light override.
    for (const listener of listeners) {
      listener(darkHostCtx);
    }
    assert.equal(root.attributes.get("data-theme"), "dark");
    assert.equal(root.styles.get("--color-background-primary"), "#111318");

    binding.setPreference("light");
    assert.equal(root.attributes.get("data-theme"), "light");
    assert.equal(root.colorScheme, "light");
    assert.equal(root.styles.has("--color-background-primary"), false);
    assert.equal(root.headStyles.filter((s) => !s.removed).length, 0);

    binding();
    assert.equal(listeners.size, 0);
  });

  it("consults getThemePreference live for async preference hydration and applyThemePreference system fallback", async () => {
    const root = createFakeRoot();
    let pref: ThemePreference = "dark";
    const listeners = new Set<(ctx: HostContextLike) => void>();

    const fakeApp: HostAppLike = {
      addEventListener(_event, handler) {
        listeners.add(handler);
      },
      removeEventListener(_event, handler) {
        listeners.delete(handler);
      },
      async connect() {},
      getHostContext() {
        return {
          theme: "light",
          styles: { variables: { "--color-background-primary": "#ffffff" } },
        };
      },
    };

    const cleanup = await connectAndBindTheme(fakeApp, {
      root: root.element,
      getThemePreference: () => pref,
    });
    assert.equal(root.attributes.get("data-theme"), "dark");
    assert.equal(root.styles.has("--color-background-primary"), false);

    pref = "system";
    for (const listener of listeners) {
      listener({
        theme: "light",
        styles: { variables: { "--color-background-primary": "#ffffff" } },
      });
    }
    assert.equal(root.attributes.get("data-theme"), "light");
    assert.equal(root.styles.get("--color-background-primary"), "#ffffff");

    // System mode with no hostContext falls back cleanly to OS media query.
    applyThemePreference("system", { root: root.element, hostContext: null });
    assert.equal(root.attributes.has("data-theme"), false);
    assert.equal(root.colorScheme, "light dark");
    assert.equal(root.styles.has("--color-background-primary"), false);

    // Calling setPreference on a binding initialized with getThemePreference overrides the getter cleanly.
    cleanup.setPreference("dark");
    assert.equal(cleanup.getPreference(), "dark");
    for (const listener of listeners) {
      listener({
        theme: "light",
        styles: { variables: { "--color-background-primary": "#ffffff" } },
      });
    }
    assert.equal(root.attributes.get("data-theme"), "dark");
    assert.equal(root.styles.has("--color-background-primary"), false);

    cleanup();
  });

  it("preserves host theme/vars across partial hostcontextchanged deltas (e.g., resize) and applies fallbackTheme", async () => {
    const root = createFakeRoot();
    const listeners = new Set<(ctx: HostContextLike) => void>();

    const fakeApp: HostAppLike = {
      addEventListener(_event, handler) {
        listeners.add(handler);
      },
      removeEventListener(_event, handler) {
        listeners.delete(handler);
      },
      async connect() {},
      getHostContext() {
        return undefined;
      },
    };

    const binding = await connectAndBindTheme(fakeApp, {
      root: root.element,
      fallbackTheme: "dark",
    });
    // fallbackTheme applied on init when host context is undefined.
    assert.equal(root.attributes.get("data-theme"), "dark");

    // Host sends initial Light context with color & shadow tokens.
    for (const listener of listeners) {
      listener({
        theme: "light",
        styles: {
          variables: {
            "--color-background-primary": "#ffffff",
            "--shadow-sm": "0 1px 2px rgba(0,0,0,0.05)",
          },
          css: { fonts: "/* host-font */" },
        },
      });
    }
    assert.equal(root.attributes.get("data-theme"), "light");
    assert.equal(root.styles.get("--color-background-primary"), "#ffffff");

    // Host sends a partial resize delta (neither theme nor styles present) -> must NOT wipe theme or vars!
    for (const listener of listeners) {
      listener({} as HostContextLike);
    }
    assert.equal(root.attributes.get("data-theme"), "light");
    assert.equal(root.styles.get("--color-background-primary"), "#ffffff");
    assert.equal(root.styles.get("--shadow-sm"), "0 1px 2px rgba(0,0,0,0.05)");
    assert.equal(root.headStyles.filter((s) => !s.removed).length, 1);

    // Explicit override via applyTheme("dark", {}) strips both --color-* and --shadow-*.
    applyTheme("dark", {}, root.element);
    assert.equal(root.attributes.get("data-theme"), "dark");
    assert.equal(root.styles.has("--color-background-primary"), false);
    assert.equal(root.styles.has("--shadow-sm"), false);

    binding();
  });
});
