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
        { width: 420, height: 760 },
        { width: 720, height: 800 },
      ],
      themes: ["light", "dark"],
      interactions: [
        {
          name: "open New Task stacked form modal and verify Run immediately hint",
          click: "#btn-new-task",
          expectVisible: "dialog.kit-modal-dialog",
          expectText: "Run immediately",
        },
        {
          name: "verify Run immediately checkbox is unchecked by default inside New Task modal",
          click: ".kit-modal-title",
          expectVisible: "input.kit-modal-run-checkbox:not(:checked)",
        },
        {
          name: "cancel New Task form modal cleanly without starting a job",
          click: 'button[data-kit-modal-action="cancel"]',
          expectHidden: "dialog.kit-modal-dialog",
          expectVisible: "#workspace-view",
        },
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
          name: "verify App AI Model Picker card in form mode (zero presets, zero internal Save button)",
          click: 'section[data-kit-model-picker="true"] .kit-settings-card-title',
          expectVisible: 'section[data-kit-model-picker="true"][data-kit-model-mode="form"]',
          expectHidden: ".kit-model-preset-btn",
          expectText: "Custom model ID",
        },
        {
          name: "verify Custom model ID input and inline Test button are visible",
          click: "input.kit-model-input",
          expectVisible: 'button[data-kit-model-action="test"]',
          expectHidden: 'button[data-kit-model-action="save"]',
          expectText: "Test",
        },
        {
          name: "verify single sticky bottom Settings footer with disabled Save when clean",
          click: ".kit-model-default-hint",
          expectVisible: 'footer[data-kit-settings-footer="true"] button[data-kit-settings-action="save"]:disabled',
          expectText: "Save",
        },
        {
          name: "live-preview Dark theme enables bottom Save button",
          click: "#pref-theme-dark",
          expectVisible: 'footer[data-kit-settings-footer="true"] button[data-kit-settings-action="save"]:not(:disabled)',
        },
        {
          name: "Cancel while dirty opens Unsaved Changes discard prompt",
          click: 'footer[data-kit-settings-footer="true"] button[data-kit-settings-action="cancel"]',
          expectVisible: '[data-kit-settings-discard-prompt="true"]',
          expectText: "You have unsaved changes",
        },
        {
          name: "Discard changes closes Settings dialog and reverts live theme preview",
          click: 'button[data-kit-settings-discard-action="discard"]',
          expectHidden: "dialog.kit-settings-dialog[open]",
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

  it("supports connected App AI Model Test and Pattern A atomic Save over built-in mockHost RPC bridge", async () => {
    const requireBrowser = process.env.REQUIRE_BROWSER === "1";
    const testedModels = [];
    const savedModels = [];
    const result = await runSmokeChecks(APP_HTML_PATH, {
      requireBrowser,
      viewportWidths: [420, 720],
      themes: ["dark"],
      mockHost: {
        toolHandlers: {
          app_get_settings: () => ({
            configured: true,
            backend: "gemini_api",
            env_path: "/tmp/demo/.env",
            detail: "Gemini API key active.",
          }),
          app_get_preferences: () => ({
            defaults: { ai_model: "fake-model-alpha" },
            global: { ai_model: "fake-model-alpha" },
            effective: { ai_model: "fake-model-alpha" },
            workspace_bound: false,
          }),
          app_list_jobs: () => ({ jobs: [] }),
          test_ai_model: (args) => {
            testedModels.push(String(args.model));
            return {
              ok: true,
              model: args.model,
              latency_ms: 18,
              message: `Verified ${args.model} via mockHost (18 ms).`,
            };
          },
          save_ai_model: (args) => {
            savedModels.push(String(args.model));
            return {
              model: args.model,
              scope: args.scope ?? "global",
              preferences: {
                defaults: { ai_model: "fake-model-alpha" },
                global: { ai_model: args.model },
                effective: { ai_model: args.model },
                workspace_bound: false,
              },
            };
          },
        },
      },
      interactions: [
        {
          name: "open-settings-and-verify-slotted-model-picker-text",
          click: "#open-settings-btn",
          expectVisible: "dialog.kit-settings-dialog",
          expectText: "App AI Model",
        },
        {
          name: "run-live-test-model-over-mockHost",
          click: 'button[data-kit-model-action="test"]',
          expectVisible: 'div[data-kit-model-status="true"]',
          expectText: "Verified fake-model-alpha via mockHost",
        },
        {
          name: "change-theme-and-commit-via-single-bottom-save",
          click: "#pref-theme-light",
          expectVisible: 'footer[data-kit-settings-footer="true"] button[data-kit-settings-action="save"]:not(:disabled)',
        },
        {
          name: "click-bottom-save-closes-settings-and-shows-toast",
          click: 'footer[data-kit-settings-footer="true"] button[data-kit-settings-action="save"]',
          expectHidden: "dialog.kit-settings-dialog[open]",
          expectVisible: ".kit-toast",
          expectText: "Settings saved",
        },
      ],
    });

    assert.equal(result.ok, true, JSON.stringify(result.browser.details, null, 2));
    if (result.browser.status === "passed") {
      assert.deepEqual(testedModels, ["fake-model-alpha"]);
      assert.equal(savedModels.length, 0);
    }
  });
});
