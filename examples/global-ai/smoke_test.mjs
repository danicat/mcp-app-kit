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
import { resolve } from "node:path";
import { describe, it } from "node:test";
import { MAX_BUNDLE_BYTES, runSmokeChecks } from "@danicat/mcp-app-kit-ui/smoke";

const APP_HTML_PATH = resolve(import.meta.dirname, "app.html");

describe("global-ai example app.html smoke checks", () => {
  it("passes Tier 1 static audit and Tier 2 real-Chromium Light/Dark Shadow-DOM checks", async () => {
    const requireBrowser = process.env.REQUIRE_BROWSER === "1";
    const result = await runSmokeChecks(APP_HTML_PATH, {
      requireSettingsDialog: true,
      forbidLayeredKit: true,
      requireBrowser,
      viewports: [
        { width: 380, height: 760 },
        { width: 720, height: 800 },
      ],
      themes: ["light", "dark"],
      interactions: [
        {
          name: "clicking AI feature opens Lazy App AI Shadow-DOM dialog on demand",
          click: "#btn-start-job",
          expectVisible: "dialog.kit-auth-dialog",
          expectText: "Configure App AI",
        },
        {
          name: "switch to API Key tab inside Shadow DOM",
          click: "#kit-auth-tab-apikey",
          expectVisible: "#kit-auth-panel-apikey",
          expectText: "GEMINI_API_KEY=<your-api-key>",
        },
        {
          name: "switch back to Enterprise / ADC tab inside Shadow DOM",
          click: "#kit-auth-tab-enterprise",
          expectVisible: "#kit-auth-panel-enterprise",
          expectText: "Project ID",
        },
        {
          name: "dismiss Lazy App AI dialog back to non-AI workspace",
          click: ".kit-auth-header .kit-btn-ghost",
          expectHidden: "dialog.kit-auth-dialog",
          expectVisible: "#workspace-view",
        },
        {
          name: "open Shadow-DOM Settings dialog and verify App AI card",
          click: "#open-settings-btn",
          expectVisible: "dialog.kit-settings-dialog",
          expectText: "App AI",
        },
        {
          name: "toggle Dark theme preference control inside Settings body",
          click: "#pref-theme-dark",
          expectVisible: '#pref-theme-dark[aria-pressed="true"]',
        },
        {
          name: "close Settings dialog via visible Close button",
          click: 'button[aria-label="Close settings"]',
          expectHidden: "dialog.kit-settings-dialog",
        },
      ],
    });

    assert.equal(
      result.audit.ok,
      true,
      `Static audit failed:\n${JSON.stringify(result.audit.issues, null, 2)}`,
    );
    assert.equal(
      result.audit.issues.length,
      0,
      `Expected zero audit issues, got:\n${JSON.stringify(result.audit.issues, null, 2)}`,
    );
    assert.ok(result.audit.byteSize > 0 && result.audit.byteSize <= MAX_BUNDLE_BYTES);
    assert.equal(
      result.ok,
      true,
      `Smoke check failed:\n${result.browser.details.join("\n")}`,
    );

    if (requireBrowser) {
      assert.equal(
        result.browser.status,
        "passed",
        `Browser check did not pass: ${result.browser.details.join("; ")}`,
      );
      assert.equal(result.browser.executed, true);
      assert.equal(result.browser.kind, "playwright");
      assert.equal(result.browser.details.length, 0);
    } else {
      assert.ok(
        result.browser.status === "passed" || result.browser.status === "skipped",
        `Expected browser status "passed" or "skipped", got "${result.browser.status}": ${result.browser.details.join("; ")}`,
      );
      if (result.browser.status === "passed") {
        assert.equal(result.browser.executed, true);
        assert.equal(result.browser.kind, "playwright");
      } else {
        assert.equal(result.browser.executed, false);
        assert.equal(result.browser.kind, "none");
        assert.ok(result.browser.reason && result.browser.reason.length > 0);
      }
    }
  });
});
