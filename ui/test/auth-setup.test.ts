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
  API_KEY_ENV_SNIPPET,
  AuthSetupController,
  createConfigureAISupportDialog,
  createConfigureAISupportView,
  ensureAIAuth,
  openConfigureAISupport,
  type AuthStatusSnapshot,
} from "../dist/auth-setup.js";

const UNCONFIGURED_STATUS: AuthStatusSnapshot = {
  configured: false,
  backend: "none",
  envPath: "/home/user/.plugin_data/example/.env",
  envExists: false,
  detail: "Credentials not configured.",
};

describe("auth-setup anti-auto-close guard", () => {
  it("contains zero realistic provider-key literals in the API key snippet", () => {
    assert.doesNotMatch(API_KEY_ENV_SNIPPET, /AIza|sk-[A-Za-z0-9]/);
    assert.match(API_KEY_ENV_SNIPPET, /GOOGLE_GENAI_USE_ENTERPRISE=false/);
    assert.match(API_KEY_ENV_SNIPPET, /GEMINI_API_KEY=/);
  });

  it("defaults to Lazy AI Auth: starts closed on unconfigured launch and allows clean dismiss back to non-AI mode", async () => {
    const controller = new AuthSetupController({
      status: UNCONFIGURED_STATUS,
      bridge: {
        async configureEnterpriseAuth() {
          throw new Error("unexpected configureEnterpriseAuth");
        },
        async refreshAuth() {
          return {
            ok: true,
            status: {
              configured: true,
              backend: "gemini_api",
              envPath: UNCONFIGURED_STATUS.envPath,
              envExists: true,
            },
          };
        },
      },
    });

    // Zero blocking first-launch wall!
    assert.equal(controller.getSnapshot().authSetupOpen, false);
    assert.equal(controller.getSnapshot().allowDismiss, true);

    // Build a lightweight fake document for createConfigureAISupportDialog
    const makeEl = (tag: string): Record<string, unknown> => {
      const attrs = new Map<string, string>();
      const listeners = new Map<string, Array<(ev: unknown) => void>>();
      const children: unknown[] = [];
      const el: Record<string, unknown> = {
        tagName: tag.toUpperCase(),
        id: "",
        className: "",
        type: "",
        value: "",
        placeholder: "",
        autocomplete: "",
        textContent: "",
        hidden: false,
        disabled: false,
        open: false,
        children,
        setAttribute(k: string, v: string) {
          attrs.set(k, v);
        },
        getAttribute(k: string) {
          return attrs.get(k) ?? null;
        },
        removeAttribute(k: string) {
          attrs.delete(k);
        },
        appendChild(child: unknown) {
          children.push(child);
          return child;
        },
        addEventListener(type: string, fn: (ev: unknown) => void) {
          const list = listeners.get(type) ?? [];
          list.push(fn);
          listeners.set(type, list);
        },
        removeEventListener(type: string, fn: (ev: unknown) => void) {
          const list = listeners.get(type) ?? [];
          const idx = list.indexOf(fn);
          if (idx >= 0) list.splice(idx, 1);
        },
        showModal() {
          this.open = true;
        },
        close() {
          if (this.open) {
            this.open = false;
            for (const fn of listeners.get("close") ?? []) {
              fn({});
            }
          }
        },
        getBoundingClientRect() {
          return { top: 0, left: 0, width: 400, height: 300 };
        },
        remove() {},
      };
      return el;
    };
    const fakeDoc = {
      documentElement: makeEl("html"),
      body: makeEl("body"),
      createElement: (tag: string) => makeEl(tag),
      createElementNS: (_ns: string, tag: string) => makeEl(tag),
    } as unknown as Document;

    const dialog = createConfigureAISupportDialog({
      controller,
      document: fakeDoc,
    });
    assert.equal(dialog.isOpen(), false);

    // 1. Trigger AI feature -> ensureAIAuth opens modal on demand; cancelling resolves null cleanly
    const cancelPromise = ensureAIAuth(dialog, {
      reason: "Configure App AI to run AI Refine.",
    });
    assert.equal(dialog.isOpen(), true);
    assert.equal(controller.getSnapshot().reason, "Configure App AI to run AI Refine.");
    controller.dismiss();
    const cancelResult = await cancelPromise;
    assert.equal(cancelResult, null);
    assert.equal(dialog.isOpen(), false);

    // 2. Open via openConfigureAISupport -> Refresh green + Continue resolves verified status
    const okPromise = openConfigureAISupport(dialog, { tab: "api_key" });
    assert.equal(dialog.isOpen(), true);
    await controller.refreshApiKey();
    assert.equal(dialog.isOpen(), true); // Anti-auto-close guard still holds!
    assert.equal(controller.continueSetup(), true);
    const verified = await okPromise;
    assert.ok(verified);
    assert.equal(verified.configured, true);
    assert.equal(verified.backend, "gemini_api");
    assert.equal(dialog.isOpen(), false);

    // 3. Subsequent ensureAIAuth resolves immediately without opening the dialog
    const instant = await ensureAIAuth(dialog);
    assert.ok(instant);
    assert.equal(instant.configured, true);
    assert.equal(dialog.isOpen(), false);

    dialog.destroy();
  });

  it("keeps authSetupOpen true across Save, Test, incoming configured status, and closes ONLY on Continue", async () => {
    const calls: string[] = [];
    const continued: AuthStatusSnapshot[] = [];

    const controller = new AuthSetupController({
      status: UNCONFIGURED_STATUS,
      open: true,
      mandatory: true,
      bridge: {
        async configureEnterpriseAuth(params) {
          calls.push(`save:${params.project}:${params.location}`);
          return {
            status: {
              configured: true,
              backend: "gemini_enterprise",
              envPath: UNCONFIGURED_STATUS.envPath,
              envExists: true,
              project: params.project,
              location: params.location,
            },
          };
        },
        async refreshAuth(params) {
          calls.push(`refresh:${params.expected_backend}`);
          return {
            ok: true,
            status: {
              configured: true,
              backend: params.expected_backend,
              envPath: UNCONFIGURED_STATUS.envPath,
              envExists: true,
              project: "acme-prod",
              location: "global",
            },
          };
        },
      },
      onContinue(status) {
        continued.push(status);
      },
    });

    // Starts open and cannot continue or dismiss on unconfigured first launch
    assert.equal(controller.getSnapshot().authSetupOpen, true);
    assert.equal(controller.canContinue(), false);
    assert.equal(controller.continueSetup(), false);
    assert.equal(controller.dismiss(), false);

    // Background status update flipping configured -> true MUST NOT auto-close!
    controller.receiveStatusUpdate({
      configured: true,
      backend: "gemini_enterprise",
      envPath: UNCONFIGURED_STATUS.envPath,
      project: "acme-prod",
      location: "global",
    });
    assert.equal(controller.getSnapshot().authSetupOpen, true);
    assert.equal(controller.canContinue(), false);

    // Save calls configureEnterpriseAuth ONLY (no probe), keeps screen open, keeps Continue disabled
    controller.setEnterpriseFields({ project: "acme-prod", location: "" });
    await controller.saveEnterprise();
    assert.deepEqual(calls, ["save:acme-prod:global"]);
    assert.equal(controller.getSnapshot().authSetupOpen, true);
    assert.equal(controller.canContinue(), false);

    // Test passes green -> enables Continue, STILL keeps screen open!
    await controller.testEnterprise();
    assert.deepEqual(calls, ["save:acme-prod:global", "refresh:gemini_enterprise"]);
    assert.equal(controller.getSnapshot().authSetupOpen, true);
    assert.equal(controller.canContinue(), true);
    assert.equal(continued.length, 0);

    // Editing fields invalidates green test so Continue is blocked again
    controller.setEnterpriseFields({ project: "acme-staging" });
    assert.equal(controller.canContinue(), false);
    assert.equal(controller.continueSetup(), false);
    assert.equal(controller.getSnapshot().authSetupOpen, true);

    // Re-test passes -> explicit Continue closes screen and triggers callback
    await controller.testEnterprise();
    assert.equal(controller.canContinue(), true);
    assert.equal(controller.getSnapshot().authSetupOpen, true);

    assert.equal(controller.continueSetup(), true);
    assert.equal(controller.getSnapshot().authSetupOpen, false);
    assert.equal(continued.length, 1);
    assert.equal(continued[0]?.backend, "gemini_enterprise");
  });

  it("keeps API Key tab open across Refresh until user explicitly clicks Continue", async () => {
    const calls: string[] = [];
    const controller = new AuthSetupController({
      status: UNCONFIGURED_STATUS,
      open: true,
      initialTab: "api_key",
      bridge: {
        async configureEnterpriseAuth() {
          throw new Error("should not be called on API key tab");
        },
        async refreshAuth(params) {
          calls.push(params.expected_backend);
          return {
            ok: true,
            status: {
              configured: true,
              backend: "gemini_api",
              envPath: UNCONFIGURED_STATUS.envPath,
              envExists: true,
            },
          };
        },
      },
    });

    assert.equal(controller.getSnapshot().activeTab, "api_key");
    assert.equal(controller.canContinue(), false);

    await controller.refreshApiKey();
    assert.deepEqual(calls, ["gemini_api"]);
    // Still open after passing green!
    assert.equal(controller.getSnapshot().authSetupOpen, true);
    assert.equal(controller.canContinue(), true);

    // Closes strictly on explicit Continue
    assert.equal(controller.continueSetup(), true);
    assert.equal(controller.getSnapshot().authSetupOpen, false);
  });

  it("allows dismiss ONLY when re-opened from Settings on a configured app and notifies subscribers", () => {
    let dismissedCount = 0;
    const snapshots: boolean[] = [];

    const controller = new AuthSetupController({
      status: {
        configured: true,
        backend: "gemini_api",
        envPath: "/home/user/.plugin_data/example/.env",
      },
      bridge: {
        async configureEnterpriseAuth() {
          throw new Error("unexpected configureEnterpriseAuth call");
        },
        async refreshAuth() {
          throw new Error("unexpected refreshAuth call");
        },
      },
      onDismiss() {
        dismissedCount++;
      },
    });

    const unsubscribe = controller.subscribe((snap) => {
      snapshots.push(snap.authSetupOpen);
    });

    // Starts closed when already configured
    assert.equal(controller.getSnapshot().authSetupOpen, false);

    // Re-opened from Settings -> allowDismiss is true
    controller.open({ tab: "enterprise", allowDismiss: true });
    assert.equal(controller.getSnapshot().authSetupOpen, true);
    assert.equal(controller.dismiss(), true);
    assert.equal(controller.getSnapshot().authSetupOpen, false);
    assert.equal(dismissedCount, 1);
    assert.deepEqual(snapshots, [true, false]);

    unsubscribe();
  });

  it("forces allowDismiss to false in mandatory mode whenever refreshed status flips to configured: false", async () => {
    let dismissedCount = 0;
    const controller = new AuthSetupController({
      status: {
        configured: true,
        backend: "gemini_api",
        envPath: "/home/user/.plugin_data/example/.env",
        envExists: true,
      },
      mandatory: true,
      bridge: {
        async configureEnterpriseAuth() {
          throw new Error("unexpected configureEnterpriseAuth call");
        },
        async refreshAuth() {
          return {
            ok: false,
            status: {
              ...UNCONFIGURED_STATUS,
              configured: false,
              envExists: false,
            },
          };
        },
      },
      onDismiss() {
        dismissedCount++;
      },
    });

    // Opened from Settings while configured -> dismiss allowed initially.
    controller.open({ tab: "api_key", allowDismiss: true });
    assert.equal(controller.getSnapshot().authSetupOpen, true);
    assert.equal(controller.getSnapshot().allowDismiss, true);

    // External .env deletion arrives via receiveStatusUpdate -> allowDismiss revoked!
    controller.receiveStatusUpdate({
      ...UNCONFIGURED_STATUS,
      configured: false,
      envExists: false,
    });
    assert.equal(controller.getSnapshot().allowDismiss, false);
    assert.equal(controller.dismiss(), false);
    assert.equal(controller.getSnapshot().authSetupOpen, true);
    assert.equal(dismissedCount, 0);

    // Re-open with allowDismiss: true, then Refresh returns configured: false -> also revoked!
    controller.open({ tab: "api_key", allowDismiss: true });
    assert.equal(controller.getSnapshot().allowDismiss, true);
    await controller.refreshApiKey();
    assert.equal(controller.getSnapshot().allowDismiss, false);
    assert.equal(controller.dismiss(), false);
    assert.equal(controller.getSnapshot().authSetupOpen, true);
    assert.equal(dismissedCount, 0);
  });

  it("hydrates non-empty status.location over default 'global' until user edits location", () => {
    const controller = new AuthSetupController({
      status: UNCONFIGURED_STATUS,
      bridge: {
        async configureEnterpriseAuth() {
          throw new Error("unexpected");
        },
        async refreshAuth() {
          throw new Error("unexpected");
        },
      },
    });

    // Starts at default "global"
    assert.equal(controller.getSnapshot().location, "global");

    // Server status arrives with "us-central1" -> MUST hydrate over default "global"
    controller.receiveStatusUpdate({
      ...UNCONFIGURED_STATUS,
      project: "my-gcp-project",
      location: "us-central1",
    });
    assert.equal(controller.getSnapshot().location, "us-central1");
    assert.equal(controller.getSnapshot().project, "my-gcp-project");

    // Empty incoming location keeps hydrated value
    controller.receiveStatusUpdate({
      ...UNCONFIGURED_STATUS,
      location: "   ",
    });
    assert.equal(controller.getSnapshot().location, "us-central1");

    // User edits location -> subsequent status updates MUST NOT overwrite user input
    controller.setLocation("europe-west4");
    assert.equal(controller.getSnapshot().location, "europe-west4");

    controller.receiveStatusUpdate({
      ...UNCONFIGURED_STATUS,
      location: "us-central1",
    });
    assert.equal(controller.getSnapshot().location, "europe-west4");

    // User clears field while typing -> still preserved over incoming status
    controller.setEnterpriseFields({ location: "" });
    controller.receiveStatusUpdate({
      ...UNCONFIGURED_STATUS,
      location: "us-central1",
    });
    assert.equal(controller.getSnapshot().location, "");

    // Explicit reset allows hydration again
    controller.resetLocationEdited();
    controller.receiveStatusUpdate({
      ...UNCONFIGURED_STATUS,
      location: "asia-northeast1",
    });
    assert.equal(controller.getSnapshot().location, "asia-northeast1");
  });

  it("passes currentStatus to bridge and lifecycle callbacks without TS7022 self-reference", async () => {
    const seenBridgeEnvPaths: string[] = [];
    const seenStateStatuses: AuthStatusSnapshot[] = [];
    const seenContinued: AuthStatusSnapshot[] = [];
    const seenDismissed: AuthStatusSnapshot[] = [];

    // Constructed with inferred type (no explicit annotation) and zero references to `controller` inside callbacks
    const controller = new AuthSetupController({
      status: {
        configured: true,
        backend: "gemini_enterprise",
        envPath: "/tmp/custom-app/.env",
        project: "initial-proj",
        location: "us-central1",
      },
      open: true,
      allowDismiss: true,
      bridge: {
        async configureEnterpriseAuth(params, currentStatus) {
          seenBridgeEnvPaths.push(`save:${currentStatus.envPath}`);
          return {
            status: {
              ...currentStatus,
              configured: true,
              backend: "gemini_enterprise",
              project: params.project,
              location: params.location,
            },
          };
        },
        async refreshAuth(params, currentStatus) {
          seenBridgeEnvPaths.push(`refresh:${params.expected_backend}:${currentStatus.envPath}`);
          return {
            ok: true,
            status: {
              ...currentStatus,
              configured: true,
              backend: params.expected_backend,
            },
          };
        },
      },
      onStateChange(_snapshot, currentStatus) {
        seenStateStatuses.push(currentStatus);
      },
      onContinue(status, snapshot) {
        assert.equal(snapshot.authSetupOpen, false);
        seenContinued.push(status);
      },
      onDismiss(currentStatus, snapshot) {
        assert.equal(snapshot.authSetupOpen, false);
        seenDismissed.push(currentStatus);
      },
    });

    await controller.saveEnterprise();
    await controller.testEnterprise();
    assert.equal(controller.continueSetup(), true);

    controller.open({ allowDismiss: true });
    assert.equal(controller.dismiss(), true);

    assert.deepEqual(seenBridgeEnvPaths, [
      "save:/tmp/custom-app/.env",
      "refresh:gemini_enterprise:/tmp/custom-app/.env",
    ]);
    assert.equal(seenContinued.length, 1);
    assert.equal(seenContinued[0]?.envPath, "/tmp/custom-app/.env");
    assert.equal(seenDismissed.length, 1);
    assert.equal(seenDismissed[0]?.envPath, "/tmp/custom-app/.env");
    assert.ok(seenStateStatuses.length > 0);
    assert.equal(seenStateStatuses[0]?.envPath, "/tmp/custom-app/.env");
  });

  it("mounts createConfigureAISupportView inside open Shadow DOM with theme sync and fallback without attachShadow", () => {
    const controller = new AuthSetupController({
      status: UNCONFIGURED_STATUS,
      open: true,
      bridge: {
        async configureEnterpriseAuth() {
          throw new Error("unused");
        },
        async refreshAuth() {
          throw new Error("unused");
        },
      },
    });

    const createFakeDoc = (withShadow: boolean): Document => {
      const makeEl = (tag: string): Record<string, unknown> => {
        const attrs = new Map<string, string>();
        const children: unknown[] = [];
        const el: Record<string, unknown> = {
          tagName: tag,
          id: "",
          className: "",
          type: "",
          value: "",
          htmlFor: "",
          placeholder: "",
          autocomplete: "",
          textContent: "",
          hidden: false,
          disabled: false,
          parentNode: null,
          children,
          shadowRoot: null,
          setAttribute(k: string, v: string) {
            attrs.set(k, v);
          },
          getAttribute(k: string) {
            return attrs.get(k) ?? null;
          },
          removeAttribute(k: string) {
            attrs.delete(k);
          },
          appendChild(child: Record<string, unknown>) {
            child.parentNode = el;
            children.push(child);
            return child;
          },
          addEventListener() {},
          remove() {},
        };
        if (withShadow) {
          el.attachShadow = (init: { mode: string }) => {
            assert.equal(init.mode, "open");
            const sr = makeEl("#shadow-root");
            el.shadowRoot = sr;
            return sr;
          };
        }
        return el;
      };

      const docEl = makeEl("html");
      (docEl.setAttribute as (k: string, v: string) => void)("data-theme", "dark");
      return {
        documentElement: docEl,
        createElement: (tag: string) => makeEl(tag),
      } as unknown as Document;
    };

    // 1. Open Shadow DOM mode
    const shadowView = createConfigureAISupportView({
      controller,
      document: createFakeDoc(true),
    });
    assert.equal(shadowView.element.className, "kit-auth-host");
    assert.equal(shadowView.element.getAttribute("data-theme"), "dark");
    assert.equal(shadowView.element.hidden, false);
    assert.ok(shadowView.shadowRoot);

    const shadowChildren = (shadowView.shadowRoot as unknown as { children: Record<string, unknown>[] }).children;
    const styleEl = shadowChildren.find((c) => c.tagName === "style");
    assert.ok(styleEl, "embedded <style> must be injected into Shadow Root");
    const css = String(styleEl.textContent);
    assert.match(css, /:host\(\[data-theme="dark"\]\)/);
    assert.match(css, /\.kit-auth-card/);
    assert.doesNotMatch(css, /@layer\s+kit/);
    assert.ok(shadowChildren.some((c) => c.tagName === "section" && c.className === "kit-auth-setup"));

    // Closing controller hides the host boundary cleanly
    controller.open({ allowDismiss: true });
    assert.equal(shadowView.element.hidden, false);
    controller.dismiss();
    assert.equal(shadowView.element.hidden, true);
    shadowView.destroy();

    // 2. Fallback mode when attachShadow is absent
    const fallbackView = createConfigureAISupportView({
      controller,
      document: createFakeDoc(false),
    });
    assert.equal(fallbackView.shadowRoot, null);
    const hostChildren = (fallbackView.element as unknown as { children: Record<string, unknown>[] }).children;
    assert.ok(hostChildren.some((c) => c.tagName === "section" && c.className === "kit-auth-setup"));
    fallbackView.destroy();
  });
});
