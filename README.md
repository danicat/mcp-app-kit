# mcp-app-kit

A modular Go and TypeScript reference toolkit for building [Model Context Protocol (MCP)](https://modelcontextprotocol.io) Apps: interactive `ui://` views backed by local stdio MCP servers, cross-platform distribution launchers, and reusable GitHub Actions workflows.

## Design Philosophy

- **Composable packages, zero framework lock-in.** There is no monolithic `NewApp()` wrapper. Import only the Go packages and TypeScript subpaths your app needs alongside the official `github.com/modelcontextprotocol/go-sdk` and `@modelcontextprotocol/ext-apps` SDKs.
- **Zero cloud SDKs in the root module.** `github.com/danicat/mcp-app-kit` depends only on `github.com/modelcontextprotocol/go-sdk` and the Go standard library. Cloud provider integrations live in separate nested Go modules (such as `auth/gemini`) so non-AI apps stay small and fast to compile.
- **Fail fast, stay isolated.** File access is bounded by kernel-enforced `os.Root` and explicit denylists, credentials live in a per-plugin `.env` file without mutating process environment variables, and launchers never write into read-only plugin installation directories.

## Go Packages

Install the core module (Go 1.26+):

```bash
go get github.com/danicat/mcp-app-kit
```

| Package | Purpose | Key Exports |
| --- | --- | --- |
| `pathguard` | Workspace path boundaries, left-to-right symlink confinement, credential/OS denylists, `PLUGIN_ROOT` write protection, and atomic writes. | `New`, `Config`, `Guard` (`ResolveRoot`, `OpenRoot`, `ValidateLocal`, `ResolveRead`, `ResolveWrite`, `AssertNotPluginRoot`), `EnsureConfined`, `ErrOutsideRoot`, `DefaultDenyPatterns`, `WriteFileAtomic`, `WriteFileAtomicInRoot` |
| `worktree` | Primary and linked Git worktree detection via a single sanitized `git rev-parse` call, plus stable cross-worktree repository keys. | `Detect`, `RepoKey`, `Info`, `Kind` (`KindNone`, `KindPrimary`, `KindLinked`) |
| `bind` | Zero-dependency, bounded, concurrency-safe generic rendezvous store (`24..64` char URL-safe tokens aligned with `@danicat/mcp-app-kit-ui/bind`). | `NewStore`, `Store[T]` (`Fulfill`, `Wait`), `Options`, `ValidateToken`, `MinTokenLen`, `MaxTokenLen` |
| `mcpui` | MCP Apps metadata builders, UI capability gating, static and dynamic `ui://` HTML resource registration, and bounded/app-only tool results. | `ToolMeta`, `ResourceMeta`, `Bool`, `AddAppTool`, `AddUIResource`, `AddUIResourceFunc`, `HasUICapability`, `TextResult`, `ErrorResult`, `StructuredResult`, `AppStructuredResult` |
| `auth` | Isolated `<DataDir>/.env` credential store with monotonic snapshot revisions, secret-free status reporting, terminal setup CLI, and app-only settings tools. | `NewStore`, `Store`, `StoreOptions` (`EnvTemplate`, `OnReload`), `Snapshot` (`Revision`), `Provider`, `StaticProvider`, `ClassifyGemini`, `DefaultGeminiManagedKeys`, `RegisterAuthTools`, `RunSetupCLI` |
| `jobs` | Cancellable background job runner with bounded live log ring buffers, structured stage/progress/metadata reporting, log-free `List()` summaries, full-log `Status(id)`, bounded finished-job history, and `DefaultMaxConcurrent = 8`. | `NewManager`, `Manager` (`Start`, `Status`, `Cancel`, `List`, `Close`), `Reporter` (`ID`, `Log`, `Logf`, `SetStage`, `SetProgress`, `SetMeta`), `Snapshot`, `State`, `DefaultMaxConcurrent` |
| `stdio` | Stdio server bootstrap helpers: optional leading `Subcommand`, explicit empty `Args` handling, `--version`, `--data-dir`, `PLUGIN_DATA`, placeholder rejection, stderr-only `slog`, and shutdown signals. | `Parse`, `Config` (`Subcommand`, `Args`), `Runtime`, `ResolveDataDir`, `IsUnexpandedPlaceholder`, `SignalContext` |

### Key Package Behaviors

- **`pathguard`:** `ResolveRoot` canonicalizes and validates workspace directories, `OpenRoot` requires clean absolute paths without parent traversal and returns a kernel-enforced `*os.Root`, and `EnsureConfined` enforces left-to-right symlink confinement against one or more roots (`ErrOutsideRoot`). `DefaultDenyPatterns()` blocks credential directories (including `.ssh`, `.aws`, `.config/gcloud`, `AppData/Roaming/gcloud`, and `Library/Keychains`) and OS system paths (`/etc`, `/usr`, `/bin`, `/sbin`, `/Library`, `/System`, `/proc`, `/sys`, `C:/Windows`, plus conditional `/var` excluding macOS per-user temp directories `/var/folders` and `/private/var/folders`). `WriteFileAtomic` auto-creates missing parent directories (`0755`) before committing via a sibling temp file and rename.
- **`auth`:** `Snapshot.Revision()` starts at `1` and increments monotonically whenever `.env` existence or any managed key value changes, invoking `StoreOptions.OnReload` outside the internal mutex so cached downstream clients stay consistent. `StoreOptions.EnvTemplate` writes custom initial `.env` contents verbatim in `InitEnvFile`. `auth.RegisterAuthTools` registers three app-only tools (`app_get_settings`, `app_configure_enterprise_auth`, `app_refresh_auth`), and `auth.RunSetupCLI` powers `<plugin> setup auth` (`--path`, `--check`, `--init`, `--enterprise`, with optional `--location`). API key users edit `${PLUGIN_DATA}/.env` directly rather than passing secrets through CLI flags, stdin, iframes, or chat, and `auth` never includes secrets in error messages.
- **`jobs`:** `Reporter` provides `ID()`, `SetStage`, `SetProgress` (clamped to `[0, 1]`), and `SetMeta` alongside `Log` and `Logf`. `Manager.List()` returns log-free summary snapshots ordered newest first (call `Status(id)` for full logs), capped at `DefaultMaxConcurrent = 8` running jobs by default.
- **`mcpui` and `stdio`:** `mcpui.Bool` builds pointers for optional boolean metadata fields (`PrefersBorder`, `Scrollable`), `mcpui.AddUIResourceFunc` loads dynamic single-file HTML on each resource read, `mcpui.StructuredResult` enforces the `1 MiB` conversation-trajectory cap for model-visible tools, and `mcpui.AppStructuredResult` builds structured results without the `1 MiB` cap for `visibility: ["app"]` UI hydration tools. `stdio.Config.Subcommand` strips an optional leading subcommand (such as `"mcp"`) before flag parsing, and passing a non-nil empty `Args` slice (`[]string{}`) parses zero arguments without falling back to `os.Args[1:]`.

### Optional Nested Module: `auth/gemini`

Apps that call the Google GenAI API can opt into the isolated nested module without adding `google.golang.org/genai` to non-AI builds:

```bash
go get github.com/danicat/mcp-app-kit/auth/gemini
```

`gemini.NewProvider` implements `auth.Provider` (`Classify` and `Probe`) and exposes `NewClient(ctx, snap)` to construct a `*genai.Client` directly from an `auth.Snapshot` with zero `os.Environ` mutation. It supports both Vertex AI / Gemini Enterprise (ADC) and Gemini API keys, and exports `gemini.ClassifyError` and `gemini.ErrRateLimited` to map GenAI SDK, HTTP, and transport failures into secret-free category errors (wrapping `ErrRateLimited` on HTTP 429 / `RESOURCE_EXHAUSTED` and preserving `context.Canceled` and `context.DeadlineExceeded`, without echoing raw upstream bodies, query strings, or secrets). Custom transports and offline tests are supported via `WithHTTPClient`, `WithBaseURL`, `WithAPIVersion`, and `WithProbeFunc`.

## Frontend UI Primitives (`@danicat/mcp-app-kit-ui`)

The `ui/` directory packages `@danicat/mcp-app-kit-ui`, a zero-runtime-dependency TypeScript and CSS package with tree-shakeable subpath exports and an optional peer dependency on `@modelcontextprotocol/ext-apps`. Install directly from the GitHub Release tarball with zero npm registry authentication:

```bash
npm install https://github.com/danicat/mcp-app-kit/releases/download/v0.1.1/mcp-app-kit-ui-0.1.1.tgz
```

| Subpath | Purpose | Key Exports |
| --- | --- | --- |
| `@danicat/mcp-app-kit-ui` | Main browser barrel export (free of `smoke-audit` and Node smoke tooling). | Re-exports from `./theme`, `./bind`, `./auth-setup`, and `./settings-dialog` |
| `@danicat/mcp-app-kit-ui/tokens.css` | Light and Dark CSS custom properties mapped to standard MCP host variables, opaque elevated surfaces, and inverse tooltip tokens including `--ui-tooltip-kbd-bg`. | `--ui-*` tokens |
| `@danicat/mcp-app-kit-ui/primitives.css` | `@layer kit`-wrapped four-zone layout, container-query responsive rules, buttons, inputs, status banners, and `<dialog>` styling so unlayered app styles override cleanly. | `.kit-*` classes |
| `@danicat/mcp-app-kit-ui/auth-setup.css` | Opt-in `@layer kit`-wrapped stylesheet split out for the Configure AI support screen, keeping non-AI bundles free of auth CSS. | `.kit-auth-*` classes |
| `@danicat/mcp-app-kit-ui/theme` | Applies host theme mode, style variables, and host font CSS; binds `hostcontextchanged`. | `applyTheme`, `applyHostContext`, `connectAndBindTheme` |
| `@danicat/mcp-app-kit-ui/bind` | Gesture-driven Connect Workspace card (with `setCanSendMessage` to update `ui/message` capability after async `app.connect()`), `24..64` char URL-safe token generation/validation, and sequential long-poll wait loop. | `MIN_BIND_TOKEN_LEN`, `MAX_BIND_TOKEN_LEN`, `isValidBindToken`, `generateBindToken`, `formatConnectMessage`, `waitForBindToken`, `createConnectWorkspaceView` (`setCanSendMessage`) |
| `@danicat/mcp-app-kit-ui/auth-setup` | Centered 2-tab Configure AI support controller and view (`Enterprise / ADC` and file-based `API Key`, never rendering raw API key inputs). | `AuthSetupController`, `createConfigureAISupportView`, `API_KEY_ENV_SNIPPET` |
| `@danicat/mcp-app-kit-ui/settings-dialog` | Native `<dialog closedby="any">` Settings modal with `Cmd/Ctrl+,` shortcut, `onOpen` / `onClose` callbacks, light-dismiss fallback, and AI Auth status card. | `createSettingsDialog` (`onOpen`, `onClose`), `renderAIAuthCard`, `attachDialogLightDismissFallback` |
| `@danicat/mcp-app-kit-ui/smoke` | Two-tier single-file HTML bundle verification for local tests and CI. | `auditHtmlBundle`, `runSmokeChecks`, `runHeadlessSmoke`, `detectHeadlessBrowser` |

### Two-Tier UI Smoke Testing

`@danicat/mcp-app-kit-ui/smoke` verifies built single-file `ui://` HTML bundles in two layers:

1. **Tier 1 (zero browser, fast CI default):** Single-pass, minified-safe `auditHtmlBundle` validates bundle size (`<= 10 MiB`), Light/Dark `[data-theme]` and `color-scheme` rules, narrow container-query wrap rules (`<= 440px`), `<dialog closedby="any">` + accessible name + `::backdrop` semantics, opaque `--ui-surface-highest` and inverse tooltip tokens, undefined `var(--*)` tokens, duplicate SVG definition IDs, OS emojis in controls, and allowlisted external CSP domains.
2. **Tier 2 (Playwright-only headless browser):** `runSmokeChecks(htmlPath, opts)` (and `runHeadlessSmoke({ htmlPath, ... })`) reads the HTML bundle once, runs `auditHtmlBundle`, and executes Playwright headless Chromium checks across `380px` and `720px` viewports and `light` and `dark` themes when Playwright is installed. When Playwright is absent, `runSmokeChecks` explicitly reports `browser.status === "skipped"` (never `"passed"` without a real run), or fails fast with an actionable install error when `requireBrowser: true`.

## Distribution and CI

### Zero-Edit Launcher and Scripts (`distribution/`)

- **`distribution/bin/launch.mjs`**: A zero-edit Node.js bootstrap launcher copied byte-for-byte into Go plugin repositories as `bin/launch.mjs`. It reads only standard `plugin.json` fields (`name`, `version`, `repository`) so `plugin.json` stays strict-schema clean, checks for local dev binaries in `bin/`, otherwise downloads version-matched release assets into a writable cache (`PLUGIN_DATA/bin` or OS cache dir), verifies SHA-256 checksums against `checksums.txt`, prunes stale cached versions, strips unexpanded `${...}` placeholders, injects `MCP_APP_KIT_NODE_BIN` (`process.execPath`) and prepends the resolved binary directory to `PATH` (plus `MCP_APP_KIT_COMPANIONS` when companions are configured), and forwards signals and exit codes. Custom primary binary names and companion binaries are configured strictly via one declarative `bin/launch.config.json` read by both `launch.mjs` and `release-go.yml`:
  ```json
  {
    "binaryName": "my-mcp-app",
    "companions": [
      { "name": "my-helper", "cmd": "./cmd/my-helper" }
    ]
  }
  ```
- **`distribution/scripts/sync-launcher.mjs`**: Copies the canonical launcher into a plugin repository or checks for byte-for-byte SHA-256 drift in CI (`--check` accepts either a plugin repository directory or a direct path to `launch.mjs`, with optional `--source <path>`):
  ```bash
  node distribution/scripts/sync-launcher.mjs /path/to/plugin-repo --with-test
  node distribution/scripts/sync-launcher.mjs --check /path/to/plugin-repo
  node distribution/scripts/sync-launcher.mjs --check /path/to/plugin-repo/bin/launch.mjs
  ```
- **`distribution/scripts/release.mjs`**: Automates plugin releases with dry-run as the default. Validates manifests with `agy plugin validate --strict`, atomically updates `plugin.json` (and `package.json` if present) with rollback on error, commits, creates an annotated `v<version>` tag, pushes, and watches the GitHub Actions release workflow:
  ```bash
  node distribution/scripts/release.mjs --bump patch --dir /path/to/plugin-repo
  node distribution/scripts/release.mjs --version 0.2.0 --dir /path/to/plugin-repo --execute
  ```

### Reusable GitHub Actions Workflows (`.github/workflows/`)

Call these workflows directly via `uses: danicat/mcp-app-kit/.github/workflows/<name>.yml@<ref>`:

| Workflow | Purpose | Key Inputs |
| --- | --- | --- |
| `ci-go.yml` | Linux + Windows CI: optional UI build and HTML check, `go vet` and `go test -race -count=1` in a clean isolated `HOME` (supporting root or subdirectory Go modules via `go-dir`), launcher tests, and SHA-256 launcher drift check. | `go-version`, `go-dir`, `node-version`, `ui-dir`, `ui-build-cmd`, `html-bundle-path`, `check-launcher`, `kit-repo`, `kit-ref`, `go-test-args` |
| `ci-node.yml` | Linux + Windows CI for Node-based MCP Apps: `npm ci`, build, optional HTML bundle check, and tests in a clean isolated `HOME`. | `node-version`, `build-cmd`, `test-cmd`, `html-bundle-path` |
| `release-go.yml` | Verifies git tag matches `plugin.json`, builds optional UI, reads companion binaries declaratively from `bin/launch.config.json`, cross-compiles static primary and companion binaries, packages `.tar.gz` + `checksums.txt`, runs read-only unpacked launcher smoke tests (`PLUGIN_DATA` set and unset, passing `smoke-args` defaulting to `'--version'`), and publishes the GitHub Release. | `go-version`, `node-version`, `cmd-path` (required), `binary-name`, `ui-dir`, `ui-build-cmd`, `required-files`, `targets`, `smoke-args` |
| `release-node.yml` | Verifies git tag matches `plugin.json`, builds and bundles the archive + `checksums.txt`, runs a read-only clean-`HOME` startup smoke check on `smoke-entry`, and publishes the GitHub Release. | `node-version`, `build-cmd`, `required-files`, `archive-paths`, `smoke-entry` |

## Examples

Both examples build their single-file `app.html` directly from `@danicat/mcp-app-kit-ui`:

- **`examples/sidepanel-nonai`**: Minimal non-AI side-panel (`aux_pane`) MCP App using `pathguard`, `worktree`, `bind`, `mcpui`, `stdio`, and `@danicat/mcp-app-kit-ui` with zero cloud SDK dependencies.
- **`examples/global-ai`**: Full-page (`global`) AI-enabled MCP App using `auth` with `auth.StaticProvider` (an injectable offline-safe provider that keeps root `go.mod` zero-cloud-SDK, while documenting how production Gemini plugins swap in the nested `auth/gemini` module), `jobs`, `mcpui`, `stdio`, and the Configure AI support and Settings dialog primitives from `@danicat/mcp-app-kit-ui`.

## Verification

Run the Go and TypeScript test suites locally:

```bash
go test -race -count=1 ./...
(cd auth/gemini && go test -race -count=1 ./...)
(cd ui && npm test)
node --test distribution/bin/launch.test.mjs
```

## License

Copyright 2026 Daniela Petruzalek. Licensed under the [Apache License, Version 2.0](LICENSE).

---

## Disclaimer

This is not an officially supported Google product.
