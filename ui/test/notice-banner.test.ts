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
  filterDraftsForScope,
  formatWorkspaceDraftsDir,
  resolveDraftScope,
  showDraftRecoveryBanner,
  type DraftSummary,
} from "../dist/drafts.js";
import { createInlineNoticeBanner } from "../dist/notice-banner.js";

function createFakeDoc(): {
  doc: Document;
  created: Array<Record<string, unknown>>;
} {
  const created: Array<Record<string, unknown>> = [];
  const makeEl = (tag: string): Record<string, unknown> => {
    const attrs = new Map<string, string>();
    const listeners = new Map<string, Array<() => void>>();
    const children: unknown[] = [];
    const el: Record<string, unknown> = {
      tagName: tag.toUpperCase(),
      className: "",
      type: "",
      textContent: "",
      hidden: false,
      children,
      setAttribute(k: string, v: string) {
        attrs.set(k, v);
      },
      getAttribute(k: string) {
        return attrs.get(k) ?? null;
      },
      appendChild(child: unknown) {
        (child as { parentNode?: unknown }).parentNode = el;
        children.push(child);
        return child;
      },
      removeChild(child: unknown) {
        const idx = children.indexOf(child);
        if (idx >= 0) children.splice(idx, 1);
      },
      addEventListener(type: string, fn: () => void) {
        const list = listeners.get(type) ?? [];
        list.push(fn);
        listeners.set(type, list);
      },
      click() {
        for (const fn of listeners.get("click") ?? []) {
          fn();
        }
      },
      remove() {
        const p = el.parentNode as { removeChild?: (c: unknown) => void } | undefined;
        p?.removeChild?.(el);
      },
    };
    created.push(el);
    return el;
  };
  const doc = {
    createElement: (tag: string) => makeEl(tag),
  } as unknown as Document;
  return { doc, created };
}

describe("inline notice banner & workspace-scoped drafts", () => {
  it("shows, updates, triggers actions, and dismisses createInlineNoticeBanner cleanly", () => {
    const { doc, created } = createFakeDoc();
    let opened = 0;
    let dismissed = 0;

    const banner = createInlineNoticeBanner({ document: doc });
    assert.equal(banner.isVisible(), false);
    assert.equal(banner.element.hidden, true);

    banner.show({
      tone: "warning",
      message: "Unsaved draft found (hero.psd).",
      actions: [
        {
          label: "Open draft",
          variant: "primary",
          onClick: () => {
            opened++;
          },
        },
      ],
      onDismiss: () => {
        dismissed++;
      },
    });

    assert.equal(banner.isVisible(), true);
    assert.equal(banner.element.hidden, false);

    const openBtn = created.find(
      (el) => el.tagName === "BUTTON" && el.textContent === "Open draft",
    );
    const dismissBtn = created.find(
      (el) => el.tagName === "BUTTON" && el.textContent === "Dismiss",
    );
    assert.ok(openBtn);
    assert.ok(dismissBtn);

    (openBtn.click as () => void)();
    assert.equal(opened, 1);

    (dismissBtn.click as () => void)();
    assert.equal(dismissed, 1);
    assert.equal(banner.isVisible(), false);
    assert.equal(banner.element.hidden, true);

    banner.destroy();
  });

  it("enforces strict workspace vs unbound draft scope isolation", () => {
    assert.equal(resolveDraftScope(""), "unbound");
    assert.equal(resolveDraftScope(null), "unbound");
    assert.equal(resolveDraftScope("/repo/paint-studio"), "workspace");

    assert.equal(formatWorkspaceDraftsDir("paint-studio"), ".paint-studio/drafts");
    assert.throws(() => formatWorkspaceDraftsDir("../bad"), /Invalid appName/);
    assert.throws(() => formatWorkspaceDraftsDir("BadCase"), /Invalid appName/);

    const allDrafts: DraftSummary[] = [
      { name: "unbound-sketch.psd", scope: "unbound" },
      { name: "hero.psd", scope: "workspace", workspace: "/repo/a" },
      { name: "banner.psd", scope: "workspace", workspace: "/repo/b" },
    ];

    assert.deepEqual(
      filterDraftsForScope(allDrafts, "").map((d) => d.name),
      ["unbound-sketch.psd"],
    );
    assert.deepEqual(
      filterDraftsForScope(allDrafts, "/repo/a").map((d) => d.name),
      ["hero.psd"],
    );
    assert.deepEqual(
      filterDraftsForScope(allDrafts, "/repo/b/").map((d) => d.name),
      ["banner.psd"],
    );
  });

  it("wires showDraftRecoveryBanner with Open draft, Discard, and Dismiss actions", () => {
    const { doc, created } = createFakeDoc();
    const banner = createInlineNoticeBanner({ document: doc });
    const events: string[] = [];

    const draft: DraftSummary = {
      name: "notes.md",
      scope: "workspace",
      workspace: "/repo/demo",
    };

    showDraftRecoveryBanner(banner, draft, {
      onOpen: (d) => events.push(`open:${d.name}`),
      onDiscard: (d) => events.push(`discard:${d.name}`),
      onDismiss: (d) => events.push(`dismiss:${d.name}`),
    });

    assert.equal(banner.isVisible(), true);
    const openBtn = created.find(
      (el) => el.tagName === "BUTTON" && el.textContent === "Open draft",
    );
    assert.ok(openBtn);
    (openBtn.click as () => void)();
    assert.deepEqual(events, ["open:notes.md"]);
    assert.equal(banner.isVisible(), false);
  });
});
