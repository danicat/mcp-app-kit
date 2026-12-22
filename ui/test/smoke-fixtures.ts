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

/**
 * Clean unlayered tokens + primitives stylesheet (WCAG AA compliant in both Light and Dark themes)
 * shared by static audit and real-Chromium QA fixtures.
 */
export const CLEAN_UNLAYERED_CSS = `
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

export function buildHealthyCleanHtml(
  extraCss = "",
  extraBody = "",
  extraDialogBody = "",
): string {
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
export function buildShadowIsolatedHostileResetHtml(): string {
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
