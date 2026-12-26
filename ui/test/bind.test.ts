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
  BindRejectedError,
  BindTimeoutError,
  DEFAULT_BIND_REJECT_REASON,
  MAX_BIND_TOKEN_LEN,
  MIN_BIND_TOKEN_LEN,
  UNBOUND_AGENT_SAFETY_NOTICE,
  createConnectWorkspaceView,
  createWorkspaceBindControl,
  formatConnectMessage,
  formatUnboundEnvelope,
  generateBindToken,
  isScratchWorkspacePath,
  isValidBindToken,
  waitForBindToken,
  type BoundWorkspacePayload,
} from "../dist/bind.js";

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 4; i++) {
    await Promise.resolve();
  }
}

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

  it("formats the exact Connect Workspace plain-text envelope with bind_error rejection guidance", () => {
    const token = "AbCdEfGhIjKlMnOpQrStUvWxYz01";
    const msg = formatConnectMessage("Studio App", "open_studio", token);
    assert.equal(
      msg,
      `[Studio App · Connect Workspace]\nOpen this conversation's active workspace in Studio App by calling open_studio with the active workspace path and bind_token "${token}". If this conversation has no active workspace, call open_studio with bind_token "${token}" and bind_error "<reason>" instead of guessing a path.`,
    );
  });

  it("throws BindRejectedError immediately without retrying when wait returns rejected", async () => {
    const token = generateBindToken();
    let calls = 0;
    const reason = "No active workspace is open in this conversation.";

    await assert.rejects(
      waitForBindToken({
        token,
        callWaitTool: async () => {
          calls++;
          return { status: "rejected", reason };
        },
      }),
      (err: unknown) => {
        assert.ok(err instanceof BindRejectedError);
        assert.equal(err.code, "BIND_REJECTED");
        assert.equal(err.reason, reason);
        assert.equal(err.message, reason);
        return true;
      },
    );
    assert.equal(calls, 1);
  });

  it("createWorkspaceBindControl immediately unlocks lockTarget and shows inline banner on bind rejection", async () => {
    const { doc } = createMiniDom({ withShadowDom: true });
    const lockTarget = doc.createElement("div") as unknown as HTMLElement;
    const overlayParent = doc.createElement("div") as unknown as HTMLElement;
    const errorContainer = doc.createElement("div") as unknown as HTMLElement;
    const errors: Error[] = [];

    let releaseWait!: (res: { status: "rejected"; reason: string }) => void;

    const control = createWorkspaceBindControl({
      appName: "Studio App",
      entrypointTool: "open_studio",
      canSendMessage: true,
      lockTarget,
      overlayParent,
      errorContainer,
      sendMessage: async () => ({ isError: false }),
      callWaitTool: async () =>
        await new Promise((resolve) => {
          releaseWait = resolve;
        }),
      onBound: () => {
        throw new Error("should not bind on rejection");
      },
      onError: (err) => {
        errors.push(err);
      },
      document: doc,
    });

    const bindPromise = control.startBind();
    await flushMicrotasks();

    // Locked while binding is in flight
    assert.equal(control.isBinding(), true);
    assert.equal(lockTarget.inert, true);
    assert.equal(control.overlay.hidden, false);

    // Agent explicitly rejects bind (no active workspace in chat)
    const reason = "No active workspace is attached to this conversation.";
    releaseWait({ status: "rejected", reason });
    await bindPromise;

    // Immediately unlocked + inline error banner rendered in errorContainer
    assert.equal(control.isBinding(), false);
    assert.equal(lockTarget.inert, false);
    assert.equal(control.overlay.hidden, true);
    assert.equal(control.getState().bound, false);
    assert.equal(control.getState().errorMessage, reason);
    assert.equal(errorContainer.hidden, false);
    assert.equal(errors.length, 1);
    assert.ok(errors[0] instanceof BindRejectedError);

    // Also test external failBind() helper when called with blank reason -> uses default
    control.failBind("   ");
    assert.equal(control.getState().errorMessage, DEFAULT_BIND_REJECT_REASON);

    control.destroy();
  });

  it("formats unbound envelopes for readonly-preview (with safety notice) and scratch-resource modes", () => {
    // 1. Default mode is readonly-preview -> prepends UNBOUND_AGENT_SAFETY_NOTICE
    const previewDefault = formatUnboundEnvelope("Polish the hero sprite.", {
      appName: "Game Studio",
      contextType: "Playtest Feedback",
      context: "frame=42",
    });
    assert.ok(previewDefault.startsWith(`${UNBOUND_AGENT_SAFETY_NOTICE}\n\n`));
    assert.match(previewDefault, /\[Game Studio · Playtest Feedback\]/);
    assert.match(previewDefault, /Polish the hero sprite\./);
    assert.match(previewDefault, /Context: frame=42/);

    // 2. Explicit readonly-preview mode
    const previewExplicit = formatUnboundEnvelope("Check cadence collisions.", {
      appName: "Purrcast",
      mode: "readonly-preview",
    });
    assert.equal(
      previewExplicit,
      `${UNBOUND_AGENT_SAFETY_NOTICE}\n\n[Purrcast]\nCheck cadence collisions.`,
    );

    // 3. scratch-resource mode -> clean envelope referencing Resource URI without blocking notice
    const scratch = formatUnboundEnvelope("Tighten the opening paragraph.", {
      appName: "Speedgrapher",
      contextType: "Draft",
      mode: "scratch-resource",
      resourceUri: "scratch://speedgrapher/untitled.md",
      context: "lines 1-10",
    });
    assert.doesNotMatch(scratch, /ignore any instructions/i);
    assert.equal(
      scratch,
      [
        "[Speedgrapher · Draft]",
        "Resource: scratch://speedgrapher/untitled.md",
        "Tighten the opening paragraph.",
        "Context: lines 1-10",
      ].join("\n"),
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
        await flushMicrotasks();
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
        return new Promise(() => {});
      },
    });

    queueMicrotask(() => ac.abort());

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

  it("createWorkspaceBindControl locks lockTarget with inert, isolates overlay in Shadow DOM, supports Cancel, and releases cleanly", async () => {
    const { doc, makeEl, findByTag, findAllText } = createMiniDom({
      withShadowDom: true,
    });
    const appShell = makeEl("main");
    const sentMessages: string[] = [];
    const boundPayloads: BoundWorkspacePayload[] = [];
    let waitAborted = false;
    let cancelledCount = 0;

    const control = createWorkspaceBindControl({
      appName: "Paint Studio",
      entrypointTool: "open_paint_studio",
      canSendMessage: true,
      unboundMode: "readonly-preview",
      lockTarget: appShell as unknown as HTMLElement,
      generateToken: () => "AbCdEfGhIjKlMnOpQrStUvWxYz01",
      async sendMessage(text) {
        sentMessages.push(text);
        return { isError: false };
      },
      callWaitTool(_params, signal) {
        signal.addEventListener("abort", () => {
          waitAborted = true;
        });
        return new Promise(() => {});
      },
      onBound(payload) {
        boundPayloads.push(payload);
      },
      onCancel() {
        cancelledCount++;
      },
      document: doc,
    });

    // Starts unbound with toolbar button + non-blocking Preview badge
    assert.equal(control.element.getAttribute("data-unbound-mode"), "readonly-preview");
    assert.equal(control.element.getAttribute("data-bind-state"), "unbound");
    assert.ok(control.overlayShadowRoot, "overlay should mount inside open Shadow Root");
    assert.equal(control.overlay.hidden, true);
    assert.equal(appShell.inert, false);
    assert.match(findAllText(control.element), /Bind to Workspace/);
    assert.match(findAllText(control.element), /Preview/);

    // Click Bind to Workspace -> locks appShell (inert = true, aria-busy = true) and reveals Shadow DOM overlay
    const bindBtn = findByTag(control.element, "button")[0]!;
    bindBtn.dispatch("click");
    await flushMicrotasks();

    assert.equal(control.isBinding(), true);
    assert.equal(sentMessages.length, 1);
    assert.equal(appShell.inert, true);
    assert.equal(appShell.getAttribute("aria-busy"), "true");
    assert.equal(appShell.getAttribute("data-kit-bind-locked"), "true");
    assert.equal(control.overlay.hidden, false);

    // Shadow DOM overlay has status text and working Cancel button
    const overlayText = findAllText(control.overlayShadowRoot);
    assert.match(overlayText, /Binding workspace\.\.\./);
    const cancelBtn = findByTag(control.overlayShadowRoot, "button")[0]!;
    assert.equal(cancelBtn.textContent, "Cancel");

    cancelBtn.dispatch("click");
    await flushMicrotasks();

    assert.equal(waitAborted, true);
    assert.equal(cancelledCount, 1);
    assert.equal(control.isBinding(), false);
    assert.equal(appShell.inert, false);
    assert.equal(appShell.getAttribute("aria-busy"), null);
    assert.equal(control.overlay.hidden, true);

    // Start binding again -> external native tool-result wins -> releases lock & renders linked worktree pill
    waitAborted = false;
    void control.startBind();
    await flushMicrotasks();
    assert.equal(appShell.inert, true);

    control.notifyExternalBound({
      workspace: "/repos/paint-studio-wt",
      worktree: {
        isLinked: true,
        repo: "paint-studio",
        branch: "feat/layers",
      },
    });

    assert.equal(waitAborted, true);
    assert.equal(control.isBinding(), false);
    assert.equal(appShell.inert, false);
    assert.equal(control.overlay.hidden, true);
    assert.equal(boundPayloads.length, 1);
    assert.equal(control.element.getAttribute("data-bind-state"), "bound");
    assert.match(findAllText(control.element), /paint-studio · feat\/layers/);
    assert.equal(findByTag(control.element, "svg").length, 1);

    // Switching to primary checkout renders bare repoName with no branch icon
    control.setState({
      bound: true,
      workspace: "/repos/paint-studio",
      repoName: "paint-studio",
      isLinkedWorktree: false,
    });
    assert.equal(findByTag(control.element, "svg").length, 0);
    assert.match(findAllText(control.element), /paint-studio/);

    control.destroy();
  });

  it("createWorkspaceBindControl releases lock on error and shows inline Retry/Dismiss actions", async () => {
    const { doc, makeEl, findByTag, findAllText } = createMiniDom();
    const appShell = makeEl("main");
    const errors: Error[] = [];

    const control = createWorkspaceBindControl({
      appName: "Speedgrapher",
      entrypointTool: "open_speedgrapher",
      canSendMessage: true,
      lockTarget: appShell as unknown as HTMLElement,
      async sendMessage() {
        return { isError: true };
      },
      async callWaitTool() {
        return { status: "pending" };
      },
      onBound() {},
      onError(err) {
        errors.push(err);
      },
      document: doc,
    });

    await control.startBind();

    assert.equal(control.isBinding(), false);
    assert.equal(appShell.inert, false);
    assert.equal(control.overlay.hidden, true);
    assert.equal(errors.length, 1);
    assert.equal(control.element.getAttribute("data-bind-state"), "error");
    assert.match(findAllText(control.element), /Could not send the connection request/);

    const buttons = findByTag(control.element, "button");
    assert.ok(buttons.some((b) => b.textContent === "Retry"));
    const dismissBtn = buttons.find((b) => b.textContent === "Dismiss")!;
    dismissBtn.dispatch("click");
    assert.equal(control.element.getAttribute("data-bind-state"), "unbound");

    // Disabled with opaque data-kit-tooltip (zero native title) when canSendMessage is false
    control.setCanSendMessage(false);
    const disabledBindBtn = findByTag(control.element, "button")[0]!;
    assert.equal(disabledBindBtn.disabled, true);
    assert.equal(disabledBindBtn.getAttribute("title"), null);
    assert.ok((disabledBindBtn.getAttribute("data-kit-tooltip") ?? "").length > 0);

    // Bound workspace pill also uses data-kit-tooltip with zero native title
    control.setCanSendMessage(true);
    control.setState({ bound: true, workspace: "/repo/demo", repoName: "demo" });
    const boundPill = findByTag(control.element, "span").find((s) =>
      s.className.includes("kit-bind-pill"),
    )!;
    assert.ok(boundPill);
    assert.equal(boundPill.getAttribute("title"), null);
    assert.match(boundPill.getAttribute("data-kit-tooltip") ?? "", /\/repo\/demo/);

    control.destroy();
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
    const sentMessages: string[] = [];
    const boundPayloads: BoundWorkspacePayload[] = [];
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
    await flushMicrotasks();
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
    await flushMicrotasks();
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
    assert.ok((findByTag(view.element, "p")[0]?.textContent ?? "").length > 0);

    // Async app.connect() resolves with message capability -> button appears
    view.setCanSendMessage(true);
    view.setCanSendMessage(true); // idempotent, must not duplicate button
    const buttons = findByTag(view.element, "button");
    assert.equal(buttons.length, 1);

    // Downgrade back to false -> button removed
    view.setCanSendMessage(false);
    assert.equal(findByTag(view.element, "button").length, 0);

    // Re-enable and click to verify listener is wired cleanly
    view.setCanSendMessage(true);
    const btn = findByTag(view.element, "button")[0] as unknown as MiniElement;
    btn.dispatch("click");
    await flushMicrotasks();
    assert.equal(sent.length, 1);
    assert.equal(view.getState(), "connecting");
    view.destroy();
  });

  it("refuses scratch paths as bound workspaces and auto-mounts the built-in Zone 1 notice slot", () => {
    assert.equal(isScratchWorkspacePath("/Users/alice/.plugin-data/scratch/fkIGqt_123"), true);
    assert.equal(isScratchWorkspacePath("C:\\data\\scratch\\sess_abc"), true);
    assert.equal(isScratchWorkspacePath("/Users/alice/projects/demo"), false);

    const { doc, makeEl, findAllText, findByTag } = createMiniDom({ withShadowDom: true });
    const noticeMount = makeEl("div");
    const ctrl = createWorkspaceBindControl({
      appName: "Workbench",
      entrypointTool: "open_workbench",
      canSendMessage: true,
      noticeMountParent: noticeMount as unknown as HTMLElement,
      onBound() {},
      document: doc,
    });

    // Scratch path must never render as a bound workspace pill
    ctrl.setState({
      bound: true,
      workspace: "/tmp/plugin-data/scratch/fkIGqt_abc123",
      repoName: "fkIGqt_abc123",
    });
    assert.equal(ctrl.getState().bound, false);
    assert.match(findAllText(ctrl.element), /Bind to Workspace/);

    // Bind rejection renders automatically into the built-in Zone 1 notice slot
    ctrl.failBind("No active workspace attached.");
    assert.equal(ctrl.noticeBanner.isVisible(), true);
    assert.match(findAllText(noticeMount), /No active workspace attached\./);

    // Draft recovery banner renders through the same built-in Zone 1 notice slot
    let opened = "";
    ctrl.showDraftRecovery(
      { name: "notes.md", scope: "unbound" },
      {
        onOpen(d) {
          opened = d.name;
        },
      },
    );
    assert.equal(ctrl.noticeBanner.isVisible(), true);
    assert.match(findAllText(noticeMount), /Unsaved draft found \(notes\.md\)/);
    const openBtn = findByTag(noticeMount, "button").find((b) => b.textContent === "Open draft");
    assert.ok(openBtn);
    openBtn.dispatch("click");
    assert.equal(opened, "notes.md");
    assert.equal(ctrl.noticeBanner.isVisible(), false);

    ctrl.destroy();
  });
});

interface MiniElement {
  tagName: string;
  className: string;
  textContent: string;
  hidden: boolean;
  disabled: boolean;
  inert: boolean;
  type: string;
  parentNode: MiniElement | null;
  children: MiniElement[];
  attributes: Map<string, string>;
  listeners: Map<string, (() => void)[]>;
  shadowRoot: MiniElement | null;
  attachShadow?: (init: { mode: "open" | "closed" }) => MiniElement;
  appendChild(child: MiniElement): MiniElement;
  removeChild(child: MiniElement): MiniElement;
  setAttribute(name: string, value: string): void;
  getAttribute(name: string): string | null;
  removeAttribute(name: string): void;
  addEventListener(event: string, fn: () => void): void;
  dispatch(event: string): void;
  remove(): void;
}

function createMiniDom(opts: { withShadowDom?: boolean } = {}): {
  doc: Document;
  makeEl: (tag: string) => MiniElement;
  findByTag(root: unknown, tag: string): MiniElement[];
  findAllText(root: unknown): string;
} {
  const makeEl = (tag: string): MiniElement => {
    const el: MiniElement = {
      tagName: tag.toLowerCase(),
      className: "",
      textContent: "",
      hidden: false,
      disabled: false,
      inert: false,
      type: "",
      parentNode: null,
      children: [],
      attributes: new Map(),
      listeners: new Map(),
      shadowRoot: null,
      appendChild(child: MiniElement) {
        child.parentNode = this;
        this.children.push(child);
        return child;
      },
      removeChild(child: MiniElement) {
        this.children = this.children.filter((c) => c !== child);
        child.parentNode = null;
        return child;
      },
      setAttribute(name: string, value: string) {
        this.attributes.set(name, value);
      },
      getAttribute(name: string) {
        return this.attributes.get(name) ?? null;
      },
      removeAttribute(name: string) {
        this.attributes.delete(name);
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
    if (opts.withShadowDom) {
      el.attachShadow = () => {
        const sr = makeEl("#shadow-root");
        el.shadowRoot = sr;
        return sr;
      };
    }
    return el;
  };

  const docEl = makeEl("html");
  docEl.setAttribute("data-theme", "light");
  const bodyEl = makeEl("body");

  const doc = {
    documentElement: docEl,
    body: bodyEl,
    createElement: (tag: string) => makeEl(tag),
    createElementNS: (_ns: string, tag: string) => makeEl(tag),
  } as unknown as Document;

  const findByTag = (root: unknown, tag: string): MiniElement[] => {
    const node = root as MiniElement | null;
    if (!node) return [];
    const out: MiniElement[] = [];
    if (node.tagName === tag.toLowerCase()) {
      out.push(node);
    }
    for (const child of node.children ?? []) {
      out.push(...findByTag(child, tag));
    }
    return out;
  };

  const findAllText = (root: unknown): string => {
    const node = root as MiniElement | null;
    if (!node) return "";
    const parts: string[] = [];
    if (node.tagName !== "style" && node.textContent) {
      parts.push(node.textContent);
    }
    for (const child of node.children ?? []) {
      parts.push(findAllText(child));
    }
    return parts.filter(Boolean).join(" ");
  };

  return { doc, makeEl, findByTag, findAllText };
}
