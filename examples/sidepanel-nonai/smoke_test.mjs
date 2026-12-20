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
import { runSmokeChecks } from "@danicat/mcp-app-kit-ui/smoke";

const APP_HTML = resolve(import.meta.dirname, "app.html");

describe("sidepanel-nonai app.html smoke checks", () => {
  it("passes Tier 1 static audit and fail-closed Tier 2 real-Chromium verification", async () => {
    const requireBrowser = process.env.REQUIRE_BROWSER === "1";
    const report = await runSmokeChecks(APP_HTML, {
      requireBrowser,
      requireKitTokens: true,
      requireContainerQueries: true,
      requireThemeRules: true,
      viewportWidths: [380, 720],
      themes: ["light", "dark"],
      interactions: [
        {
          name: "scratchpad-save-preview",
          click: "#scratch-save-btn",
          expectVisible: "#scratch-status",
          expectText: "local preview",
        },
      ],
    });

    assert.equal(report.ok, true, JSON.stringify(report, null, 2));
    assert.equal(report.audit.ok, true, JSON.stringify(report.audit.issues, null, 2));
    assert.equal(report.audit.issues.length, 0, JSON.stringify(report.audit.issues, null, 2));

    if (requireBrowser) {
      assert.equal(
        report.browser.status,
        "passed",
        `Expected browser.status="passed" under REQUIRE_BROWSER=1: ${report.browser.details.join("; ")}`,
      );
      assert.equal(report.browser.executed, true);
      assert.equal(report.browser.kind, "playwright");
      return;
    }

    assert.ok(
      report.browser.status === "passed" || report.browser.status === "skipped",
      `Unexpected browser.status=${report.browser.status}: ${report.browser.details.join("; ")}`,
    );
    if (report.browser.status === "passed") {
      assert.equal(report.browser.executed, true);
      assert.equal(report.browser.kind, "playwright");
    } else {
      assert.equal(report.browser.executed, false);
      assert.equal(report.browser.kind, "none");
      assert.ok(report.browser.reason && report.browser.reason.length > 0);
    }
  });
});
