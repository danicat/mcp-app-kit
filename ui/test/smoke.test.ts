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
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, it } from "node:test";
import * as mainBarrel from "../dist/index.js";
import {
  auditHtmlBundle,
  runHeadlessSmoke,
  runSmokeChecks,
} from "../dist/smoke.js";

async function buildHealthyBundleHtml(): Promise<string> {
  const distDir = resolve(import.meta.dirname, "..", "dist");
  const tokensCss = await readFile(join(distDir, "tokens.css"), "utf8");
  const primitivesCss = await readFile(join(distDir, "primitives.css"), "utf8");

  return `<!doctype html>
<html lang="en" data-theme="light">
<head>
  <meta charset="utf-8" />
  <meta name="color-scheme" content="light dark" />
  <title>Smoke Test App</title>
  <style>${tokensCss}\n${primitivesCss}</style>
</head>
<body>
  <div class="kit-app">
    <header class="kit-zone-header">
      <div class="kit-zone-header-title">workspace.md</div>
      <div class="kit-zone-header-actions">
        <button type="button" class="kit-btn" id="open-settings">Settings</button>
      </div>
    </header>
    <main class="kit-zone-stage">
      <section class="kit-connect-card">
        <h2 class="kit-connect-title">Connect Workspace</h2>
        <button type="button" class="kit-btn kit-btn-primary">Connect Workspace</button>
      </section>
    </main>
  </div>
  <dialog class="kit-settings-dialog" closedby="any" aria-labelledby="settings-title">
    <h2 id="settings-title">Settings</h2>
  </dialog>
  <script>(()=>{const d=document.querySelector("dialog");document.getElementById("open-settings").onclick=()=>d.showModal()})();</script>
</body>
</html>`;
}

describe("smoke", () => {
  it("keeps smoke/audit exports out of the browser runtime barrel", () => {
    const exportedKeys = Object.keys(mainBarrel);
    assert.equal(exportedKeys.includes("auditHtmlBundle"), false);
    assert.equal(exportedKeys.includes("STANDARD_MCP_HOST_TOKENS"), false);
    assert.equal(exportedKeys.includes("MAX_BUNDLE_BYTES"), false);
    assert.equal(exportedKeys.includes("verifyProgrammaticChecks"), false);
  });

  it("passes single-pass static audit on dist tokens.css + primitives.css and minified bundles", async () => {
    const html = await buildHealthyBundleHtml();
    const report = auditHtmlBundle(html, { requireSettingsDialog: true });

    assert.equal(report.ok, true, JSON.stringify(report.issues, null, 2));
    assert.equal(report.issues.length, 0);

    // Minified-safe check: unquoted attributes, stripped whitespace, and minified JS without literal fallback names
    const minified = `<!doctype html><html><head><style>:root,:root[data-theme=light]{color-scheme:light;--ui-surface:#f4f5f7;--ui-surface-highest:color-mix(in srgb,var(--ui-surface) 92%,#fff);--ui-tooltip-bg:#18181b;--ui-tooltip-fg:#f8fafc}:root[data-theme=dark]{color-scheme:dark}.app{container-type:inline-size}@container(max-width:440px){.app{padding:8px}}dialog::backdrop{background:rgba(0,0,0,.5)}</style></head><body><div class=app><dialog closedby=any aria-labelledby=t><h2 id=t>Settings</h2></dialog></div><script>const x="style='color:var(--not-real)'";</script></body></html>`;
    const minReport = auditHtmlBundle(minified, { requireSettingsDialog: true });
    assert.equal(minReport.ok, true, JSON.stringify(minReport.issues, null, 2));
  });

  it("honestly reports browser.status === 'skipped' when Playwright is absent and requireBrowser is false", async () => {
    const html = await buildHealthyBundleHtml();
    const tmpDir = await mkdtemp(join(tmpdir(), "mcp-app-kit-ui-smoke-"));
    try {
      const htmlPath = join(tmpDir, "bundle.html");
      await writeFile(htmlPath, html, "utf8");

      const smoke = await runSmokeChecks(htmlPath, { requireSettingsDialog: true });
      assert.equal(smoke.audit.ok, true, JSON.stringify(smoke.audit.issues, null, 2));
      assert.equal(smoke.ok, true);
      assert.equal(smoke.browser.executed, false);
      assert.equal(smoke.browser.status, "skipped");
      assert.equal(smoke.browser.reason, "playwright is not installed");
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("fails fast in runSmokeChecks and runHeadlessSmoke when requireBrowser is true and Playwright is absent", async () => {
    const html = await buildHealthyBundleHtml();
    const tmpDir = await mkdtemp(join(tmpdir(), "mcp-app-kit-ui-nobrowser-"));
    try {
      const htmlPath = join(tmpDir, "bundle.html");
      await writeFile(htmlPath, html, "utf8");

      await assert.rejects(
        runSmokeChecks(htmlPath, { requireBrowser: true }),
        /Playwright is not installed/i,
      );

      await assert.rejects(
        runHeadlessSmoke({ htmlPath, requireBrowser: true }),
        /Playwright is not installed/i,
      );
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("catches undefined CSS var(--nope) and nested undefined fallbacks", async () => {
    const base = await buildHealthyBundleHtml();
    const broken = base.replace(
      "</style>",
      `.bad { color: var(--nope); background: var(--missing-a, var(--missing-b)); }</style>`,
    );

    const report = auditHtmlBundle(broken);
    assert.equal(report.ok, false);
    const varIssues = report.issues.filter((i) => i.code === "UNDEFINED_CSS_VAR");
    assert.ok(varIssues.some((i) => i.message.includes("--nope")));
    assert.ok(varIssues.some((i) => i.message.includes("--missing-b")));
  });

  it("catches unapproved external CDN scripts and CSS URLs", async () => {
    const base = await buildHealthyBundleHtml();
    const broken = base
      .replace("</head>", `<script src="https://cdn.example.com/lib.js"></script></head>`)
      .replace("</style>", `.hero { background: url("https://cdn.example.com/bg.png"); }</style>`);

    const report = auditHtmlBundle(broken);
    assert.equal(report.ok, false);
    const cdnIssues = report.issues.filter((i) => i.code === "EXTERNAL_CDN_URL");
    assert.equal(cdnIssues.length, 2);
  });

  it("catches duplicate SVG filter and linearGradient IDs", async () => {
    const base = await buildHealthyBundleHtml();
    const broken = base.replace(
      "</main>",
      `<svg viewBox="0 0 24 24"><defs><filter id="dup-glow"></filter><linearGradient id="dup-grad"></linearGradient></defs></svg>
       <svg viewBox="0 0 24 24"><defs><filter id="dup-glow"></filter><linearGradient id="dup-grad"></linearGradient></defs></svg></main>`,
    );

    const report = auditHtmlBundle(broken);
    assert.equal(report.ok, false);
    assert.ok(
      report.issues.some(
        (i) => i.code === "DUPLICATE_SVG_ID" && i.detail === "dup-glow",
      ),
    );
    assert.ok(
      report.issues.some(
        (i) => i.code === "DUPLICATE_SVG_ID" && i.detail === "dup-grad",
      ),
    );
  });

  it("catches OS emojis inside buttons/toolbars", async () => {
    const base = await buildHealthyBundleHtml();
    const broken = base.replace(">Settings</button>", ">🚀 Settings</button>");

    const report = auditHtmlBundle(broken);
    assert.equal(report.ok, false);
    assert.ok(report.issues.some((i) => i.code === "OS_EMOJI_IN_UI"));
  });

  it("catches HTML bundles exceeding 10 MiB", async () => {
    const base = await buildHealthyBundleHtml();
    const oversized = base + "<!--" + "a".repeat(10 * 1024 * 1024 + 64) + "-->";

    const report = auditHtmlBundle(oversized);
    assert.equal(report.ok, false);
    assert.ok(report.issues.some((i) => i.code === "BUNDLE_TOO_LARGE"));
  });

  it("catches translucent --ui-surface-highest and invalid <dialog> markup", async () => {
    const base = await buildHealthyBundleHtml();
    const broken = base
      .replace(
        "--ui-surface-highest: color-mix(in srgb, var(--ui-surface) 92%, #ffffff);",
        "--ui-surface-highest: var(--color-background-tertiary);",
      )
      .replace(
        `<dialog class="kit-settings-dialog" closedby="any" aria-labelledby="settings-title">`,
        `<dialog class="kit-settings-dialog">`,
      );

    const report = auditHtmlBundle(broken);
    assert.equal(report.ok, false);
    assert.ok(report.issues.some((i) => i.code === "TRANSLUCENT_SURFACE_HIGHEST"));
    assert.ok(report.issues.some((i) => i.code === "INVALID_SETTINGS_DIALOG"));
  });

  it("ships [hidden] !important, @layer kit, --ui-tooltip-kbd-bg, and split auth-setup.css", async () => {
    const distDir = resolve(import.meta.dirname, "..", "dist");
    const tokensCss = await readFile(join(distDir, "tokens.css"), "utf8");
    const primitivesCss = await readFile(join(distDir, "primitives.css"), "utf8");
    const authSetupCss = await readFile(join(distDir, "auth-setup.css"), "utf8");

    // [hidden] guard in primitives.css
    assert.match(primitivesCss, /\[hidden\]\s*\{\s*display\s*:\s*none\s*!important\s*;/);

    // @layer kit wraps primitives.css and auth-setup.css
    assert.match(primitivesCss, /@layer\s+kit\s*\{/);
    assert.match(authSetupCss, /@layer\s+kit\s*\{/);

    // AI-auth styles moved out of primitives.css into auth-setup.css
    assert.doesNotMatch(primitivesCss, /\.kit-auth-setup\b/);
    assert.match(authSetupCss, /\.kit-auth-setup\b/);
    assert.match(authSetupCss, /\.kit-auth-card\b/);
    assert.match(authSetupCss, /\.kit-auth-tabs\b/);

    // --ui-tooltip-kbd-bg defined in both Light and Dark blocks of tokens.css
    const kbdMatches = tokensCss.match(/--ui-tooltip-kbd-bg\s*:/g) ?? [];
    assert.ok(kbdMatches.length >= 2, `Expected >=2 --ui-tooltip-kbd-bg definitions, got ${kbdMatches.length}`);

    // Combined tokens + primitives + auth-setup bundle audits cleanly
    const combinedHtml = `<!doctype html>
<html lang="en" data-theme="light">
<head>
  <meta charset="utf-8" />
  <style>${tokensCss}\n${primitivesCss}\n${authSetupCss}</style>
</head>
<body>
  <div class="kit-app"><main class="kit-zone-stage"></main></div>
  <dialog class="kit-settings-dialog" closedby="any" aria-labelledby="t"><h2 id="t">Settings</h2></dialog>
</body>
</html>`;
    const report = auditHtmlBundle(combinedHtml, { requireSettingsDialog: true });
    assert.equal(report.ok, true, JSON.stringify(report.issues, null, 2));
    assert.ok(report.definedTokens.includes("--ui-tooltip-kbd-bg"));
  });

  it("accepts runtime-mounted createSettingsDialog bundles when requireSettingsDialog is true", async () => {
    const distDir = resolve(import.meta.dirname, "..", "dist");
    const tokensCss = await readFile(join(distDir, "tokens.css"), "utf8");
    const primitivesCss = await readFile(join(distDir, "primitives.css"), "utf8");

    // No static <dialog> tag; dialog is mounted at runtime by bundled createSettingsDialog JS
    const runtimeDialogHtml = `<!doctype html>
<html lang="en" data-theme="light">
<head>
  <meta charset="utf-8" />
  <style>${tokensCss}\n${primitivesCss}</style>
</head>
<body>
  <div class="kit-app"><main class="kit-zone-stage"></main></div>
  <script>(()=>{const d=document.createElement("dialog");d.className="kit-settings-dialog";d.setAttribute("closedby","any");d.setAttribute("aria-labelledby","t");document.body.appendChild(d)})();</script>
</body>
</html>`;
    const okReport = auditHtmlBundle(runtimeDialogHtml, {
      requireSettingsDialog: true,
    });
    assert.equal(okReport.ok, true, JSON.stringify(okReport.issues, null, 2));

    // Bundle with NO static <dialog> and NO runtime settings dialog MUST still fail when requireSettingsDialog is true
    const noDialogHtml = runtimeDialogHtml.replace(
      /<script>[\s\S]*?<\/script>/,
      `<script>console.log("no dialog");</script>`,
    );
    const missingReport = auditHtmlBundle(noDialogHtml, {
      requireSettingsDialog: true,
    });
    assert.equal(missingReport.ok, false);
    assert.ok(missingReport.issues.some((i) => i.code === "MISSING_SETTINGS_DIALOG"));

    // Static <dialog> missing closedby="any" MUST still fail even if a script exists
    const badStaticDialogHtml = runtimeDialogHtml.replace(
      "</body>",
      `<dialog class="extra"></dialog></body>`,
    );
    const badStaticReport = auditHtmlBundle(badStaticDialogHtml, {
      requireSettingsDialog: true,
    });
    assert.equal(badStaticReport.ok, false);
    assert.ok(badStaticReport.issues.some((i) => i.code === "INVALID_SETTINGS_DIALOG"));
  });
});
