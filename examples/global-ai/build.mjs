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

import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import * as esbuild from "esbuild";

const ROOT = import.meta.dirname;
const MAX_BUNDLE_BYTES = 10 * 1024 * 1024;
const require = createRequire(import.meta.url);

const tokensCssPath = require.resolve("@danicat/mcp-app-kit-ui/tokens.css");
const primitivesCssPath = require.resolve("@danicat/mcp-app-kit-ui/primitives.css");
const authSetupCssPath = require.resolve("@danicat/mcp-app-kit-ui/auth-setup.css");
const appCssPath = resolve(ROOT, "src/styles.css");
const entryPath = resolve(ROOT, "src/app.ts");
const outPath = resolve(ROOT, "app.html");

const tokensCss = readFileSync(tokensCssPath, "utf8");
const primitivesCss = readFileSync(primitivesCssPath, "utf8");
const authSetupCss = readFileSync(authSetupCssPath, "utf8");
const appCss = readFileSync(appCssPath, "utf8");

const bundle = await esbuild.build({
  entryPoints: [entryPath],
  bundle: true,
  format: "iife",
  platform: "browser",
  target: ["es2022"],
  minify: true,
  write: false,
});

if (bundle.outputFiles.length !== 1) {
  throw new Error(`Expected 1 esbuild output file, got ${bundle.outputFiles.length}`);
}

const jsCode = bundle.outputFiles[0].text.replace(/<\/script/gi, "<\\/script");
const cssCode = [tokensCss, primitivesCss, authSetupCss, appCss]
  .join("\n\n")
  .replace(/<\/style/gi, "<\\/style");

const html = `<!doctype html>
<!--
  Copyright 2026 Daniela Petruzalek

  Licensed under the Apache License, Version 2.0 (the "License");
  you may not use this file except in compliance with the License.
  You may obtain a copy of the License at

      http://www.apache.org/licenses/LICENSE-2.0

  Unless required by applicable law or agreed to in writing, software
  distributed under the License is distributed on an "AS IS" BASIS,
  WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
  See the License for the specific language governing permissions and
  limitations under the License.
-->
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="color-scheme" content="light dark" />
  <title>Global AI Example</title>
  <style>
${cssCode}
  </style>
</head>
<body>
  <div class="kit-app">
    <header class="kit-zone-header">
      <div class="kit-zone-header-title">
        <svg class="kit-icon" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <rect x="3" y="3" width="7" height="7" rx="1"></rect>
          <rect x="14" y="3" width="7" height="7" rx="1"></rect>
          <rect x="3" y="14" width="7" height="7" rx="1"></rect>
          <rect x="14" y="14" width="7" height="7" rx="1"></rect>
        </svg>
        <span>Global AI Workspace</span>
      </div>
      <div class="kit-zone-header-actions">
        <span id="header-auth-pill" class="kit-pill kit-pill-warning">Not configured</span>
        <button type="button" id="open-settings-btn" class="kit-btn kit-btn-ghost kit-btn-icon" data-kit-settings-trigger="true" data-kit-tooltip="Settings" data-kit-tooltip-kbd="⌘," aria-label="Settings">
          <svg class="kit-icon" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <circle cx="12" cy="12" r="3"></circle>
            <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.08a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51h.08a1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.08a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"></path>
          </svg>
        </button>
      </div>
    </header>

    <main class="kit-zone-stage">
      <section id="workspace-view" class="workspace-shell" aria-label="Workspace">
        <div class="workspace-card">
          <div class="workspace-card-header">
            <div class="workspace-card-heading">
              <h2 class="workspace-card-title">App AI</h2>
              <p id="workspace-auth-summary" class="workspace-card-subtitle">App AI is optional. Configure Google Cloud or a Gemini API key whenever you run an App AI feature.</p>
            </div>
            <button type="button" id="btn-workspace-settings" class="kit-btn">Settings</button>
          </div>
        </div>

        <div class="workspace-card">
          <div class="workspace-card-header">
            <h2 class="workspace-card-title">Background Job Runner</h2>
            <span id="job-state-pill" class="kit-pill kit-pill-neutral">Idle</span>
          </div>

          <div class="job-controls">
            <div class="kit-field">
              <label class="kit-label" for="job-task-input">Task description</label>
              <input id="job-task-input" class="kit-input" type="text" value="Summarize workspace insights" autocomplete="off" />
            </div>
            <div class="job-control-buttons">
              <button type="button" id="btn-new-task" class="kit-btn" data-kit-tooltip="Create a new background task">
                <svg class="kit-icon" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <line x1="12" y1="5" x2="12" y2="19"></line>
                  <line x1="5" y1="12" x2="19" y2="12"></line>
                </svg>
                <span>New Task</span>
              </button>
              <button type="button" id="btn-start-job" class="kit-btn kit-btn-primary">
                <svg class="kit-icon" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <polygon points="6 4 20 12 6 20 6 4"></polygon>
                </svg>
                <span>Start Job</span>
              </button>
              <button type="button" id="btn-cancel-job" class="kit-btn" disabled>
                <svg class="kit-icon" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <rect x="6" y="6" width="12" height="12" rx="1"></rect>
                </svg>
                <span>Cancel</span>
              </button>
            </div>
          </div>

          <div id="job-feedback" class="kit-status" role="status" aria-live="polite" hidden></div>

          <div class="job-meta">
            <span id="job-id-label">No job selected</span>
            <span id="job-log-count">0 lines</span>
          </div>

          <pre id="job-log-viewer" class="kit-code job-log-viewer" aria-live="polite">Select Start Job to run a cancellable background task and stream its logs here.</pre>

          <div id="recent-jobs-section" class="kit-field" hidden>
            <span class="kit-label">Recent jobs</span>
            <div id="recent-jobs-list" class="job-history"></div>
          </div>
        </div>
      </section>
    </main>
  </div>

  <script>${jsCode}</script>
</body>
</html>
`;

const byteSize = Buffer.byteLength(html, "utf8");
if (byteSize > MAX_BUNDLE_BYTES) {
  throw new Error(`Built app.html (${byteSize} bytes) exceeds 10 MiB limit.`);
}

writeFileSync(outPath, html, "utf8");
console.log(`Built ${outPath} (${byteSize} bytes)`);
