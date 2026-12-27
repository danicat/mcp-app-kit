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
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import type { Frame, Page } from "playwright-core";
import {
  auditHtmlBundle,
  compositeRgba,
  computeContrastRatio,
  createMockHostResponder,
  normalizeMockToolResult,
  parseCssColor,
  type PlaywrightFrameLike,
  type PlaywrightPageLike,
  runContrastAudit,
  runHeadlessSmoke,
  runIsolatedScenarios,
  runSmokeChecks,
} from "../dist/smoke.js";

// Compile-time strict assignability check: real Playwright Page and Frame must satisfy
// PlaywrightPageLike / PlaywrightFrameLike without casts.
function _verifyPlaywrightAssignability(page: Page, frame: Frame): void {
  const _pageAsPage: PlaywrightPageLike = page;
  const _pageAsFrame: PlaywrightFrameLike = page;
  const _frameAsFrame: PlaywrightFrameLike = frame;
  void _pageAsPage;
  void _pageAsFrame;
  void _frameAsFrame;
}
void _verifyPlaywrightAssignability;
import { parseSmokeCliArgs } from "../dist/smoke-cli.js";
import {
  buildHealthyCleanHtml,
  buildShadowIsolatedHostileResetHtml,
} from "./smoke-fixtures.ts";

describe("smoke-audit (zero-browser unit tests)", () => {
  it("passes single-pass static audit on unlayered bundles and flags @layer kit", () => {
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

  it("flags <a download> as DOWNLOAD_ATTR_SWALLOWED warning and parses CLI flags", () => {
    const html = buildHealthyCleanHtml("", `<a href="blob:123" download="sketch.png">Export</a>`);
    const report = auditHtmlBundle(html);
    assert.equal(
      report.issues.some(
        (i) => i.code === "DOWNLOAD_ATTR_SWALLOWED" && i.severity === "warning",
      ),
      true,
      `Expected DOWNLOAD_ATTR_SWALLOWED warning, got: ${JSON.stringify(report.issues)}`,
    );

    const parsed = parseSmokeCliArgs([
      "--html",
      "/tmp/app.html",
      "--screenshots-dir",
      "/tmp/shots",
      "--video-dir",
      "/tmp/videos",
      "--video-format",
      "webm",
      "--prefix",
      "cli",
      "--require-browser",
      "--json",
    ]);
    assert.equal(parsed.htmlPath, "/tmp/app.html");
    assert.equal(parsed.screenshotsDir, "/tmp/shots");
    assert.equal(parsed.videoDir, "/tmp/videos");
    assert.equal(parsed.videoFormat, "webm");
    assert.equal(parsed.prefix, "cli");
    assert.equal(parsed.requireBrowser, true);
    assert.equal(parsed.json, true);
  });

  it("parses RGBA/CSS4 colors, composites translucency accurately, and fails closed by default in runContrastAudit", async () => {
    const darkBg = parseCssColor("#16181f");
    const lightFg = parseCssColor("#eaeff7");
    assert.ok(computeContrastRatio(lightFg, darkBg) > 15, "Expected high contrast for #eaeff7 on #16181f");

    const purpleBg = parseCssColor("#4c3563");
    const darkText = parseCssColor("#111111");
    assert.equal(Number(computeContrastRatio(darkText, purpleBg).toFixed(2)), 1.8);

    // Translucent RGBA foreground composited over dark background drops below 4.5:1
    const translucentText = parseCssColor("rgba(234, 239, 247, 0.35)");
    const blended = compositeRgba(translucentText, darkBg);
    assert.ok(Math.round(blended.r) > 90 && Math.round(blended.r) < 105);
    assert.ok(
      computeContrastRatio(translucentText, darkBg) < 4.5,
      `Expected translucent text ratio < 4.5, got ${computeContrastRatio(translucentText, darkBg)}`,
    );

    // CSS Color 4 slash alpha + percentage + color(srgb ...)
    const slashRgba = parseCssColor("rgb(255 255 255 / 50%)");
    assert.equal(slashRgba.r, 255);
    assert.equal(slashRgba.a, 0.5);
    const srgb = parseCssColor("color(srgb 1 0.5 0 / 0.25)");
    assert.equal(srgb.r, 255);
    assert.equal(Math.round(srgb.g), 128);
    assert.equal(srgb.a, 0.25);

    // Fail-closed by default: runContrastAudit throws when executablePath is null even without requireBrowser: true
    const tmpDir = await mkdtemp(join(tmpdir(), "mcp-app-kit-contrast-failclosed-"));
    try {
      const htmlPath = join(tmpDir, "app.html");
      await writeFile(htmlPath, buildHealthyCleanHtml(), "utf8");
      await assert.rejects(
        () => runContrastAudit({ htmlPath, executablePath: null }),
        /Fail-closed contrast audit gate failed/i,
      );
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("normalizeMockToolResult synthesizes content without double-wrapping structuredContent or isError envelopes", () => {
    // Handler returning { structuredContent } without content must NOT double-wrap structuredContent
    const structuredOnly = normalizeMockToolResult({
      structuredContent: { items: ["a", "b"], total: 2 },
    });
    assert.deepEqual(structuredOnly.structuredContent, { items: ["a", "b"], total: 2 });
    assert.ok(Array.isArray(structuredOnly.content));
    assert.equal(
      (structuredOnly.content as Array<{ text: string }>)[0]?.text,
      JSON.stringify({ items: ["a", "b"], total: 2 }),
    );

    // Handler returning { isError: true, structuredContent } preserves both without double-wrapping
    const structuredError = normalizeMockToolResult({
      isError: true,
      structuredContent: { code: "E_AUTH", detail: "Missing token" },
    });
    assert.equal(structuredError.isError, true);
    assert.deepEqual(structuredError.structuredContent, {
      code: "E_AUTH",
      detail: "Missing token",
    });
    assert.ok(Array.isArray(structuredError.content));

    // Handler returning { isError: true } without structuredContent does not fabricate nested structuredContent
    const bareError = normalizeMockToolResult({ isError: true });
    assert.equal(bareError.isError, true);
    assert.equal("structuredContent" in bareError, false);
    assert.ok(Array.isArray(bareError.content));

    // Handler returning full MCP result with content array passes through unchanged
    const fullEnvelope = {
      content: [{ type: "text", text: "ok" }],
      structuredContent: { ok: true },
    };
    assert.strictEqual(normalizeMockToolResult(fullEnvelope), fullEnvelope);

    // Plain domain object wraps into both content and structuredContent
    const plain = normalizeMockToolResult({ workspace: "/repo/demo" });
    assert.deepEqual(plain.structuredContent, { workspace: "/repo/demo" });
    assert.deepEqual(plain.content, [
      { type: "text", text: JSON.stringify({ workspace: "/repo/demo" }) },
    ]);

    // Top-level array serializes to content text without invalid non-object structuredContent
    const arr = normalizeMockToolResult([1, 2]);
    assert.equal("structuredContent" in arr, false);
    assert.deepEqual(arr.content, [{ type: "text", text: "[1,2]" }]);
  });

  it("createMockHostResponder handles JSON-RPC lifecycle, custom handlers, theme updates, call recording, and fail-closed errors", async () => {
    let savedModel = "fake-model-alpha";
    const responder = createMockHostResponder({
      hostInfo: { name: "test-host", version: "1.0.0" },
      hostContext: { locale: "en-US" },
      theme: "dark",
      initialToolResult: { ready: true },
      toolHandlers: {
        save_ai_model: (args) => {
          savedModel = String(args.model);
          return { model: savedModel };
        },
        app_get_preferences: () => ({ effective: { ai_model: savedModel } }),
        custom_ping: (args) => ({ pong: args.msg ?? "ok" }),
      },
      resourceHandlers: {
        "app://notes": () => "hello notes",
      },
      onMessage: () => ({ isError: false }),
    });

    const initRes = await responder.handleMessage({
      jsonrpc: "2.0",
      id: 1,
      method: "ui/initialize",
      params: { protocolVersion: "2025-11-21" },
    });
    assert.equal((initRes?.reply?.result as Record<string, unknown>)?.protocolVersion, "2025-11-21");
    assert.deepEqual(
      (initRes?.reply?.result as Record<string, unknown>)?.hostInfo,
      { name: "test-host", version: "1.0.0" },
    );
    assert.deepEqual(
      ((initRes?.reply?.result as Record<string, unknown>)?.hostContext as Record<string, unknown>),
      { locale: "en-US", theme: "dark" },
    );

    const initializedRes = await responder.handleMessage({
      jsonrpc: "2.0",
      method: "ui/notifications/initialized",
    });
    assert.equal(initializedRes?.notifications?.length, 1);
    assert.equal(initializedRes?.notifications?.[0]?.method, "ui/notifications/tool-result");

    await responder.handleMessage({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name: "save_ai_model", arguments: { model: "fake-model-beta" } },
    });
    const prefsRes = await responder.handleMessage({
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { name: "app_get_preferences", arguments: {} },
    });
    assert.equal(
      (((prefsRes?.reply?.result as Record<string, unknown>)?.structuredContent as Record<string, unknown>)?.effective as Record<string, unknown>)?.ai_model,
      "fake-model-beta",
    );

    const customRes = await responder.handleMessage({
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: { name: "custom_ping", arguments: { msg: "hello" } },
    });
    assert.equal(
      ((customRes?.reply?.result as Record<string, unknown>)?.structuredContent as Record<string, unknown>)?.pong,
      "hello",
    );

    const resourceRes = await responder.handleMessage({
      jsonrpc: "2.0",
      id: 5,
      method: "resources/read",
      params: { uri: "app://notes" },
    });
    assert.equal(
      (((resourceRes?.reply?.result as Record<string, unknown>)?.contents as Array<Record<string, unknown>>)?.[0])?.text,
      "hello notes",
    );

    // Unknown tool returns isError: true (fail-closed)
    const missingToolRes = await responder.handleMessage({
      jsonrpc: "2.0",
      id: 6,
      method: "tools/call",
      params: { name: "does_not_exist", arguments: {} },
    });
    assert.equal((missingToolRes?.reply?.result as Record<string, unknown>)?.isError, true);

    // Unknown resource returns JSON-RPC error -32602 (fail-closed)
    const missingResourceRes = await responder.handleMessage({
      jsonrpc: "2.0",
      id: 7,
      method: "resources/read",
      params: { uri: "app://missing" },
    });
    assert.equal((missingResourceRes?.reply?.error as Record<string, unknown>)?.code, -32602);

    // Theme update applies to subsequent ui/initialize calls & call log can be inspected/reset
    responder.setTheme("light");
    const initLight = await responder.handleMessage({
      jsonrpc: "2.0",
      id: 8,
      method: "ui/initialize",
      params: {},
    });
    assert.equal(
      ((initLight?.reply?.result as Record<string, unknown>)?.hostContext as Record<string, unknown>)?.theme,
      "light",
    );
    assert.ok(responder.getCalls().some((c) => c.method === "tools/call" && c.toolName === "save_ai_model"));
    responder.resetCalls();
    assert.equal(responder.getCalls().length, 0);
  });

  it("runIsolatedScenarios fails closed by default when Chromium is unavailable", async () => {
    const tmpDir = await mkdtemp(join(tmpdir(), "mcp-app-kit-isolated-failclosed-"));
    try {
      const htmlPath = join(tmpDir, "app.html");
      await writeFile(htmlPath, buildHealthyCleanHtml(), "utf8");
      await assert.rejects(
        () =>
          runIsolatedScenarios({
            htmlPath,
            executablePath: null,
            scenarios: [{ name: "noop", run: async () => undefined }],
          }),
        /Fail-closed isolated scenario runner failed/i,
      );
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  });
});
