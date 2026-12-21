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
  applyTheme,
  connectAndBindTheme,
  syncHostThemeAttribute,
  type HostAppLike,
  type HostContextLike,
} from "../dist/theme.js";
import {
  KIT_AUTH_SETUP_CSS,
  KIT_PRIMITIVES_CSS,
  KIT_SHADOW_BASE_CSS,
  KIT_TOKENS_CSS,
} from "../dist/embedded-styles.js";

// Compile-time structural compatibility check against real @modelcontextprotocol/ext-apps App.
function _verifyExtAppsCompatibility(app: App): Promise<() => void> {
  return connectAndBindTheme(app);
}
void _verifyExtAppsCompatibility;

function createFakeRoot(): {
  element: HTMLElement;
  attributes: Map<string, string>;
  styles: Map<string, string>;
  colorScheme: string;
} {
  const attributes = new Map<string, string>();
  const styles = new Map<string, string>();
  const state = { colorScheme: "" };
  const styleProxy = {
    get colorScheme(): string {
      return state.colorScheme;
    },
    set colorScheme(v: string) {
      state.colorScheme = v;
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
  const element = {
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

  it("embeds unlayered CSS with :host shadow tokens and accessible tonal dark elevation variables", () => {
    assert.doesNotMatch(KIT_PRIMITIVES_CSS, /@layer\s+kit/);
    assert.doesNotMatch(KIT_AUTH_SETUP_CSS, /@layer\s+kit/);
    assert.match(KIT_TOKENS_CSS, /color-scheme:\s*light dark/);
    assert.match(KIT_TOKENS_CSS, /--ui-card-bg:\s*#ffffff/);
    assert.match(KIT_TOKENS_CSS, /--ui-bg:[^;]*#16181f/);
    assert.match(KIT_TOKENS_CSS, /--ui-surface:[^;]*#1e212b/);
    assert.match(KIT_TOKENS_CSS, /--ui-card-bg:\s*#262a36/);
    assert.match(KIT_TOKENS_CSS, /--ui-surface-highest:\s*#2e3342/);
    assert.match(KIT_TOKENS_CSS, /--ui-text:[^;]*#eaeff7/);
    assert.match(KIT_TOKENS_CSS, /--ui-text-secondary:[^;]*#b4bfd0/);
    assert.match(KIT_TOKENS_CSS, /--ui-icon:\s*#d4dce8/);
    assert.match(KIT_SHADOW_BASE_CSS, /:host\(\[data-theme="light"\]\)/);
    assert.match(KIT_SHADOW_BASE_CSS, /:host\(\[data-theme="dark"\]\)/);
    assert.match(KIT_SHADOW_BASE_CSS, /:host\(:not\(\[data-theme\]\)\)/);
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
});
