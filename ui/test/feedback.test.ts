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
import { createToastRegion } from "../dist/feedback.js";

class MockElement {
  readonly tagName: string;
  className = "";
  textContent = "";
  hidden = false;
  type = "";
  parentNode: MockElement | null = null;
  readonly children: MockElement[] = [];
  readonly attributes = new Map<string, string>();
  readonly listeners = new Map<string, Array<(event: unknown) => void>>();
  readonly style = {
    position: "",
    zIndex: "",
    setProperty: (_name: string, _value: string) => {},
    removeProperty: (_name: string) => {},
  };

  constructor(tagName: string) {
    this.tagName = tagName;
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

  addEventListener(type: string, fn: (event: unknown) => void): void {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }

  click(): void {
    for (const fn of this.listeners.get("click") ?? []) {
      fn({ type: "click", target: this });
    }
  }

  hasClass(token: string): boolean {
    return this.className.split(/\s+/).includes(token);
  }

  findByClass(token: string): MockElement | null {
    for (const child of this.children) {
      if (child.hasClass(token)) {
        return child;
      }
      const nested = child.findByClass(token);
      if (nested) {
        return nested;
      }
    }
    return null;
  }
}

function createMockDocument(): Document {
  const documentElement = new MockElement("html");
  const body = new MockElement("body");
  documentElement.appendChild(body);
  return {
    documentElement,
    body,
    createElement: (tag: string) => new MockElement(tag),
    createElementNS: (_ns: string, tag: string) => new MockElement(tag),
    dispatchEvent: () => true,
  } as unknown as Document;
}

describe("toast region layout", () => {
  it("renders titleless toasts as a compact single-row layout with no empty header", () => {
    const doc = createMockDocument();
    const region = createToastRegion({ document: doc });

    const item = region.show({
      tone: "success",
      message: "Moved T-0339 to Ready.",
      durationMs: 0,
    });

    const card = item.element as unknown as MockElement;
    assert.equal(card.hasClass("kit-toast"), true);
    assert.equal(card.hasClass("kit-toast-success"), true);
    assert.equal(card.hasClass("kit-toast-compact"), true);
    assert.equal(card.findByClass("kit-toast-header"), null);
    assert.equal(card.children.length, 1);

    const row = card.children[0];
    assert.ok(row);
    assert.equal(row.hasClass("kit-toast-row"), true);
    assert.equal(row.children.length, 3);
    assert.equal(row.children[0]?.hasClass("kit-toast-body"), true);
    assert.equal(row.children[0]?.textContent, "Moved T-0339 to Ready.");
    assert.equal(row.children[1]?.hasClass("kit-toast-repeat"), true);
    assert.equal(row.children[1]?.hidden, true);
    assert.equal(row.children[2]?.hasClass("kit-toast-dismiss"), true);

    // Repeating the same titleless toast updates the inline repeat badge.
    region.show({
      tone: "success",
      message: "Moved T-0339 to Ready.",
      durationMs: 0,
    });
    assert.equal(row.children[1]?.hidden, false);
    assert.equal(row.children[1]?.textContent, "×2");

    // Clicking the inline dismiss button removes the toast.
    row.children[2]?.click();
    assert.equal(region.count(), 0);
    region.destroy();
  });

  it("places actions below the compact row for titleless toasts with actions", () => {
    const doc = createMockDocument();
    const region = createToastRegion({ document: doc });
    let clicked = false;

    const item = region.show({
      tone: "warning",
      title: "   ",
      message: "Could not sync workspace.",
      durationMs: 0,
      actions: [
        {
          label: "Retry",
          primary: true,
          onClick: (dismiss) => {
            clicked = true;
            dismiss();
          },
        },
      ],
    });

    const card = item.element as unknown as MockElement;
    assert.equal(card.hasClass("kit-toast-compact"), true);
    assert.equal(card.findByClass("kit-toast-header"), null);
    assert.equal(card.children.length, 2);
    assert.equal(card.children[0]?.hasClass("kit-toast-row"), true);
    assert.equal(card.children[1]?.hasClass("kit-toast-actions"), true);

    const retryBtn = card.children[1]?.children[0];
    assert.equal(retryBtn?.textContent, "Retry");
    retryBtn?.click();
    assert.equal(clicked, true);
    assert.equal(region.count(), 0);
    region.destroy();
  });

  it("keeps header above body and actions for titled toasts", () => {
    const doc = createMockDocument();
    const region = createToastRegion({ document: doc });

    const item = region.show({
      tone: "danger",
      title: "Save failed",
      message: "Could not write board.md.\nPermission denied.",
      durationMs: 0,
      actions: [{ label: "Retry", primary: true, onClick: () => {} }],
    });

    const card = item.element as unknown as MockElement;
    assert.equal(card.hasClass("kit-toast-compact"), false);
    assert.equal(card.children.length, 3);

    const header = card.children[0];
    assert.ok(header);
    assert.equal(header.hasClass("kit-toast-header"), true);
    assert.equal(header.children[0]?.hasClass("kit-toast-title"), true);
    assert.equal(header.children[0]?.textContent, "Save failed");
    assert.equal(header.children[1]?.hasClass("kit-toast-repeat"), true);
    assert.equal(header.children[2]?.hasClass("kit-toast-dismiss"), true);

    assert.equal(card.children[1]?.hasClass("kit-toast-body"), true);
    assert.equal(
      card.children[1]?.textContent,
      "Could not write board.md.\nPermission denied.",
    );
    assert.equal(card.children[2]?.hasClass("kit-toast-actions"), true);
    region.destroy();
  });

  it("embeds fit-content width and compact single-row rules in KIT_PRIMITIVES_CSS", () => {
    assert.match(KIT_PRIMITIVES_CSS, /\.kit-toast-region\s*\{[^}]*width:\s*min\(380px,\s*calc\(100vw - 24px\)\)/);
    assert.match(KIT_PRIMITIVES_CSS, /\.kit-toast\s*\{[^}]*width:\s*fit-content;\s*max-width:\s*100%;/);
    assert.match(KIT_PRIMITIVES_CSS, /\.kit-toast-compact\s*\{[^}]*padding:\s*8px 12px;\s*border-radius:\s*10px;/);
    assert.match(KIT_PRIMITIVES_CSS, /\.kit-toast-row\s*\{[^}]*display:\s*flex;\s*align-items:\s*center;\s*justify-content:\s*space-between;\s*gap:\s*10px;/);
  });
});
