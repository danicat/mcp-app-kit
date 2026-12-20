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
  BindAbortedError,
  BindTimeoutError,
  MAX_BIND_TOKEN_LEN,
  MIN_BIND_TOKEN_LEN,
  createConnectWorkspaceView,
  formatConnectMessage,
  generateBindToken,
  isValidBindToken,
  waitForBindToken,
  type BoundWorkspacePayload,
} from "../dist/bind.js";

describe("bind", () => {
  it("aligns token bounds with Go bind/store.go (24..64) and defaults generateBindToken() to 32 chars", () => {
    assert.equal(MIN_BIND_TOKEN_LEN, 24);
    assert.equal(MAX_BIND_TOKEN_LEN, 64);

    const seen = new Set<string>();
    for (let i = 0; i < 32; i++) {
      const token = generateBindToken();
      assert.equal(token.length, 32);
      assert.equal(isValidBindToken(token), true);
      assert.equal(seen.has(token), false);
      seen.add(token);
    }

    assert.equal(generateBindToken(18).length, 24);
    assert.equal(generateBindToken(24).length, 32);
    assert.equal(generateBindToken(48).length, 64);
    assert.throws(() => generateBindToken(17), RangeError);
    assert.throws(() => generateBindToken(49), RangeError);

    assert.equal(isValidBindToken("a".repeat(23)), false);
    assert.equal(isValidBindToken("a".repeat(24)), true);
    assert.equal(isValidBindToken("a".repeat(64)), true);
    assert.equal(isValidBindToken("a".repeat(65)), false);
    assert.equal(isValidBindToken("bad!token#with$invalid_chars1234"), false);
  });

  it("formats the exact Connect Workspace plain-text envelope", () => {
    const token = "AbCdEfGhIjKlMnOpQrStUvWxYz01";
    const msg = formatConnectMessage("Studio App", "open_studio", token);
    assert.equal(
      msg,
      `[Studio App · Connect Workspace]\nOpen this conversation's active workspace in Studio App by calling open_studio with the active workspace path and bind_token "${token}".`,
    );
  });

  it("issues wait bursts strictly sequentially without overlapping calls", async () => {
    const token = generateBindToken();
    let inFlight = 0;
    let maxInFlight = 0;
    let calls = 0;
    let fakeNow = 1000;

    const payload = await waitForBindToken<BoundWorkspacePayload>({
      token,
      burstMs: 12_000,
      maxWaitMs: 60_000,
      now: () => fakeNow,
      async callWaitTool(params) {
        inFlight++;
        maxInFlight = Math.max(maxInFlight, inFlight);
        calls++;
        assert.equal(params.bind_token, token);
        assert.equal(params.timeout_ms, 12_000);
        await new Promise((r) => setTimeout(r, 5));
        fakeNow += 12_000;
        inFlight--;
        if (calls < 3) {
          return { status: "pending" };
        }
        return { status: "bound", payload: { workspace: "/repo/worktree-a" } };
      },
    });

    assert.equal(calls, 3);
    assert.equal(maxInFlight, 1);
    assert.equal(payload.workspace, "/repo/worktree-a");
  });

  it("aborts immediately when cancelled externally by a native tool-result", async () => {
    const token = generateBindToken();
    const ac = new AbortController();

    const promise = waitForBindToken({
      token,
      burstMs: 12_000,
      maxWaitMs: 60_000,
      signal: ac.signal,
      callWaitTool() {
        // Simulates a long server burst that never resolves on its own
        return new Promise(() => {});
      },
    });

    setTimeout(() => ac.abort(), 10);

    await assert.rejects(promise, (err: unknown) => err instanceof BindAbortedError);
  });

  it("fails fast on real errors without retrying", async () => {
    const token = generateBindToken();
    let calls = 0;

    await assert.rejects(
      waitForBindToken({
        token,
        burstMs: 12_000,
        maxWaitMs: 60_000,
        async callWaitTool() {
          calls++;
          return { status: "error", message: "Permission denied for bind tool" };
        },
      }),
      /Permission denied for bind tool/,
    );
    assert.equal(calls, 1);
  });

  it("throws BindTimeoutError once maxWaitMs is exhausted", async () => {
    const token = generateBindToken();
    let fakeNow = 0;
    const seenTimeouts: number[] = [];

    await assert.rejects(
      waitForBindToken({
        token,
        burstMs: 12_000,
        maxWaitMs: 30_000,
        now: () => fakeNow,
        async callWaitTool(params) {
          seenTimeouts.push(params.timeout_ms);
          fakeNow += params.timeout_ms;
          return { status: "pending" };
        },
      }),
      (err: unknown) => err instanceof BindTimeoutError,
    );
    assert.deepEqual(seenTimeouts, [12_000, 12_000, 6_000]);
  });

  it("degrades to plain text when host lacks message capability and resets cleanly on error", async () => {
    const { doc, findByTag } = createMiniDom();

    // 1. Degraded mode when canSendMessage is false (zero buttons, zero folder pickers)
    const degraded = createConnectWorkspaceView({
      appName: "Workbench",
      entrypointTool: "open_workbench",
      canSendMessage: false,
      onBound() {},
      document: doc,
    });
    assert.equal(findByTag(degraded.element, "button").length, 0);
    assert.equal(findByTag(degraded.element, "input").length, 0);

    // 2. Gesture-only click -> Connecting... -> external native tool-result wins
    let sentMessages: string[] = [];
    let boundPayloads: BoundWorkspacePayload[] = [];
    let waitSignalAborted = false;

    const interactive = createConnectWorkspaceView({
      appName: "Workbench",
      entrypointTool: "open_workbench",
      canSendMessage: true,
      generateToken: () => "AbCdEfGhIjKlMnOpQrStUvWxYz01",
      async sendMessage(text) {
        sentMessages.push(text);
        return { isError: false };
      },
      callWaitTool(_params, signal) {
        signal.addEventListener("abort", () => {
          waitSignalAborted = true;
        });
        return new Promise(() => {});
      },
      onBound(payload) {
        boundPayloads.push(payload);
      },
      document: doc,
    });

    // Must not send anything on mount
    assert.equal(sentMessages.length, 0);

    const buttons = findByTag(interactive.element, "button");
    assert.equal(buttons.length, 1);
    const btn = buttons[0] as unknown as MiniElement;
    assert.equal(btn.textContent, "Connect Workspace");

    // Simulate direct user click
    btn.dispatch("click");
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(interactive.getState(), "connecting");
    assert.equal(btn.disabled, true);
    assert.equal(btn.textContent, "Connecting...");
    assert.equal(sentMessages.length, 1);

    // External native tool-result arrives first -> instant abort & single onBound delivery
    interactive.notifyExternalBound({ workspace: "/workspace/native" });
    assert.equal(waitSignalAborted, true);
    assert.equal(interactive.getState(), "bound");
    assert.equal(boundPayloads.length, 1);
    assert.equal(boundPayloads[0]?.workspace, "/workspace/native");

    // 3. Error recovery resets button back to Connect Workspace
    const errorView = createConnectWorkspaceView({
      appName: "Workbench",
      entrypointTool: "open_workbench",
      canSendMessage: true,
      async sendMessage() {
        return { isError: true };
      },
      async callWaitTool() {
        return { status: "pending" };
      },
      onBound() {},
      document: doc,
    });
    const errBtn = findByTag(errorView.element, "button")[0] as unknown as MiniElement;
    errBtn.dispatch("click");
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(errorView.getState(), "error");
    assert.equal(errBtn.disabled, false);
    assert.equal(errBtn.textContent, "Connect Workspace");
  });

  it("supports toggling capability dynamically via setCanSendMessage(true/false)", async () => {
    const { doc, findByTag } = createMiniDom();
    const sent: string[] = [];

    const view = createConnectWorkspaceView({
      appName: "Workbench",
      entrypointTool: "open_workbench",
      canSendMessage: false,
      generateToken: () => "AbCdEfGhIjKlMnOpQrStUvWxYz01",
      async sendMessage(text) {
        sent.push(text);
        return { isError: false };
      },
      callWaitTool() {
        return new Promise(() => {});
      },
      onBound() {},
      document: doc,
    });

    // Starts degraded with zero buttons
    assert.equal(findByTag(view.element, "button").length, 0);
    assert.match(
      findByTag(view.element, "p")[0]?.textContent ?? "",
      /Ask your assistant in chat/,
    );

    // Async app.connect() resolves with message capability -> button appears
    view.setCanSendMessage(true);
    view.setCanSendMessage(true); // idempotent, must not duplicate button
    const buttons = findByTag(view.element, "button");
    assert.equal(buttons.length, 1);
    assert.match(
      findByTag(view.element, "p")[0]?.textContent ?? "",
      /Connect Workbench to this conversation's active workspace/,
    );

    // Downgrade back to false -> button removed and plain-text copy restored
    view.setCanSendMessage(false);
    assert.equal(findByTag(view.element, "button").length, 0);
    assert.match(
      findByTag(view.element, "p")[0]?.textContent ?? "",
      /Ask your assistant in chat/,
    );

    // Re-enable and click to verify listener is wired cleanly
    view.setCanSendMessage(true);
    const btn = findByTag(view.element, "button")[0] as unknown as MiniElement;
    btn.dispatch("click");
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(sent.length, 1);
    assert.equal(view.getState(), "connecting");
    view.destroy();
  });
});

interface MiniElement {
  tagName: string;
  className: string;
  textContent: string;
  hidden: boolean;
  disabled: boolean;
  type: string;
  parentNode: MiniElement | null;
  children: MiniElement[];
  attributes: Map<string, string>;
  listeners: Map<string, (() => void)[]>;
  appendChild(child: MiniElement): MiniElement;
  setAttribute(name: string, value: string): void;
  getAttribute(name: string): string | null;
  addEventListener(event: string, fn: () => void): void;
  dispatch(event: string): void;
  remove(): void;
}

function createMiniDom(): {
  doc: Document;
  findByTag(root: unknown, tag: string): MiniElement[];
} {
  const makeEl = (tag: string): MiniElement => {
    const el: MiniElement = {
      tagName: tag.toLowerCase(),
      className: "",
      textContent: "",
      hidden: false,
      disabled: false,
      type: "",
      parentNode: null,
      children: [],
      attributes: new Map(),
      listeners: new Map(),
      appendChild(child: MiniElement) {
        child.parentNode = this;
        this.children.push(child);
        return child;
      },
      setAttribute(name: string, value: string) {
        this.attributes.set(name, value);
      },
      getAttribute(name: string) {
        return this.attributes.get(name) ?? null;
      },
      addEventListener(event: string, fn: () => void) {
        const list = this.listeners.get(event) ?? [];
        list.push(fn);
        this.listeners.set(event, list);
      },
      dispatch(event: string) {
        for (const fn of this.listeners.get(event) ?? []) {
          fn();
        }
      },
      remove() {
        if (this.parentNode) {
          this.parentNode.children = this.parentNode.children.filter((c) => c !== this);
          this.parentNode = null;
        }
      },
    };
    return el;
  };

  const doc = {
    createElement: (tag: string) => makeEl(tag),
    createElementNS: (_ns: string, tag: string) => makeEl(tag),
  } as unknown as Document;

  const findByTag = (root: unknown, tag: string): MiniElement[] => {
    const node = root as MiniElement;
    const out: MiniElement[] = [];
    if (node.tagName === tag.toLowerCase()) {
      out.push(node);
    }
    for (const child of node.children ?? []) {
      out.push(...findByTag(child, tag));
    }
    return out;
  };

  return { doc, findByTag };
}
