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

import { readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import * as esbuild from "esbuild";
import { auditHtmlBundle } from "@danicat/mcp-app-kit-ui/smoke";

const require = createRequire(import.meta.url);
const ROOT = import.meta.dirname;

const tokensCssPath = require.resolve("@danicat/mcp-app-kit-ui/tokens.css");
const primitivesCssPath = require.resolve("@danicat/mcp-app-kit-ui/primitives.css");
const appCssPath = resolve(ROOT, "src", "app.css");
const appEntryPath = resolve(ROOT, "src", "app.ts");
const outHtmlPath = resolve(ROOT, "app.html");

const [tokensCss, primitivesCss, appCss, bundleResult] = await Promise.all([
  readFile(tokensCssPath, "utf8"),
  readFile(primitivesCssPath, "utf8"),
  readFile(appCssPath, "utf8"),
  esbuild.build({
    entryPoints: [appEntryPath],
    bundle: true,
    format: "iife",
    platform: "browser",
    target: ["es2022"],
    minify: true,
    write: false,
    legalComments: "none",
  }),
]);

const outputFile = bundleResult.outputFiles?.[0];
if (!outputFile) {
  throw new Error("esbuild produced no JavaScript bundle output.");
}

// Escape closing script tags inside JS literals so inline <script> never terminates early.
const bundledJs = outputFile.text.replace(/<\/script/gi, "<\\/script");
const combinedCss = [tokensCss.trim(), primitivesCss.trim(), appCss.trim()].join("\n\n");

const html = `<!--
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
<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="color-scheme" content="light dark" />
  <title>Sidepanel Example</title>
  <style>
${combinedCss}
  </style>
</head>
<body>
  <div id="app-shell" class="kit-app">
    <!-- Zone 1: Header -->
    <header class="kit-zone-header">
      <div class="kit-zone-header-title">
        <svg class="kit-icon" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z" />
        </svg>
        <span id="workspace-title" class="sp-title-text">Sidepanel Example</span>
      </div>
      <div class="kit-zone-header-actions">
        <div id="bind-control-mount" class="sp-bind-mount"></div>
        <button
          id="refresh-btn"
          type="button"
          class="kit-btn kit-btn-ghost kit-btn-icon"
          aria-label="Refresh files"
          hidden
        >
          <svg class="kit-icon" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M21 12a9 9 0 1 1-2.64-6.36" />
            <polyline points="21 3 21 9 15 9" />
          </svg>
        </button>
        <button
          id="settings-btn"
          type="button"
          class="kit-btn kit-btn-ghost kit-btn-icon"
          aria-label="Settings"
          data-kit-settings-trigger="true"
        >
          <svg class="kit-icon" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <circle cx="12" cy="12" r="3" />
            <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.01a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51h.01a1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.01a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
          </svg>
        </button>
      </div>
    </header>

    <!-- Full-width inline bind rejection & recovery notice banner slots -->
    <div id="bind-error-slot" class="sp-bind-error-slot" hidden></div>
    <div id="notice-banner-mount"></div>

    <!-- Zone 2: Context strip (Scratchpad resource pill when unbound; Filter strip when bound) -->
    <div class="kit-zone-strip">
      <div id="scratch-strip" class="sp-strip-row sp-scratch-strip">
        <span id="scratch-uri-pill" class="kit-pill kit-pill-neutral sp-uri-pill" title="Scratchpad MCP resource URI">
          <span id="scratch-uri-text" class="sp-uri-text">sidepanel://scratch/local/notes.md</span>
        </span>
        <span id="scratch-state-pill" class="kit-pill kit-pill-success">Scratchpad</span>
      </div>
      <div id="bound-strip" class="sp-strip-row" role="search" hidden>
        <input
          id="filter-input"
          type="search"
          class="kit-input sp-strip-input"
          placeholder="Filter files..."
          aria-label="Filter files"
        />
        <span id="file-count-pill" class="kit-pill kit-pill-success">0 items</span>
      </div>
    </div>

    <!-- Zone 3: Stage -->
    <main class="kit-zone-stage">
      <!-- Unbound mode: Immediately usable isolated Scratchpad editor -->
      <section id="scratch-view" class="sp-scratch-view" aria-label="Scratchpad editor">
        <div class="sp-scratch-header">
          <div class="sp-scratch-heading">
            <svg class="kit-icon" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
              <polyline points="14 2 14 8 20 8" />
              <line x1="8" y1="13" x2="16" y2="13" />
              <line x1="8" y1="17" x2="13" y2="17" />
            </svg>
            <h2 id="scratch-file-title" class="sp-scratch-title">notes.md</h2>
          </div>
          <div class="sp-scratch-actions">
            <button id="scratch-save-btn" type="button" class="kit-btn kit-btn-primary">
              <svg class="kit-icon" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z" />
                <polyline points="17 21 17 13 7 13 7 21" />
                <polyline points="7 3 7 8 15 8" />
              </svg>
              Save
            </button>
          </div>
        </div>
        <div id="scratch-status" class="kit-status kit-status-info" role="status" hidden></div>
        <textarea
          id="scratch-editor"
          class="kit-input sp-scratch-editor"
          aria-label="Scratchpad notes"
          placeholder="Write Markdown notes here..."
          spellcheck="true"
        ></textarea>
        <div class="sp-scratch-footer">
          <span id="scratch-stats">0 words · 0 chars</span>
          <span>Isolated session scratchpad</span>
        </div>
      </section>

      <!-- Bound mode: Workspace file browser -->
      <section id="bound-view" hidden>
        <div class="sp-path-bar">
          <span id="current-path" class="sp-breadcrumb">/</span>
          <button id="up-btn" type="button" class="kit-btn" hidden>
            <svg class="kit-icon" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <polyline points="15 18 9 12 15 6" />
            </svg>
            Up
          </button>
        </div>
        <div id="stage-status" class="kit-status kit-status-error" role="status" hidden></div>
        <ul id="file-list" class="sp-file-list" role="listbox" aria-label="Workspace files"></ul>
        <p id="empty-state" class="sp-empty" hidden>No matching files in this folder.</p>
      </section>
    </main>

    <!-- Zone 4: Agent Dock -->
    <footer class="kit-zone-dock" aria-label="Agent Dock">
      <div class="sp-dock-row">
        <span id="dock-target" class="sp-dock-target">sidepanel://scratch/local/notes.md</span>
        <div class="sp-dock-actions">
          <button id="dock-attach-btn" type="button" class="kit-btn" disabled>
            <svg class="kit-icon" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48" />
            </svg>
            Attach
          </button>
          <button id="dock-send-btn" type="button" class="kit-btn kit-btn-primary" disabled>
            <svg class="kit-icon" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <line x1="22" y1="2" x2="11" y2="13" />
              <polygon points="22 2 15 22 11 13 2 9 22 2" />
            </svg>
            Send
          </button>
        </div>
      </div>
      <input
        id="dock-note"
        type="text"
        class="kit-input"
        placeholder="Add an optional note for your assistant..."
        aria-label="Note for assistant"
      />
      <div id="dock-feedback" class="kit-status kit-status-info" role="status" hidden></div>
    </footer>
  </div>

  <script>${bundledJs}</script>
</body>
</html>
`;

const audit = auditHtmlBundle(html, {
  requireKitTokens: true,
  requireContainerQueries: true,
  requireThemeRules: true,
});
if (!audit.ok) {
  throw new Error(`Built app.html failed static audit:\n${JSON.stringify(audit.issues, null, 2)}`);
}

await writeFile(outHtmlPath, html, "utf8");
console.log(`Built ${outHtmlPath} (${audit.byteSize} bytes, ${audit.issues.length} audit issues)`);
