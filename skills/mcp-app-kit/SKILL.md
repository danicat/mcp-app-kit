---
name: mcp-app-kit
description: >
  Build, wire, distribute, and verify Go and TypeScript MCP Apps using
  github.com/danicat/mcp-app-kit and @danicat/mcp-app-kit-ui. Activate when
  implementing an MCP App's Go stdio server, UI primitives (folder switcher,
  file picker, settings, lazy App AI auth, model picker, toolbar, modals,
  tooltips, toasts), cross-platform launcher, or reusable GitHub Actions CI.
license: Apache-2.0
metadata:
  category: development
  tags: "mcp, mcp-apps, go, typescript, ui, launcher, ci"
  author: Daniela Petruzalek
  repository: https://github.com/danicat/mcp-app-kit
  version: "0.1.0"
---

# mcp-app-kit Engineering Guide

`mcp-app-kit` is a modular Go and TypeScript toolkit for local stdio MCP Apps (`ui://` views backed by `github.com/modelcontextprotocol/go-sdk` and `@modelcontextprotocol/ext-apps`). Compose only the packages you need; do not hand-roll primitives the kit already provides.

## Quick Install

- **Go module:** `go get github.com/danicat/mcp-app-kit`
- **TypeScript UI primitives (GitHub Release tarball):**
  `npm install https://github.com/danicat/mcp-app-kit/releases/download/v<VERSION>/mcp-app-kit-ui-<VERSION>.tgz`

## Problem-to-Primitive Routing Table

All Go imports below are rooted at `github.com/danicat/mcp-app-kit/...` and all UI imports at `@danicat/mcp-app-kit-ui/...`.

| Task | Go Package | TypeScript / CSS Subpath | Key Entry Points |
| :--- | :--- | :--- | :--- |
| **MCP UI tools, `ui://` HTML & stdio startup** | `mcpui`, `stdio` | `./theme`, `./tokens.css`, `./primitives.css` | `mcpui.AddAppTool`, `mcpui.AddUIResource`, `stdio.Parse`, `connectAndBindTheme` |
| **File picker (New / Open / Save As / Export)** | `pathguard` | `./file-picker` | `ResolveModeRead`, `ResolveModeWrite`, `WriteFileAtomic`, `createZone1FileActions`, `createFilePickerDialog` |
| **Path confinement & symlink protection** | `pathguard` | *(server-only)* | `OpenRoot`, `EnsureConfined`, `AssertNotPluginRoot`, `DefaultDenyPatterns` |
| **Folder Switcher (`$HOME`-confined) & worktree detection** | `pathguard`, `worktree`, `scratch` | `./folder-switcher`, `./file-picker`, `./notice-banner` | `ResolveHomeDir`, `mcpui.ValidateWorkspacePath`, `worktree.Detect`, `createFolderSwitcher`, `createFilePickerDialog` (`mode: "folder"`) |
| **Workspace-scoped unsaved drafts** | `drafts` | `./drafts` | `drafts.NewStore`, `filterDraftsForScope`, `showDraftRecoveryBanner` |
| **Two-tier settings (`General` / `This Workspace`)** | `settings` | `./settings`, `./settings-dialog` | `settings.NewStore`, `resolveEffectiveSettings`, `createSettingsDialog`, `renderWorkspaceOverrideIndicator` |
| **Lazy App AI auth & model picker** | `auth`, `auth/gemini` | `./auth-setup`, `./auth-setup.css`, `./model-picker` | `auth.RegisterAuthTools`, `gemini.NewProvider`, `gemini.TestModel`, `createConfigureAISupportDialog`, `ensureAIAuth`, `createModelSelector` |
| **Responsive toolbar, modals, tooltips & toasts** | *(UI-only)* | `./toolbar`, `./modal`, `./feedback` | `createResponsiveToolbar`, `createToolbarLayoutSetting`, `ModalStack`, `createFormModal`, `initKitTooltips`, `showToast` |
| **Background jobs & local binary HTTP transfer** | `jobs` | `./loopback` | `jobs.NewManager`, `fetchLoopback`, `LoopbackFetchError` |
| **Cross-platform binary launcher** | *(Node CLI)* | `distribution/bin/launch.mjs` | `bin/launch.config.json`, `distribution/scripts/sync-launcher.mjs`, `distribution/scripts/release.mjs` |
| **Reusable CI & releases** | *(Workflows)* | *(GitHub Actions)* | `.github/workflows/{ci-go,ci-node,release-go,release-node}.yml` |

## Critical Cross-Boundary Traps (Go + TS)

1. **Never use `<a download>` in sandboxed webviews.**
   MCP App iframes silently swallow browser downloads. Always route Open, Save, Save As, and Export through server-side MCP tools guarded by `pathguard` (`ResolveModeRead`/`ResolveModeWrite` + `WriteFileAtomic`) paired with the Shadow-DOM `createFilePickerDialog`, and return the real written path.

2. **Mount overlays strictly inside kit Shadow-DOM primitives.**
   Unlayered host or app CSS resets (such as `* { margin: 0; padding: 0 }`) collapse padding, break text contrast, dock `<dialog>` elements to the top-left corner, and break stacking order. Always use `createSettingsDialog`, `createConfigureAISupportDialog`, `createFilePickerDialog`, `createFormModal`, `ModalStack`, `initKitTooltips`, and `showToast` instead of raw light-DOM overlays or native `title` tooltips.

3. **Launch directly with the shared Folder Switcher and reject scratch workspaces.**
   Launch directly into the main UI with zero blocking Connect Workspace wall or `Preview` vs. `Bound` mode badge. Support an optional silent `workspace` parameter on `open_*` tools so chat-triggered launches open directly on the active repo or worktree, validate folder switches with `pathguard.Guard.ResolveHomeDir`, and reject scratch directories with `mcpui.ValidateWorkspacePath`.

4. **Never write mutable state into read-only `PLUGIN_ROOT`.**
   Plugin install directories may be read-only. Store `.env` credentials, cached binaries, scratch sessions, unbound drafts, and `General` settings under `PLUGIN_DATA` (resolved via `stdio.Parse` / `ResolveDataDir`), and store workspace overrides and drafts under `<workspace>/.<app>/`. Guard server writes with `pathguard.AssertNotPluginRoot`.

5. **Keep CI browser-free and verify UI visually.**
   Use `ci-go.yml` or `ci-node.yml` for fast Linux and Windows CI (`go vet`, `go test -race -count=1`, server/protocol tests, and HTML bundle existence checks). Verify visual layout, contrast, and themes directly in the MCP host rather than maintaining Playwright browser smoke harnesses.

6. **Never vendor `bin/launch.test.mjs` into consumer repositories.**
   Sync only `bin/launch.mjs` using `node distribution/scripts/sync-launcher.mjs <plugin-repo>`, and declare custom binary names or OS-scoped companions in `bin/launch.config.json`. Upstream `mcp-app-kit` owns and runs `distribution/bin/launch.test.mjs`; consumer repos verify SHA-256 drift in CI with `check-launcher: true`.

## Wire & Security Essentials

- **Keep secrets out of chat, CLI flags, and iframes:** `auth` reads `${PLUGIN_DATA}/.env` directly without mutating `os.Environ`. Never add password or API-key `<input>` fields in the UI.
- **Loopback binary transfer:** Bind strictly to `127.0.0.1` on an ephemeral port, require a per-session `Authorization: Bearer <token>` header, and set `Access-Control-Allow-Origin: *` without `Access-Control-Allow-Credentials` (never use an `Origin` allowlist, because sandboxed iframes send `Origin: null`).
- **Two-tier settings terminology:** Label embedded Gemini/Vertex capabilities **App AI** and the host conversation agent **Host AI**. Never use "Local AI" or "Local Fix".

## Reference Starters & Scope Boundary

Study the two runnable starters in this repository before wiring a new app from scratch:

- **`examples/sidepanel-nonai/`**: Non-AI side-panel (`aux_pane`) app demonstrating `pathguard`, `worktree`, `scratch`, `settings`, `mcpui`, `stdio`, `createFolderSwitcher`, `createFilePickerDialog`, and `createResponsiveToolbar`.
- **`examples/global-ai/`**: Full-page (`global`) AI app demonstrating lazy `auth` (`auth.StaticProvider` offline, swap-in ready for `auth/gemini`), `jobs`, `createConfigureAISupportDialog`, `createModelSelector`, `ModalStack`, `initKitTooltips`, and `showToast`.

**Boundary:** This skill covers `mcp-app-kit` code primitives, server/UI wiring, launcher distribution, and CI workflows. Product design, surface selection, visual hierarchy, and UX journey contracts belong in `design/mcp-app-design`.
