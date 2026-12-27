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
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, it } from "node:test";
import {
  assertBindTooltipVisibility,
  assertNarrowPaneLayout,
  assertNoControlOcclusion,
  assertToastDockClearance,
  clickInShadow,
  detectChromiumExecutable,
  HOST_DARK_VARIABLES,
  HOST_LIGHT_VARIABLES,
  queryShadowDialogs,
  runContrastAudit,
  runIsolatedScenarios,
  runSmokeChecks,
  waitForTransitions,
} from "../dist/smoke.js";
import { runSmokeCli } from "../dist/smoke-cli.js";
import {
  buildHealthyCleanHtml,
  buildShadowIsolatedHostileResetHtml,
  CLEAN_UNLAYERED_CSS,
} from "./smoke-fixtures.ts";

describe("smoke-browser (opt-in local real-Chromium QA)", () => {
  it("real Chromium (requireBrowser: true) catches 0px padded buttons/cards (Game Studio #1 & #3)", async () => {
    const execPath = await detectChromiumExecutable();
    assert.ok(execPath, "Expected a Chromium executable to be discoverable on this host");

    const brokenHtml = buildHealthyCleanHtml(
      `/* Simulate unlayered host reset clobbering kit padding */
       .kit-btn, .kit-auth-card { padding: 0 !important; }`,
    );
    const tmpDir = await mkdtemp(join(tmpdir(), "mcp-app-kit-smoke-pad-"));
    try {
      const htmlPath = join(tmpDir, "collapsed-padding.html");
      await writeFile(htmlPath, brokenHtml, "utf8");

      const report = await runSmokeChecks(htmlPath, {
        requireBrowser: true,
        viewportWidths: [380],
        themes: ["light"],
      });
      assert.equal(report.browser.executed, true);
      assert.equal(report.browser.status, "failed");
      assert.equal(report.ok, false);
      assert.ok(
        report.browser.details.some((d) => /collapsed 0px padding/i.test(d)),
        `Expected collapsed 0px padding failure, got:\n${report.browser.details.join("\n")}`,
      );
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("real Chromium (requireBrowser: true) catches <dialog> docked at top: 0; left: 0 (Game Studio #2)", async () => {
    const brokenHtml = buildHealthyCleanHtml(
      `dialog.kit-settings-dialog {
        position: fixed;
        top: 0;
        left: 0;
        margin: 0 !important;
        width: 300px;
      }`,
    );
    const tmpDir = await mkdtemp(join(tmpdir(), "mcp-app-kit-smoke-dialog-"));
    try {
      const htmlPath = join(tmpDir, "docked-dialog.html");
      await writeFile(htmlPath, brokenHtml, "utf8");

      const report = await runSmokeChecks(htmlPath, {
        requireBrowser: true,
        viewportWidths: [720],
        themes: ["light"],
      });
      assert.equal(report.browser.executed, true);
      assert.equal(report.browser.status, "failed");
      assert.equal(report.ok, false);
      assert.ok(
        report.browser.details.some(
          (d) =>
            /not horizontally centered/i.test(d) || /docked at top-left/i.test(d),
        ),
        `Expected dialog centering/docking failure, got:\n${report.browser.details.join("\n")}`,
      );
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("real Chromium (requireBrowser: true) catches dark-text-on-dark-purple button (#111111 on #4c3563, Purrcast #4)", async () => {
    const brokenHtml = buildHealthyCleanHtml(
      `#primary-cta {
        background-color: #4c3563 !important;
        border-color: #4c3563 !important;
        color: #111111 !important;
      }`,
    );
    const tmpDir = await mkdtemp(join(tmpdir(), "mcp-app-kit-smoke-contrast-"));
    try {
      const htmlPath = join(tmpDir, "low-contrast.html");
      await writeFile(htmlPath, brokenHtml, "utf8");

      const report = await runSmokeChecks(htmlPath, {
        requireBrowser: true,
        viewportWidths: [380],
        themes: ["dark"],
      });
      assert.equal(report.browser.executed, true);
      assert.equal(report.browser.status, "failed");
      assert.equal(report.ok, false);
      assert.ok(
        report.browser.details.some(
          (d) =>
            /WCAG AA contrast failure/i.test(d) &&
            /#primary-cta/i.test(d) &&
            /ratio=1\.80:1/i.test(d),
        ),
        `Expected WCAG AA contrast failure (1.80:1) on #primary-cta, got:\n${report.browser.details.join("\n")}`,
      );
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("real Chromium (requireBrowser: true) catches a dead/empty Settings tab with zero interactive controls", async () => {
    const brokenDialogBody = `
      <div class="kit-auth-tabs" role="tablist">
        <button type="button" class="kit-auth-tab" role="tab" aria-selected="true" aria-controls="tab-alive">Alive</button>
        <button type="button" class="kit-auth-tab" role="tab" aria-selected="false" aria-controls="tab-dead">Dead Tab</button>
      </div>
      <div id="tab-alive" role="tabpanel" class="kit-settings-card">
        <button type="button" class="kit-btn">Working Action</button>
      </div>
      <div id="tab-dead" role="tabpanel" class="kit-settings-card" hidden>
        <p>Nothing wired up here yet.</p>
      </div>
    `;
    const brokenHtml = buildHealthyCleanHtml("", "", brokenDialogBody);
    const tmpDir = await mkdtemp(join(tmpdir(), "mcp-app-kit-smoke-deadtab-"));
    try {
      const htmlPath = join(tmpDir, "dead-tab.html");
      await writeFile(htmlPath, brokenHtml, "utf8");

      const report = await runSmokeChecks(htmlPath, {
        requireBrowser: true,
        viewportWidths: [720],
        themes: ["light"],
      });
      assert.equal(report.browser.executed, true);
      assert.equal(report.browser.status, "failed");
      assert.equal(report.ok, false);
      assert.ok(
        report.browser.details.some(
          (d) => /zero interactive controls/i.test(d) && /Dead Tab/i.test(d),
        ),
        `Expected dead/empty tab failure, got:\n${report.browser.details.join("\n")}`,
      );
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("real Chromium (requireBrowser: true) passes on Shadow-DOM-isolated HTML under a hostile reset and writes Light/Dark PNGs", async () => {
    const html = buildShadowIsolatedHostileResetHtml();
    const tmpDir = await mkdtemp(join(tmpdir(), "mcp-app-kit-smoke-shadow-"));
    const shotsDir = join(tmpDir, "screenshots");

    try {
      const htmlPath = join(tmpDir, "shadow-app.html");
      await writeFile(htmlPath, html, "utf8");

      const report = await runSmokeChecks(htmlPath, {
        requireBrowser: true,
        requireSettingsDialog: true,
        forbidLayeredKit: true,
        screenshotsDir: shotsDir,
        screenshotPrefix: "shadow",
        interactions: [
          {
            name: "shadow-probe-button",
            click: "#shadow-action-btn",
            expectVisible: "#probe-result",
            expectText: "Probe Succeeded",
          },
        ],
      });

      assert.equal(report.audit.ok, true, JSON.stringify(report.audit.issues, null, 2));
      assert.equal(report.browser.executed, true);
      assert.equal(
        report.browser.status,
        "passed",
        `Unexpected browser failures:\n${report.browser.details.join("\n")}`,
      );
      assert.equal(report.ok, true);

      const expectedFilenames = [
        "shadow-light-380.png",
        "shadow-dark-380.png",
        "shadow-light-720.png",
        "shadow-dark-720.png",
        "shadow-light-settings.png",
        "shadow-dark-settings.png",
      ];
      for (const name of expectedFilenames) {
        const expectedPath = resolve(shotsDir, name);
        assert.ok(
          report.browser.screenshots.includes(expectedPath),
          `Expected screenshot ${expectedPath} in ${JSON.stringify(report.browser.screenshots)}`,
        );
        assert.equal(existsSync(expectedPath), true, `Missing screenshot file ${expectedPath}`);
        const bytes = await readFile(expectedPath);
        assert.equal(bytes[0], 0x89);
        assert.equal(bytes[1], 0x50);
        assert.equal(bytes[2], 0x4e);
        assert.equal(bytes[3], 0x47);
      }

      const exitCode = await runSmokeCli([
        "--html",
        htmlPath,
        "--screenshots-dir",
        shotsDir,
        "--prefix",
        "cli",
        "--require-browser",
        "--json",
      ]);
      assert.equal(exitCode, 0);
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("real Chromium (requireBrowser: true) passes on shipped dist tokens.css + primitives.css + auth-setup.css", async () => {
    const distDir = resolve(import.meta.dirname, "..", "dist");
    const tokensCss = await readFile(join(distDir, "tokens.css"), "utf8");
    const primitivesCss = await readFile(join(distDir, "primitives.css"), "utf8");
    const authSetupCss = await readFile(join(distDir, "auth-setup.css"), "utf8");

    const distHtml = `<!doctype html>
<html lang="en" data-theme="light">
<head>
  <meta charset="utf-8" />
  <meta name="color-scheme" content="light dark" />
  <title>Shipped Dist Primitives Smoke</title>
  <style>${tokensCss}\n${primitivesCss}\n${authSetupCss}</style>
</head>
<body>
  <div class="kit-app">
    <header class="kit-zone-header">
      <div class="kit-zone-header-title">workspace.md</div>
      <div class="kit-zone-header-actions">
        <span class="kit-pill kit-pill-success">Connected</span>
        <button type="button" class="kit-btn" id="open-settings" data-kit-settings-trigger>Settings</button>
      </div>
    </header>
    <main class="kit-zone-stage">
      <section class="kit-auth-card">
        <h2 class="kit-auth-title">Configure AI Support</h2>
        <input class="kit-input" type="text" placeholder="Paste API key" aria-label="API Key" />
        <div class="kit-auth-actions">
          <button type="button" class="kit-btn">Cancel</button>
          <button type="button" class="kit-btn kit-btn-primary">Save</button>
        </div>
      </section>
    </main>
  </div>
  <dialog class="kit-settings-dialog" closedby="any" aria-labelledby="dist-settings-title">
    <div class="kit-settings-shell">
      <div class="kit-settings-header">
        <h2 class="kit-settings-title" id="dist-settings-title">Settings</h2>
      </div>
      <div class="kit-settings-body">
        <div class="kit-settings-card">
          <h3 class="kit-settings-card-title">Workspace</h3>
          <button type="button" class="kit-btn kit-btn-primary">Reconnect</button>
        </div>
      </div>
    </div>
  </dialog>
  <script>
    (() => {
      const dialog = document.querySelector("dialog");
      document.getElementById("open-settings").addEventListener("click", () => dialog.showModal());
    })();
  </script>
</body>
</html>`;

    const tmpDir = await mkdtemp(join(tmpdir(), "mcp-app-kit-smoke-dist-"));
    try {
      const htmlPath = join(tmpDir, "dist-smoke.html");
      await writeFile(htmlPath, distHtml, "utf8");

      const report = await runSmokeChecks(htmlPath, {
        requireBrowser: true,
        requireSettingsDialog: true,
        forbidLayeredKit: true,
      });
      assert.equal(report.audit.ok, true, JSON.stringify(report.audit.issues, null, 2));
      assert.equal(
        report.browser.status,
        "passed",
        `Shipped dist CSS failed real-Chromium check:\n${report.browser.details.join("\n")}`,
      );
      assert.equal(report.ok, true);
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("real Chromium (requireBrowser: true) catches dark-mode low-contrast secondary text, faint input borders, and dim toolbar icons (WCAG 2.2 SC 1.4.11)", async () => {
    const brokenHtml = buildHealthyCleanHtml(
      `#low-contrast-meta { color: #566074; }
       #faint-input {
         background: #262a36;
         border: 1px solid rgba(255, 255, 255, 0.12);
       }
       #dim-icon-btn {
         background: #1e212b;
         border: 1px solid #8390a8;
         color: #464e61;
         padding: 6px;
       }
       #disabled-icon-btn {
         background: #1e212b;
         border: 1px solid #3e4559;
         color: #464e61;
         padding: 6px;
       }`,
      `<p id="low-contrast-meta" class="kit-settings-card-detail">Dim dark metadata</p>
       <input id="faint-input" class="kit-input" type="text" value="API key" aria-label="Faint border input" />
       <button id="dim-icon-btn" type="button" class="kit-btn kit-btn-icon" aria-label="Dim icon">
         <svg class="kit-icon" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.75"><circle cx="12" cy="12" r="8"/></svg>
       </button>
       <button id="disabled-icon-btn" type="button" class="kit-btn kit-btn-icon" aria-label="Disabled icon" disabled>
         <svg class="kit-icon" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.75"><circle cx="12" cy="12" r="8"/></svg>
       </button>`,
    );

    const tmpDir = await mkdtemp(join(tmpdir(), "mcp-app-kit-smoke-wcag22-"));
    try {
      const htmlPath = join(tmpDir, "wcag22-dark.html");
      await writeFile(htmlPath, brokenHtml, "utf8");

      const report = await runSmokeChecks(htmlPath, {
        requireBrowser: true,
        viewportWidths: [380],
        themes: ["dark"],
      });

      assert.equal(report.browser.executed, true);
      assert.equal(report.browser.status, "failed");
      assert.equal(report.ok, false);

      assert.ok(
        report.browser.details.some(
          (d) => /WCAG AA contrast failure/i.test(d) && /#low-contrast-meta/i.test(d),
        ),
        `Expected dark-mode secondary text contrast failure, got:\n${report.browser.details.join("\n")}`,
      );
      assert.ok(
        report.browser.details.some(
          (d) => /WCAG 2\.2 SC 1\.4\.11 border contrast failure/i.test(d) && /#faint-input/i.test(d),
        ),
        `Expected WCAG 2.2 SC 1.4.11 border contrast failure on #faint-input, got:\n${report.browser.details.join("\n")}`,
      );
      assert.ok(
        report.browser.details.some(
          (d) => /WCAG 2\.2 SC 1\.4\.11 icon contrast failure/i.test(d),
        ),
        `Expected WCAG 2.2 SC 1.4.11 icon contrast failure on #dim-icon-btn, got:\n${report.browser.details.join("\n")}`,
      );
      assert.equal(
        report.browser.details.some((d) => /#disabled-icon-btn/i.test(d)),
        false,
        `Disabled icon button should be exempt from active contrast failures, got:\n${report.browser.details.join("\n")}`,
      );
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("real Chromium (requireBrowser: true) supports mockHost RPC bridge (ui/initialize, initialToolResult, tools/call, ui/message)", async () => {
    const html = buildHealthyCleanHtml(
      "",
      `<div id="rpc-status" class="kit-status">disconnected</div>
       <button id="call-tool-btn" type="button" class="kit-btn">Run Tool</button>
       <button id="send-msg-btn" type="button" class="kit-btn">Send Msg</button>
       <script>
         (() => {
           let nextId = 1;
           const pending = new Map();
           const statusEl = document.getElementById("rpc-status");
           function sendRpc(method, params) {
             const id = nextId++;
             return new Promise((resolve) => {
               pending.set(id, resolve);
               window.parent.postMessage({ jsonrpc: "2.0", id, method, params }, "*");
             });
           }
           window.addEventListener("message", (event) => {
             const msg = event.data;
             if (!msg || typeof msg !== "object") return;
             if (msg.id !== undefined && pending.has(msg.id)) {
               const res = pending.get(msg.id);
               pending.delete(msg.id);
               res(msg.result);
             } else if (msg.method === "ui/notifications/tool-result") {
               statusEl.textContent = "hydrated:" + (msg.params?.structuredContent?.workspace || "");
             }
           });
           sendRpc("ui/initialize", { protocolVersion: "2025-11-21", appInfo: { name: "test", version: "1.0.0" }, appCapabilities: {} })
             .then(() => {
               window.parent.postMessage({ jsonrpc: "2.0", method: "ui/notifications/initialized" }, "*");
             });
           document.getElementById("call-tool-btn").addEventListener("click", async () => {
             const res = await sendRpc("tools/call", { name: "test_ai_model", arguments: { model: "fake-model-beta" } });
             statusEl.textContent = "tool:" + (res?.structuredContent?.verified ? res.structuredContent.model : "fail");
           });
           document.getElementById("send-msg-btn").addEventListener("click", async () => {
             const res = await sendRpc("ui/message", { role: "user", content: [{ type: "text", text: "hi" }] });
             statusEl.textContent = "msg:" + (res?.isError ? "err" : "ok");
           });
         })();
       </script>`,
    );

    const tmpDir = await mkdtemp(join(tmpdir(), "mcp-app-kit-smoke-mockhost-"));
    try {
      const htmlPath = join(tmpDir, "mockhost.html");
      await writeFile(htmlPath, html, "utf8");

      const seenTools: string[] = [];
      let seenMessages = 0;

      const report = await runSmokeChecks(htmlPath, {
        requireBrowser: true,
        viewportWidths: [720],
        themes: ["light"],
        mockHost: {
          initialToolResult: { workspace: "/demo/project" },
          toolHandlers: {
            test_ai_model: (args) => {
              seenTools.push(String(args.model));
              return { verified: true, model: args.model };
            },
          },
          onMessage: () => {
            seenMessages++;
            return { isError: false };
          },
        },
        interactions: [
          {
            name: "connected-tool-call",
            click: "#call-tool-btn",
            expectVisible: "#rpc-status",
            expectText: "tool:fake-model-beta",
          },
          {
            name: "connected-ui-message",
            click: "#send-msg-btn",
            expectVisible: "#rpc-status",
            expectText: "msg:ok",
          },
        ],
      });

      assert.equal(report.ok, true, JSON.stringify(report.browser.details, null, 2));
      assert.deepEqual(seenTools, ["fake-model-beta"]);
      assert.equal(seenMessages, 1);
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("real Chromium (requireBrowser: true) traverses Shadow-DOM <slot> text, resets blocking modals across sequential interactions, and preserves app --ui-accent", async () => {
    const { KIT_PRIMITIVES_CSS, KIT_SHADOW_BASE_CSS } = await import("../dist/embedded-styles.js");
    const html = `<!doctype html>
<html lang="en" data-theme="light">
<head>
  <meta charset="utf-8" />
  <meta name="color-scheme" content="light dark" />
  <title>Slotted Shadow Accent & Modal Reset</title>
  <style>
    ${CLEAN_UNLAYERED_CSS}
    :root, :root[data-theme="light"], :root[data-theme="dark"] {
      --ui-accent: rgb(124, 58, 237);
      --ui-accent-hover: rgb(109, 40, 217);
      --ui-accent-fg: rgb(255, 255, 255);
      --ui-ring: rgb(124, 58, 237);
    }
  </style>
</head>
<body>
  <div class="kit-app">
    <header class="kit-zone-header">
      <h2>Brand App</h2>
      <button type="button" class="kit-btn" id="open-settings" data-kit-settings-trigger>Settings</button>
    </header>
    <main class="kit-zone-stage">
      <button type="button" class="kit-btn" id="outside-action-btn">Outside Action</button>
      <p id="outside-result" hidden>Outside Clicked</p>
      <div id="settings-host" class="kit-settings-host">
        <div class="kit-settings-custom-body">
          <p id="slotted-label">Slotted App AI Model</p>
          <button type="button" class="kit-btn kit-btn-primary" id="slotted-accent-btn">Save Brand</button>
        </div>
      </div>
    </main>
  </div>
  <script>
    (() => {
      const host = document.getElementById("settings-host");
      const shadow = host.attachShadow({ mode: "open" });
      const style = document.createElement("style");
      style.textContent = ${JSON.stringify(KIT_SHADOW_BASE_CSS + "\n" + KIT_PRIMITIVES_CSS)};
      shadow.appendChild(style);
      const dialog = document.createElement("dialog");
      dialog.className = "kit-settings-dialog";
      dialog.setAttribute("closedby", "any");
      dialog.setAttribute("aria-label", "Settings");
      const shell = document.createElement("div");
      shell.className = "kit-settings-shell";
      const body = document.createElement("div");
      body.className = "kit-settings-body";
      const shadowBtn = document.createElement("button");
      shadowBtn.type = "button";
      shadowBtn.id = "shadow-accent-btn";
      shadowBtn.className = "kit-btn kit-btn-primary";
      shadowBtn.textContent = "Shadow Primary";
      const slot = document.createElement("slot");
      body.append(shadowBtn, slot);
      shell.appendChild(body);
      dialog.appendChild(shell);
      shadow.appendChild(dialog);

      document.getElementById("open-settings").addEventListener("click", () => {
        if (!dialog.open) dialog.showModal();
      });
      document.getElementById("outside-action-btn").addEventListener("click", () => {
        const bgShadow = getComputedStyle(shadowBtn).backgroundColor;
        const bgSlotted = getComputedStyle(document.getElementById("slotted-accent-btn")).backgroundColor;
        const out = document.getElementById("outside-result");
        out.textContent = "Outside Clicked|" + bgShadow + "|" + bgSlotted;
        out.hidden = false;
      });
    })();
  </script>
</body>
</html>`;

    const tmpDir = await mkdtemp(join(tmpdir(), "mcp-app-kit-smoke-slot-accent-"));
    try {
      const htmlPath = join(tmpDir, "slot-accent.html");
      await writeFile(htmlPath, html, "utf8");

      const report = await runSmokeChecks(htmlPath, {
        requireBrowser: true,
        viewportWidths: [720],
        themes: ["light"],
        interactions: [
          {
            name: "slotted-text-inside-shadow-dialog",
            click: "#open-settings",
            expectVisible: "dialog.kit-settings-dialog",
            expectText: "Slotted App AI Model",
          },
          {
            name: "auto-reset-modal-and-preserve-accent",
            click: "#outside-action-btn",
            expectVisible: "#outside-result",
            expectText: "Outside Clicked|rgb(124, 58, 237)|rgb(124, 58, 237)",
          },
        ],
      });

      assert.equal(report.ok, true, JSON.stringify(report.browser.details, null, 2));
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("runContrastAudit passes opposite-theme host isolation (Dark in Light host, Light in Dark host) and open dialogs using shipped theme.js", async () => {
    const distDir = resolve(import.meta.dirname, "..", "dist");
    const tokensCss = await readFile(join(distDir, "tokens.css"), "utf8");
    const primitivesCss = await readFile(join(distDir, "primitives.css"), "utf8");
    const themeJs = await readFile(join(distDir, "theme.js"), "utf8");
    // Strip ESM export keywords for inline browser script execution.
    const inlineThemeJs = themeJs.replace(/^export\s+/gm, "");

    const isolatedHtml = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="color-scheme" content="light dark" />
  <title>Opposite-Theme Isolated App</title>
  <style>${tokensCss}\n${primitivesCss}
    .custom-badge {
      display: inline-flex;
      align-items: center;
      padding: 4px 10px;
      border-radius: 999px;
      background: var(--ui-info-bg);
      color: var(--ui-info-fg);
      border: 1px solid var(--ui-info-border);
      font-size: 12px;
      font-weight: 600;
    }
  </style>
</head>
<body>
  <div class="kit-app">
    <header class="kit-zone-header">
      <div class="kit-zone-header-title">Isolated App</div>
      <div class="kit-zone-header-actions">
        <span class="custom-badge">Live Sync</span>
        <button type="button" class="kit-btn" id="open-settings-btn">Settings</button>
      </div>
    </header>
    <main class="kit-zone-stage">
      <section class="kit-settings-card">
        <h2 class="kit-settings-card-title">Workspace Overview</h2>
        <p class="kit-settings-card-detail">Readable secondary description across System, Light, and Dark modes.</p>
        <button type="button" class="kit-btn kit-btn-primary">Run Action</button>
      </section>
      <dialog id="settings-dialog" class="kit-settings-dialog" closedby="any" aria-label="Settings">
        <div class="kit-settings-shell">
          <div class="kit-settings-header">
            <h2 class="kit-settings-title">Settings</h2>
          </div>
          <div class="kit-settings-body">
            <p class="kit-settings-card-detail">Explicit Light and Dark overrides ignore opposite-theme host colors.</p>
            <button type="button" class="kit-btn kit-btn-primary" id="close-settings-btn">Done</button>
          </div>
        </div>
      </dialog>
    </main>
  </div>
  <script>
    ${inlineThemeJs}
    (() => {
      const listeners = new Set();
      let lastCtx;
      const miniApp = {
        addEventListener(_event, fn) { listeners.add(fn); },
        removeEventListener(_event, fn) { listeners.delete(fn); },
        getHostContext() { return lastCtx; },
        connect() {
          return new Promise((resolveConn) => {
            window.addEventListener("message", (ev) => {
              const msg = ev.data;
              if (!msg || typeof msg !== "object") return;
              if (msg.id === 1 && msg.result && msg.result.hostContext) {
                lastCtx = msg.result.hostContext;
                resolveConn();
              } else if (msg.method === "ui/notifications/host-context-changed" && msg.params) {
                lastCtx = msg.params;
                for (const fn of listeners) fn(msg.params);
              }
            });
            window.parent.postMessage({ jsonrpc: "2.0", id: 1, method: "ui/initialize", params: { protocolVersion: "2025-11-21" } }, "*");
          });
        },
      };
      const ready = connectAndBindTheme(miniApp).then((handle) => {
        window.__themeHandle = handle;
      });
      window.__setTheme = async (pref) => {
        await ready;
        window.__themeHandle.setPreference(pref);
      };
      const dlg = document.getElementById("settings-dialog");
      document.getElementById("open-settings-btn").addEventListener("click", () => {
        if (!dlg.open) dlg.showModal();
      });
      document.getElementById("close-settings-btn").addEventListener("click", () => {
        if (dlg.open) dlg.close();
      });
    })();
  </script>
</body>
</html>`;

    const tmpDir = await mkdtemp(join(tmpdir(), "mcp-app-kit-contrast-isolated-"));
    try {
      const htmlPath = join(tmpDir, "isolated.html");
      await writeFile(htmlPath, isolatedHtml, "utf8");

      const report = await runContrastAudit({
        htmlPath,
        dialogTriggers: ["#open-settings-btn"],
        applyAppThemeScript: "await window.__setTheme(appTheme);",
      });

      assert.equal(report.ok, true, JSON.stringify(report.violations, null, 2));
      assert.deepEqual(report.scenariosRun, [
        "system-light",
        "system-dark",
        "dark-in-light-host",
        "light-in-dark-host",
        "dark-in-light-host-dialog-1",
        "light-in-dark-host-dialog-1",
      ]);
      assert.ok(report.checkedElements >= 24, `Expected >= 24 checked elements across 6 scenarios, got ${report.checkedElements}`);
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("runContrastAudit catches opposite-theme host color bleed, translucent RGBA/opacity badges, and low-contrast open dialogs", async () => {
    const distDir = resolve(import.meta.dirname, "..", "dist");
    const tokensCss = await readFile(join(distDir, "tokens.css"), "utf8");
    const primitivesCss = await readFile(join(distDir, "primitives.css"), "utf8");

    const leakyHtml = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="color-scheme" content="light dark" />
  <title>Broken Contrast App</title>
  <style>${tokensCss}\n${primitivesCss}
    .rgba-badge {
      display: inline-block;
      padding: 4px 10px;
      background: #1e212b;
      color: rgba(234, 239, 247, 0.35);
      font-size: 12px;
    }
    .dim-note {
      opacity: 0.4;
      color: #eaeff7;
      background: transparent;
      font-size: 13px;
    }
    #bad-modal-text {
      color: #5b6172;
      background: #2e3342;
      font-size: 13px;
    }
  </style>
</head>
<body>
  <div class="kit-app">
    <main class="kit-zone-stage">
      <section class="kit-settings-card">
        <span class="rgba-badge" id="leaky-badge">Muted RGBA Badge</span>
        <p class="dim-note" id="dim-opacity-text">Dimmed opacity text</p>
        <button type="button" class="kit-btn" id="open-bad-dialog">Open Dialog</button>
      </section>
      <dialog id="bad-dialog" class="kit-settings-dialog" aria-label="Broken Dialog">
        <div class="kit-settings-shell">
          <div class="kit-settings-body">
            <p id="bad-modal-text">Low contrast modal copy</p>
          </div>
        </div>
      </dialog>
    </main>
  </div>
  <script>
    document.getElementById("open-bad-dialog").addEventListener("click", () => {
      const dlg = document.getElementById("bad-dialog");
      if (!dlg.open) dlg.showModal();
    });
  </script>
</body>
</html>`;

    const tmpDir = await mkdtemp(join(tmpdir(), "mcp-app-kit-contrast-broken-"));
    try {
      const htmlPath = join(tmpDir, "broken.html");
      await writeFile(htmlPath, leakyHtml, "utf8");

      const report = await runContrastAudit({
        htmlPath,
        mockHost: false,
        scenarios: [
          {
            name: "dark-in-light-host-bleed",
            hostTheme: "light",
            appTheme: "dark",
            hostVariables: HOST_LIGHT_VARIABLES,
            clicks: ["#open-bad-dialog"],
            expectOpenDialog: true,
          },
          {
            name: "light-in-dark-host-bleed",
            hostTheme: "dark",
            appTheme: "light",
            hostVariables: HOST_DARK_VARIABLES,
          },
        ],
      });

      assert.equal(report.ok, false);
      assert.ok(
        report.violations.some((v) => v.kind === "theme-bleed" && v.message.includes("--color-background-primary")),
        `Expected host --color-background-primary theme-bleed violation, got:\n${JSON.stringify(report.violations, null, 2)}`,
      );
      assert.ok(
        report.violations.some((v) => v.kind === "text" && v.element.includes("#leaky-badge")),
        `Expected RGBA badge contrast violation, got:\n${JSON.stringify(report.violations, null, 2)}`,
      );
      assert.ok(
        report.violations.some((v) => v.kind === "text" && v.element.includes("#dim-opacity-text")),
        `Expected CSS opacity contrast violation, got:\n${JSON.stringify(report.violations, null, 2)}`,
      );
      assert.ok(
        report.violations.some((v) => v.kind === "text" && v.element.includes("#bad-modal-text")),
        `Expected open dialog text contrast violation, got:\n${JSON.stringify(report.violations, null, 2)}`,
      );
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("real Chromium (requireBrowser: true) verifies opaque Bind tooltips, opaque Shadow-DOM toasts under translucent host vars, Zone-4 dock clearance, deduplication, and non-double-wrapped mockHost results", async () => {
    const execPath = await detectChromiumExecutable();
    assert.ok(execPath, "Expected a Chromium executable to be discoverable on this host");

    const { parseCssColor, computeContrastRatio } = await import("../dist/smoke.js");
    const { chromium } = await import("playwright-core");

    // 1. Verify mockHost returning { structuredContent } without content is NOT double-wrapped
    const mockHtml = buildHealthyCleanHtml(
      "",
      `<div id="rpc-out">idle</div>
       <button id="rpc-trigger" type="button" class="kit-btn">Fetch</button>
       <script>
         (() => {
           let nextId = 1;
           const pending = new Map();
           window.addEventListener("message", (event) => {
             const msg = event.data;
             if (msg && msg.id !== undefined && pending.has(msg.id)) {
               const fn = pending.get(msg.id);
               pending.delete(msg.id);
               fn(msg.result);
             }
           });
           function rpc(method, params) {
             const id = nextId++;
             return new Promise((resolve) => {
               pending.set(id, resolve);
               window.parent.postMessage({ jsonrpc: "2.0", id, method, params }, "*");
             });
           }
           rpc("ui/initialize", { protocolVersion: "2025-11-21", appInfo: { name: "t", version: "1" }, appCapabilities: {} })
             .then(() => window.parent.postMessage({ jsonrpc: "2.0", method: "ui/notifications/initialized" }, "*"));
           document.getElementById("rpc-trigger").addEventListener("click", async () => {
             const res = await rpc("tools/call", { name: "load_items", arguments: {} });
             const nested = Boolean(res?.structuredContent?.structuredContent);
             document.getElementById("rpc-out").textContent =
               "nested=" + nested + ";count=" + (res?.structuredContent?.count ?? -1);
           });
         })();
       </script>`,
    );

    const tmpDir = await mkdtemp(join(tmpdir(), "mcp-app-kit-tb0155-qa-"));
    try {
      const mockHtmlPath = join(tmpDir, "mock-structured.html");
      await writeFile(mockHtmlPath, mockHtml, "utf8");
      const mockReport = await runSmokeChecks(mockHtmlPath, {
        requireBrowser: true,
        viewportWidths: [720],
        themes: ["light"],
        mockHost: {
          toolHandlers: {
            load_items: () => ({ structuredContent: { count: 42 } }),
          },
        },
        interactions: [
          {
            name: "structured-only-not-double-wrapped",
            click: "#rpc-trigger",
            expectVisible: "#rpc-out",
            expectText: "nested=false;count=42",
          },
        ],
      });
      assert.equal(mockReport.ok, true, JSON.stringify(mockReport.browser.details, null, 2));

      // 2. Real Chromium runtime check on sidepanel-nonai app.html (real compiled kit bind + tooltip + toast + Zone 4 dock)
      const sidepanelHtmlPath = resolve(
        import.meta.dirname,
        "..",
        "..",
        "examples",
        "sidepanel-nonai",
        "app.html",
      );
      const browser = await chromium.launch({ executablePath: execPath, headless: true });
      try {
        for (const theme of ["light", "dark"] as const) {
          const context = await browser.newContext({
            viewport: { width: 420, height: 760 },
            colorScheme: theme,
          });
          const page = await context.newPage();
          await page.goto(`file://${sidepanelHtmlPath}`, { waitUntil: "load" });

          // Inject translucent host --color-background-* variables across all 4 tones (simulating Light/Dark System host)
          await page.evaluate((mode) => {
            document.documentElement.setAttribute("data-theme", mode);
            document.documentElement.style.setProperty(
              "--color-background-info",
              "rgba(37, 99, 235, 0.12)",
            );
            document.documentElement.style.setProperty(
              "--color-background-success",
              "rgba(16, 185, 129, 0.12)",
            );
            document.documentElement.style.setProperty(
              "--color-background-warning",
              "rgba(245, 158, 11, 0.12)",
            );
            document.documentElement.style.setProperty(
              "--color-background-danger",
              "rgba(239, 68, 68, 0.12)",
            );
          }, theme);

          // Check Bind button: zero native title, has data-kit-tooltip, managed tooltip is opaque
          const bindAudit = await page.evaluate(() => {
            const btn = document.querySelector<HTMLElement>(".kit-bind-btn");
            if (!btn) return { found: false };
            const titleAttr = btn.getAttribute("title");
            const dataTip = btn.getAttribute("data-kit-tooltip");
            const anchor = btn.closest(".kit-tooltip-anchor");
            const anchorHoverTip = anchor?.querySelector<HTMLElement>(".kit-tooltip");
            return {
              found: true,
              titleAttr,
              dataTip,
              managedAttr: document.documentElement.getAttribute("data-kit-tooltips-managed"),
              hoverTipHidden: anchorHoverTip ? getComputedStyle(anchorHoverTip).display === "none" : true,
            };
          });
          assert.equal(bindAudit.found, true);
          assert.equal(bindAudit.titleAttr, null, "Bind button must not carry a native title attribute");
          assert.ok((bindAudit.dataTip ?? "").length > 0, "Bind button must expose data-kit-tooltip");
          assert.equal(bindAudit.managedAttr, "true");
          assert.equal(bindAudit.hoverTipHidden, true);

          // Hover Bind anchor -> managed Shadow-DOM tooltip appears opaque with >= 4.5:1 contrast, no duplicate hover tooltip
          await page.locator(".kit-bind-btn").hover({ force: true });
          const tooltipMetrics = await page.evaluate(() => {
            const host = document.querySelector<HTMLElement>(".kit-tooltip-host");
            const tip = host?.shadowRoot?.querySelector<HTMLElement>(".kit-tooltip-managed");
            const hoverTip = document.querySelector<HTMLElement>(".kit-tooltip-anchor .kit-tooltip");
            if (!tip) return null;
            const cs = getComputedStyle(tip);
            return {
              hidden: tip.hidden,
              text: tip.textContent?.trim() ?? "",
              bg: cs.backgroundColor,
              fg: cs.color,
              hoverTipDisplay: hoverTip ? getComputedStyle(hoverTip).display : "none",
            };
          });
          assert.ok(tooltipMetrics, "Expected managed Shadow-DOM tooltip");
          assert.equal(tooltipMetrics.hidden, false);
          assert.ok(tooltipMetrics.text.length > 0);
          assert.equal(
            tooltipMetrics.hoverTipDisplay,
            "none",
            "Duplicate CSS hover tooltip must stay hidden when initKitTooltips() is active",
          );
          const tipBg = parseCssColor(tooltipMetrics.bg);
          const tipFg = parseCssColor(tooltipMetrics.fg);
          assert.equal(tipBg.a, 1, `Managed tooltip bg must be opaque (a=1), got ${tooltipMetrics.bg}`);
          assert.ok(
            computeContrastRatio(tipFg, tipBg) >= 4.5,
            `Managed tooltip contrast < 4.5:1 in ${theme}: ${tooltipMetrics.fg} on ${tooltipMetrics.bg}`,
          );

          // Trigger duplicate toasts via Save button twice & verify opacity, contrast, dedupe, and Zone-4 clearance
          await page.evaluate(() => {
            const saveBtn = document.getElementById("scratch-save-btn");
            saveBtn?.click();
            saveBtn?.click();
          });

          // Wait a tick for toast popover to render
          await page.waitForTimeout(50);

          const toastAudit = await page.evaluate(() => {
            const host = document.querySelector<HTMLElement>(".kit-toast-host");
            const region = host?.shadowRoot?.querySelector<HTMLElement>(".kit-toast-region");
            const cards = Array.from(
              host?.shadowRoot?.querySelectorAll<HTMLElement>(".kit-toast") ?? [],
            );
            const dock = document.querySelector<HTMLElement>(".kit-zone-dock");
            const card = cards[0];
            if (!region || !card || !dock) {
              return { found: false, cardCount: cards.length };
            }
            const cs = getComputedStyle(card);
            const cardRect = card.getBoundingClientRect();
            const dockRect = dock.getBoundingClientRect();
            const repeatBadge = card.querySelector<HTMLElement>(".kit-toast-repeat");
            return {
              found: true,
              cardCount: cards.length,
              repeatCount: card.getAttribute("data-kit-toast-count"),
              repeatText: repeatBadge?.textContent ?? "",
              repeatHidden: repeatBadge?.hidden ?? true,
              bg: cs.backgroundColor,
              fg: cs.color,
              cardBottom: cardRect.bottom,
              dockTop: dockRect.top,
            };
          });
          assert.equal(toastAudit.found, true, `Expected toast & dock in ${theme}`);
          assert.equal(toastAudit.cardCount, 1, "Repeated identical toasts must deduplicate in place");
          assert.equal(toastAudit.repeatCount, "2");
          assert.equal(toastAudit.repeatHidden, false);
          assert.equal(toastAudit.repeatText, "×2");
          assert.ok(
            (toastAudit.cardBottom ?? 9999) <= (toastAudit.dockTop ?? 0) + 1,
            `Toast (bottom=${toastAudit.cardBottom}) overlapped Zone 4 dock (top=${toastAudit.dockTop}) in ${theme}`,
          );
          const toastBg = parseCssColor(toastAudit.bg ?? "");
          const toastFg = parseCssColor(toastAudit.fg ?? "");
          assert.equal(toastBg.a, 1, `Toast bg must be 100% opaque even with translucent host var, got ${toastAudit.bg}`);
          assert.ok(
            computeContrastRatio(toastFg, toastBg) >= 4.5,
            `Toast contrast < 4.5:1 in ${theme}: ${toastAudit.fg} on ${toastAudit.bg}`,
          );

          // Verify all 4 semantic toast tones stay 100% opaque with >= 4.5:1 WCAG AA contrast under translucent host vars
          const toneAudits = await page.evaluate(() => {
            const host = document.querySelector<HTMLElement>(".kit-toast-host");
            const card = host?.shadowRoot?.querySelector<HTMLElement>(".kit-toast");
            if (!card) return null;
            return (["info", "success", "warning", "danger"] as const).map((tone) => {
              card.className = `kit-toast kit-toast-${tone}`;
              const cs = getComputedStyle(card);
              return { tone, bg: cs.backgroundColor, fg: cs.color };
            });
          });
          assert.ok(toneAudits && toneAudits.length === 4);
          for (const item of toneAudits) {
            const bg = parseCssColor(item.bg);
            const fg = parseCssColor(item.fg);
            assert.equal(
              bg.a,
              1,
              `Toast tone "${item.tone}" must stay 100% opaque under translucent host var in ${theme}, got ${item.bg}`,
            );
            assert.ok(
              computeContrastRatio(fg, bg) >= 4.5,
              `Toast tone "${item.tone}" contrast < 4.5:1 in ${theme}: ${item.fg} on ${item.bg}`,
            );
          }

          await context.close();
        }
      } finally {
        await browser.close();
      }
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("real Chromium (requireBrowser: true) verifies Pattern A transactional Settings, Escape/backdrop discard prompt, live theme preview revert, form-mode Model Picker Test-before-Save, and toast clearance above Settings footer", async () => {
    const http = await import("node:http");
    const distDir = resolve(import.meta.dirname, "../dist");
    const tokensCss = await readFile(join(distDir, "tokens.css"), "utf8");
    const primitivesCss = await readFile(join(distDir, "primitives.css"), "utf8");

    const html = `<!doctype html>
<html lang="en" data-theme="light">
<head>
  <meta charset="utf-8" />
  <style>${tokensCss}\n${primitivesCss}</style>
</head>
<body style="margin:0;padding:16px;background:var(--ui-bg);color:var(--ui-text);">
  <button id="open-settings" type="button" class="kit-btn">Open Settings</button>
  <button id="fire-toast" type="button" class="kit-btn">Fire Toast</button>
  <script type="module">
    import { applyThemePreference } from "/dist/theme.js";
    import { createSettingsDialog } from "/dist/settings-dialog.js";
    import { createModelSelector } from "/dist/model-picker.js";
    import { showToast } from "/dist/feedback.js";

    let committedTheme = "light";
    let draftTheme = "light";
    const savedEvents = [];
    const testedModels = [];

    const settings = createSettingsDialog({
      title: "Settings",
      transactional: true,
      themePreview: {
        getCurrent: () => committedTheme,
        apply: (pref) => applyThemePreference(pref),
      },
      onDiscard: () => {
        draftTheme = committedTheme;
        themeSelect.value = committedTheme;
        modelSelector.revert();
        syncDirty();
      },
      onSave: async () => {
        const nextModel = modelSelector.getModelId();
        if (modelSelector.isDirty()) {
          if (!modelSelector.canSave()) {
            throw new Error("Run Test before saving modified model ID.");
          }
          modelSelector.markSaved(nextModel);
        }
        committedTheme = draftTheme;
        applyThemePreference(committedTheme);
        savedEvents.push({ theme: committedTheme, model: modelSelector.getModelId() });
        showToast({ id: "pattern-a-saved", tone: "success", title: "Saved", message: "Settings committed." });
      },
    });

    function syncDirty() {
      const modelDirty = modelSelector.isDirty();
      settings.setDirty(modelDirty || draftTheme !== committedTheme);
      settings.setSaveDisabled(modelDirty && !modelSelector.canSave(), "Test modified model first");
    }

    const modelSelector = createModelSelector({
      mode: "form",
      defaultModel: "fake-model-alpha",
      onChange: () => syncDirty(),
      onTest: async (modelId) => {
        testedModels.push(modelId);
        return { ok: true, latencyMs: 12, message: "Verified " + modelId };
      },
    });

    const themeSelect = document.createElement("select");
    themeSelect.id = "draft-theme-select";
    themeSelect.className = "kit-input";
    for (const val of ["light", "dark"]) {
      const opt = document.createElement("option");
      opt.value = val;
      opt.textContent = val;
      themeSelect.appendChild(opt);
    }
    themeSelect.addEventListener("change", () => {
      draftTheme = themeSelect.value;
      settings.previewTheme(draftTheme);
      syncDirty();
    });

    settings.body.appendChild(modelSelector.element);
    settings.body.appendChild(themeSelect);

    document.getElementById("open-settings").addEventListener("click", () => settings.open());
    document.getElementById("fire-toast").addEventListener("click", () => {
      showToast({ id: "modal-toast", tone: "info", title: "Notice", message: "Toast above modal footer." });
    });

    window.__patternA = {
      settings,
      modelSelector,
      savedEvents,
      testedModels,
      getCommittedTheme: () => committedTheme,
      triggerToast: () => showToast({ id: "modal-toast", tone: "info", title: "Notice", message: "Toast above modal footer." }),
    };
  </script>
</body>
</html>`;

    const server = http.createServer(async (req, res) => {
      const urlPath = (req.url || "/").split("?")[0] ?? "/";
      if (urlPath === "/" || urlPath === "/pattern-a.html") {
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end(html);
        return;
      }
      if (urlPath.startsWith("/dist/") && !urlPath.includes("..")) {
        try {
          const file = await readFile(join(distDir, urlPath.slice("/dist/".length)), "utf8");
          res.writeHead(200, { "Content-Type": "application/javascript; charset=utf-8" });
          res.end(file);
          return;
        } catch {
          res.writeHead(404);
          res.end("not found");
          return;
        }
      }
      res.writeHead(404);
      res.end("not found");
    });

    await new Promise<void>((resolveListen) => server.listen(0, "127.0.0.1", () => resolveListen()));
    const addr = server.address();
    const port = typeof addr === "object" && addr ? addr.port : 0;
    const baseUrl = `http://127.0.0.1:${port}/pattern-a.html`;

    try {
      const { chromium } = await import("playwright-core");
      const execPath = await detectChromiumExecutable();
      assert.ok(execPath, "Real Chromium executable must be available for QA test");
      const browser = await chromium.launch({ executablePath: execPath, headless: true });
      try {
        for (const width of [380, 420]) {
          const context = await browser.newContext({ viewport: { width, height: 760 } });
          const page = await context.newPage();
          await page.goto(baseUrl, { waitUntil: "networkidle" });

          // Open Settings clean -> footer strictly last, Save disabled, zero presets, zero internal model Save
          await page.click("#open-settings");
          const initialAudit = await page.evaluate(() => {
            const host = document.querySelector<HTMLElement>(".kit-settings-host");
            const sr = host?.shadowRoot;
            const shell = sr?.querySelector<HTMLElement>(".kit-settings-shell");
            const footer = sr?.querySelector<HTMLElement>('footer[data-kit-settings-footer="true"]');
            const saveBtn = sr?.querySelector<HTMLButtonElement>('button[data-kit-settings-action="save"]');
            const presetCount = document.querySelectorAll(".kit-model-preset-btn").length;
            const internalSaveCount = document.querySelectorAll('button[data-kit-model-action="save"]').length;
            return {
              footerIsLast: Boolean(shell && footer && shell.lastElementChild === footer),
              saveDisabled: Boolean(saveBtn?.disabled),
              presetCount,
              internalSaveCount,
            };
          });
          assert.deepEqual(initialAudit, {
            footerIsLast: true,
            saveDisabled: true,
            presetCount: 0,
            internalSaveCount: 0,
          });

          // Live theme preview dark -> Escape while dirty shows discard prompt instead of closing
          await page.selectOption("#draft-theme-select", "dark");
          assert.equal(await page.evaluate(() => document.documentElement.getAttribute("data-theme")), "dark");

          await page.keyboard.press("Escape");
          const afterEscape = await page.evaluate(() => {
            const sr = document.querySelector<HTMLElement>(".kit-settings-host")?.shadowRoot;
            const dialog = sr?.querySelector<HTMLDialogElement>("dialog.kit-settings-dialog");
            const prompt = sr?.querySelector<HTMLElement>('[data-kit-settings-discard-prompt="true"]');
            return { open: Boolean(dialog?.open), promptHidden: Boolean(prompt?.hidden) };
          });
          assert.deepEqual(afterEscape, { open: true, promptHidden: false });

          // Keep editing -> then click backdrop (x=4, y=4 outside dialog) -> also shows discard prompt
          await page.evaluate(() => {
            const sr = document.querySelector<HTMLElement>(".kit-settings-host")?.shadowRoot;
            sr?.querySelector<HTMLButtonElement>('button[data-kit-settings-discard-action="keep"]')?.click();
          });
          await page.mouse.click(4, 4);
          const afterBackdrop = await page.evaluate(() => {
            const sr = document.querySelector<HTMLElement>(".kit-settings-host")?.shadowRoot;
            const dialog = sr?.querySelector<HTMLDialogElement>("dialog.kit-settings-dialog");
            const prompt = sr?.querySelector<HTMLElement>('[data-kit-settings-discard-prompt="true"]');
            return { open: Boolean(dialog?.open), promptHidden: Boolean(prompt?.hidden) };
          });
          assert.deepEqual(afterBackdrop, { open: true, promptHidden: false });

          // Discard changes -> closes dialog and reverts live theme preview back to light
          await page.evaluate(() => {
            const sr = document.querySelector<HTMLElement>(".kit-settings-host")?.shadowRoot;
            sr?.querySelector<HTMLButtonElement>('button[data-kit-settings-discard-action="discard"]')?.click();
          });
          const afterDiscard = await page.evaluate(() => {
            const sr = document.querySelector<HTMLElement>(".kit-settings-host")?.shadowRoot;
            const dialog = sr?.querySelector<HTMLDialogElement>("dialog.kit-settings-dialog");
            return {
              open: Boolean(dialog?.open),
              theme: document.documentElement.getAttribute("data-theme"),
            };
          });
          assert.deepEqual(afterDiscard, { open: false, theme: "light" });

          // Reopen -> edit custom model ID -> bottom Save blocked until live Test passes -> Save commits + toast clears footer
          await page.click("#open-settings");
          await page.fill("input.kit-model-input", "fake-model-beta");
          const beforeTestSaveDisabled = await page.evaluate(() => {
            const sr = document.querySelector<HTMLElement>(".kit-settings-host")?.shadowRoot;
            return Boolean(sr?.querySelector<HTMLButtonElement>('button[data-kit-settings-action="save"]')?.disabled);
          });
          assert.equal(beforeTestSaveDisabled, true, "Bottom Save must stay disabled until modified model passes Test");

          // Fire toast while Settings dialog is open and verify toast clears footer cleanly
          await page.evaluate(() => (window as unknown as { __patternA: { triggerToast: () => void } }).__patternA.triggerToast());
          const clearance = await page.evaluate(() => {
            const toastCard = document.querySelector<HTMLElement>(".kit-toast-host")?.shadowRoot?.querySelector<HTMLElement>(".kit-toast");
            const footer = document.querySelector<HTMLElement>(".kit-settings-host")?.shadowRoot?.querySelector<HTMLElement>('footer[data-kit-settings-footer="true"]');
            if (!toastCard || !footer) return null;
            const t = toastCard.getBoundingClientRect();
            const f = footer.getBoundingClientRect();
            return { toastBottom: t.bottom, footerTop: f.top, overlapsFooter: t.bottom > f.top && t.top < f.bottom };
          });
          assert.ok(clearance, "Expected both toast and Settings footer rects");
          assert.equal(
            clearance.overlapsFooter,
            false,
            `Toast (bottom=${clearance.toastBottom}) must not overlap Settings footer (top=${clearance.footerTop}) at ${width}px`,
          );

          // Click inline Test -> unlocks bottom Save -> click bottom Save -> commits atomically
          await page.click('button[data-kit-model-action="test"]');
          await page.waitForFunction(() => {
            const sr = document.querySelector<HTMLElement>(".kit-settings-host")?.shadowRoot;
            const btn = sr?.querySelector<HTMLButtonElement>('button[data-kit-settings-action="save"]');
            return Boolean(btn && !btn.disabled);
          });
          await page.evaluate(() => {
            const sr = document.querySelector<HTMLElement>(".kit-settings-host")?.shadowRoot;
            sr?.querySelector<HTMLButtonElement>('button[data-kit-settings-action="save"]')?.click();
          });
          const finalState = await page.evaluate(() => {
            const api = (window as unknown as { __patternA: { savedEvents: unknown[]; testedModels: string[] } }).__patternA;
            const sr = document.querySelector<HTMLElement>(".kit-settings-host")?.shadowRoot;
            return {
              open: Boolean(sr?.querySelector<HTMLDialogElement>("dialog.kit-settings-dialog")?.open),
              testedModels: api.testedModels,
              savedEvents: api.savedEvents,
            };
          });
          assert.deepEqual(finalState, {
            open: false,
            testedModels: ["fake-model-beta"],
            savedEvents: [{ theme: "light", model: "fake-model-beta" }],
          });

          await context.close();
        }
      } finally {
        await browser.close();
      }
    } finally {
      server.closeAllConnections?.();
      await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
    }
  });

  it("real Chromium (requireBrowser: true) proves pass and fail-closed rejection for bottom-dock toast clearance (toastBottom <= dockTop)", async () => {
    const cleanHtml = buildHealthyCleanHtml(
      `.kit-zone-dock {
        position: fixed;
        left: 0;
        right: 0;
        bottom: 0;
        height: 56px;
        background: var(--ui-surface);
        border-top: 1px solid var(--ui-border);
        display: flex;
        align-items: center;
        padding: 0 12px;
      }
      .kit-toast {
        position: fixed;
        right: 12px;
        bottom: 72px;
        padding: 10px 14px;
        background: #1e212b;
        color: #f8fafc;
        border: 1px solid #475569;
        border-radius: 8px;
      }`,
      `<div class="kit-toast" role="status">Saved cleanly above dock</div>
       <div class="kit-toast" role="status" hidden style="bottom: 0; background: rgba(0, 0, 0, 0.2);">Hidden toast at index 1 must stay ignored</div>
       <footer class="kit-zone-dock"><span>Agent Dock</span></footer>`,
    );

    const overlappingHtml = buildHealthyCleanHtml(
      `.kit-zone-dock {
        position: fixed;
        left: 0;
        right: 0;
        bottom: 0;
        height: 64px;
        background: var(--ui-surface);
        border-top: 1px solid var(--ui-border);
      }
      .kit-toast {
        position: fixed;
        right: 12px;
        bottom: 10px;
        padding: 10px 14px;
        background: rgba(30, 33, 43, 0.55);
        color: #f8fafc;
        border-radius: 8px;
      }`,
      `<div class="kit-toast" role="status">Overlapping translucent toast</div>
       <footer class="kit-zone-dock"><span>Agent Dock</span></footer>`,
    );

    const tmpDir = await mkdtemp(join(tmpdir(), "mcp-app-kit-toast-clearance-"));
    try {
      const cleanPath = join(tmpDir, "clean-toast.html");
      const badPath = join(tmpDir, "bad-toast.html");
      await writeFile(cleanPath, cleanHtml, "utf8");
      await writeFile(badPath, overlappingHtml, "utf8");

      const passReport = await runSmokeChecks(cleanPath, {
        requireBrowser: true,
        viewportWidths: [420],
        themes: ["light"],
        assertToastDockClearance: true,
      });
      assert.equal(passReport.ok, true, JSON.stringify(passReport.browser.details, null, 2));

      const failReport = await runSmokeChecks(badPath, {
        requireBrowser: true,
        viewportWidths: [420],
        themes: ["light"],
        assertToastDockClearance: true,
      });
      assert.equal(failReport.ok, false);
      assert.ok(
        failReport.browser.details.some((d) => /overlaps bottom dock/i.test(d)),
        `Expected bottom-dock overlap failure, got:\n${failReport.browser.details.join("\n")}`,
      );
      assert.ok(
        failReport.browser.details.some((d) => /translucent background/i.test(d)),
        `Expected translucent toast background failure, got:\n${failReport.browser.details.join("\n")}`,
      );
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("real Chromium (requireBrowser: true) proves pass and fail-closed rejection for opaque .kit-bind-* tooltips and native title leaks", async () => {
    const sidepanelHtmlPath = resolve(
      import.meta.dirname,
      "..",
      "..",
      "examples",
      "sidepanel-nonai",
      "app.html",
    );

    // PASS: real sidepanel-nonai bundle with managed opaque Shadow-DOM tooltip & zero native title attributes
    const passReport = await runSmokeChecks(sidepanelHtmlPath, {
      requireBrowser: true,
      viewportWidths: [420],
      themes: ["light", "dark"],
      assertBindTooltipVisibility: true,
    });
    assert.equal(passReport.ok, true, JSON.stringify(passReport.browser.details, null, 2));

    // FAIL CLOSED: native title leak on .kit-bind-toolbar descendant + translucent low-contrast tooltip
    const leakyBindHtml = buildHealthyCleanHtml(
      `.kit-tooltip-anchor { position: relative; display: inline-flex; }
       .kit-tooltip {
         position: fixed;
         top: 48px;
         left: 16px;
         padding: 6px 10px;
         background: rgba(24, 24, 27, 0.45);
         color: #52525b;
         border-radius: 6px;
       }`,
      `<div class="kit-bind-toolbar">
         <span class="kit-tooltip-anchor" title="Leaky toolbar descendant title">
           <button type="button" class="kit-btn kit-bind-btn">Bind to Workspace</button>
           <span class="kit-tooltip" role="tooltip">Translucent dim tooltip</span>
         </span>
       </div>`,
    );

    // PASS: CSS-hover-only [hidden] tooltip revealed on :hover via display: block !important
    const cssHoverBindHtml = buildHealthyCleanHtml(
      `.kit-tooltip-anchor { position: relative; display: inline-flex; }
       .kit-tooltip {
         position: fixed;
         top: 48px;
         left: 16px;
         padding: 6px 10px;
         background: #18181b;
         color: #f8fafc;
         border-radius: 6px;
       }
       .kit-tooltip-anchor:hover > .kit-tooltip[hidden],
       .kit-tooltip-anchor:focus-within > .kit-tooltip[hidden] {
         display: block !important;
       }`,
      `<div class="kit-bind-toolbar">
         <span class="kit-tooltip-anchor">
           <button type="button" class="kit-btn" data-kit-tooltip="Bind workspace">Bind to Workspace</button>
           <span class="kit-tooltip" role="tooltip" hidden>Bind workspace</span>
         </span>
       </div>`,
    );

    const tmpDir = await mkdtemp(join(tmpdir(), "mcp-app-kit-bind-tooltip-"));
    try {
      const badPath = join(tmpDir, "leaky-bind.html");
      const hoverPath = join(tmpDir, "css-hover-bind.html");
      await writeFile(badPath, leakyBindHtml, "utf8");
      await writeFile(hoverPath, cssHoverBindHtml, "utf8");

      const failReport = await runSmokeChecks(badPath, {
        requireBrowser: true,
        viewportWidths: [420],
        themes: ["light"],
        assertBindTooltipVisibility: true,
      });
      assert.equal(failReport.ok, false);
      assert.ok(
        failReport.browser.details.some((d) => /Native title attribute leak/i.test(d)),
        `Expected native title leak failure, got:\n${failReport.browser.details.join("\n")}`,
      );
      assert.ok(
        failReport.browser.details.some((d) => /background is not opaque/i.test(d)),
        `Expected translucent tooltip failure, got:\n${failReport.browser.details.join("\n")}`,
      );

      const hoverPassReport = await runSmokeChecks(hoverPath, {
        requireBrowser: true,
        viewportWidths: [420],
        themes: ["light"],
        assertBindTooltipVisibility: true,
      });
      assert.equal(
        hoverPassReport.ok,
        true,
        `Expected CSS-hover-only [hidden] bind tooltip to pass, got:\n${hoverPassReport.browser.details.join("\n")}`,
      );
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("real Chromium (requireBrowser: true) proves pass and fail-closed rejection for 420px narrow-pane overflow and element clipping", async () => {
    const cleanHtml = buildHealthyCleanHtml(
      `.kit-zone-stage { overflow: auto; }
       .h-scroll-bar {
         display: flex;
         gap: 8px;
         overflow-x: auto;
         overflow-y: hidden;
         max-width: 100%;
       }`,
      `<div class="h-scroll-bar">
         <button type="button" class="kit-btn" style="flex: 0 0 260px;">Scrollable Action 1</button>
         <button type="button" class="kit-btn" style="flex: 0 0 260px;">Scrollable Action 2</button>
       </div>`,
    );
    const overflowAndClipHtml = buildHealthyCleanHtml(
      `.kit-zone-stage { overflow: auto; }
       .too-wide-box {
         width: 580px;
         padding: 12px;
         background: var(--ui-surface);
       }
       .clipping-bar {
         width: 180px;
         overflow: hidden;
         white-space: nowrap;
       }
       #clipped-btn {
         width: 280px;
       }
       #stage-wide-btn {
         width: 560px;
       }`,
      `<div class="too-wide-box">Too wide for 420px pane</div>
       <button id="stage-wide-btn" type="button" class="kit-btn">Wide Stage Button</button>
       <div class="clipping-bar">
         <button id="clipped-btn" type="button" class="kit-btn">Clipped Action Button</button>
       </div>`,
    );

    const tmpDir = await mkdtemp(join(tmpdir(), "mcp-app-kit-narrow-pane-"));
    try {
      const cleanPath = join(tmpDir, "clean-420.html");
      const badPath = join(tmpDir, "bad-420.html");
      await writeFile(cleanPath, cleanHtml, "utf8");
      await writeFile(badPath, overflowAndClipHtml, "utf8");

      const passReport = await runSmokeChecks(cleanPath, {
        requireBrowser: true,
        viewportWidths: [720],
        themes: ["light"],
        assertNarrowPaneLayout: true,
      });
      assert.equal(passReport.ok, true, JSON.stringify(passReport.browser.details, null, 2));

      const failReport = await runSmokeChecks(badPath, {
        requireBrowser: true,
        viewportWidths: [720],
        themes: ["light"],
        assertNarrowPaneLayout: true,
      });
      assert.equal(failReport.ok, false);
      assert.ok(
        failReport.browser.details.some((d) => /Narrow-pane \(420px\) ancestor clipping on button#stage-wide-btn/i.test(d)),
        `Expected 420px stage overflow clipping failure on #stage-wide-btn inside overflow:auto stage, got:\n${failReport.browser.details.join("\n")}`,
      );
      assert.ok(
        failReport.browser.details.some((d) => /Narrow-pane \(420px\) ancestor clipping on button#clipped-btn/i.test(d)),
        `Expected 420px ancestor clipping failure on #clipped-btn inside overflow:auto stage, got:\n${failReport.browser.details.join("\n")}`,
      );
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("real Chromium (requireBrowser: true) proves waitForTransitions settles CSS transitions before WCAG 2.2 AA contrast audit (pass and fail-closed)", async () => {
    // Transition from bad start contrast -> good final contrast (must PASS once settled)
    const settlesToGoodHtml = buildHealthyCleanHtml(
      `#transition-btn {
        background-color: #3f3f46;
        color: #52525b;
        border: 1px solid #1d4ed8;
        transition: background-color 300ms linear, color 300ms linear;
      }
      #transition-btn.settled {
        background-color: #1d4ed8;
        color: #ffffff;
      }`,
      `<button id="transition-btn" type="button" class="kit-btn">Transition Action</button>
       <script>
         document.getElementById("transition-btn").addEventListener("click", (e) => {
           e.currentTarget.classList.add("settled");
         });
       </script>`,
    );

    // Transition from good start contrast -> failing final contrast (must FAIL CLOSED once settled)
    const settlesToBadHtml = buildHealthyCleanHtml(
      `#transition-btn {
        background-color: #1d4ed8;
        color: #ffffff;
        border: 1px solid #1d4ed8;
        transition: background-color 300ms linear, color 300ms linear;
      }
      #transition-btn.settled {
        background-color: #3f3f46;
        color: #52525b;
      }`,
      `<button id="transition-btn" type="button" class="kit-btn">Transition Action</button>
       <script>
         document.getElementById("transition-btn").addEventListener("click", (e) => {
           e.currentTarget.classList.add("settled");
         });
       </script>`,
    );

    const tmpDir = await mkdtemp(join(tmpdir(), "mcp-app-kit-transition-contrast-"));
    try {
      const goodPath = join(tmpDir, "settles-good.html");
      const badPath = join(tmpDir, "settles-bad.html");
      await writeFile(goodPath, settlesToGoodHtml, "utf8");
      await writeFile(badPath, settlesToBadHtml, "utf8");

      const passAudit = await runContrastAudit({
        htmlPath: goodPath,
        mockHost: false,
        scenarios: [
          {
            name: "settled-good-contrast",
            hostTheme: "light",
            appTheme: "system",
            clicks: ["#transition-btn"],
            scopeSelector: "#transition-btn",
          },
        ],
      });
      assert.equal(passAudit.ok, true, JSON.stringify(passAudit.violations, null, 2));

      const failAudit = await runContrastAudit({
        htmlPath: badPath,
        mockHost: false,
        scenarios: [
          {
            name: "settled-bad-contrast",
            hostTheme: "light",
            appTheme: "system",
            clicks: ["#transition-btn"],
            scopeSelector: "#transition-btn",
          },
        ],
      });
      assert.equal(failAudit.ok, false);
      assert.ok(
        failAudit.violations.some((v) => v.kind === "text" && v.element.includes("#transition-btn")),
        `Expected settled low-contrast violation on #transition-btn, got:\n${JSON.stringify(failAudit.violations, null, 2)}`,
      );
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("real Chromium (requireBrowser: true) proves pass and fail-closed rejection for interactive control occlusion", async () => {
    // Clean page with a scrollable stage whose off-scroll button sits behind a bottom dock (must NOT false-positive)
    const cleanScrollableHtml = buildHealthyCleanHtml(
      `.scroll-stage {
        height: 160px;
        overflow-y: auto;
        border: 1px solid var(--ui-border-subtle);
        padding: 8px;
      }
      .scroll-spacer { height: 220px; }
      .bottom-dock {
        position: fixed;
        left: 0;
        right: 0;
        bottom: 0;
        height: 120px;
        background: var(--ui-surface);
        border-top: 1px solid var(--ui-border);
      }`,
      `<div class="scroll-stage" id="main-stage">
         <button id="visible-stage-btn" type="button" class="kit-btn">Visible Top Action</button>
         <div class="scroll-spacer"></div>
         <button id="scrolled-below-btn" type="button" class="kit-btn">Below Fold Action</button>
       </div>
       <footer class="bottom-dock"><span>Dock</span></footer>`,
    );
    const occludedHtml = buildHealthyCleanHtml(
      `.blocking-banner {
        position: fixed;
        inset: 0;
        background: rgba(15, 23, 42, 0.08);
        z-index: 9999;
      }`,
      `<div class="blocking-banner" id="evil-overlay"></div>`,
    );

    const tmpDir = await mkdtemp(join(tmpdir(), "mcp-app-kit-occlusion-"));
    try {
      const cleanPath = join(tmpDir, "unoccluded.html");
      const badPath = join(tmpDir, "occluded.html");
      await writeFile(cleanPath, cleanScrollableHtml, "utf8");
      await writeFile(badPath, occludedHtml, "utf8");

      // Also verifies scopeSelector on resting view does NOT break open Settings dialog occlusion audit
      const passReport = await runSmokeChecks(cleanPath, {
        requireBrowser: true,
        viewportWidths: [420],
        themes: ["light"],
        assertNoControlOcclusion: { scopeSelector: "#main-stage" },
      });
      assert.equal(passReport.ok, true, JSON.stringify(passReport.browser.details, null, 2));

      const failReport = await runSmokeChecks(badPath, {
        requireBrowser: true,
        viewportWidths: [420],
        themes: ["light"],
        assertNoControlOcclusion: true,
      });
      assert.equal(failReport.ok, false);
      assert.ok(
        failReport.browser.details.some(
          (d) => /Interactive control .* is occluded at/i.test(d) && /#evil-overlay/i.test(d),
        ),
        `Expected control occlusion failure citing #evil-overlay, got:\n${failReport.browser.details.join("\n")}`,
      );
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("real Chromium (requireBrowser: true) proves Shadow-DOM dialog helpers, per-scenario page isolation, and mockHost in runIsolatedScenarios", async () => {
    const shadowHtml = buildShadowIsolatedHostileResetHtml();
    const tmpDir = await mkdtemp(join(tmpdir(), "mcp-app-kit-isolated-scenarios-"));
    try {
      const htmlPath = join(tmpDir, "shadow-isolated.html");
      await writeFile(htmlPath, shadowHtml, "utf8");

      const report = await runIsolatedScenarios<{
        dialogCount: number;
        openBefore: boolean;
        openAfter: boolean;
        hostSelector: string | null;
        leakedMarker: string | null;
        rpcCallCount: number;
      }>({
        htmlPath,
        viewport: { width: 420, height: 760 },
        mockHost: {
          toolHandlers: {
            ping: () => ({ ok: true }),
          },
        },
        scenarios: [
          {
            name: "scenario-1-open-shadow-dialog-and-mutate-dom",
            theme: "light",
            run: async (ctx) => {
              const allDialogs = await queryShadowDialogs(ctx.frame);
              const openBefore = await queryShadowDialogs(ctx.frame, { openOnly: true });
              assert.equal(openBefore.length, 0);

              await clickInShadow(ctx.frame, "[data-kit-settings-trigger]");
              await waitForTransitions(ctx.frame);

              const opened = (
                await queryShadowDialogs(ctx.frame, {
                  openOnly: true,
                  selector: "dialog.kit-settings-dialog",
                })
              ).at(-1);
              assert.ok(opened, "Expected open Shadow-DOM settings dialog after click");
              assert.equal(opened.open, true);
              assert.equal(opened.isModal, true);
              assert.equal(opened.closedBy, "any");
              assert.equal(opened.centered, true);
              assert.ok(opened.hostSelector && opened.hostSelector.includes("kit-settings-host"));

              // Mutate DOM & storage to prove Scenario 2 gets a completely isolated context/page
              await ctx.frame.evaluate(() => {
                document.body.dataset.scenarioOneLeak = "leaked";
                try {
                  localStorage.setItem("scenario-leak-key", "dirty");
                } catch {
                  // Ignore opaque origins
                }
              });

              const occ = await assertNoControlOcclusion(ctx.frame);
              assert.equal(occ.ok, true, JSON.stringify(occ.violations, null, 2));

              // assertNarrowPaneLayout is pure: inspects current viewport without resizing
              const narrow = await assertNarrowPaneLayout(ctx.frame);
              assert.equal(narrow.ok, true, JSON.stringify(narrow.violations, null, 2));
              assert.equal(narrow.width, 420);

              return {
                dialogCount: allDialogs.length,
                openBefore: false,
                openAfter: true,
                hostSelector: opened.hostSelector,
                leakedMarker: null,
                rpcCallCount: ctx.responder?.getCalls().length ?? 0,
              };
            },
          },
          {
            name: "scenario-2-fresh-isolated-page-and-missing-selector-fails-closed",
            theme: "dark",
            run: async (ctx) => {
              // Prove Scenario 1's open dialog, DOM dataset, and localStorage did NOT leak
              const openAtStart = await queryShadowDialogs(ctx.frame, { openOnly: true });
              assert.equal(openAtStart.length, 0, "Open dialog from Scenario 1 leaked into Scenario 2");

              const leakedMarker = await ctx.frame.evaluate(() => {
                const domLeak = document.body.dataset.scenarioOneLeak ?? null;
                let storageLeak: string | null = null;
                try {
                  storageLeak = localStorage.getItem("scenario-leak-key");
                } catch {
                  storageLeak = null;
                }
                return domLeak ?? storageLeak;
              });
              assert.equal(leakedMarker, null, "DOM or storage state leaked across isolated scenarios");

              // Prove fail-closed rejection when clicking a nonexistent Shadow-DOM selector
              await assert.rejects(
                () => clickInShadow(ctx.frame, "#does-not-exist-in-shadow"),
                /visible element matching "#does-not-exist-in-shadow" was not found/i,
              );

              // Exercise remaining exported helper invocations directly against ctx.frame
              const directDialogs = await queryShadowDialogs(ctx.frame);
              assert.ok(directDialogs.length >= 1);
              await waitForTransitions(ctx.frame);
              assert.equal((await assertNarrowPaneLayout(ctx.frame)).ok, true);
              assert.equal((await assertNoControlOcclusion(ctx.frame)).ok, true);
              assert.equal((await assertToastDockClearance(ctx.frame, { requireToast: false })).ok, true);
              assert.equal((await assertBindTooltipVisibility(ctx.frame, { requireBindControl: false })).ok, true);

              return {
                dialogCount: directDialogs.length,
                openBefore: false,
                openAfter: false,
                hostSelector: directDialogs[0]?.hostSelector ?? null,
                leakedMarker,
                rpcCallCount: ctx.responder?.getCalls().length ?? 0,
              };
            },
          },
        ],
      });

      assert.equal(report.ok, true, JSON.stringify(report.results, null, 2));
      assert.equal(report.results.length, 2);
      assert.equal(report.results[0]?.value?.openAfter, true);
      assert.equal(report.results[1]?.value?.leakedMarker, null);

      // Verify runtime errors are preserved even when scenario.run() throws
      const failReport = await runIsolatedScenarios({
        htmlPath,
        viewport: { width: 420, height: 760 },
        mockHost: false,
        scenarios: [
          {
            name: "throws-after-runtime-error",
            run: async (ctx) => {
              await ctx.frame.evaluate(() => {
                console.error("boom-console-error");
              });
              throw new Error("scenario-assertion-boom");
            },
          },
        ],
      });
      assert.equal(failReport.ok, false);
      const errs = failReport.results[0]?.errors ?? [];
      assert.ok(errs.some((e) => e.includes("scenario-assertion-boom")), JSON.stringify(errs));
      assert.ok(errs.some((e) => e.includes("boom-console-error")), JSON.stringify(errs));
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  });
});
