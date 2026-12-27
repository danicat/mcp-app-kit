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
      viewportWidths: [380, 420, 720],
      themes: ["light", "dark"],
      interactions: [
        {
          name: "scratchpad-save-preview",
          click: "#scratch-save-btn",
          expectVisible: "#scratch-status",
          expectText: "local preview",
        },
        {
          name: "open-settings-dialog-with-clean-disabled-save",
          click: "#settings-btn",
          expectVisible: 'footer[data-kit-settings-footer="true"] button[data-kit-settings-action="save"]:disabled',
          expectText: "Save",
        },
        {
          name: "toggle-toolbar-layout-scroll-enables-save",
          click: '[data-layout-option="scroll"]',
          expectVisible: 'footer[data-kit-settings-footer="true"] button[data-kit-settings-action="save"]:not(:disabled)',
        },
        {
          name: "cancel-dirty-settings-shows-discard-prompt",
          click: 'footer[data-kit-settings-footer="true"] button[data-kit-settings-action="cancel"]',
          expectVisible: '[data-kit-settings-discard-prompt="true"]',
          expectText: "You have unsaved changes",
        },
        {
          name: "discard-changes-reverts-toolbar-layout-to-wrap",
          click: 'button[data-kit-settings-discard-action="discard"]',
          expectHidden: "dialog.kit-settings-dialog[open]",
          expectVisible: '.kit-toolbar[data-layout="wrap"]',
        },
        {
          name: "reopen-settings-dialog-to-save-scroll-layout",
          click: "#settings-btn",
          expectVisible: "dialog.kit-settings-dialog[open]",
        },
        {
          name: "select-scroll-layout-for-atomic-save",
          click: '[data-layout-option="scroll"]',
          expectVisible: 'footer[data-kit-settings-footer="true"] button[data-kit-settings-action="save"]:not(:disabled)',
        },
        {
          name: "save-settings-commits-scroll-layout-and-shows-toast",
          click: 'footer[data-kit-settings-footer="true"] button[data-kit-settings-action="save"]',
          expectHidden: "dialog.kit-settings-dialog[open]",
          expectVisible: ".kit-toast-success",
          expectText: "Settings saved",
        },
        {
          name: "verify-committed-scroll-layout-after-save",
          click: "#scratch-editor",
          expectVisible: '.kit-toolbar[data-layout="scroll"]',
        },
        {
          name: "open-file-picker-dialog",
          click: '[data-kit-file-action="open"]',
          expectVisible: "dialog.kit-file-picker-dialog[open]",
          expectText: "Open File",
        },
        {
          name: "close-file-picker-dialog",
          click: '[aria-label="Close file picker"]',
          expectHidden: "dialog.kit-file-picker-dialog[open]",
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

  it("supports connected File Picker traversal over built-in mockHost RPC bridge", async () => {
    const requireBrowser = process.env.REQUIRE_BROWSER === "1";
    const listedDirs = [];
    const report = await runSmokeChecks(APP_HTML, {
      requireBrowser,
      viewportWidths: [720],
      themes: ["dark"],
      mockHost: {
        toolHandlers: {
          list_picker_dir: (args) => {
            listedDirs.push(args.dir ?? null);
            return {
              current_dir: "/home/demo",
              parent_dir: "",
              root_label: "Home ($HOME)",
              entries: [
                { name: "roadmap.md", path: "/home/demo/roadmap.md", kind: "file", size: 42 },
              ],
            };
          },
          open_picker_file: (args) => ({
            path: args.path,
            name: "roadmap.md",
            content: "# Connected Mock Host\nLoaded cleanly via mockHost RPC.",
          }),
        },
      },
      interactions: [
        {
          name: "open-connected-file-picker",
          click: '[data-kit-file-action="open"]',
          expectVisible: "dialog.kit-file-picker-dialog[open]",
          expectText: "roadmap.md",
        },
        {
          name: "close-connected-file-picker",
          click: '[aria-label="Close file picker"]',
          expectHidden: "dialog.kit-file-picker-dialog[open]",
        },
      ],
    });

    assert.equal(report.ok, true, JSON.stringify(report.browser.details, null, 2));
    if (report.browser.status === "passed") {
      assert.ok(listedDirs.length >= 1, "Expected mockHost list_picker_dir to be invoked");
    }
  });
});
