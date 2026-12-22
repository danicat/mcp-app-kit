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
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import * as mainBarrel from "../dist/index.js";
import {
  auditHtmlBundle,
  detectChromiumExecutable,
  runHeadlessSmoke,
  runSmokeChecks,
} from "../dist/smoke.js";
import { parseSmokeCliArgs, runSmokeCli } from "../dist/smoke-cli.js";

/**
 * Clean unlayered tokens + primitives stylesheet (WCAG AA compliant in both Light and Dark themes)
 * used by real-Chromium regression fixtures.
 */
const CLEAN_UNLAYERED_CSS = `
:root {
  color-scheme: light dark;
}
:root,
:root[data-theme="light"] {
  color-scheme: light;
  --ui-bg: #ffffff;
  --ui-surface: #f4f5f7;
  --ui-surface-highest: color-mix(in srgb, var(--ui-surface) 92%, #ffffff);
  --ui-surface-subtle: color-mix(in srgb, var(--ui-surface) 96%, #0f172a);
  --ui-text: #111827;
  --ui-text-secondary: #374151;
  --ui-icon: #334155;
  --ui-border: #78869c;
  --ui-border-subtle: #cbd5e1;
  --ui-accent: #1d4ed8;
  --ui-accent-fg: #ffffff;
  --ui-tooltip-bg: #18181b;
  --ui-tooltip-fg: #f8fafc;
  --ui-backdrop: rgba(15, 23, 42, 0.52);
}
:root[data-theme="dark"] {
  color-scheme: dark;
  --ui-bg: #16181f;
  --ui-surface: #1e212b;
  --ui-surface-highest: #2e3342;
  --ui-surface-subtle: #1a1d26;
  --ui-text: #eaeff7;
  --ui-text-secondary: #b4bfd0;
  --ui-icon: #d4dce8;
  --ui-border: #8390a8;
  --ui-border-subtle: #3e4559;
  --ui-accent: #8ab4f8;
  --ui-accent-fg: #0d1b33;
  --ui-tooltip-bg: #eaeff7;
  --ui-tooltip-fg: #16181f;
  --ui-backdrop: rgba(8, 10, 15, 0.72);
}
*, *::before, *::after { box-sizing: border-box; }
[hidden] { display: none !important; }
html, body {
  margin: 0;
  padding: 0;
  background: var(--ui-bg);
  color: var(--ui-text);
  font-family: system-ui, -apple-system, sans-serif;
  font-size: 14px;
}
.kit-app {
  container-type: inline-size;
  display: flex;
  flex-direction: column;
  min-height: 100vh;
  width: 100%;
  background: var(--ui-bg);
  color: var(--ui-text);
}
.kit-zone-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 12px;
  background: var(--ui-surface);
  border-bottom: 1px solid var(--ui-border-subtle);
}
.kit-zone-stage {
  flex: 1 1 auto;
  padding: 16px;
}
.kit-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 7px 12px;
  border-radius: 6px;
  border: 1px solid var(--ui-border);
  background: var(--ui-surface-highest);
  color: var(--ui-text);
  font-size: 13px;
  font-weight: 500;
  cursor: pointer;
}
.kit-btn-primary {
  background: var(--ui-accent);
  border-color: var(--ui-accent);
  color: var(--ui-accent-fg);
}
.kit-auth-card, .kit-settings-card {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 16px;
  border-radius: 10px;
  border: 1px solid var(--ui-border);
  background: var(--ui-surface-highest);
}
.kit-input {
  width: 100%;
  padding: 8px 10px;
  border-radius: 6px;
  border: 1px solid var(--ui-border);
  background: var(--ui-bg);
  color: var(--ui-text);
  font-size: 13px;
}
.kit-auth-tabs {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 4px;
  padding: 3px;
  background: var(--ui-surface-subtle);
  border-radius: 6px;
}
.kit-auth-tab {
  padding: 7px 10px;
  border-radius: 4px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--ui-text-secondary);
  font-size: 13px;
  cursor: pointer;
}
.kit-auth-tab[aria-selected="true"] {
  background: var(--ui-surface-highest);
  border-color: var(--ui-border);
  color: var(--ui-text);
}
dialog.kit-settings-dialog {
  width: min(460px, calc(100vw - 24px));
  margin: auto;
  padding: 16px;
  border-radius: 12px;
  border: 1px solid var(--ui-border);
  background: var(--ui-surface-highest);
  color: var(--ui-text);
}
dialog.kit-settings-dialog::backdrop {
  background: var(--ui-backdrop);
}
@container (max-width: 440px) {
  .kit-zone-stage { padding: 12px; }
}
`;

function buildHealthyCleanHtml(extraCss = "", extraBody = "", extraDialogBody = ""): string {
  return `<!doctype html>
<html lang="en" data-theme="light">
<head>
  <meta charset="utf-8" />
  <meta name="color-scheme" content="light dark" />
  <title>Clean MCP App</title>
  <style>${CLEAN_UNLAYERED_CSS}\n${extraCss}</style>
</head>
<body>
  <div class="kit-app">
    <header class="kit-zone-header">
      <h2>Workspace</h2>
      <button type="button" class="kit-btn" id="open-settings" data-kit-settings-trigger>Settings</button>
    </header>
    <main class="kit-zone-stage">
      <section class="kit-auth-card">
        <h3>Configure AI Support</h3>
        <input class="kit-input" type="text" placeholder="API Key" aria-label="API Key" />
        <button type="button" class="kit-btn kit-btn-primary" id="primary-cta">Connect Workspace</button>
      </section>
      ${extraBody}
    </main>
  </div>
  <dialog class="kit-settings-dialog" closedby="any" aria-labelledby="settings-title">
    <h2 id="settings-title">Settings</h2>
    ${
      extraDialogBody ||
      `<div class="kit-settings-card">
        <button type="button" class="kit-btn" id="reconnect-btn">Reconnect</button>
      </div>`
    }
  </dialog>
  <script>
    (() => {
      const dialog = document.querySelector("dialog");
      const openBtn = document.getElementById("open-settings");
      if (openBtn && dialog) {
        openBtn.addEventListener("click", () => dialog.showModal());
      }
      document.querySelectorAll('[role="tab"]').forEach((tab) => {
        tab.addEventListener("click", () => {
          const list = tab.closest('[role="tablist"]');
          if (!list) return;
          list.querySelectorAll('[role="tab"]').forEach((t) => {
            const active = t === tab;
            t.setAttribute("aria-selected", active ? "true" : "false");
            const panelId = t.getAttribute("aria-controls");
            if (panelId) {
              const panel = document.getElementById(panelId);
              if (panel) panel.hidden = !active;
            }
          });
        });
      });
    })();
  </script>
</body>
</html>`;
}

/**
 * Shadow-DOM-isolated page under a brutally hostile light-DOM CSS reset
 * (`* { margin: 0 !important; padding: 0 !important; } button { color: #000; background: none; border: 0; }`).
 */
function buildShadowIsolatedHostileResetHtml(): string {
  return `<!doctype html>
<html lang="en" data-theme="light">
<head>
  <meta charset="utf-8" />
  <meta name="color-scheme" content="light dark" />
  <title>Shadow Isolated Under Hostile Reset</title>
  <style>
    :root {
      color-scheme: light dark;
    }
    :root, :root[data-theme="light"] {
      color-scheme: light;
      --ui-bg: #f8fafc;
      --ui-surface: #f1f5f9;
      --ui-surface-highest: #ffffff;
      --ui-surface-subtle: color-mix(in srgb, var(--ui-surface) 96%, #0f172a);
      --ui-text: #0f172a;
      --ui-text-secondary: #475569;
      --ui-icon: #334155;
      --ui-border: #78869c;
      --ui-border-subtle: #cbd5e1;
      --ui-accent: #2563eb;
      --ui-accent-fg: #ffffff;
      --ui-tooltip-bg: #18181b;
      --ui-tooltip-fg: #f8fafc;
      --ui-backdrop: rgba(15, 23, 42, 0.52);
    }
    :root[data-theme="dark"] {
      color-scheme: dark;
      --ui-bg: #16181f;
      --ui-surface: #1e212b;
      --ui-surface-highest: #2e3342;
      --ui-surface-subtle: #1a1d26;
      --ui-text: #eaeff7;
      --ui-text-secondary: #b4bfd0;
      --ui-icon: #d4dce8;
      --ui-border: #8390a8;
      --ui-border-subtle: #3e4559;
      --ui-accent: #8ab4f8;
      --ui-accent-fg: #0d1b33;
      --ui-tooltip-bg: #eaeff7;
      --ui-tooltip-fg: #16181f;
      --ui-backdrop: rgba(8, 10, 15, 0.72);
    }
    /* Hostile app-wide light-DOM reset that would destroy un-isolated widgets */
    * { margin: 0 !important; padding: 0 !important; box-sizing: border-box; }
    button { color: #000; background: none; border: 0; }
    [hidden] { display: none !important; }
    body { background: var(--ui-bg); color: var(--ui-text); font-family: system-ui, sans-serif; }
    .app-shell { container-type: inline-size; width: 100%; min-height: 100vh; }
    @container (max-width: 440px) { .app-shell { font-size: 13px; } }
  </style>
</head>
<body>
  <div class="app-shell">
    <div id="kit-shadow-host"></div>
    <div id="kit-settings-host"></div>
  </div>
  <script>
    (() => {
      const shadowCss = \`
        *, *::before, *::after { box-sizing: border-box; }
        [hidden] { display: none !important; }
        .kit-wrap {
          display: flex;
          flex-direction: column;
          gap: 12px;
          padding: 16px;
          background: var(--ui-bg);
          color: var(--ui-text);
          font-family: system-ui, sans-serif;
        }
        .kit-header {
          display: flex;
          align-items: center;
          justify-content: space-between;
          padding: 10px 12px;
          border-radius: 8px;
          border: 1px solid var(--ui-border-subtle);
          background: var(--ui-surface);
        }
        .kit-auth-card, .kit-settings-card {
          display: flex;
          flex-direction: column;
          gap: 10px;
          padding: 16px;
          border-radius: 10px;
          border: 1px solid var(--ui-border);
          background: var(--ui-surface-highest);
          color: var(--ui-text);
        }
        .kit-btn {
          display: inline-flex;
          align-items: center;
          justify-content: center;
          padding: 8px 14px;
          border-radius: 6px;
          border: 1px solid var(--ui-border);
          background: var(--ui-surface-highest);
          color: var(--ui-text);
          font-size: 13px;
          font-weight: 500;
          cursor: pointer;
        }
        .kit-btn-primary {
          background: var(--ui-accent);
          border-color: var(--ui-accent);
          color: var(--ui-accent-fg);
        }
        .kit-auth-tabs {
          display: grid;
          grid-template-columns: repeat(2, minmax(0, 1fr));
          gap: 4px;
          padding: 4px;
          border-radius: 6px;
          background: var(--ui-surface-subtle);
        }
        .kit-auth-tab {
          padding: 7px 10px;
          border-radius: 4px;
          border: 1px solid transparent;
          background: transparent;
          color: var(--ui-text-secondary);
          font-size: 13px;
          cursor: pointer;
        }
        .kit-auth-tab[aria-selected="true"] {
          background: var(--ui-surface-highest);
          border-color: var(--ui-border);
          color: var(--ui-text);
        }
        .kit-input {
          width: 100%;
          padding: 8px 10px;
          border-radius: 6px;
          border: 1px solid var(--ui-border);
          background: var(--ui-bg);
          color: var(--ui-text);
          font-size: 13px;
        }
        dialog.kit-settings-dialog {
          width: min(440px, calc(100vw - 24px));
          margin: auto;
          padding: 16px;
          border-radius: 12px;
          border: 1px solid var(--ui-border);
          background: var(--ui-surface-highest);
          color: var(--ui-text);
        }
        dialog.kit-settings-dialog::backdrop {
          background: var(--ui-backdrop);
        }
      \`;

      const mainHost = document.getElementById("kit-shadow-host");
      const mainShadow = mainHost.attachShadow({ mode: "open" });
      mainShadow.innerHTML = \`
        <style>\${shadowCss}</style>
        <div class="kit-wrap">
          <div class="kit-header">
            <h2>Shadow Isolated Studio</h2>
            <button type="button" class="kit-btn" data-kit-settings-trigger>Settings</button>
          </div>
          <section class="kit-auth-card">
            <h3>Workspace Actions</h3>
            <button type="button" class="kit-btn kit-btn-primary" id="shadow-action-btn">Run Probe</button>
            <div id="probe-result" hidden>Probe Succeeded</div>
          </section>
        </div>
      \`;

      const settingsHost = document.getElementById("kit-settings-host");
      const settingsShadow = settingsHost.attachShadow({ mode: "open" });
      settingsShadow.innerHTML = \`
        <style>\${shadowCss}</style>
        <dialog class="kit-settings-dialog" closedby="any" aria-labelledby="sd-title">
          <h2 id="sd-title">Settings</h2>
          <div class="kit-auth-tabs" role="tablist">
            <button type="button" class="kit-auth-tab" role="tab" aria-selected="true" aria-controls="sd-panel-general">General</button>
            <button type="button" class="kit-auth-tab" role="tab" aria-selected="false" aria-controls="sd-panel-ai">AI Provider</button>
          </div>
          <div id="sd-panel-general" role="tabpanel" class="kit-settings-card">
            <button type="button" class="kit-btn">Reset Layout</button>
          </div>
          <div id="sd-panel-ai" role="tabpanel" class="kit-settings-card" hidden>
            <input class="kit-input" type="password" aria-label="Gemini API Key" placeholder="Paste API key" />
            <button type="button" class="kit-btn kit-btn-primary">Save Key</button>
          </div>
        </dialog>
      \`;

      const dialog = settingsShadow.querySelector("dialog");
      mainShadow.querySelector("[data-kit-settings-trigger]").addEventListener("click", () => {
        dialog.showModal();
      });
      mainShadow.getElementById("shadow-action-btn").addEventListener("click", () => {
        mainShadow.getElementById("probe-result").hidden = false;
      });
      settingsShadow.querySelectorAll('[role="tab"]').forEach((tab) => {
        tab.addEventListener("click", () => {
          settingsShadow.querySelectorAll('[role="tab"]').forEach((t) => {
            const active = t === tab;
            t.setAttribute("aria-selected", active ? "true" : "false");
            const panel = settingsShadow.getElementById(t.getAttribute("aria-controls"));
            if (panel) panel.hidden = !active;
          });
        });
      });
    })();
  </script>
</body>
</html>`;
}

describe("smoke", () => {
  it("keeps smoke/audit exports out of the browser runtime barrel", () => {
    const exportedKeys = Object.keys(mainBarrel);
    assert.equal(exportedKeys.includes("auditHtmlBundle"), false);
    assert.equal(exportedKeys.includes("STANDARD_MCP_HOST_TOKENS"), false);
    assert.equal(exportedKeys.includes("MAX_BUNDLE_BYTES"), false);
    assert.equal(exportedKeys.includes("detectChromiumExecutable"), false);
  });

  it("passes single-pass static audit on unlayered bundles and flags @layer kit", async () => {
    const cleanHtml = buildHealthyCleanHtml();
    const report = auditHtmlBundle(cleanHtml, {
      requireSettingsDialog: true,
      forbidLayeredKit: true,
    });
    assert.equal(report.ok, true, JSON.stringify(report.issues, null, 2));
    assert.equal(report.issues.length, 0);

    // Flag @layer kit as a warning by default and as an error when forbidLayeredKit is true
    const layeredHtml = cleanHtml.replace(
      "<style>",
      "<style>@layer kit { .kit-legacy { padding: 4px; } }\n",
    );
    const warnReport = auditHtmlBundle(layeredHtml);
    assert.equal(warnReport.ok, true);
    assert.ok(
      warnReport.issues.some(
        (i) => i.code === "LAYERED_KIT_CSS" && i.severity === "warning",
      ),
    );
    const errReport = auditHtmlBundle(layeredHtml, { forbidLayeredKit: true });
    assert.equal(errReport.ok, false);
    assert.ok(
      errReport.issues.some(
        (i) => i.code === "LAYERED_KIT_CSS" && i.severity === "error",
      ),
    );

    // Missing [hidden] { display: none !important; } rule is caught
    const noHiddenHtml = cleanHtml.replace(
      "[hidden] { display: none !important; }",
      "",
    );
    const hiddenReport = auditHtmlBundle(noHiddenHtml);
    assert.equal(hiddenReport.ok, false);
    assert.ok(hiddenReport.issues.some((i) => i.code === "MISSING_HIDDEN_RULE"));

    // Minified-safe check
    const minified = `<!doctype html><html><head><style>:root,:root[data-theme=light]{color-scheme:light;--ui-surface:#f4f5f7;--ui-surface-highest:color-mix(in srgb,var(--ui-surface) 92%,#fff);--ui-tooltip-bg:#18181b;--ui-tooltip-fg:#f8fafc}:root[data-theme=dark]{color-scheme:dark}[hidden]{display:none!important}.app{container-type:inline-size}@container(max-width:440px){.app{padding:8px}}dialog::backdrop{background:rgba(0,0,0,.5)}</style></head><body><div class=app><dialog closedby=any aria-labelledby=t><h2 id=t>Settings</h2></dialog></div><script>const x="style='color:var(--not-real)'";</script></body></html>`;
    const minReport = auditHtmlBundle(minified, { requireSettingsDialog: true });
    assert.equal(minReport.ok, true, JSON.stringify(minReport.issues, null, 2));
  });

  it("enforces fail-closed semantics when Chromium is missing and reports honest skipped when requireBrowser is false", async () => {
    const html = buildHealthyCleanHtml();
    const tmpDir = await mkdtemp(join(tmpdir(), "mcp-app-kit-ui-failclosed-"));
    try {
      const htmlPath = join(tmpDir, "bundle.html");
      await writeFile(htmlPath, html, "utf8");

      // requireBrowser: false + missing browser -> honest skipped
      const skipped = await runSmokeChecks(htmlPath, {
        requireSettingsDialog: true,
        requireBrowser: false,
        executablePath: null,
      });
      assert.equal(skipped.audit.ok, true);
      assert.equal(skipped.ok, true);
      assert.equal(skipped.browser.executed, false);
      assert.equal(skipped.browser.status, "skipped");
      assert.deepStrictEqual(skipped.browser.screenshots, []);

      // requireBrowser: true + missing browser -> FAIL CLOSED (throws actionable error)
      await assert.rejects(
        runSmokeChecks(htmlPath, {
          requireBrowser: true,
          executablePath: null,
        }),
        /Fail-closed browser QA gate failed/i,
      );

      await assert.rejects(
        runHeadlessSmoke({
          htmlPath,
          requireBrowser: true,
          executablePath: "/nonexistent/path/to/chromium",
        }),
        /Fail-closed browser QA gate failed/i,
      );
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("catches undefined CSS vars, external CDN URLs, duplicate SVG IDs, OS emojis, 10 MiB cap, and translucent surface tokens", () => {
    const base = buildHealthyCleanHtml();

    const varBroken = base.replace(
      "</style>",
      `.bad { color: var(--nope); background: var(--missing-a, var(--missing-b)); }</style>`,
    );
    const varReport = auditHtmlBundle(varBroken);
    assert.equal(varReport.ok, false);
    assert.ok(varReport.issues.some((i) => i.code === "UNDEFINED_CSS_VAR" && i.message.includes("--nope")));
    assert.ok(varReport.issues.some((i) => i.code === "UNDEFINED_CSS_VAR" && i.message.includes("--missing-b")));

    const cdnBroken = base
      .replace("</head>", `<script src="https://cdn.example.com/lib.js"></script></head>`)
      .replace("</style>", `.hero { background: url("https://cdn.example.com/bg.png"); }</style>`);
    const cdnReport = auditHtmlBundle(cdnBroken);
    assert.equal(cdnReport.ok, false);
    assert.equal(cdnReport.issues.filter((i) => i.code === "EXTERNAL_CDN_URL").length, 2);

    const svgBroken = base.replace(
      "</main>",
      `<svg viewBox="0 0 24 24"><defs><filter id="dup-glow"></filter><linearGradient id="dup-grad"></linearGradient></defs></svg>
       <svg viewBox="0 0 24 24"><defs><filter id="dup-glow"></filter><linearGradient id="dup-grad"></linearGradient></defs></svg></main>`,
    );
    const svgReport = auditHtmlBundle(svgBroken);
    assert.equal(svgReport.ok, false);
    assert.ok(svgReport.issues.some((i) => i.code === "DUPLICATE_SVG_ID" && i.detail === "dup-glow"));
    assert.ok(svgReport.issues.some((i) => i.code === "DUPLICATE_SVG_ID" && i.detail === "dup-grad"));

    const emojiBroken = base.replace(">Settings</button>", ">🚀 Settings</button>");
    const emojiReport = auditHtmlBundle(emojiBroken);
    assert.equal(emojiReport.ok, false);
    assert.ok(emojiReport.issues.some((i) => i.code === "OS_EMOJI_IN_UI"));

    const oversized = base + "<!--" + "a".repeat(10 * 1024 * 1024 + 64) + "-->";
    const sizeReport = auditHtmlBundle(oversized);
    assert.equal(sizeReport.ok, false);
    assert.ok(sizeReport.issues.some((i) => i.code === "BUNDLE_TOO_LARGE"));

    const surfaceBroken = base
      .replace(
        "--ui-surface-highest: color-mix(in srgb, var(--ui-surface) 92%, #ffffff);",
        "--ui-surface-highest: var(--color-background-tertiary);",
      )
      .replace(
        `<dialog class="kit-settings-dialog" closedby="any" aria-labelledby="settings-title">`,
        `<dialog class="kit-settings-dialog">`,
      );
    const surfaceReport = auditHtmlBundle(surfaceBroken);
    assert.equal(surfaceReport.ok, false);
    assert.ok(surfaceReport.issues.some((i) => i.code === "TRANSLUCENT_SURFACE_HIGHEST"));
    assert.ok(surfaceReport.issues.some((i) => i.code === "INVALID_SETTINGS_DIALOG"));
  });

  it("accepts Shadow-DOM and runtime-mounted createSettingsDialog bundles when requireSettingsDialog is true", () => {
    const shadowHtml = buildShadowIsolatedHostileResetHtml();
    const okReport = auditHtmlBundle(shadowHtml, {
      requireSettingsDialog: true,
      forbidLayeredKit: true,
    });
    assert.equal(okReport.ok, true, JSON.stringify(okReport.issues, null, 2));

    const noDialogHtml = shadowHtml.replace(
      /<script>[\s\S]*?<\/script>/,
      `<script>console.log("no dialog");</script>`,
    );
    const missingReport = auditHtmlBundle(noDialogHtml, {
      requireSettingsDialog: true,
    });
    assert.equal(missingReport.ok, false);
    assert.ok(missingReport.issues.some((i) => i.code === "MISSING_SETTINGS_DIALOG"));
  });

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

      // Verify deterministic Light/Dark + Settings PNGs were saved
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
        // Verify PNG magic signature
        assert.equal(bytes[0], 0x89);
        assert.equal(bytes[1], 0x50);
        assert.equal(bytes[2], 0x4e);
        assert.equal(bytes[3], 0x47);
      }

      // Also verify CLI argument parsing and execution
      const parsed = parseSmokeCliArgs([
        "--html",
        htmlPath,
        "--screenshots-dir",
        shotsDir,
        "--prefix",
        "cli",
        "--require-browser",
        "--json",
      ]);
      assert.equal(parsed.htmlPath, htmlPath);
      assert.equal(parsed.requireBrowser, true);
      assert.equal(parsed.json, true);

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

  it("flags <a download> as DOWNLOAD_ATTR_SWALLOWED warning in static audit", () => {
    const html = buildHealthyCleanHtml("", `<a href="blob:123" download="sketch.png">Export</a>`);
    const report = auditHtmlBundle(html);
    assert.equal(
      report.issues.some(
        (i) => i.code === "DOWNLOAD_ATTR_SWALLOWED" && i.severity === "warning",
      ),
      true,
      `Expected DOWNLOAD_ATTR_SWALLOWED warning, got: ${JSON.stringify(report.issues)}`,
    );
  });

  it("real Chromium (requireBrowser: true) records QA video via recordVideo option and --video-dir CLI flag", async () => {
    const html = buildShadowIsolatedHostileResetHtml();
    const tmpDir = await mkdtemp(join(tmpdir(), "mcp-app-kit-smoke-video-"));
    const videoDir = join(tmpDir, "videos");

    try {
      const htmlPath = join(tmpDir, "video-app.html");
      await writeFile(htmlPath, html, "utf8");

      const report = await runSmokeChecks(htmlPath, {
        requireBrowser: true,
        viewportWidths: [380],
        themes: ["light"],
        recordVideo: { dir: videoDir, format: "webm" },
        screenshotPrefix: "qa",
        interactions: [
          {
            name: "shadow-probe-button",
            click: "#shadow-action-btn",
            expectVisible: "#probe-result",
            expectText: "Probe Succeeded",
          },
        ],
      });

      assert.equal(report.ok, true, JSON.stringify(report.browser.details, null, 2));
      assert.ok(
        report.browser.videos.length >= 2,
        `Expected >= 2 recorded video files (sweep + interactions), got: ${JSON.stringify(report.browser.videos)}`,
      );
      for (const vidPath of report.browser.videos) {
        assert.equal(existsSync(vidPath), true, `Missing video file ${vidPath}`);
        const bytes = await readFile(vidPath);
        assert.ok(bytes.byteLength > 0, `Video file ${vidPath} is empty`);
      }

      const parsed = parseSmokeCliArgs([
        "--html",
        htmlPath,
        "--video-dir",
        videoDir,
        "--video-format",
        "webm",
      ]);
      assert.equal(parsed.videoDir, videoDir);
      assert.equal(parsed.videoFormat, "webm");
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
             const res = await sendRpc("tools/call", { name: "test_ai_model", arguments: { model: "gemini-2.5-pro" } });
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
            expectText: "tool:gemini-2.5-pro",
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
      assert.deepEqual(seenTools, ["gemini-2.5-pro"]);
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
            // Step 1 opens Shadow-DOM Settings dialog and asserts slotted Light-DOM text matches!
            name: "slotted-text-inside-shadow-dialog",
            click: "#open-settings",
            expectVisible: "dialog.kit-settings-dialog",
            expectText: "Slotted App AI Model",
          },
          {
            // Step 2 clicks an outside button while Settings is still open -> auto-resets modal AND verifies brand accent!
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

  it("real Chromium (requireBrowser: true) auto-locates Playwright ffmpeg cache when HOME is isolated and PLAYWRIGHT_BROWSERS_PATH is unset", async () => {
    const html = buildShadowIsolatedHostileResetHtml();
    const tmpDir = await mkdtemp(join(tmpdir(), "mcp-app-kit-smoke-isolated-vid-"));
    const fakeHome = join(tmpDir, "fake-home");
    const videoDir = join(tmpDir, "videos");

    try {
      const htmlPath = join(tmpDir, "vid-isolated.html");
      await writeFile(htmlPath, html, "utf8");
      await mkdir(join(fakeHome, ".cache"), { recursive: true });
      await mkdir(join(fakeHome, "AppData", "Local"), { recursive: true });

      // Spawn a fresh Node child process so playwright-core evaluates its
      // module-level registryDirectory IIFE strictly under isolated HOME/XDG_CACHE_HOME.
      const isolatedEnv: Record<string, string | undefined> = { ...process.env };
      const overrideKeys = new Set([
        "HOME",
        "USERPROFILE",
        "XDG_CACHE_HOME",
        "LOCALAPPDATA",
        "PLAYWRIGHT_BROWSERS_PATH",
      ]);
      for (const k of Object.keys(isolatedEnv)) {
        if (overrideKeys.has(k.toUpperCase())) {
          delete isolatedEnv[k];
        }
      }
      isolatedEnv.HOME = fakeHome;
      isolatedEnv.USERPROFILE = fakeHome;
      isolatedEnv.XDG_CACHE_HOME = join(fakeHome, ".cache");
      isolatedEnv.LOCALAPPDATA = join(fakeHome, "AppData", "Local");

      const cliPath = fileURLToPath(new URL("../dist/smoke-cli.js", import.meta.url));
      const res = spawnSync(
        process.execPath,
        [
          cliPath,
          "--html",
          htmlPath,
          "--require-browser",
          "--video-dir",
          videoDir,
          "--video-format",
          "webm",
          "--prefix",
          "iso",
          "--json",
        ],
        {
          encoding: "utf8",
          env: isolatedEnv as NodeJS.ProcessEnv,
        },
      );
      assert.equal(
        res.status,
        0,
        `smoke-cli exited with ${res.status}\nstdout:\n${res.stdout}\nstderr:\n${res.stderr}`,
      );
      const report = JSON.parse(res.stdout) as {
        ok: boolean;
        browser: { details: string[]; videos: string[] };
      };

      assert.equal(report.ok, true, JSON.stringify(report.browser.details, null, 2));
      assert.ok(report.browser.videos.length >= 1, `Expected >= 1 video under isolated HOME`);
      assert.equal(existsSync(report.browser.videos[0]!), true);
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  });
});
