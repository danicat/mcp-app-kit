# mcp-app-kit

A modular Go and TypeScript reference toolkit for building [Model Context Protocol (MCP)](https://modelcontextprotocol.io) Apps: interactive `ui://` views backed by local stdio MCP servers, cross-platform distribution launchers, and reusable GitHub Actions workflows.

## Design Philosophy

- **Composable packages, zero framework lock-in.** There is no monolithic `NewApp()` wrapper. Import only the Go packages and TypeScript subpaths your app needs alongside the official `github.com/modelcontextprotocol/go-sdk` and `@modelcontextprotocol/ext-apps` SDKs.
- **Single root Go module, package-scoped cloud SDK imports.** All Go packages (including `auth/gemini`) ship in the single root module `github.com/danicat/mcp-app-kit`. Go only compiles imported packages, so non-AI apps never link `google.golang.org/genai`.
- **Fail fast, stay isolated.** File access is bounded by kernel-enforced `os.Root` and explicit denylists, credentials live in a per-plugin `.env` file without mutating process environment variables, and launchers never write into read-only plugin installation directories.

## Patterns: What, When, and Why

### 1. Surface Selection (`global` vs. `aux_pane` vs. Inline vs. `file`)

Pick one primary host surface per tool so each interaction matches how the user works:

| Surface | Entrypoint Config | When to Pick It |
| --- | --- | --- |
| **Global** | `entrypoints: [{ type: "global" }]` | Standalone full-page workspaces, multi-view dashboards, or cross-repository control planes that do not need side-by-side chat. |
| **Side Panel** | `entrypoints: [{ type: "aux_pane" }]` | Narrow persistent panes next to chat for iterative editing, live previews, or interactive tools paired with an active conversation. |
| **Inline** | No `entrypoints` (standard `ui://` tool) | Compact single-turn outputs embedded directly in chat, such as read-only summaries, charts, or one-shot confirmations. |
| **File Viewer** | `entrypoints: [{ type: "file", extensions: [...] }]` | Dedicated viewers or editors triggered when the user opens a file with a matching extension. |

**Why not mix surfaces:** Overloading one tool across incompatible layouts produces cramped full-page UIs in side panels or ambiguous routing when a file opens. `mcpui.ToolMeta` explicitly rejects combining `"file"` and `"aux_pane"` entrypoints on the same tool; keep file viewers on a separate tool.

### 2. Desktop-App Default: Zero Upfront Walls, Unbound `$HOME` Files & Agent-Callable Bind Rejection

MCP Apps behave like native desktop tools: **zero upfront blocking walls**. Never greet users with a blocking `Connect Workspace` screen or a mandatory first-launch AI authentication wall. Launch directly into the main workspace UI in one of two explicit unbound postures (`UnboundMode`):

- **`scratch-resource` (creative and drafting apps):** Every unbound `{}` launch creates a fresh, isolated session directory under `${PLUGIN_DATA}/scratch/<session-id>/` using Go's `scratch.Store` (exposed natively as `<appScheme>://scratch/{session}/{name}` MCP Resources and `resource_link` entries). Users can also open and save standalone loose files rooted under `$HOME` via `pathguard.Guard.ResolveModeRead` / `ResolveModeWrite` (strictly confined inside `$HOME`, denylist-checked, and `PLUGIN_ROOT`-protected), while bound mode stays strictly confined inside the active workspace so Git worktrees are never cross-contaminated. **Never use `<a download>`**: sandboxed MCP App webviews silently swallow browser downloads; always route saves through a server-side MCP tool and return the real written path.
- **`readonly-preview` (repo-dependent runners and previews):** Renders immediately in preview mode with repository-mutating controls disabled while unbound. Outbound chat envelopes formatted via `formatUnboundEnvelope` automatically prepend `UNBOUND_AGENT_SAFETY_NOTICE` so the **Host AI** never mutates workspace files during unbound exploration.

In both modes, mount `createWorkspaceBindControl` in Zone 1 as a non-mandatory VS Code-style toolbar control: a compact **Bind to Workspace** button when unbound, and a workspace/worktree pill (`repoName` or `repoName · branch`) when bound. Triggering a `bind_token` handshake locks `lockTarget` with `inert = true` and `aria-busy="true"` while displaying a Shadow-DOM-isolated lock overlay with a working **Cancel** button. If the conversation has no active workspace, the agent calls back with `bind_error` (handled in Go via `bind.Store.Fail` / `bind.FailBind`), waking `Wait` immediately with `*bind.RejectedError` so the UI unlocks right away and renders a clear inline error banner instead of spinning indefinitely.

### 3. Lazy App AI Auth & Canonical Terminology (**App AI** vs. **Host AI**)

Use consistent terminology across every Settings label, button, tooltip, and doc:

- **App AI:** Independent AI configured inside the app (Gemini Enterprise / ADC or Gemini API Key), managed under Settings (`⌘,`).
- **Host AI:** The host IDE's conversation agent, invoked via the Zone 4 Agent Dock (`Send` / `Attach`) with zero separate credentials.
- Never label embedded Gemini/Vertex capabilities as `"Local AI"`, `"Local Gemini"`, or `"Local Fix"` (avoids confusion with local/open-weights models).

AI-enabled apps open directly into their main UI in degraded non-AI mode so non-AI features work on frame 1. Mount `createConfigureAISupportDialog` and guard App AI triggers with `ensureAIAuth({ reason })`: if credentials are missing, the Shadow-DOM `<dialog closedby="any">` opens on demand and resolves to `null` if the user cancels back to non-AI mode.

### 4. Two-Tier Non-Secret Settings (`General` + `This Workspace`)

Persist UI/UX preferences (never secrets or tokens) using Go's `settings.Store` and `@danicat/mcp-app-kit-ui/settings`:

- **General (`global`):** Stored at `${PLUGIN_DATA}/settings.json`; applies across all sessions.
- **This Workspace (`workspace`):** Stored at `<workspace>/.<app>/settings.json` (gitignored, strictly when a workspace is bound); local keys override General keys (`defaults <- global <- workspace`) and can be reset per key back to General.
- Pass `scopes` to `createSettingsDialog` to render the Shadow-DOM **General / This Workspace** switcher (`This Workspace` automatically disables or hides while unbound) and pair preference rows with `renderWorkspaceOverrideIndicator`.

### 5. Shadow DOM Overlay Isolation & Fail-Closed Real-Browser Visual QA

Unlayered application CSS resets (such as `* { margin: 0; padding: 0 }`) beat CSS cascade layers (`@layer kit`), silently collapsing button padding, docking `<dialog>` modals to the top-left corner, and breaking contrast on shared overlays.

To keep shared chrome predictable inside any host app:

- **Shadow DOM isolation:** `createSettingsDialog`, `createConfigureAISupportView`, and the `createWorkspaceBindControl` lock overlay mount inside open Shadow DOM roots (`attachShadow({ mode: "open" })`) with embedded unlayered kit styles and `syncHostThemeAttribute`. They inherit `--color-*` and `--ui-*` CSS custom properties across the shadow boundary while staying immune to app-level resets.
- **Fast zero-browser CI by default + opt-in real-Chromium visual QA:** `@danicat/mcp-app-kit-ui/smoke` and the `mcp-app-kit-smoke` CLI separate fast static bundle verification (`auditHtmlBundle`, zero browser, runs on every CI push) from opt-in Playwright Chromium visual QA (`runSmokeChecks` / `runHeadlessSmoke` with `requireBrowser: true` / `--require-browser` / `REQUIRE_BROWSER=1`, run locally via `npm run qa:smoke` or opted into Linux-only CI via `ui-browser-smoke-cmd` in `ci-go.yml`). Real-browser checks assert `[hidden]` visibility, box-model padding and minimum control sizes, `<dialog>` centering and `Escape` dismissal, CSS transition settling (`waitForTransitions`), WCAG AA text contrast (`>= 4.5:1`, or `>= 3.0:1` for large text), interactive `[role="tab"]` panels, bottom-dock toast clearance, opaque `.kit-bind-*` tooltips, `420px` narrow-pane overflow/clipping, interactive control occlusion, and optional PNG visual sign-off artifacts via `--screenshots-dir`.

### 6. Local-IDE Loopback HTTP Transfer & `fetchLoopback()`

MCP tool results are JSON-encoded and capped (`1 MiB` for model-visible `mcpui.StructuredResult`). When an app transfers binary assets (images, audio, WASM, PSDs) or large local streams, serve them from a local loopback HTTP endpoint instead of stuffing base64 through MCP JSON-RPC:

- **Server security model:** Bind strictly to `127.0.0.1` on an ephemeral port, validate the `Host` header against loopback, require a per-session `Authorization: Bearer <token>` header on every request, and return `Access-Control-Allow-Origin: *` **without** `Access-Control-Allow-Credentials`. Never enforce an `Origin` allowlist: sandboxed MCP App iframes execute with an opaque `'null'` origin, which an `Origin` allowlist blocks.
- **Client transport:** Use `fetchLoopback()` from `@danicat/mcp-app-kit-ui/loopback` to attach the bearer token, enforce bounded timeouts (`15000ms` default), and translate network drops, timeouts, CORS errors, auth rejections (`401`/`403`), and HTTP errors into structured, plain-English `LoopbackFetchError` diagnostics (`causeKind`, `detail`, `recovery`) instead of bare `"Failed to fetch"`.

## Go Packages

Install the core module (Go 1.26+):

```bash
go get github.com/danicat/mcp-app-kit
```

| Package | Purpose | Key Exports |
| --- | --- | --- |
| `pathguard` | Workspace and `$HOME`-rooted standalone path boundaries, left-to-right symlink confinement, credential/OS denylists, `PLUGIN_ROOT` write protection, and Windows-safe atomic writes. | `New`, `Config`, `Guard` (`ResolveRoot`, `OpenRoot`, `ValidateLocal`, `ResolveRead`, `ResolveWrite`, `ResolveStandaloneRead`, `ResolveStandaloneWrite`, `ResolveModeRead`, `ResolveModeWrite`, `AssertNotPluginRoot`), `EnsureConfined`, `ErrOutsideRoot`, `DefaultDenyPatterns`, `WriteFileAtomic`, `WriteFileAtomicInRoot` |
| `worktree` | Primary and linked Git worktree detection via a single sanitized `git rev-parse` call, plus stable cross-worktree repository keys. | `Detect`, `RepoKey`, `Info`, `Kind` (`KindNone`, `KindPrimary`, `KindLinked`) |
| `bind` | Zero-dependency, bounded, concurrency-safe generic rendezvous store (`24..64` char URL-safe tokens aligned with `@danicat/mcp-app-kit-ui/bind`), including immediate agent-callable bind rejection and mechanical scratch-directory rejection. | `NewStore`, `NewStoreWithValidator`, `Store[T]` (`SetValidator`, `Fulfill`, `Fail`, `Wait`), `FailBind`, `RejectScratchWorkspace`, `RejectScratchPath`, `ValidateWorkspacePath`, `ErrRejected`, `ErrScratchWorkspace`, `RejectedError`, `DefaultRejectReason`, `Options`, `ValidateToken`, `MinTokenLen`, `MaxTokenLen` |
| `scratch` | Isolated per-session ephemeral scratch directories under `<DataDir>/scratch/<session-id>/` with `pathguard` confinement, mechanical scratch-path detection, TTL and session-count pruning, and native MCP Resource / `resource_link` exposure. | `NewStore`, `Store` (`BaseDir`, `RootDir`, `IsScratchPath`, `NewSession`, `WriteFile`, `ReadFile`, `ListFiles`, `DeleteSession`, `Prune`, `ValidateSessionID`, `URI`, `ParseURI`, `ResourceLink`, `RegisterResourceTemplate`), `RootDir`, `IsPathUnderRoot`, `IsScratchPath`, `ValidateWorkspaceDir`, `Options`, `Session`, `FileMeta`, `DefaultTTL`, `DefaultMaxSessions`, `ErrScratchPath`, `ErrInvalidSession`, `ErrInvalidScheme`, `ErrNotFound` |
| `drafts` | Workspace-scoped unsaved draft storage (`<workspace>/.<app>/drafts/` when bound, `<DataDir>/drafts/` when unbound) with strict isolation, `os.Root` reads, atomic `0600` writes, and `PLUGIN_ROOT` protection. | `NewStore`, `Store` (`Dir`, `Save`, `Load`, `List`, `Latest`, `Delete`, `Clear`), `Options`, `DraftMeta`, `Scope` (`ScopeUnbound`, `ScopeWorkspace`), `ErrNotFound` |
| `settings` | Two-tier non-secret UI/UX preference persistence: General (`<DataDir>/settings.json`) + optional workspace overrides (`<workspace>/.<app>/settings.json`) with `defaults <- global <- workspace` resolution and per-key reset. | `NewStore`, `Store` (`Load`, `Save`, `ResetWorkspaceKey`, `ResetWorkspace`, `GlobalPath`, `WorkspacePath`), `Options`, `Snapshot`, `Scope` (`ScopeGlobal`, `ScopeWorkspace`) |
| `mcpui` | MCP Apps metadata builders (including legacy `ui/resourceUri` backwards compatibility), UI capability gating, workspace-binding scratch guard, static and dynamic `ui://` HTML resource registration, and bounded/app-only tool results. | `ToolMeta`, `ResourceMeta`, `Bool`, `AddAppTool`, `AddUIResource`, `AddUIResourceFunc`, `HasUICapability`, `ValidateWorkspaceBinding`, `TextResult`, `ErrorResult`, `StructuredResult`, `AppStructuredResult` |
| `auth` | Isolated `<DataDir>/.env` credential store with monotonic snapshot revisions, secret-free status reporting, terminal setup CLI, and app-only settings tools. | `NewStore`, `Store`, `StoreOptions` (`EnvTemplate`, `OnReload`), `Snapshot` (`Revision`), `Provider`, `StaticProvider`, `ClassifyGemini`, `DefaultGeminiManagedKeys`, `RegisterAuthTools`, `RunSetupCLI` |
| `auth/gemini` | Google GenAI auth provider (`Vertex AI / ADC` and Gemini API keys), live `TestModel` verification, and secret-free error classification. | `NewProvider`, `NewClient`, `TestModel`, `ValidateModelID`, `ModelTestResult`, `ErrModelNotFound`, `ClassifyError`, `ErrRateLimited`, `WithHTTPClient`, `WithBaseURL`, `WithAPIVersion`, `WithProbeFunc`, `WithTestModelFunc` |
| `jobs` | Cancellable background job runner with bounded live log ring buffers, structured stage/progress/metadata reporting, log-free `List()` summaries, full-log `Status(id)`, bounded finished-job history, and `DefaultMaxConcurrent = 8`. | `NewManager`, `Manager` (`Start`, `Status`, `Cancel`, `List`, `Close`), `Reporter` (`ID`, `Log`, `Logf`, `SetStage`, `SetProgress`, `SetMeta`), `Snapshot`, `State`, `DefaultMaxConcurrent` |
| `stdio` | Stdio server bootstrap helpers: optional leading `Subcommand`, explicit empty `Args` handling, `--version`, `--data-dir` / `--data_dir`, `PLUGIN_DATA`, placeholder rejection, stderr-only `slog`, and shutdown signals. | `Parse`, `Config` (`Subcommand`, `Args`), `Runtime`, `ResolveDataDir`, `IsUnexpandedPlaceholder`, `SignalContext` |

### Key Package Behaviors

- **`pathguard`:** `ResolveRoot` canonicalizes and validates workspace directories, `OpenRoot` requires clean absolute paths without parent traversal and returns a kernel-enforced `*os.Root`, and `EnsureConfined` enforces left-to-right symlink confinement against one or more roots (`ErrOutsideRoot`). `DefaultDenyPatterns()` blocks credential directories (including `.ssh`, `.aws`, `.config/gcloud`, `AppData/Roaming/gcloud`, and `Library/Keychains`) and OS system paths (`/etc`, `/usr`, `/bin`, `/sbin`, `/Library`, `/System`, `/proc`, `/sys`, `C:/Windows`, plus conditional `/var` excluding macOS per-user temp directories `/var/folders` and `/private/var/folders`). `WriteFileAtomic` auto-creates missing parent directories (`0755`) before committing via a sibling temp file and rename.
- **`scratch`:** Creates `0700` per-session directories with cryptographically random URL-safe IDs, writes files atomically (`0600`) via `pathguard.WriteFileAtomic`, reads files strictly through `pathguard.OpenRoot` (`*os.Root`), and prunes expired or excess sessions (`DefaultTTL = 24h`, `DefaultMaxSessions = 32`). `RegisterResourceTemplate` serves `<appScheme>://scratch/{session}/{name}` over `resources/read` as `Text` for textual MIME types and raw `Blob` bytes for binary files, while `ResourceLink` emits standard MCP `resource_link` entries.
- **`auth`:** `Snapshot.Revision()` starts at `1` and increments monotonically whenever `.env` existence or any managed key value changes, invoking `StoreOptions.OnReload` outside the internal mutex so cached downstream clients stay consistent. `StoreOptions.EnvTemplate` writes custom initial `.env` contents verbatim in `InitEnvFile`. `auth.RegisterAuthTools` registers three app-only tools (`app_get_settings`, `app_configure_enterprise_auth`, `app_refresh_auth`), and `auth.RunSetupCLI` powers `<plugin> setup auth` (`--path`, `--check`, `--init`, `--enterprise`, with optional `--location`). API key users edit `${PLUGIN_DATA}/.env` directly rather than passing secrets through CLI flags, stdin, iframes, or chat, and `auth` never includes secrets in error messages.
- **`auth/gemini`:** `gemini.NewProvider` implements `auth.Provider` (`Classify` and `Probe`), exposes `NewClient(ctx, snap)` to build a `*genai.Client` directly from an `auth.Snapshot` without mutating `os.Environ`, and provides `TestModel(ctx, snap, modelID)` for zero-fallback live model checks. `ClassifyError` and `ErrRateLimited` map GenAI SDK, HTTP, and transport failures into secret-free category errors (wrapping `ErrRateLimited` on HTTP 429 / `RESOURCE_EXHAUSTED` and preserving `context.Canceled` and `context.DeadlineExceeded`).
- **`jobs`:** `Reporter` provides `ID()`, `SetStage`, `SetProgress` (clamped to `[0, 1]`), and `SetMeta` alongside `Log` and `Logf`. `Manager.List()` returns log-free summary snapshots ordered newest first (call `Status(id)` for full logs), capped at `DefaultMaxConcurrent = 8` running jobs by default.
- **`mcpui` and `stdio`:** `mcpui.ToolMeta` writes both `_meta.ui.resourceUri` and legacy `_meta["ui/resourceUri"]` when `ResourceURI` is set for backwards compatibility across MCP hosts, `mcpui.Bool` builds pointers for optional boolean metadata fields (`PrefersBorder`, `Scrollable`), `mcpui.AddUIResourceFunc` loads dynamic single-file HTML on each resource read, `mcpui.StructuredResult` enforces the `1 MiB` conversation-trajectory cap for model-visible tools, and `mcpui.AppStructuredResult` builds structured results without the `1 MiB` cap for `visibility: ["app"]` UI hydration tools. `stdio.Parse` accepts both `--data-dir` and `--data_dir` (including single-dash and `=` forms), strips an optional leading `Subcommand` (such as `"mcp"`) before flag parsing, and parses zero arguments without falling back to `os.Args[1:]` when given a non-nil empty `Args` slice (`[]string{}`).

## Frontend UI Primitives (`@danicat/mcp-app-kit-ui`)

The `ui/` directory packages `@danicat/mcp-app-kit-ui`, a zero-runtime-dependency TypeScript and CSS package with tree-shakeable subpath exports and an optional peer dependency on `@modelcontextprotocol/ext-apps`. Install directly from the GitHub Release tarball with zero npm registry authentication:

```bash
npm install https://github.com/danicat/mcp-app-kit/releases/download/v<VERSION>/mcp-app-kit-ui-<VERSION>.tgz
```

| Subpath | Purpose | Key Exports |
| --- | --- | --- |
| `@danicat/mcp-app-kit-ui` | Main browser barrel export (free of `smoke-audit` and Node smoke tooling). | Re-exports from `./theme`, `./bind`, `./auth-setup`, `./settings`, `./settings-dialog`, `./loopback`, `./notice-banner`, `./drafts`, `./modal`, `./feedback`, `./file-picker`, `./model-picker`, and `./toolbar` |
| `@danicat/mcp-app-kit-ui/tokens.css` | Accessible Light and Dark CSS custom properties (`:root { color-scheme: light dark; }`), Material Design 3 tonal dark elevation (`#16181f` -> `#1e212b` -> `#262a36` -> `#2e3342`), off-white text (`#eaeff7` / `#b4bfd0`), WCAG 2.2 SC 1.4.11 borders/icons (`--ui-border`, `--ui-icon`, `--ui-ring`), desaturated dark accent, and opaque inverse tooltip tokens. | `--ui-*` tokens |
| `@danicat/mcp-app-kit-ui/primitives.css` | Unlayered four-zone layout, container-query responsive rules, `[hidden] { display: none !important; }`, buttons, inputs, status banners, toolbar bind controls, responsive `Wrap`/`Scroll` toolbars, stacked modals, managed tooltips, non-clipping toasts, two-tier scope switcher, and `<dialog>` styling. | `.kit-*` classes |
| `@danicat/mcp-app-kit-ui/auth-setup.css` | Opt-in unlayered stylesheet for Configure App AI (also embedded automatically inside the Shadow DOM dialog/view), keeping non-AI bundles free of auth CSS. | `.kit-auth-*` classes |
| `@danicat/mcp-app-kit-ui/theme` | Applies host theme mode, style variables, and host font CSS strictly in `System` mode; isolates explicit `Light` and `Dark` overrides by stripping prior host inline `--color-*` variables and ignoring opposite-theme host updates; binds `hostcontextchanged`; mirrors `data-theme` onto Shadow DOM hosts. | `ThemePreference`, `applyTheme`, `applyHostContext`, `applyThemePreference`, `clearHostThemeVariables`, `connectAndBindTheme`, `ThemeBindingHandle`, `syncHostThemeAttribute` |
| `@danicat/mcp-app-kit-ui/bind` | Non-mandatory Zone 1 `Bind to Workspace` toolbar control with auto-mounted Zone 1 notice slot (`bind_error` rejections + `showDraftRecovery`), Shadow-DOM lock overlay (`inert` + Cancel), client-side `isScratchWorkspacePath` guard, unbound modes (`scratch-resource` / `readonly-preview`), `formatUnboundEnvelope`, `24..64` char URL-safe bind tokens, and sequential long-poll wait loop. | `UnboundMode`, `UNBOUND_AGENT_SAFETY_NOTICE`, `DEFAULT_BIND_REJECT_REASON`, `isScratchWorkspacePath`, `formatUnboundEnvelope`, `createWorkspaceBindControl`, `createConnectWorkspaceView`, `MIN_BIND_TOKEN_LEN`, `MAX_BIND_TOKEN_LEN`, `isValidBindToken`, `generateBindToken`, `formatConnectMessage`, `waitForBindToken`, `BindAbortedError`, `BindTimeoutError`, `BindRejectedError` |
| `@danicat/mcp-app-kit-ui/auth-setup` | Lazy **App AI** Shadow-DOM modal `<dialog closedby="any">` (`createConfigureAISupportDialog`, `openConfigureAISupport`, `ensureAIAuth`) and inline view (`createConfigureAISupportView`) with `Enterprise / ADC` and file-based `API Key` tabs (never blocking first launch and never rendering raw API key inputs). | `AuthSetupController`, `createConfigureAISupportDialog`, `openConfigureAISupport`, `ensureAIAuth`, `createConfigureAISupportView`, `API_KEY_ENV_SNIPPET` |
| `@danicat/mcp-app-kit-ui/settings` | Two-tier non-secret preference resolution (`defaults <- global <- workspace`), scoped reads, patches, and per-key workspace override reset helpers. | `resolveEffectiveSettings`, `getScopedSettingValue`, `isWorkspaceOverridden`, `applySettingsPatch`, `resetWorkspaceOverrideKey`, `SettingsScope`, `TwoTierSettingsSnapshot` |
| `@danicat/mcp-app-kit-ui/settings-dialog` | Shadow-DOM-isolated native `<dialog closedby="any">` Settings modal integrated with `ModalStack`, opt-in Pattern A transactional mode (single sticky bottom `Cancel` / `Save` footer strictly last, `setDirty`, unsaved-changes discard prompt on Escape/backdrop/Close/Cancel, live `themePreview` revert, toast footer clearance), optional two-tier `General` / `This Workspace` scope switcher, slotted `body`, `Cmd/Ctrl+,` shortcut, override indicator helper, and **App AI** status card. | `createSettingsDialog` (`shadowRoot`, `body`, `footer`, `setDirty`, `setSaveDisabled`, `previewTheme`, `revertThemePreview`, `save`, `requestClose`, `getScope`, `setScope`, `setWorkspaceBound`, `setAuthStatus`), `renderAIAuthCard`, `renderWorkspaceOverrideIndicator`, `attachDialogLightDismissFallback` |
| `@danicat/mcp-app-kit-ui/loopback` | Local loopback HTTP fetch helper with bearer token injection, bounded timeouts (`15000ms` default), and actionable plain-English error classification. | `fetchLoopback`, `LoopbackFetchError`, `LoopbackFetchCauseKind` |
| `@danicat/mcp-app-kit-ui/notice-banner` | Reusable non-intrusive inline toolbar banner (`info`, `warning`, `danger`, `success`) with right-aligned actions and Dismiss, sharing the bind-rejection visual language. | `createInlineNoticeBanner`, `InlineNoticeTone`, `InlineNoticeAction`, `InlineNoticeState`, `InlineNoticeBannerHandle` |
| `@danicat/mcp-app-kit-ui/drafts` | Workspace-scoped draft scope helpers (`unbound` vs `workspace`), strict cross-scope filter, and `showDraftRecoveryBanner` glue for `"Unsaved draft found"` notices. | `resolveDraftScope`, `formatWorkspaceDraftsDir`, `filterDraftsForScope`, `showDraftRecoveryBanner`, `DraftScope`, `DraftSummary`, `DraftRecoveryBannerCallbacks` |
| `@danicat/mcp-app-kit-ui/modal` | LIFO `ModalStack` (Escape / Cancel / backdrop click pops only the topmost modal) and standard Shadow-DOM form modal (`[Cancel] [Add / Save]` with dirty tracking in Edit mode and optional `Run immediately` checkbox defaulting to `false`). | `ModalStack`, `getDefaultModalStack`, `attachStackedDialogDismiss`, `createFormModal` |
| `@danicat/mcp-app-kit-ui/feedback` | Managed top-layer tooltip controller (immediate auto-dismiss on click, blur, scroll, modal open, or toast) and non-clipping scrollable top-layer toasts with action rows. | `initKitTooltips`, `dismissKitTooltips`, `KIT_DISMISS_TOOLTIPS_EVENT`, `createToastRegion`, `showToast` |
| `@danicat/mcp-app-kit-ui/file-picker` | Standard Zone 1 `New · Open · Save` icon button group, slash-boundary path wrapping (`<wbr>` after `/`), and server-backed Shadow-DOM `Open / Save As / Export` folder picker rooted in `$HOME` (unbound) or active workspace (bound) with zero `<a download>`. | `createZone1FileActions`, `createFilePickerDialog`, `formatPathWithSlashBreaks`, `splitPathBreakSegments` |
| `@danicat/mcp-app-kit-ui/model-picker` | Preset-free **App AI** model selector (`mode: "standalone" \| "form"`) with a single default hint, open free-text custom model ID input, two-tier `General` / `This Workspace` overrides, zero-fallback live `Test` gate before saving modified model IDs, and `onChange` form integration. | `createModelSelector`, `isValidModelId`, `normalizeModelId` |
| `@danicat/mcp-app-kit-ui/toolbar` | Responsive `kit-toolbar` (`data-layout="wrap" \| "scroll"`, verified zero clipping at `380px`) and built-in two-tier `Tool bar layout: Wrap \| Scroll` Appearance setting for `createSettingsDialog`. | `createResponsiveToolbar`, `createToolbarLayoutSetting`, `isToolbarLayout` |
| `@danicat/mcp-app-kit-ui/smoke` | Two-tier single-file HTML bundle verification for local tests and opt-in Linux CI, canonical JSON-RPC mock host responder (`createMockHostResponder`), CSS transition settling (`waitForTransitions`), fail-closed real-Chromium checks (`runSmokeChecks`, `runContrastAudit`, `assertToastDockClearance`, `assertBindTooltipVisibility`, `assertNarrowPaneLayout`, `assertNoControlOcclusion`), Shadow-DOM `<dialog>` helpers & per-scenario page isolation (`queryShadowDialogs`, `clickInShadow`, `runIsolatedScenarios`), and the `mcp-app-kit-smoke` CLI binary. | `auditHtmlBundle`, `runSmokeChecks`, `runHeadlessSmoke`, `runContrastAudit`, `createMockHostResponder`, `waitForTransitions`, `assertToastDockClearance`, `assertBindTooltipVisibility`, `assertNarrowPaneLayout`, `assertNoControlOcclusion`, `queryShadowDialogs`, `clickInShadow`, `runIsolatedScenarios`, `HOST_LIGHT_VARIABLES`, `HOST_DARK_VARIABLES`, `parseCssColor`, `compositeRgba`, `computeContrastRatio`, `detectHeadlessBrowser`, `detectChromiumExecutable` |

### Two-Tier UI Smoke Testing & `mcp-app-kit-smoke` CLI

`@danicat/mcp-app-kit-ui/smoke` verifies built single-file `ui://` HTML bundles in two layers:

1. **Tier 1 (zero browser, static audit):** Single-pass, minified-safe `auditHtmlBundle` validates bundle size (`<= 10 MiB`), Light/Dark `[data-theme]` and `color-scheme` rules, `[hidden] { display: none !important; }`, narrow container-query wrap rules (`<= 440px`), `<dialog closedby="any">` + accessible name + `::backdrop` semantics, opaque `--ui-surface-highest` and inverse tooltip tokens, undefined `var(--*)` tokens, `@layer kit` usage warnings (or errors with `forbidLayeredKit: true`), duplicate SVG definition IDs, OS emojis in controls, and allowlisted external CSP domains.
2. **Tier 2 (opt-in real-Chromium visual, layout & interaction QA):** `runSmokeChecks(htmlPath, opts)` (and `runHeadlessSmoke({ htmlPath, ... })`) runs `auditHtmlBundle` and executes Playwright headless Chromium checks across `380px` and `720px` viewports and `light` and `dark` themes, piercing open Shadow DOM roots and `<slot>` assigned light DOM to assert zero horizontal overflow, `[hidden]` rendering, box-model padding and minimum dimensions, Settings `<dialog>` horizontal/vertical centering and `Escape` dismissal, CSS transition settling (`waitForTransitions`) before contrast and layout checks, WCAG 2.2 AA text contrast (`>= 4.5:1` normal / `>= 3.0:1` large text, including secondary text and banners), WCAG 2.2 SC 1.4.11 non-text contrast (`>= 3.0:1` for active interactive borders and SVG icons), interactive `[role="tab"]` panels, opt-in real-Chromium assertions (`assertToastDockClearance` for `toastBottom <= dockTop`, `assertBindTooltipVisibility` for live opaque `.kit-bind-*` tooltips with zero native `title` leaks, `assertNarrowPaneLayout` for `420px` overflow/clipping, and `assertNoControlOcclusion` for interactive control hit testing), reusable `createMockHostResponder` JSON-RPC 2.0 host responders, Shadow-DOM `<dialog>` helpers with per-scenario `BrowserContext` isolation (`queryShadowDialogs`, `clickInShadow`, `runIsolatedScenarios`), optional `interactions`, `captureStates`, deterministic PNG screenshots (`screenshotsDir`), and optional Playwright QA video recordings (`recordVideo` / `VIDEO_DIR`, auto-locating Playwright's `ffmpeg` cache even under isolated `HOME`). When Playwright or Chromium is absent, `runSmokeChecks` reports `browser.status === "skipped"` (never `"passed"`), or fails closed when `requireBrowser: true` (or `REQUIRE_BROWSER=1`). Run Tier 2 locally via `npm run qa:smoke`, or opt into the Linux-only `ui-browser-smoke-cmd` job in `ci-go.yml`.

Run the bundled CLI directly in local checks or CI:

```bash
npx mcp-app-kit-smoke --html dist/app.html --require-browser --screenshots-dir test-artifacts/smoke
```

Supported CLI flags: `--html <path>`, `--screenshots-dir <dir>`, `--video-dir <dir>` (or `VIDEO_DIR` env var; requires `npx playwright-core install ffmpeg` and saves `.webm`, or `.mp4` when `ffmpeg` is on `PATH`), `--video-format <auto|webm|mp4>`, `--prefix <name>`, `--require-browser`, `--no-require-browser`, `--require-settings-dialog`, `--forbid-layered-kit`, and `--json`.

## Distribution and CI

### Zero-Edit Launcher and Scripts (`distribution/`)

- **`distribution/bin/launch.mjs`**: A zero-edit Node.js bootstrap launcher copied byte-for-byte into Go plugin repositories as `bin/launch.mjs`. It reads only standard `plugin.json` fields (`name`, `version`, `repository`) so `plugin.json` stays strict-schema clean, checks for local dev binaries in `bin/`, otherwise downloads version-matched release assets into a writable cache (`PLUGIN_DATA/bin` or OS cache dir), verifies SHA-256 checksums against `checksums.txt`, prunes stale cached versions, strips unexpanded `${...}` placeholders, injects `MCP_APP_KIT_NODE_BIN` (`process.execPath`) and prepends the resolved binary directory to `PATH` (plus `MCP_APP_KIT_COMPANIONS` when companions are configured), and forwards signals and exit codes. Custom primary binary names and optional OS-scoped companion binaries (`"os"` accepts `"darwin"`, `"linux"`, `"windows"`) are configured strictly via one declarative `bin/launch.config.json` read by both `launch.mjs` and `release-go.yml`:
  ```json
  {
    "binaryName": "my-mcp-app",
    "companions": [
      { "name": "my-helper", "cmd": "./cmd/my-helper" },
      { "name": "my-mac-helper", "cmd": "./cmd/my-mac-helper", "os": ["darwin"] }
    ]
  }
  ```
  OS-scoped companions are cross-compiled and downloaded only on matching target operating systems.
- **`distribution/scripts/sync-launcher.mjs`**: Copies the canonical `bin/launch.mjs` into a plugin repository or checks for byte-for-byte SHA-256 drift in CI (`--check` accepts either a plugin repository directory or a direct path to `launch.mjs`, with optional `--source <path>`). Upstream `mcp-app-kit` owns and runs `distribution/bin/launch.test.mjs`, so consumer repositories do not duplicate launcher tests:
  ```bash
  node distribution/scripts/sync-launcher.mjs /path/to/plugin-repo
  node distribution/scripts/sync-launcher.mjs --check /path/to/plugin-repo
  node distribution/scripts/sync-launcher.mjs --check /path/to/plugin-repo/bin/launch.mjs
  ```
- **`distribution/scripts/release.mjs`**: Automates plugin releases with dry-run as the default. Validates manifests with `agy plugin validate --strict`, atomically updates `plugin.json` (and `package.json` if present) with rollback on error, commits, creates an annotated `v<version>` tag, pushes, and watches the GitHub Actions release workflow:
  ```bash
  node distribution/scripts/release.mjs --bump patch --dir /path/to/plugin-repo
  node distribution/scripts/release.mjs --version 0.2.0 --dir /path/to/plugin-repo --execute
  ```

### Reusable GitHub Actions Workflows (`.github/workflows/`)

All workflows pin Node 24-compatible `@v7` actions (`actions/checkout`, `actions/setup-go`, `actions/setup-node`) to immutable 40-character commit SHAs with `persist-credentials: false`, enforce minimal `permissions` (`contents: read` at workflow level; `contents: write` only on single-runner release jobs), cap runtimes with `timeout-minutes: 15`, and run zero Playwright/Chromium installs by default (with opt-in Linux-only Chromium browser smoke in `ci-go.yml` when `ui-browser-smoke-cmd` is explicitly configured). Call reusable workflows via `uses: danicat/mcp-app-kit/.github/workflows/<name>.yml@<ref>`:

| Workflow | Purpose | Key Inputs |
| --- | --- | --- |
| `self-ci.yml` | Repository self-verification on `push` (`main`) and `pull_request` (`ubuntu-24.04` + `windows-latest`): Go module tests (including `auth/gemini`), `ui` build/typecheck/unit tests, canonical launcher tests, reusable workflow tests, runnable example builds, launcher drift checks, Tier 1 static `auditHtmlBundle` checks, and live `consumer-smoke` jobs calling `./.github/workflows/ci-go.yml` (including opt-in Linux browser smoke) and `./.github/workflows/ci-node.yml`. | *(Triggered on push / PR)* |
| `ci-go.yml` | Lean Linux + Windows Go CI: builds/tests UI, fails fast if any `//go:embed` asset is untracked or gitignored, and checks `bin/launch.mjs` **once** on `ubuntu-24.04` only (skips Node setup and UI rebuild completely on `windows-latest`; Windows runs `go vet` and `go test -race -count=1` only). When `ui-browser-smoke-cmd` is set (default `''`), schedules a dedicated `Browser Smoke (ubuntu-24.04)` job that installs Playwright Chromium on Linux only and runs with `REQUIRE_BROWSER=1` (zero added runtime when omitted). | `go-version`, `go-dir`, `go-packages`, `node-version`, `ui-dir`, `ui-build-cmd`, `ui-test-cmd`, `ui-browser-smoke-cmd`, `html-bundle-path`, `check-launcher`, `launcher-path`, `check-embedded-tracked`, `kit-repo`, `kit-ref`, `go-test-args` |
| `ci-node.yml` | Lean Linux + Windows Node CI: runs a fail-closed `preflight` check that skips redundant code CI on SemVer-only `plugin.json`/`package.json`/`package-lock.json` version bumps (with a stable `CI Gate` check for branch protection), runs `ui-build-cmd`, `ui-test-cmd`, and static HTML checks **once** on `ubuntu-24.04` only (skips redundant UI rebuilds on `windows-latest` via `windows-build-cmd` / `windows-test-cmd`), with warm `npm` caching and clean isolated `HOME`. | `node-version`, `build-cmd`, `ui-build-cmd`, `ui-test-cmd`, `windows-build-cmd`, `test-cmd`, `windows-test-cmd`, `html-bundle-path`, `skip-version-bump` |
| `release-go.yml` | Single-runner (`ubuntu-latest`, 4 cores) pure-Go release: validates strict SemVer + tag match, reuses `main`'s Go module cache and a shared `GOCACHE` with binary-outer ordering (so companion binaries reuse stdlib/deps per `GOOS`/`GOARCH`), builds optional UI, cross-compiles all 6 pure-Go targets (`linux`/`darwin`/`windows` x `amd64`/`arm64`, `CGO_ENABLED=0`) with bounded concurrency (`workers=floor(vCPU/2)`, `-p=floor(vCPU/workers)`, `GOGC=200`) and optional `-ldflags`, stages strictly git-tracked plugin metadata + `rules/`/`skills/`, verifies permissions + `checksums.txt` + read-only launcher smoke test, and publishes directly via `gh release create`. | `go-version`, `go-dir`, `node-version`, `cmd-path` (required), `binary-name`, `ldflags`, `ui-dir`, `ui-build-cmd`, `required-files`, `targets`, `max-workers`, `smoke-args` |
| `release-node.yml` | Single-runner (`ubuntu-latest`) Node release: validates strict SemVer + tag match, builds with warm `npm` cache, stages git-tracked metadata + built outputs into `.tar.gz` + `checksums.txt`, verifies archive layout + read-only clean-`HOME` startup smoke check, and publishes directly via `gh release create`. | `node-version`, `build-cmd`, `required-files`, `archive-paths`, `smoke-entry` |

#### Recommended Caller `ci.yml` (`paths-ignore` for Docs & Version Bumps)

Add `paths-ignore` in your consumer repository's `.github/workflows/ci.yml` so manifest-only version bumps (`plugin.json`) and documentation edits do not re-trigger 2-minute Windows code CI:

```yaml
name: CI
on:
  push:
    branches: [main]
    paths-ignore:
      - '**/*.md'
      - 'LICENSE'
      - 'plugin.json'
      - '.gitignore'
      - 'docs/**'
  pull_request:
    paths-ignore:
      - '**/*.md'
      - 'LICENSE'
      - 'plugin.json'
      - '.gitignore'
      - 'docs/**'

permissions:
  contents: read

jobs:
  ci:
    uses: danicat/mcp-app-kit/.github/workflows/ci-go.yml@<tag>
    with:
      ui-dir: ui
      ui-build-cmd: npm ci && npm run build
      ui-test-cmd: npm test
      # Optional: run real-Chromium browser smoke on ubuntu-24.04 only (omit for zero added runtime)
      # ui-browser-smoke-cmd: npm run qa:smoke
      html-bundle-path: internal/ui/app.html
```

Note: Because `windows-latest` runs Go tests only (skipping Node and UI builds), Go repositories using `//go:embed` for a built UI bundle must keep that bundle tracked in git; `ci-go.yml` enforces this automatically on Linux and fails fast with the exact file path if an embedded asset is untracked or gitignored.

For Node MCP Apps, call `ci-node.yml@<tag>` with the same `paths-ignore` block and split UI builds into `ui-build-cmd` (Linux-only) + `windows-build-cmd: 'npm run build:server'` (or `'skip'` if no Windows build step is needed). `ci-node.yml` automatically skips the Linux + Windows test matrix on release commits that change only SemVer `"version"` fields in `plugin.json`, `package.json`, and `package-lock.json` while still running full CI whenever dependencies, scripts, or code change.

#### Recommended Caller `release.yml` (Single-Runner Pure-Go Release)

```yaml
name: Release
on:
  push:
    tags: ['v*']

permissions:
  contents: write

jobs:
  release:
    uses: danicat/mcp-app-kit/.github/workflows/release-go.yml@<tag>
    with:
      cmd-path: ./cmd/my-mcp-app
      ui-dir: ui
      ldflags: '-s -w -X main.version=${VERSION}'
```

## Examples

Both examples build their single-file `app.html` directly from `@danicat/mcp-app-kit-ui`:

- **`examples/sidepanel-nonai`**: Minimal non-AI side-panel (`aux_pane`) MCP App using `pathguard`, `worktree`, `bind`, `mcpui`, `stdio`, and `@danicat/mcp-app-kit-ui`.
- **`examples/global-ai`**: Full-page (`global`) AI-enabled MCP App using `auth` with `auth.StaticProvider` (an injectable offline-safe provider for credential-free local runs, swap-in ready for `auth/gemini`), `jobs`, `mcpui`, `stdio`, and the Configure AI support and Settings dialog primitives from `@danicat/mcp-app-kit-ui`.

## Verification

Install UI dependencies cleanly from the public npm registry if your local `~/.npmrc` points to a lagging internal mirror:

```bash
(cd ui && npm ci --registry=https://registry.npmjs.org)
```

Run the fast zero-browser Go, TypeScript, workflow, and launcher test suites locally:

```bash
go vet ./...
go test -race -count=1 ./...
(cd ui && npm test)
node --test distribution/workflows/workflows.test.mjs
node --test distribution/bin/launch.test.mjs
```

Optionally run real-Chromium Tier 2 visual/interaction QA locally before releases (requires Playwright Chromium installed locally):

```bash
(cd ui && npm run qa:smoke)
(cd examples/sidepanel-nonai && npm run qa:smoke)
(cd examples/global-ai && npm run qa:smoke)
```

## License

Copyright 2026 Daniela Petruzalek. Licensed under the [Apache License, Version 2.0](LICENSE).

---

## Disclaimer

This is not an officially supported Google product.
