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
<html lang="en" data-theme="light">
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
  <div class="kit-app">
    <!-- Zone 1: Header -->
    <header class="kit-zone-header">
      <div class="kit-zone-header-title">
        <svg class="kit-icon" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z" />
        </svg>
        <span id="workspace-title" class="sp-title-text">Sidepanel Example</span>
      </div>
      <div class="kit-zone-header-actions">
        <div id="worktree-indicator" class="kit-tooltip-anchor" hidden>
          <button
            id="worktree-btn"
            type="button"
            class="kit-btn kit-btn-ghost kit-btn-icon"
            aria-label="Linked worktree details"
            aria-describedby="worktree-tooltip"
          >
            <svg class="kit-icon" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <line x1="6" y1="3" x2="6" y2="15" />
              <circle cx="18" cy="6" r="3" />
              <circle cx="6" cy="18" r="3" />
              <path d="M18 9a9 9 0 0 1-9 9" />
            </svg>
          </button>
          <div id="worktree-tooltip" class="kit-tooltip" role="tooltip" hidden>Linked worktree</div>
        </div>
        <button
          id="refresh-btn"
          type="button"
          class="kit-btn kit-btn-ghost kit-btn-icon"
          aria-label="Refresh files"
          disabled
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
        >
          <svg class="kit-icon" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <circle cx="12" cy="12" r="3" />
            <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.01a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51h.01a1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.01a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
          </svg>
        </button>
      </div>
    </header>

    <!-- Zone 2: Local filter strip -->
    <div class="kit-zone-strip" role="search">
      <input
        id="filter-input"
        type="search"
        class="kit-input sp-strip-input"
        placeholder="Filter files..."
        aria-label="Filter files"
        disabled
      />
      <span id="file-count-pill" class="kit-pill kit-pill-neutral">Unbound</span>
    </div>

    <!-- Zone 3: Stage -->
    <main class="kit-zone-stage">
      <div id="unbound-mount"></div>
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
        <span id="dock-target" class="sp-dock-target">No file selected</span>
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
        disabled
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
