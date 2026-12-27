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

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, renameSync, statSync, unlinkSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { homedir, userInfo } from "node:os";
import { basename, extname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  auditHtmlBundle,
  type HtmlAuditOptions,
  type HtmlAuditReport,
} from "./smoke-audit.js";
import type { HostStyleVariables, ThemeMode, ThemePreference } from "./theme.js";

export {
  auditHtmlBundle,
  MAX_BUNDLE_BYTES,
  STANDARD_MCP_HOST_TOKENS,
  type HtmlAuditIssue,
  type HtmlAuditOptions,
  type HtmlAuditReport,
  type HtmlAuditSeverity,
} from "./smoke-audit.js";

export interface DetectedHeadlessBrowser {
  kind: "playwright" | "none";
  packageName?: "playwright" | "playwright-core";
  executablePath?: string;
}

export interface SmokeViewport {
  width: number;
  height: number;
}

export interface SmokeInteraction {
  /** Human-readable label reported in failure diagnostics. */
  name: string;
  /** Shadow-piercing CSS selector to click. */
  click: string;
  /** Optional Shadow-piercing CSS selector expected to be visible after clicking. */
  expectVisible?: string;
  /** Optional Shadow-piercing CSS selector expected to be hidden or absent after clicking. */
  expectHidden?: string;
  /** Optional text substring expected to appear (inside `expectVisible` if given, else document + Shadow DOM + slotted light DOM). */
  expectText?: string;
  /** Close any open `<dialog>` modals before executing this step. Defaults to automatic (closes open dialogs when `click` targets an element outside them). */
  resetModals?: boolean;
  /** Maximum milliseconds to wait for async UI/RPC updates after clicking. Defaults to `1500`. */
  timeoutMs?: number;
}

export type SmokeMockToolHandler =
  | Record<string, unknown>
  | ((
      args: Record<string, unknown>,
      meta: { name: string; theme: "light" | "dark" },
    ) => Record<string, unknown> | Promise<Record<string, unknown>>);

export type SmokeMockResourceHandler =
  | string
  | Record<string, unknown>
  | ((
      uri: string,
    ) => string | Record<string, unknown> | Promise<string | Record<string, unknown>>);

export interface MockHostRpcResponse {
  reply?: Record<string, unknown>;
  notifications?: Record<string, unknown>[];
}

export interface MockHostRecordedCall {
  method: string;
  toolName?: string;
  args?: Record<string, unknown>;
  uri?: string;
  params?: Record<string, unknown>;
}

export interface SmokeMockHostOptions {
  /** Host info returned during `ui/initialize`. Defaults to `{ name: "mcp-app-kit-smoke-host", version: "1.0.0" }`. */
  hostInfo?: { name: string; version: string };
  /** Host capabilities advertised during `ui/initialize`. Defaults to `{ message: {}, serverTools: {}, serverResources: {} }`. */
  hostCapabilities?: Record<string, unknown>;
  /** Additional host context fields merged into `ui/initialize` (`theme` is always synced to the active smoke theme). */
  hostContext?: Record<string, unknown>;
  /** Optional initial `ui/notifications/tool-result` payload pushed right after `ui/notifications/initialized`. */
  initialToolResult?: Record<string, unknown>;
  /** Map of MCP server tool names to static result objects or Node handler functions invoked on `tools/call`. */
  toolHandlers?: Readonly<Record<string, SmokeMockToolHandler>>;
  /** Map of MCP resource URIs to static contents or Node handler functions invoked on `resources/read`. */
  resourceHandlers?: Readonly<Record<string, SmokeMockResourceHandler>>;
  /** Optional handler invoked when the app sends `ui/message` (e.g., Bind to Workspace or Agent Dock). */
  onMessage?: (
    params: Record<string, unknown>,
  ) => Record<string, unknown> | void | Promise<Record<string, unknown> | void>;
}

export interface MockHostResponderOptions extends SmokeMockHostOptions {
  /** Active theme reported inside `ui/initialize` `hostContext.theme`. Defaults to `"light"`. */
  theme?: ThemeMode;
}

export interface MockHostResponder {
  /** Handles one JSON-RPC 2.0 message from the app iframe and returns any reply + push notifications. */
  handleMessage: (rawMsg: unknown) => Promise<MockHostRpcResponse | null>;
  /** Updates the theme reported in subsequent `ui/initialize` responses. */
  setTheme: (theme: ThemeMode) => void;
  /** Returns a snapshot of recorded RPC calls for test assertions. */
  getCalls: () => readonly MockHostRecordedCall[];
  /** Clears recorded RPC calls. */
  resetCalls: () => void;
}

export interface WaitForTransitionsOptions {
  /** Maximum milliseconds to wait for still-running finite CSS animations/transitions. Defaults to `500`. */
  timeoutMs?: number;
  /** When true (default), synchronously finishes finite animations before awaiting remaining transitions. */
  finishFinite?: boolean;
}

export interface SmokeToastClearanceOptions {
  /** Shadow-piercing selector for the bottom dock or footer that toasts must clear. Defaults to `".kit-zone-dock"`. */
  dockSelector?: string;
  /** Shadow-piercing selector for visible toast elements. Defaults to `".kit-toast"`. */
  toastSelector?: string;
  /** Optional Shadow-piercing selector clicked to trigger a toast before measuring. */
  triggerClick?: string;
  /** Allowed pixel rounding tolerance for `toastBottom <= dockTop + tolerancePx`. Defaults to `1`. */
  tolerancePx?: number;
  /** Fail closed when no visible toast or dock matches. Defaults to `true`. */
  requireToast?: boolean;
  /** Fail closed if a visible toast background is translucent (`alpha < 0.99`). Defaults to `true`. */
  checkOpaque?: boolean;
}

export interface ToastClearanceAuditResult {
  ok: boolean;
  toastCount: number;
  maxToastBottom: number | null;
  dockTop: number | null;
  violations: string[];
}

/** Canonical Shadow-piercing selector matching visible `.kit-bind-*` interactive triggers. */
export const DEFAULT_BIND_SELECTOR =
  ".kit-bind-btn, .kit-bind-pill, .kit-bind-toolbar button";

export interface SmokeBindTooltipOptions {
  /** Shadow-piercing selector for `.kit-bind-*` interactive elements to hover and verify. Defaults to `DEFAULT_BIND_SELECTOR`. */
  bindSelector?: string;
  /** Shadow-piercing selector for the rendered tooltip element. Defaults to `".kit-tooltip-managed, .kit-tooltip"`. */
  tooltipSelector?: string;
  /** Minimum WCAG 2.2 AA contrast ratio for live tooltip text. Defaults to `4.5`. */
  minContrastRatio?: number;
  /** Fail closed when no visible `.kit-bind-*` control exists. Defaults to `true`. */
  requireBindControl?: boolean;
}

export interface BindTooltipAuditResult {
  ok: boolean;
  checkedBindElements: number;
  nativeTitleLeaks: string[];
  tooltipText: string | null;
  tooltipOpacity: number | null;
  tooltipContrastRatio: number | null;
  violations: string[];
}

export interface SmokeNarrowPaneAuditOptions {
  /** Allowed pixel rounding tolerance. Defaults to `1`. */
  tolerancePx?: number;
  /** Check visible controls/headings for viewport-edge or ancestor `overflow: hidden/clip` clipping. Defaults to `true`. */
  checkElementClipping?: boolean;
}

export interface SmokeNarrowPaneOptions extends SmokeNarrowPaneAuditOptions {
  /** Narrow pane viewport width in pixels. Defaults to `420`. */
  width?: number;
  /** Narrow pane viewport height in pixels. Defaults to `760`. */
  height?: number;
}

export interface NarrowPaneAuditResult {
  ok: boolean;
  width: number;
  height: number;
  scrollWidth: number;
  clientWidth: number;
  clippedElements: string[];
  violations: string[];
}

export interface SmokeControlOcclusionOptions {
  /** Shadow-piercing selector for interactive controls to verify are clickable at their center point. */
  selector?: string;
  /** Optional Shadow-piercing selector scoping the check. Defaults to the topmost open `<dialog>` if one is open, else `document`. */
  scopeSelector?: string;
  /** Skip controls whose center point is scrolled outside the current viewport. Defaults to `true`. */
  viewportOnly?: boolean;
}

export interface OccludedControlInfo {
  control: string;
  occluder: string;
  x: number;
  y: number;
}

export interface ControlOcclusionAuditResult {
  ok: boolean;
  checkedControls: number;
  occludedControls: OccludedControlInfo[];
  violations: string[];
}

export interface ShadowDialogRect {
  top: number;
  left: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

export interface ShadowDialogInfo {
  id: string;
  className: string;
  hostSelector: string | null;
  open: boolean;
  isModal: boolean;
  closedBy: string | null;
  ariaLabel: string | null;
  rect: ShadowDialogRect;
  centered: boolean;
  centerDeltaPx: number;
  textSnippet: string;
}

export interface QueryShadowDialogsOptions {
  /** Return only currently open dialogs (`dialog.open === true`). Defaults to `false`. */
  openOnly?: boolean;
  /** Optional CSS selector further filtering `<dialog>` elements (default `"dialog"`). */
  selector?: string;
}

export interface IsolatedScenarioContext {
  page: PlaywrightPageLike;
  frame: PlaywrightFrameLike;
  responder: MockHostResponder | null;
}

export interface IsolatedScenario<T = void> {
  /** Unique human-readable scenario name reported in results and optional screenshots. */
  name: string;
  /** Viewport for this isolated page. Defaults to `opts.viewport` (`{ width: 420, height: 760 }`). */
  viewport?: SmokeViewport;
  /** Theme emulated on this isolated page. Defaults to `"light"`. */
  theme?: ThemeMode;
  /** Optional per-scenario mock MCP host override (`false` disables mock host for this scenario). */
  mockHost?: SmokeMockHostOptions | false;
  /** Scenario body executed inside its own isolated BrowserContext + Page. */
  run: (ctx: IsolatedScenarioContext) => Promise<T>;
}

export interface IsolatedScenarioResult<T = void> {
  name: string;
  ok: boolean;
  value?: T;
  errors: string[];
  screenshot?: string;
}

export interface IsolatedScenariosOptions<T = void> {
  /** Path to the HTML file under test. */
  htmlPath: string;
  /** Scenarios to run sequentially, each in its own isolated Playwright BrowserContext + Page. */
  scenarios: readonly IsolatedScenario<T>[];
  /** Default viewport when a scenario omits `viewport`. Defaults to `{ width: 420, height: 760 }`. */
  viewport?: SmokeViewport;
  /** Default mock MCP host configuration (`false` loads `file://` directly). */
  mockHost?: SmokeMockHostOptions | false;
  /** Fail closed if Playwright or Chromium is unavailable. Defaults to `true`. */
  requireBrowser?: boolean;
  /** Explicit Chromium executable path override (`null` simulates missing browser). */
  executablePath?: string | null;
  /** Optional directory for per-scenario PNG screenshots. */
  screenshotsDir?: string;
  /** Optional filename prefix for screenshots. */
  screenshotPrefix?: string;
}

export interface IsolatedScenariosReport<T = void> {
  ok: boolean;
  htmlPath: string;
  executablePath: string;
  results: IsolatedScenarioResult<T>[];
}

export interface SmokeCaptureState {
  /** State name appended to screenshot filename (e.g., "auth-setup", "bind-locked"). */
  name: string;
  /** Optional Shadow-piercing CSS selector to click to reach this state. */
  click?: string;
  /** Optional JS snippet evaluated in page context to activate this state before auditing & screenshotting. */
  setupScript?: string;
  /** Themes to capture for this state. Defaults to `["light", "dark"]`. */
  themes?: readonly ("light" | "dark")[];
  /** Viewport for this state. Defaults to `{ width: 380, height: 760 }`. */
  viewport?: SmokeViewport;
}

export interface SmokeRecordVideoOptions {
  /** Directory where recorded Playwright QA videos will be saved. */
  dir: string;
  /** Optional video dimensions override. Defaults to the active page viewport. */
  size?: SmokeViewport;
  /** Output container format. `"auto"` (default) converts `.webm` to `.mp4` if `ffmpeg` is on PATH, else saves `.webm`. */
  format?: "auto" | "webm" | "mp4";
}

export interface SmokeChecksOptions extends HtmlAuditOptions {
  /**
   * When true (or when `REQUIRE_BROWSER=1` and `requireBrowser` is omitted),
   * fails closed with an actionable error if Playwright or a Chromium executable is missing.
   * Defaults to false (unless `process.env.REQUIRE_BROWSER === "1"`).
   */
  requireBrowser?: boolean;
  /**
   * Explicit Chromium executable path override. Pass `null` to simulate a missing browser in tests.
   */
  executablePath?: string | null;
  /** Narrow and desktop widths to verify when Chromium is available. Defaults to `[380, 720]`. */
  viewportWidths?: readonly number[];
  /** Explicit viewports `{ width, height }` to verify. Overrides `viewportWidths` when set. */
  viewports?: readonly SmokeViewport[];
  /** Themes to verify when Chromium is available. Defaults to `["light", "dark"]`. */
  themes?: readonly ("light" | "dark")[];
  /** Optional directory where deterministic visual sign-off PNGs will be written. */
  screenshotsDir?: string;
  /** Filename prefix for screenshots and videos. Defaults to sanitized HTML basename. */
  screenshotPrefix?: string;
  /** Optional directory for Playwright QA video recordings (also read from `process.env.VIDEO_DIR` when omitted). */
  videoDir?: string;
  /** Optional Playwright-style `recordVideo` configuration (`{ dir, size?, format? }`). Overrides `videoDir`. */
  recordVideo?: SmokeRecordVideoOptions | null;
  /** Optional app-specific click & state probes (Shadow-DOM-piercing). */
  interactions?: readonly SmokeInteraction[];
  /** When true, runs each `interactions` entry on a fresh page instead of sharing one page. Defaults to `false`. */
  isolateInteractions?: boolean;
  /** Optional opt-in mock MCP Host-RPC bridge (`ui/initialize`, `tools/call`, `resources/read`, `ui/message`) for connected smoke & showcase runs. */
  mockHost?: SmokeMockHostOptions;
  /** Optional additional UI states to activate, audit, and screenshot when `screenshotsDir` is set. */
  captureStates?: readonly SmokeCaptureState[];
  /** Opt-in real-Chromium check asserting visible toasts clear the bottom dock (`toastBottom <= dockTop`). */
  assertToastDockClearance?: boolean | SmokeToastClearanceOptions;
  /** Opt-in real-Chromium check asserting `.kit-bind-*` controls have zero native `title` leaks and render live opaque high-contrast tooltips. */
  assertBindTooltipVisibility?: boolean | SmokeBindTooltipOptions;
  /** Opt-in real-Chromium check asserting zero horizontal overflow or element clipping at narrow pane width (`420px` default). */
  assertNarrowPaneLayout?: boolean | SmokeNarrowPaneOptions;
  /** Opt-in real-Chromium check asserting visible interactive controls are not occluded by overlays, toasts, or sticky bars. */
  assertNoControlOcclusion?: boolean | SmokeControlOcclusionOptions;
}

export interface HeadlessSmokeOptions extends SmokeChecksOptions {
  htmlPath: string;
}

export interface HeadlessBrowserCheckResult {
  executed: boolean;
  kind: "playwright" | "none";
  status: "passed" | "failed" | "skipped";
  reason?: string;
  executablePath?: string;
  details: string[];
  screenshots: string[];
  videos: string[];
}

export interface HeadlessSmokeReport {
  ok: boolean;
  htmlPath: string;
  audit: HtmlAuditReport;
  browser: HeadlessBrowserCheckResult;
}

export interface RgbaColor {
  r: number;
  g: number;
  b: number;
  a: number;
}

export interface ContrastScenario {
  /** Human-readable scenario name reported in violations and screenshot filenames. */
  name: string;
  /** Host environment theme (`"light"` or `"dark"`) used for media emulation and injected host CSS tokens. */
  hostTheme: ThemeMode;
  /** User theme preference (`"system"`, `"light"`, or `"dark"`) under test. */
  appTheme: ThemePreference;
  /** Optional host CSS variables injected via mock host context (defaults to `HOST_LIGHT_VARIABLES` or `HOST_DARK_VARIABLES`). */
  hostVariables?: HostStyleVariables;
  /** Optional host font CSS injected via `ctx.styles.css.fonts`. */
  hostFontsCss?: string;
  /** Optional Shadow-piercing selector(s) clicked in order before running the contrast audit (e.g., open Settings dialog or pick Dark Mode). */
  clicks?: readonly string[];
  /** Set true when `clicks` itself switches the app's theme (disables automatic fallback `data-theme` injection before clicking). */
  clicksHandleTheme?: boolean;
  /** Optional JS snippet evaluated inside the app frame to activate a theme override or interactive modal state. */
  setupScript?: string;
  /** Optional Shadow-piercing CSS selector scoping the audit (e.g., `"dialog[open]"`). Defaults to the entire document + open Shadow roots. */
  scopeSelector?: string;
  /** Viewport override for this scenario. Defaults to `opts.viewport` (`420x780`). */
  viewport?: SmokeViewport;
  /** When true, fails if no visible open `<dialog open>` is present when auditing this scenario. */
  expectOpenDialog?: boolean;
}

export interface ContrastViolation {
  scenario: string;
  kind: "text" | "border" | "icon" | "theme-bleed" | "setup" | "runtime";
  element: string;
  text?: string;
  foreground?: string;
  background?: string;
  ratio?: number;
  minRatio?: number;
  message: string;
}

export interface ContrastAuditOptions {
  /** Path to the built single-file HTML bundle to audit in real Chromium. */
  htmlPath: string;
  /**
   * Fail-closed by default (`true`): throws an actionable error if Playwright or Chromium is unavailable.
   * Set to `false` only in unit tests simulating missing browsers.
   */
  requireBrowser?: boolean;
  /** Explicit Chromium executable path override. Pass `null` to simulate a missing browser in tests. */
  executablePath?: string | null;
  /** Default viewport for contrast scenarios. Defaults to `{ width: 420, height: 780 }`. */
  viewport?: SmokeViewport;
  /**
   * Optional mock MCP Host-RPC configuration (`toolHandlers`, `initialToolResult`, etc.).
   * Defaults to an enabled mock MCP host so apps using `connectAndBindTheme` receive real
   * `ui/initialize` and `ui/notifications/host-context-changed` host CSS tokens.
   * Pass `false` to load the HTML file directly without an iframe host wrapper.
   */
  mockHost?: SmokeMockHostOptions | false;
  /**
   * Explicit list of scenarios to audit. When omitted, runs:
   * `system-light`, `system-dark`, `dark-in-light-host`, and `light-in-dark-host`
   * (plus opposite-theme open-dialog scenarios for every selector in `dialogTriggers`).
   */
  scenarios?: readonly ContrastScenario[];
  /** Optional Shadow-piercing selectors that open modals/dialogs (e.g., `["#open-settings-btn"]`) to audit under opposite-theme hosts. */
  dialogTriggers?: readonly string[];
  /**
   * Optional JS function body executed inside the app frame with argument `appTheme` (`"system" | "light" | "dark"`)
   * to trigger the app's own Theme preference switch (for example: `window.__setTheme(appTheme)`).
   */
  applyAppThemeScript?: string;
  /** Minimum WCAG 2.2 AA contrast ratio for normal text. Defaults to `4.5`. */
  minTextRatio?: number;
  /** Minimum WCAG 2.2 AA contrast ratio for large text (`>= 24px` or `>= 18.66px` bold). Defaults to `3.0`. */
  minLargeTextRatio?: number;
  /** Minimum WCAG 2.2 SC 1.4.11 non-text contrast ratio for borders and icons. Defaults to `3.0`. */
  minNonTextRatio?: number;
  /** Check WCAG 2.2 SC 1.4.11 active control borders and icons in addition to text. Defaults to `true`. */
  checkNonText?: boolean;
  /** Fail if any inline `--color-*` property or `<style data-kit-host-fonts>` remains during explicit `"light"`/`"dark"` overrides. Defaults to `true`. */
  assertNoHostColorBleed?: boolean;
  /** Optional directory where per-scenario PNG screenshots will be saved. */
  screenshotsDir?: string;
  /** Filename prefix for screenshots. Defaults to sanitized HTML basename. */
  screenshotPrefix?: string;
}

export interface ContrastAuditReport {
  ok: boolean;
  htmlPath: string;
  executablePath: string;
  scenariosRun: string[];
  checkedElements: number;
  violations: ContrastViolation[];
  screenshots: string[];
}

/**
 * Canonical Light host CSS custom properties used by `runContrastAudit` to test
 * explicit Dark Mode isolation against opposite-theme host injection.
 */
export const HOST_LIGHT_VARIABLES: HostStyleVariables = Object.freeze({
  "--color-background-primary": "#ffffff",
  "--color-background-secondary": "#f1f5f9",
  "--color-background-tertiary": "#e2e8f0",
  "--color-background-info": "#eff6ff",
  "--color-background-success": "#ecfdf5",
  "--color-background-warning": "#fffbeb",
  "--color-background-danger": "#fef2f2",
  "--color-text-primary": "#0f172a",
  "--color-text-secondary": "#475569",
  "--color-text-tertiary": "#526074",
  "--color-text-inverse": "#f8fafc",
  "--color-text-info": "#1d4ed8",
  "--color-text-success": "#047857",
  "--color-text-warning": "#9a4508",
  "--color-text-danger": "#b91c1c",
  "--color-border-primary": "#78869c",
  "--color-border-secondary": "#cbd5e1",
  "--color-ring-primary": "#2563eb",
});

/**
 * Canonical Dark host CSS custom properties used by `runContrastAudit` to test
 * explicit Light Mode isolation against opposite-theme host injection.
 */
export const HOST_DARK_VARIABLES: HostStyleVariables = Object.freeze({
  "--color-background-primary": "#111318",
  "--color-background-secondary": "#1b1f2a",
  "--color-background-tertiary": "#252a38",
  "--color-background-info": "#1b2b48",
  "--color-background-success": "#14352c",
  "--color-background-warning": "#3b2810",
  "--color-background-danger": "#3f1b22",
  "--color-text-primary": "#f1f5f9",
  "--color-text-secondary": "#cbd5e1",
  "--color-text-tertiary": "#94a3b8",
  "--color-text-inverse": "#111318",
  "--color-text-info": "#c2dcff",
  "--color-text-success": "#9ef0cc",
  "--color-text-warning": "#fde08d",
  "--color-text-danger": "#ffc2c9",
  "--color-border-primary": "#8390a8",
  "--color-border-secondary": "#3e4559",
  "--color-ring-primary": "#8ab4f8",
});

function parseCssChannel(token: string, maxVal: number): number {
  const trimmed = token.trim();
  if (trimmed.endsWith("%")) {
    const pct = parseFloat(trimmed.slice(0, -1));
    return Number.isNaN(pct) ? 0 : Math.max(0, Math.min(maxVal, (pct / 100) * maxVal));
  }
  const num = parseFloat(trimmed);
  return Number.isNaN(num) ? 0 : Math.max(0, Math.min(maxVal, num));
}

/**
 * Parses CSS color strings (`transparent`, `#hex`, `rgb()`, `rgba()`, CSS Color 4 slash alpha,
 * percentage channels, and `color(srgb ...)`) into normalized RGBA channels (`r/g/b` in `0..255`, `a` in `0..1`).
 */
export function parseCssColor(raw: string): RgbaColor {
  if (!raw) {
    return { r: 0, g: 0, b: 0, a: 0 };
  }
  const trimmed = raw.trim().toLowerCase();
  if (trimmed === "transparent") {
    return { r: 0, g: 0, b: 0, a: 0 };
  }

  // #rgb, #rgba, #rrggbb, #rrggbbaa
  const hexMatch = /^#([0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/.exec(trimmed);
  if (hexMatch) {
    const hex = hexMatch[1]!;
    if (hex.length === 3 || hex.length === 4) {
      const r = parseInt(hex[0]! + hex[0]!, 16);
      const g = parseInt(hex[1]! + hex[1]!, 16);
      const b = parseInt(hex[2]! + hex[2]!, 16);
      const a = hex.length === 4 ? parseInt(hex[3]! + hex[3]!, 16) / 255 : 1;
      return { r, g, b, a };
    }
    const r = parseInt(hex.slice(0, 2), 16);
    const g = parseInt(hex.slice(2, 4), 16);
    const b = parseInt(hex.slice(4, 6), 16);
    const a = hex.length === 8 ? parseInt(hex.slice(6, 8), 16) / 255 : 1;
    return { r, g, b, a };
  }

  // rgb(r, g, b) / rgba(r, g, b, a) / rgb(r g b / a) with optional % or scientific notation
  const rgbMatch =
    /^rgba?\(\s*([0-9]*\.?[0-9]+(?:e[+-]?[0-9]+)?%?)\s*[,\s]\s*([0-9]*\.?[0-9]+(?:e[+-]?[0-9]+)?%?)\s*[,\s]\s*([0-9]*\.?[0-9]+(?:e[+-]?[0-9]+)?%?)(?:\s*[,/]\s*([0-9]*\.?[0-9]+(?:e[+-]?[0-9]+)?%?))?\s*\)$/.exec(
      trimmed,
    );
  if (rgbMatch) {
    const r = parseCssChannel(rgbMatch[1]!, 255);
    const g = parseCssChannel(rgbMatch[2]!, 255);
    const b = parseCssChannel(rgbMatch[3]!, 255);
    const a = rgbMatch[4] !== undefined ? parseCssChannel(rgbMatch[4], 1) : 1;
    return { r, g, b, a };
  }

  // color(srgb r g b) / color(srgb r g b / a)
  const srgbMatch =
    /^color\(\s*srgb\s+([+-]?[0-9]*\.?[0-9]+(?:e[+-]?[0-9]+)?%?)\s+([+-]?[0-9]*\.?[0-9]+(?:e[+-]?[0-9]+)?%?)\s+([+-]?[0-9]*\.?[0-9]+(?:e[+-]?[0-9]+)?%?)(?:\s*\/\s*([+-]?[0-9]*\.?[0-9]+(?:e[+-]?[0-9]+)?%?))?\s*\)$/.exec(
      trimmed,
    );
  if (srgbMatch) {
    const r = parseCssChannel(srgbMatch[1]!, 1) * 255;
    const g = parseCssChannel(srgbMatch[2]!, 1) * 255;
    const b = parseCssChannel(srgbMatch[3]!, 1) * 255;
    const a = srgbMatch[4] !== undefined ? parseCssChannel(srgbMatch[4], 1) : 1;
    return { r, g, b, a };
  }

  return { r: 0, g: 0, b: 0, a: 1 };
}

/**
 * Composites a foreground RGBA color over a background RGBA color using Porter-Duff source-over.
 */
export function compositeRgba(fg: RgbaColor, bg: RgbaColor): RgbaColor {
  const fa = Math.max(0, Math.min(1, fg.a));
  const ba = Math.max(0, Math.min(1, bg.a));
  const outA = fa + ba * (1 - fa);
  if (outA <= 0) {
    return { r: 0, g: 0, b: 0, a: 0 };
  }
  return {
    r: (fg.r * fa + bg.r * ba * (1 - fa)) / outA,
    g: (fg.g * fa + bg.g * ba * (1 - fa)) / outA,
    b: (fg.b * fa + bg.b * ba * (1 - fa)) / outA,
    a: outA,
  };
}

function srgbChannelLuminance(c255: number): number {
  const c = Math.max(0, Math.min(255, c255)) / 255;
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function srgbRelativeLuminance(rgb: RgbaColor): number {
  return (
    0.2126 * srgbChannelLuminance(rgb.r) +
    0.7152 * srgbChannelLuminance(rgb.g) +
    0.0722 * srgbChannelLuminance(rgb.b)
  );
}

/**
 * Computes WCAG 2.2 contrast ratio between foreground and background RGBA colors.
 * Translucent foregrounds are alpha-composited over `bg` before computing luminance.
 */
export function computeContrastRatio(
  fg: RgbaColor,
  bg: RgbaColor,
  canvas: RgbaColor = { r: 255, g: 255, b: 255, a: 1 },
): number {
  const resolvedBg = bg.a < 0.999 ? compositeRgba(bg, canvas) : bg;
  const resolvedFg = fg.a < 0.999 ? compositeRgba(fg, resolvedBg) : fg;
  const l1 = srgbRelativeLuminance(resolvedFg);
  const l2 = srgbRelativeLuminance(resolvedBg);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

interface PlaywrightConsoleMessageLike {
  type: () => string;
  text: () => string;
}

interface PlaywrightVideoLike {
  path: () => Promise<string>;
}

export interface PlaywrightFrameLike {
  name?: () => string;
  page?: () => PlaywrightPageLike;
  evaluate: <T, Arg = unknown>(
    fn: string | ((arg: Arg) => T | Promise<T>) | (() => T | Promise<T>),
    arg?: Arg,
  ) => Promise<T>;
}

export interface PlaywrightPageLike {
  on(event: "pageerror", listener: (err: unknown) => void): unknown;
  on(event: "console", listener: (msg: unknown) => void): unknown;
  addInitScript: (script: string | (() => void)) => Promise<void>;
  exposeFunction?: (
    name: string,
    fn: (...args: unknown[]) => unknown,
  ) => Promise<void>;
  emulateMedia: (params: { colorScheme?: "light" | "dark" | null }) => Promise<void>;
  goto: (url: string, opts?: Record<string, unknown>) => Promise<unknown>;
  setViewportSize: (size: { width: number; height: number }) => Promise<void>;
  frames?: () => PlaywrightFrameLike[];
  evaluate: <T, Arg = unknown>(
    fn: string | ((arg: Arg) => T | Promise<T>) | (() => T | Promise<T>),
    arg?: Arg,
  ) => Promise<T>;
  keyboard: {
    press: (key: string) => Promise<void>;
  };
  mouse?: {
    move: (x: number, y: number) => Promise<void>;
  };
  screenshot: (opts: { path: string; fullPage?: boolean }) => Promise<unknown>;
  video?: () => PlaywrightVideoLike | null;
  close: () => Promise<void>;
}

interface PlaywrightContextLike {
  newPage: () => Promise<PlaywrightPageLike>;
  close: () => Promise<void>;
}

interface PlaywrightBrowserLike {
  newPage: (opts?: Record<string, unknown>) => Promise<PlaywrightPageLike>;
  newContext?: (opts?: Record<string, unknown>) => Promise<PlaywrightContextLike>;
  close: () => Promise<void>;
}

interface PlaywrightModuleLike {
  chromium: {
    executablePath?: () => string;
    launch: (opts?: Record<string, unknown>) => Promise<PlaywrightBrowserLike>;
  };
}

interface ImportedPlaywright {
  packageName: "playwright" | "playwright-core";
  mod: PlaywrightModuleLike;
}

const DEFAULT_VIEWPORTS: readonly SmokeViewport[] = [
  { width: 380, height: 760 },
  { width: 720, height: 800 },
];

const KNOWN_PLAYWRIGHT_RELATIVE_BINS: readonly string[] = [
  "chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing",
  "chrome-mac/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing",
  "chrome-mac-arm64/Chromium.app/Contents/MacOS/Chromium",
  "chrome-mac/Chromium.app/Contents/MacOS/Chromium",
  "chrome-linux64/chrome",
  "chrome-linux/chrome",
  "chrome-win64/chrome.exe",
  "chrome-win/chrome.exe",
  "chrome-headless-shell-mac-arm64/chrome-headless-shell",
  "chrome-headless-shell-mac-x64/chrome-headless-shell",
  "chrome-headless-shell-linux64/chrome-headless-shell",
  "chrome-headless-shell-win64/chrome-headless-shell.exe",
  "chrome-linux/headless_shell",
  "chrome-win/headless_shell.exe",
];

const EXECUTABLE_BASENAMES = new Set([
  "Google Chrome for Testing",
  "Chromium",
  "chrome",
  "chrome.exe",
  "chrome-headless-shell",
  "headless_shell",
  "headless_shell.exe",
]);

function isRegularFile(path: string): boolean {
  try {
    return existsSync(path) && statSync(path).isFile();
  } catch {
    return false;
  }
}

function findBinaryInDir(dir: string, depth: number): string | null {
  if (depth < 0) {
    return null;
  }
  for (const rel of KNOWN_PLAYWRIGHT_RELATIVE_BINS) {
    const candidate = join(dir, rel);
    if (isRegularFile(candidate)) {
      return candidate;
    }
  }
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return null;
  }
  for (const entry of entries) {
    const full = join(dir, entry);
    let st;
    try {
      st = statSync(full);
    } catch {
      continue;
    }
    if (st.isFile() && EXECUTABLE_BASENAMES.has(entry)) {
      return full;
    }
    if (st.isDirectory() && depth > 0) {
      const nested = findBinaryInDir(full, depth - 1);
      if (nested) {
        return nested;
      }
    }
  }
  return null;
}

function getCandidatePlaywrightCacheDirs(): string[] {
  const dirs: string[] = [];
  const add = (p?: string): void => {
    if (p && p.trim().length > 0 && !dirs.includes(p)) {
      dirs.push(p);
    }
  };

  if (
    process.env.PLAYWRIGHT_BROWSERS_PATH &&
    process.env.PLAYWRIGHT_BROWSERS_PATH !== "0"
  ) {
    add(process.env.PLAYWRIGHT_BROWSERS_PATH);
  }

  const homes: string[] = [];
  const envHome = homedir();
  if (envHome) {
    homes.push(envHome);
  }
  try {
    const osHome = userInfo().homedir;
    if (osHome && !homes.includes(osHome)) {
      homes.push(osHome);
    }
  } catch {
    // Ignore when passwd entry is unavailable (e.g., stripped container UIDs).
  }

  for (const h of homes) {
    add(join(h, "Library", "Caches", "ms-playwright"));
    add(join(h, ".cache", "ms-playwright"));
    add(join(h, "AppData", "Local", "ms-playwright"));
  }
  if (process.env.XDG_CACHE_HOME) {
    add(join(process.env.XDG_CACHE_HOME, "ms-playwright"));
  }
  if (process.env.LOCALAPPDATA) {
    add(join(process.env.LOCALAPPDATA, "ms-playwright"));
  }
  return dirs;
}

function findPlaywrightFfmpegCacheDir(): string | null {
  for (const cacheDir of getCandidatePlaywrightCacheDirs()) {
    if (!existsSync(cacheDir)) {
      continue;
    }
    let entries: string[];
    try {
      entries = readdirSync(cacheDir);
    } catch {
      continue;
    }
    if (entries.some((name) => /^ffmpeg-\d+$/.test(name))) {
      return cacheDir;
    }
  }
  return null;
}

function scanPlaywrightCacheDirs(): string | null {
  for (const cacheDir of getCandidatePlaywrightCacheDirs()) {
    if (!existsSync(cacheDir)) {
      continue;
    }
    let entries: string[];
    try {
      entries = readdirSync(cacheDir);
    } catch {
      continue;
    }

    const fullChromiumDirs = entries
      .filter((name) => /^chromium-\d+$/.test(name))
      .sort((a, b) => Number(b.split("-")[1]) - Number(a.split("-")[1]));
    const headlessShellDirs = entries
      .filter((name) => /^chromium_headless_shell-\d+$/.test(name))
      .sort((a, b) => Number(b.split("-")[1]) - Number(a.split("-")[1]));

    for (const dirName of [...fullChromiumDirs, ...headlessShellDirs]) {
      const found = findBinaryInDir(join(cacheDir, dirName), 4);
      if (found) {
        return found;
      }
    }
  }

  return null;
}

function getSystemChromiumCandidates(): string[] {
  const candidates: string[] = [
    // macOS
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
    // Linux
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/usr/bin/google-chrome",
    "/usr/bin/google-chrome-stable",
    "/snap/bin/chromium",
    // Windows
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
  ];
  if (process.env.LOCALAPPDATA) {
    candidates.push(
      join(process.env.LOCALAPPDATA, "Google", "Chrome", "Application", "chrome.exe"),
    );
  }
  return candidates;
}

async function tryImportPlaywright(): Promise<ImportedPlaywright | null> {
  // Playwright evaluates `registryDirectory` once at module-load time via an IIFE
  // that reads PLAYWRIGHT_BROWSERS_PATH (falling back to HOME / XDG_CACHE_HOME).
  // When a test harness isolates HOME without setting PLAYWRIGHT_BROWSERS_PATH,
  // pre-seed PLAYWRIGHT_BROWSERS_PATH from the real user's ms-playwright cache
  // BEFORE importing playwright/playwright-core so both Chromium and bundled
  // ffmpeg video recording resolve cleanly without mutating caller env afterward.
  let restoredBrowsersPath = false;
  const prevBrowsersPath = process.env.PLAYWRIGHT_BROWSERS_PATH;
  if (!prevBrowsersPath) {
    const discovered =
      findPlaywrightFfmpegCacheDir() ??
      getCandidatePlaywrightCacheDirs().find((d) => existsSync(d)) ??
      null;
    if (discovered) {
      process.env.PLAYWRIGHT_BROWSERS_PATH = discovered;
      restoredBrowsersPath = true;
    }
  }

  try {
    const packages: readonly ("playwright" | "playwright-core")[] = [
      "playwright",
      "playwright-core",
    ];
    for (const pkgName of packages) {
      try {
        const mod = (await import(pkgName)) as { chromium?: unknown };
        if (mod && typeof mod.chromium === "object" && mod.chromium !== null) {
          return {
            packageName: pkgName,
            mod: mod as PlaywrightModuleLike,
          };
        }
      } catch {
        // Try next package candidate.
      }
    }
    return null;
  } finally {
    if (restoredBrowsersPath) {
      if (prevBrowsersPath === undefined) {
        delete process.env.PLAYWRIGHT_BROWSERS_PATH;
      } else {
        process.env.PLAYWRIGHT_BROWSERS_PATH = prevBrowsersPath;
      }
    }
  }
}

/**
 * Discovers a usable Chromium / Google Chrome executable in priority order:
 * 1. `process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` (if present on disk)
 * 2. Playwright's own cached Chromium (`chromium.executablePath()` + `ms-playwright` cache scan)
 * 3. System Chromium / Google Chrome / Edge binaries
 */
export async function detectChromiumExecutable(
  pw?: PlaywrightModuleLike | null,
): Promise<string | null> {
  // 1. Explicit environment variable override
  const envPath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH?.trim();
  if (envPath && isRegularFile(envPath)) {
    return envPath;
  }

  // 2a. Playwright's registered executablePath()
  const resolvedPw = pw === undefined ? (await tryImportPlaywright())?.mod ?? null : pw;
  if (resolvedPw && typeof resolvedPw.chromium.executablePath === "function") {
    try {
      const pwPath = resolvedPw.chromium.executablePath();
      if (pwPath && isRegularFile(pwPath)) {
        return pwPath;
      }
    } catch {
      // Ignore and continue to cache & system discovery.
    }
  }

  // 2b. Scan ms-playwright browser cache directories
  const cached = scanPlaywrightCacheDirs();
  if (cached) {
    return cached;
  }

  // 3. System Chromium / Google Chrome / Edge
  for (const candidate of getSystemChromiumCandidates()) {
    if (isRegularFile(candidate)) {
      return candidate;
    }
  }

  return null;
}

/**
 * Detects whether Playwright (`playwright` or `playwright-core`) AND a real Chromium
 * executable are available for headless visual & interaction verification.
 */
export async function detectHeadlessBrowser(): Promise<DetectedHeadlessBrowser> {
  const pw = await tryImportPlaywright();
  if (!pw) {
    return { kind: "none" };
  }
  const executablePath = await detectChromiumExecutable(pw.mod);
  if (!executablePath) {
    return { kind: "none", packageName: pw.packageName };
  }
  return {
    kind: "playwright",
    packageName: pw.packageName,
    executablePath,
  };
}

/**
 * In-page helper script injected before page scripts execute.
 * Exposes `globalThis.__kitSmoke` with Shadow-DOM-piercing queries,
 * box-model/padding checks, WCAG AA contrast computation, tab checks, and dialog checks.
 */
const IN_PAGE_SMOKE_RUNTIME = `(() => {
  const unhandledRejections = [];
  globalThis.addEventListener("unhandledrejection", (event) => {
    const reason = event && "reason" in event ? event.reason : event;
    unhandledRejections.push(String(reason instanceof Error ? reason.stack || reason.message : reason));
  });

  function getParentCrossShadow(el) {
    if (!el) return null;
    if (el.assignedSlot) return el.assignedSlot;
    if (el.parentElement) return el.parentElement;
    const root = el.getRootNode ? el.getRootNode() : null;
    if (root && root instanceof ShadowRoot && root.host instanceof Element) {
      return root.host;
    }
    return null;
  }

  function queryAllDeep(root, selector) {
    const results = [];
    const seen = new Set();
    const visitedRoots = new Set();

    function addIfMatches(el) {
      if (!el || seen.has(el) || typeof el.matches !== "function") return;
      try {
        if (el.matches(selector)) {
          seen.add(el);
          results.push(el);
        }
      } catch {
        // Ignore invalid selector on exotic nodes.
      }
    }

    function walk(node) {
      if (!node || visitedRoots.has(node)) return;
      visitedRoots.add(node);
      if (node instanceof Element) {
        addIfMatches(node);
      }
      if (typeof node.querySelectorAll === "function") {
        let matched = [];
        try {
          matched = Array.from(node.querySelectorAll(selector));
        } catch {
          matched = [];
        }
        for (const el of matched) {
          if (!seen.has(el)) {
            seen.add(el);
            results.push(el);
          }
        }
        const all = node.querySelectorAll("*");
        for (const child of all) {
          if (child.shadowRoot) {
            walk(child.shadowRoot);
          }
          if (child.tagName === "SLOT" && typeof child.assignedElements === "function") {
            const assigned = child.assignedElements({ flatten: true });
            for (const slotted of assigned) {
              walk(slotted);
            }
          }
        }
      }
    }

    walk(root || document);
    return results;
  }

  function describeElement(el) {
    if (!el || !(el instanceof Element)) return "<unknown>";
    let tag = el.tagName.toLowerCase();
    if (el.id) tag += "#" + el.id;
    const classes = Array.from(el.classList || []).slice(0, 3);
    if (classes.length > 0) tag += "." + classes.join(".");
    const root = el.getRootNode ? el.getRootNode() : null;
    if (root && root instanceof ShadowRoot && root.host instanceof Element) {
      const hostTag = root.host.tagName.toLowerCase() + (root.host.id ? "#" + root.host.id : "");
      return "[shadow:" + hostTag + "] " + tag;
    }
    return tag;
  }

  function isElementVisible(el, ignoreOwnHidden) {
    if (!el || !(el instanceof Element) || !el.isConnected) return false;
    const skipOwnHidden = ignoreOwnHidden === true;
    let cur = el;
    while (cur) {
      if (!(skipOwnHidden && cur === el) && cur.hasAttribute("hidden")) return false;
      if (cur.tagName === "DIALOG" && !cur.open) return false;
      const cs = getComputedStyle(cur);
      if (cs.display === "none" || cs.visibility === "hidden" || parseFloat(cs.opacity) === 0) {
        return false;
      }
      cur = getParentCrossShadow(cur);
    }
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  }

  let colorCanvasCtx = null;
  function parseChannelToken(token, maxVal) {
    const trimmed = String(token).trim();
    if (trimmed.endsWith("%")) {
      const pct = parseFloat(trimmed.slice(0, -1));
      return Number.isNaN(pct) ? 0 : Math.max(0, Math.min(maxVal, (pct / 100) * maxVal));
    }
    const num = parseFloat(trimmed);
    return Number.isNaN(num) ? 0 : Math.max(0, Math.min(maxVal, num));
  }

  function parseColor(raw) {
    if (!raw || raw === "transparent") return { r: 0, g: 0, b: 0, a: 0 };
    const trimmed = String(raw).trim();

    // #rgb, #rgba, #rrggbb, #rrggbbaa
    const hexMatch = /^#([0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(trimmed);
    if (hexMatch) {
      const hex = hexMatch[1];
      if (hex.length === 3 || hex.length === 4) {
        return {
          r: parseInt(hex[0] + hex[0], 16),
          g: parseInt(hex[1] + hex[1], 16),
          b: parseInt(hex[2] + hex[2], 16),
          a: hex.length === 4 ? parseInt(hex[3] + hex[3], 16) / 255 : 1,
        };
      }
      return {
        r: parseInt(hex.slice(0, 2), 16),
        g: parseInt(hex.slice(2, 4), 16),
        b: parseInt(hex.slice(4, 6), 16),
        a: hex.length === 8 ? parseInt(hex.slice(6, 8), 16) / 255 : 1,
      };
    }

    // rgb(r, g, b) / rgba(r, g, b, a) / rgb(r g b / a) with optional % or scientific notation
    const rgbMatch = /^rgba?\\(\\s*([0-9]*\\.?[0-9]+(?:e[+-]?[0-9]+)?%?)\\s*[,\\s]\\s*([0-9]*\\.?[0-9]+(?:e[+-]?[0-9]+)?%?)\\s*[,\\s]\\s*([0-9]*\\.?[0-9]+(?:e[+-]?[0-9]+)?%?)(?:\\s*[,\\/]\\s*([0-9]*\\.?[0-9]+(?:e[+-]?[0-9]+)?%?))?\\s*\\)$/i.exec(trimmed);
    if (rgbMatch) {
      return {
        r: parseChannelToken(rgbMatch[1], 255),
        g: parseChannelToken(rgbMatch[2], 255),
        b: parseChannelToken(rgbMatch[3], 255),
        a: rgbMatch[4] !== undefined ? parseChannelToken(rgbMatch[4], 1) : 1,
      };
    }

    // color(srgb r g b) / color(srgb r g b / a)
    const srgbMatch = /^color\\(\\s*srgb\\s+([0-9]*\\.?[0-9]+(?:e[+-]?[0-9]+)?%?)\\s+([0-9]*\\.?[0-9]+(?:e[+-]?[0-9]+)?%?)\\s+([0-9]*\\.?[0-9]+(?:e[+-]?[0-9]+)?%?)(?:\\s*\\/\\s*([0-9]*\\.?[0-9]+(?:e[+-]?[0-9]+)?%?))?\\s*\\)$/i.exec(trimmed);
    if (srgbMatch) {
      return {
        r: parseChannelToken(srgbMatch[1], 1) * 255,
        g: parseChannelToken(srgbMatch[2], 1) * 255,
        b: parseChannelToken(srgbMatch[3], 1) * 255,
        a: srgbMatch[4] !== undefined ? parseChannelToken(srgbMatch[4], 1) : 1,
      };
    }

    // Canvas fallback for other CSS Color 4 spaces (oklch, display-p3, lab, etc.)
    try {
      if (!colorCanvasCtx) {
        const canvas = document.createElement("canvas");
        canvas.width = 1;
        canvas.height = 1;
        colorCanvasCtx = canvas.getContext("2d", { willReadFrequently: true });
      }
      if (colorCanvasCtx) {
        colorCanvasCtx.clearRect(0, 0, 1, 1);
        colorCanvasCtx.fillStyle = "rgba(0,0,0,0)";
        colorCanvasCtx.fillStyle = trimmed;
        colorCanvasCtx.fillRect(0, 0, 1, 1);
        const data = colorCanvasCtx.getImageData(0, 0, 1, 1).data;
        return { r: data[0], g: data[1], b: data[2], a: data[3] / 255 };
      }
    } catch {
      // Fall through
    }
    return { r: 0, g: 0, b: 0, a: 1 };
  }

  function compositeOver(fg, bg) {
    const fa = Math.max(0, Math.min(1, fg.a));
    const ba = Math.max(0, Math.min(1, bg.a));
    const a = fa + ba * (1 - fa);
    if (a <= 0) return { r: 0, g: 0, b: 0, a: 0 };
    return {
      r: (fg.r * fa + bg.r * ba * (1 - fa)) / a,
      g: (fg.g * fa + bg.g * ba * (1 - fa)) / a,
      b: (fg.b * fa + bg.b * ba * (1 - fa)) / a,
      a,
    };
  }

  function defaultCanvasColor(theme) {
    return theme === "dark"
      ? { r: 22, g: 24, b: 31, a: 1 }
      : { r: 255, g: 255, b: 255, a: 1 };
  }

  function isTopLayerModalDialog(node) {
    if (!node || node.tagName !== "DIALOG" || node.open !== true) return false;
    try {
      return typeof node.matches === "function" && node.matches(":modal");
    } catch {
      return false;
    }
  }

  function forEachClippingAncestor(el, visit) {
    let cur = el;
    while (cur && cur !== document.documentElement) {
      const curCs = getComputedStyle(cur);
      if (curCs.position === "fixed" || isTopLayerModalDialog(cur)) {
        break;
      }
      const anc = getParentCrossShadow(cur);
      if (!anc || anc === document.documentElement) break;
      const ancCs = getComputedStyle(anc);
      if (visit(anc, ancCs) === true) {
        return true;
      }
      cur = anc;
    }
    return false;
  }

  // Exact W3C CSS Compositing & Blending calculation incorporating both RGBA alpha,
  // ancestor CSS opacity stacking groups, and top-layer :modal <dialog> boundaries.
  function resolveEffectiveColors(el, fgColorRaw, theme, canvasOverride) {
    const chain = [];
    let cur = el;
    let modalBackdropColor = null;
    while (cur) {
      const cs = getComputedStyle(cur);
      const op = parseFloat(cs.opacity);
      chain.push({
        bg: parseColor(cs.backgroundColor),
        opacity: Number.isNaN(op) ? 1 : Math.max(0, Math.min(1, op)),
      });
      // Top-layer modal <dialog> renders above its own ::backdrop, independent of DOM ancestor opacity/bg.
      if (isTopLayerModalDialog(cur)) {
        try {
          const bd = parseColor(getComputedStyle(cur, "::backdrop").backgroundColor);
          if (bd.a > 0) modalBackdropColor = bd;
        } catch {
          // Ignore if ::backdrop style is unavailable.
        }
        break;
      }
      cur = getParentCrossShadow(cur);
    }
    let base = canvasOverride || defaultCanvasColor(theme);
    if (modalBackdropColor) {
      base = compositeOver(modalBackdropColor, base);
    }
    if (chain.length === 0) {
      return { fg: compositeOver(fgColorRaw, base), bg: base };
    }

    function paintGroup(i, includeFg) {
      const n = chain[i];
      const layer = n.bg.a > 0 ? { r: n.bg.r, g: n.bg.g, b: n.bg.b, a: n.bg.a } : { r: 0, g: 0, b: 0, a: 0 };
      if (i === 0) {
        return includeFg ? compositeOver(fgColorRaw, layer) : layer;
      }
      const childLayer = paintGroup(i - 1, includeFg);
      const nextNode = chain[i - 1];
      const scaledChild = nextNode.opacity < 0.999
        ? { r: childLayer.r, g: childLayer.g, b: childLayer.b, a: childLayer.a * nextNode.opacity }
        : childLayer;
      return compositeOver(scaledChild, layer);
    }

    function compositeFromIndex(idx, backdrop, includeFg) {
      const node = chain[idx];
      if (node.opacity < 0.999) {
        const groupLayer = paintGroup(idx, includeFg);
        const scaled = {
          r: groupLayer.r,
          g: groupLayer.g,
          b: groupLayer.b,
          a: groupLayer.a * node.opacity,
        };
        return compositeOver(scaled, backdrop);
      }
      const curColor = node.bg.a > 0 ? compositeOver(node.bg, backdrop) : backdrop;
      if (idx === 0) {
        return includeFg ? compositeOver(fgColorRaw, curColor) : curColor;
      }
      return compositeFromIndex(idx - 1, curColor, includeFg);
    }

    return {
      bg: compositeFromIndex(chain.length - 1, base, false),
      fg: compositeFromIndex(chain.length - 1, base, true),
    };
  }

  function resolveEffectiveBackground(el, theme, canvasOverride) {
    return resolveEffectiveColors(el, { r: 0, g: 0, b: 0, a: 0 }, theme, canvasOverride).bg;
  }

  function colorDistance(a, b) {
    return Math.sqrt(
      Math.pow(a.r - b.r, 2) +
      Math.pow(a.g - b.g, 2) +
      Math.pow(a.b - b.b, 2),
    );
  }

  function channelLuminance(c255) {
    const c = Math.max(0, Math.min(255, c255)) / 255;
    return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  }

  function relativeLuminance(rgb) {
    return (
      0.2126 * channelLuminance(rgb.r) +
      0.7152 * channelLuminance(rgb.g) +
      0.0722 * channelLuminance(rgb.b)
    );
  }

  function contrastRatio(fg, bg) {
    const l1 = relativeLuminance(fg);
    const l2 = relativeLuminance(bg);
    const lighter = Math.max(l1, l2);
    const darker = Math.min(l1, l2);
    return (lighter + 0.05) / (darker + 0.05);
  }

  function formatRgb(c) {
    return "rgb(" + Math.round(c.r) + ", " + Math.round(c.g) + ", " + Math.round(c.b) + ")";
  }

  function waitFrames() {
    return new Promise((resolveFrame) => {
      requestAnimationFrame(() => requestAnimationFrame(() => resolveFrame(undefined)));
    });
  }

  function collectFiniteAnimations() {
    const roots = [document];
    for (const el of queryAllDeep(document, "*")) {
      if (el.shadowRoot) {
        roots.push(el.shadowRoot);
      }
    }
    const finite = [];
    for (const root of roots) {
      if (!root || typeof root.getAnimations !== "function") continue;
      let anims = [];
      try {
        anims = root.getAnimations();
      } catch {
        continue;
      }
      for (const anim of anims) {
        try {
          const timing = anim.effect && typeof anim.effect.getComputedTiming === "function"
            ? anim.effect.getComputedTiming()
            : null;
          if (timing && Number.isFinite(timing.iterations)) {
            finite.push(anim);
          }
        } catch {
          // Ignore exotic animations whose timing cannot be inspected.
        }
      }
    }
    return finite;
  }

  async function waitForTransitions(opts) {
    const cfg = opts && typeof opts === "object" ? opts : {};
    const timeoutMs = typeof cfg.timeoutMs === "number" && cfg.timeoutMs >= 0 ? cfg.timeoutMs : 500;
    const finishFinite = cfg.finishFinite !== false;

    await waitFrames();
    const anims = collectFiniteAnimations();
    const pending = [];
    for (const anim of anims) {
      if (finishFinite) {
        try {
          anim.finish();
        } catch {
          // Fall through to awaiting anim.finished below.
        }
      }
      if (anim.playState === "running" || anim.playState === "pending") {
        pending.push(anim.finished.catch(() => undefined));
      }
    }
    if (pending.length > 0 && timeoutMs > 0) {
      let timerId;
      try {
        await Promise.race([
          Promise.allSettled(pending),
          new Promise((resolveTimer) => {
            timerId = setTimeout(resolveTimer, timeoutMs);
          }),
        ]);
      } finally {
        clearTimeout(timerId);
      }
    }
    await waitFrames();
  }

  function findFirstVisible(sel) {
    return queryAllDeep(document, sel).find((el) => isElementVisible(el)) || null;
  }

  function findVisibleCenter(sel) {
    const el = findFirstVisible(sel);
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    return { cx: rect.left + rect.width / 2, cy: rect.top + rect.height / 2 };
  }

  function clickVisible(sel) {
    const el = findFirstVisible(sel);
    if (!el) return false;
    el.click();
    return true;
  }

  function setBindHover(cfg) {
    const el = findFirstVisible(cfg.selector);
    if (!el) return;
    if (cfg.active) {
      if (typeof el.focus === "function") {
        try {
          el.focus({ preventScroll: true });
        } catch {
          // Ignore unfocusable element.
        }
      }
      el.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
      el.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
    } else {
      el.dispatchEvent(new MouseEvent("mouseout", { bubbles: true }));
      el.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
      if (typeof el.blur === "function") el.blur();
    }
  }

  function isNodeWithinCrossShadow(node, ancestor) {
    if (!node || !ancestor) return false;
    let cur = node;
    while (cur) {
      if (cur === ancestor) return true;
      if (cur instanceof Element && cur.assignedSlot) {
        cur = cur.assignedSlot;
        continue;
      }
      if (cur.parentNode) {
        cur = cur.parentNode;
        continue;
      }
      const root = cur.getRootNode ? cur.getRootNode() : null;
      if (root && root instanceof ShadowRoot && root.host) {
        cur = root.host;
        continue;
      }
      break;
    }
    return false;
  }

  function deepElementFromPoint(x, y) {
    let hit = typeof document.elementFromPoint === "function" ? document.elementFromPoint(x, y) : null;
    const seen = new Set();
    while (hit && hit.shadowRoot && typeof hit.shadowRoot.elementFromPoint === "function" && !seen.has(hit)) {
      seen.add(hit);
      const inner = hit.shadowRoot.elementFromPoint(x, y);
      if (!inner || inner === hit) break;
      hit = inner;
    }
    return hit;
  }

  function auditToastDockClearance(cfg) {
    const dockSelector = (cfg && cfg.dockSelector) || ".kit-zone-dock";
    const toastSelector = (cfg && cfg.toastSelector) || ".kit-toast";
    const tolerancePx = typeof (cfg && cfg.tolerancePx) === "number" ? cfg.tolerancePx : 1;
    const requireToast = !(cfg && cfg.requireToast === false);
    const checkOpaque = !(cfg && cfg.checkOpaque === false);
    const violations = [];

    const dock = queryAllDeep(document, dockSelector).find(isElementVisible) || null;
    const toasts = queryAllDeep(document, toastSelector).filter(isElementVisible);
    const dockRect = dock ? dock.getBoundingClientRect() : null;

    if (!dock) {
      if (requireToast) {
        violations.push('Bottom-dock toast clearance failed: no visible bottom dock matched "' + dockSelector + '".');
      }
      return {
        ok: violations.length === 0,
        toastCount: toasts.length,
        maxToastBottom: null,
        dockTop: null,
        violations,
      };
    }

    if (toasts.length === 0) {
      if (requireToast) {
        violations.push('Bottom-dock toast clearance failed: no visible toast matched "' + toastSelector + '".');
      }
      return {
        ok: violations.length === 0,
        toastCount: 0,
        maxToastBottom: null,
        dockTop: Number(dockRect.top.toFixed(2)),
        violations,
      };
    }

    let maxBottom = -Infinity;
    for (const toast of toasts) {
      const rect = toast.getBoundingClientRect();
      if (rect.bottom > maxBottom) maxBottom = rect.bottom;
      if (rect.bottom > dockRect.top + tolerancePx) {
        violations.push(
          "Toast " + describeElement(toast) + " overlaps bottom dock " + describeElement(dock) +
          ": toastBottom=" + rect.bottom.toFixed(1) + "px > dockTop=" + dockRect.top.toFixed(1) + "px.",
        );
      }
      if (checkOpaque) {
        const toastCs = getComputedStyle(toast);
        const bg = parseColor(toastCs.backgroundColor);
        const op = parseFloat(toastCs.opacity);
        const effAlpha = bg.a * (Number.isNaN(op) ? 1 : Math.max(0, Math.min(1, op)));
        if (effAlpha < 0.99) {
          violations.push(
            "Toast " + describeElement(toast) + " has translucent background (alpha=" + effAlpha.toFixed(2) + "; expected opaque >= 0.99).",
          );
        }
      }
    }

    return {
      ok: violations.length === 0,
      toastCount: toasts.length,
      maxToastBottom: Number.isFinite(maxBottom) ? Number(maxBottom.toFixed(2)) : null,
      dockTop: Number(dockRect.top.toFixed(2)),
      violations,
    };
  }

  function inspectBindTooltipState(cfg) {
    const bindSelector = cfg && cfg.bindSelector;
    const tooltipSelector = (cfg && cfg.tooltipSelector) || ".kit-tooltip-managed, .kit-tooltip";
    const minContrastRatio = typeof (cfg && cfg.minContrastRatio) === "number" ? cfg.minContrastRatio : 4.5;
    const requireBindControl = !(cfg && cfg.requireBindControl === false);
    const theme = document.documentElement.getAttribute("data-theme") === "dark" ? "dark" : "light";
    const violations = [];
    const nativeTitleLeaks = [];

    const bindNodes = queryAllDeep(document, '[class*="kit-bind"], [class*="kit-bind"] *');
    const seenBind = new Set();
    for (const node of bindNodes) {
      if (seenBind.has(node)) continue;
      seenBind.add(node);
      if (node.hasAttribute("title")) {
        const desc = describeElement(node);
        const val = node.getAttribute("title") || "";
        nativeTitleLeaks.push(desc + ' (title="' + val.slice(0, 60) + '")');
        violations.push('Native title attribute leak on ' + desc + ': title="' + val.slice(0, 60) + '" (use data-kit-tooltip instead).');
      }
    }

    const bindControls = queryAllDeep(document, bindSelector).filter((el) => isElementVisible(el));
    if (bindControls.length === 0) {
      if (requireBindControl) {
        violations.push('Bind tooltip check failed: no visible bind control matched "' + bindSelector + '".');
      }
      return {
        ok: violations.length === 0,
        checkedBindElements: seenBind.size,
        nativeTitleLeaks,
        tooltipText: null,
        tooltipOpacity: null,
        tooltipContrastRatio: null,
        violations,
      };
    }

    const isManaged = document.documentElement.getAttribute("data-kit-tooltips-managed") === "true";
    const visibleTips = queryAllDeep(document, tooltipSelector).filter((el) => isElementVisible(el, true));
    if (isManaged) {
      const hoverTips = queryAllDeep(document, ".kit-tooltip-anchor .kit-tooltip").filter((el) => isElementVisible(el, true));
      if (hoverTips.length > 0) {
        violations.push("Duplicate CSS hover tooltip remained visible while managed tooltips (data-kit-tooltips-managed=true) were active.");
      }
    }

    if (visibleTips.length === 0) {
      violations.push('Bind tooltip check failed: hovering "' + describeElement(bindControls[0]) + '" did not render a visible tooltip matching "' + tooltipSelector + '".');
      return {
        ok: violations.length === 0,
        checkedBindElements: seenBind.size,
        nativeTitleLeaks,
        tooltipText: null,
        tooltipOpacity: null,
        tooltipContrastRatio: null,
        violations,
      };
    }

    const tip = visibleTips.find((t) => t.classList.contains("kit-tooltip-managed")) || visibleTips[0];
    const tipText = (tip.textContent || "").trim().replace(/\\s+/g, " ");
    const cs = getComputedStyle(tip);
    const bgRaw = parseColor(cs.backgroundColor);
    const tipOp = parseFloat(cs.opacity);
    const effTipAlpha = bgRaw.a * (Number.isNaN(tipOp) ? 1 : Math.max(0, Math.min(1, tipOp)));
    const fgRaw = parseColor(cs.color);
    const resolved = resolveEffectiveColors(tip, fgRaw, theme);
    const ratio = contrastRatio(resolved.fg, resolved.bg);

    if (!tipText) {
      violations.push("Live tooltip " + describeElement(tip) + " rendered with empty text.");
    }
    if (effTipAlpha < 0.99) {
      violations.push(
        "Live tooltip " + describeElement(tip) + " background is not opaque (alpha=" + effTipAlpha.toFixed(2) + ", bg=" + cs.backgroundColor + ").",
      );
    }
    if (ratio + 0.005 < minContrastRatio) {
      violations.push(
        "Live tooltip " + describeElement(tip) + ' ("' + tipText.slice(0, 40) + '") WCAG AA contrast failure: fg=' +
        formatRgb(resolved.fg) + " bg=" + formatRgb(resolved.bg) + " ratio=" + ratio.toFixed(2) + ":1 (min " + minContrastRatio.toFixed(1) + ":1).",
      );
    }

    return {
      ok: violations.length === 0,
      checkedBindElements: seenBind.size,
      nativeTitleLeaks,
      tooltipText: tipText,
      tooltipOpacity: Number(effTipAlpha.toFixed(3)),
      tooltipContrastRatio: Number(ratio.toFixed(2)),
      violations,
    };
  }

  function auditNarrowPaneLayout(cfg) {
    const tolerancePx = typeof (cfg && cfg.tolerancePx) === "number" ? cfg.tolerancePx : 1;
    const checkElementClipping = !(cfg && cfg.checkElementClipping === false);
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const docScrollW = document.documentElement.scrollWidth;
    const bodyScrollW = document.body ? document.body.scrollWidth : 0;
    const scrollWidth = Math.max(docScrollW, bodyScrollW);
    const clientWidth = document.documentElement.clientWidth;
    const violations = [];
    const clippedElements = [];

    if (scrollWidth > clientWidth + tolerancePx) {
      violations.push(
        "Narrow-pane (" + vw + "px) horizontal overflow: scrollWidth=" + scrollWidth + "px > clientWidth=" + clientWidth + "px.",
      );
    }

    if (checkElementClipping) {
      const targets = queryAllDeep(
        document,
        'button, a[href], input:not([type="hidden"]), select, textarea, [role="button"], [role="tab"], .kit-pill, .kit-bind-pill, .kit-bind-btn, h1, h2, h3',
      );
      const seen = new Set();
      for (const el of targets) {
        if (seen.has(el) || !isElementVisible(el)) continue;
        seen.add(el);
        const cs = getComputedStyle(el);
        if (isVisuallyHidden(el, cs)) continue;
        const rect = el.getBoundingClientRect();
        const desc = describeElement(el);

        // Walk nearest-to-farthest ancestors once:
        // - explicit horizontal-only scrollers (overflow-x: auto/scroll + overflow-y: hidden/clip,
        //   e.g. .kit-toolbar[data-layout="scroll"]) exempt their children from outer/viewport clipping.
        // - inner overflow-x: hidden/clip or 2D/vertical overflow: auto containers (e.g. .kit-zone-stage)
        //   fail closed whenever a control overflows the container's horizontal bounds.
        let hitAncestorViolation = false;
        let exemptFromViewportClip = false;
        forEachClippingAncestor(el, (anc, ancCs) => {
          const isHorizScroll = ancCs.overflowX === "auto" || ancCs.overflowX === "scroll";
          const isVertClip = ancCs.overflowY === "hidden" || ancCs.overflowY === "clip";
          if (isHorizScroll && isVertClip) {
            exemptFromViewportClip = true;
            return true;
          }
          if (ancCs.overflowX === "hidden" || ancCs.overflowX === "clip" || isHorizScroll) {
            const ancRect = anc.getBoundingClientRect();
            if (ancRect.width > 0 && (rect.right > ancRect.right + tolerancePx || rect.left < ancRect.left - tolerancePx)) {
              clippedElements.push(desc);
              violations.push(
                "Narrow-pane (" + vw + "px) ancestor clipping on " + desc +
                " inside " + describeElement(anc) +
                ": el=[" + rect.left.toFixed(1) + ", " + rect.right.toFixed(1) + "] container=[" +
                ancRect.left.toFixed(1) + ", " + ancRect.right.toFixed(1) + "].",
              );
              hitAncestorViolation = true;
              return true;
            }
          }
          return false;
        });

        if (!hitAncestorViolation && !exemptFromViewportClip && (rect.right > vw + tolerancePx || rect.left < -tolerancePx)) {
          clippedElements.push(desc);
          violations.push(
            "Narrow-pane (" + vw + "px) viewport clipping on " + desc +
            ": left=" + rect.left.toFixed(1) + "px right=" + rect.right.toFixed(1) + "px (viewport=" + vw + "px).",
          );
        }
      }
    }

    return {
      ok: violations.length === 0,
      width: vw,
      height: vh,
      scrollWidth,
      clientWidth,
      clippedElements,
      violations,
    };
  }

  function auditControlOcclusion(cfg) {
    const selector = (cfg && cfg.selector) ||
      'button, a[href], input:not([type="hidden"]), select, textarea, [role="button"], [role="tab"], [role="switch"]';
    const viewportOnly = !(cfg && cfg.viewportOnly === false);
    const violations = [];
    const occludedControls = [];

    let roots = [document];
    if (cfg && cfg.scopeSelector) {
      const matched = queryAllDeep(document, cfg.scopeSelector).filter(isElementVisible);
      if (matched.length === 0) {
        violations.push('Control occlusion scope "' + cfg.scopeSelector + '" matched no visible elements.');
        return { ok: false, checkedControls: 0, occludedControls, violations };
      }
      roots = matched;
    } else {
      const openDialogs = queryAllDeep(document, "dialog").filter((d) => d.open === true && isElementVisible(d));
      if (openDialogs.length > 0) {
        roots = [openDialogs[openDialogs.length - 1]];
      }
    }

    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const seen = new Set();
    let checkedControls = 0;

    for (const root of roots) {
      const controls = queryAllDeep(root, selector);
      for (const el of controls) {
        if (seen.has(el) || !isElementVisible(el) || isControlDisabledDeep(el)) continue;
        seen.add(el);
        const cs = getComputedStyle(el);
        if (cs.pointerEvents === "none" || isVisuallyHidden(el, cs)) continue;

        const rect = el.getBoundingClientRect();
        if (rect.width < 2 || rect.height < 2) continue;
        const cx = rect.left + rect.width / 2;
        const cy = rect.top + rect.height / 2;
        if (viewportOnly && (cx < 0 || cy < 0 || cx >= vw || cy >= vh)) {
          continue;
        }

        // Skip controls scrolled outside a clipping/scrolling ancestor's visible bounds
        // (e.g., content scrolled below .kit-zone-stage behind .kit-zone-dock or off .kit-toolbar[data-layout="scroll"]).
        if (viewportOnly) {
          const clippedByScrollAncestor = forEachClippingAncestor(el, (anc, ancCs) => {
            const clipsX = ancCs.overflowX === "auto" || ancCs.overflowX === "scroll" || ancCs.overflowX === "hidden" || ancCs.overflowX === "clip";
            const clipsY = ancCs.overflowY === "auto" || ancCs.overflowY === "scroll" || ancCs.overflowY === "hidden" || ancCs.overflowY === "clip";
            if (!clipsX && !clipsY) return false;
            const ancRect = anc.getBoundingClientRect();
            return (
              (clipsX && (cx < ancRect.left || cx > ancRect.right)) ||
              (clipsY && (cy < ancRect.top || cy > ancRect.bottom))
            );
          });
          if (clippedByScrollAncestor) {
            continue;
          }
        }

        checkedControls++;
        const hit = deepElementFromPoint(cx, cy);
        const isSelfOrChild = hit && (hit === el || isNodeWithinCrossShadow(hit, el));
        const isAssociatedLabel =
          hit &&
          hit.tagName === "LABEL" &&
          (hit.control === el || isNodeWithinCrossShadow(el, hit));

        if (!isSelfOrChild && !isAssociatedLabel) {
          const controlDesc = describeElement(el);
          const occluderDesc = hit ? describeElement(hit) : "<none>";
          occludedControls.push({
            control: controlDesc,
            occluder: occluderDesc,
            x: Number(cx.toFixed(1)),
            y: Number(cy.toFixed(1)),
          });
          violations.push(
            "Interactive control " + controlDesc + " is occluded at (" +
            cx.toFixed(1) + ", " + cy.toFixed(1) + ") by " + occluderDesc + ".",
          );
        }
      }
    }

    return {
      ok: violations.length === 0,
      checkedControls,
      occludedControls,
      violations,
    };
  }

  function queryShadowDialogsInfo(cfg) {
    const selector = (cfg && cfg.selector) || "dialog";
    const openOnly = Boolean(cfg && cfg.openOnly);
    const dialogs = queryAllDeep(document, selector).filter((el) => {
      if (el.tagName !== "DIALOG") return false;
      return openOnly ? el.open === true : true;
    });
    const vw = window.innerWidth;
    return dialogs.map((dlg) => {
      const root = dlg.getRootNode ? dlg.getRootNode() : null;
      let hostSelector = null;
      if (root && root instanceof ShadowRoot && root.host instanceof Element) {
        hostSelector = describeElement(root.host);
      }
      const isModal = isTopLayerModalDialog(dlg);
      const rect = dlg.getBoundingClientRect();
      const centerDeltaPx = dlg.open && rect.width > 0
        ? Math.abs(rect.left + rect.width / 2 - vw / 2)
        : 0;
      const ariaLabelledBy = dlg.getAttribute("aria-labelledby");
      let ariaLabel = dlg.getAttribute("aria-label");
      if (!ariaLabel && ariaLabelledBy) {
        const labelNode =
          (root && typeof root.getElementById === "function" ? root.getElementById(ariaLabelledBy) : null) ||
          document.getElementById(ariaLabelledBy);
        if (labelNode) {
          ariaLabel = (labelNode.textContent || "").trim();
        }
      }
      return {
        id: dlg.id || "",
        className: typeof dlg.className === "string" ? dlg.className : "",
        hostSelector,
        open: Boolean(dlg.open),
        isModal,
        closedBy: dlg.getAttribute("closedby"),
        ariaLabel: ariaLabel || null,
        rect: {
          top: Number(rect.top.toFixed(2)),
          left: Number(rect.left.toFixed(2)),
          right: Number(rect.right.toFixed(2)),
          bottom: Number(rect.bottom.toFixed(2)),
          width: Number(rect.width.toFixed(2)),
          height: Number(rect.height.toFixed(2)),
        },
        centered: dlg.open && rect.width > 0 ? centerDeltaPx <= 16 : false,
        centerDeltaPx: Number(centerDeltaPx.toFixed(2)),
        textSnippet: (dlg.textContent || "").trim().replace(/\\s+/g, " ").slice(0, 120),
      };
    });
  }

  function auditHiddenAndBoxModelAndContrast(theme, scopeLabel, rootNode) {
    const failures = [];
    const root = rootNode || document;

    // 1. Every [hidden] element must compute display === "none"
    const ignoredHiddenTags = new Set(["SCRIPT", "STYLE", "TEMPLATE", "META", "LINK", "TITLE", "HEAD"]);
    for (const el of queryAllDeep(root, "[hidden]")) {
      if (ignoredHiddenTags.has(el.tagName)) continue;
      const cs = getComputedStyle(el);
      if (cs.display !== "none") {
        failures.push(
          "[" + scopeLabel + "] [hidden] element " + describeElement(el) +
          ' computed display="' + cs.display + '" instead of "none".',
        );
      }
    }

    // 2. Computed box-model & padding guard on kit primitives
    const boxTargets = queryAllDeep(
      root,
      ".kit-btn, .kit-input, .kit-pill, .kit-auth-card, .kit-settings-card",
    );
    for (const el of boxTargets) {
      if (!isElementVisible(el)) continue;
      const cs = getComputedStyle(el);
      const rect = el.getBoundingClientRect();
      const pt = parseFloat(cs.paddingTop) || 0;
      const pr = parseFloat(cs.paddingRight) || 0;
      const pb = parseFloat(cs.paddingBottom) || 0;
      const pl = parseFloat(cs.paddingLeft) || 0;
      const desc = describeElement(el);

      if (el.classList.contains("kit-btn-icon")) {
        if (pt < 4 || pr < 4 || pb < 4 || pl < 4) {
          failures.push(
            "[" + scopeLabel + "] Icon button " + desc +
            " padding too small (" + pt + "px " + pr + "px " + pb + "px " + pl + "px; expected >= 4px).",
          );
        }
      } else if (pt <= 0 || pr <= 0 || pb <= 0 || pl <= 0) {
        failures.push(
          "[" + scopeLabel + "] Element " + desc +
          " has collapsed 0px padding (" + pt + "px " + pr + "px " + pb + "px " + pl + "px).",
        );
      }

      if (el.classList.contains("kit-pill")) {
        if (rect.height < 18) {
          failures.push(
            "[" + scopeLabel + "] Pill " + desc +
            " height " + rect.height.toFixed(1) + "px is below 18px minimum.",
          );
        }
      } else {
        if (rect.width < 24 || rect.height < 24) {
          failures.push(
            "[" + scopeLabel + "] Element " + desc +
            " size " + rect.width.toFixed(1) + "x" + rect.height.toFixed(1) + "px is below 24x24px minimum.",
          );
        }
      }

      if (el.classList.contains("kit-btn") && !el.classList.contains("kit-btn-ghost")) {
        const borderTopW = parseFloat(cs.borderTopWidth) || 0;
        const borderTopColor = parseColor(cs.borderTopColor);
        const hasVisibleBorder = borderTopW > 0 && borderTopColor.a > 0.01;
        const ownBg = parseColor(cs.backgroundColor);
        const parentBg = resolveEffectiveBackground(getParentCrossShadow(el), theme);
        const resolvedOwnBg = compositeOver(ownBg, parentBg);
        const hasDistinctOpaqueBg = ownBg.a >= 0.85 && colorDistance(resolvedOwnBg, parentBg) > 3;

        if (!hasVisibleBorder && !hasDistinctOpaqueBg) {
          failures.push(
            "[" + scopeLabel + "] Non-ghost button " + desc +
            " has neither a visible border nor a distinct opaque background (possible CSS reset clobber).",
          );
        }
      }
    }

    // 3. WCAG 2.2 AA computed text contrast guard (Light & Dark, including secondary text & banners)
    const contrastTargets = queryAllDeep(
      root,
      ".kit-btn, .kit-btn-primary, .kit-pill, .kit-status, .kit-tooltip, .kit-auth-tab, .kit-settings-scope-btn, .kit-bind-inline-error, .kit-bind-inline-error-text, .kit-notice-banner, .kit-notice-banner-text, .kit-label, .kit-input, .kit-code, .kit-connect-description, .kit-settings-card-detail, .kit-settings-scope-hint, .kit-auth-subtitle, .kit-auth-help, .kit-auth-reason, .kit-bind-lock-detail, p, label, h1, h2, h3, h4, h5, h6",
    );
    for (const el of contrastTargets) {
      if (!isElementVisible(el)) continue;
      if (isControlDisabledDeep(el)) continue;
      const isFormControl = el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT";
      const text = isFormControl
        ? ((el.value || el.getAttribute("placeholder") || el.tagName.toLowerCase()) + "").trim().replace(/\\s+/g, " ")
        : (el.textContent || "").trim().replace(/\\s+/g, " ");
      if (!text) continue;

      const cs = getComputedStyle(el);
      const fgRaw = parseColor(cs.color);
      const resolved = resolveEffectiveColors(el, fgRaw, theme);
      const bg = resolved.bg;
      const fg = resolved.fg;
      const ratio = contrastRatio(fg, bg);
      const fontSize = parseFloat(cs.fontSize) || 14;
      const fontWeight = parseInt(cs.fontWeight, 10) || (cs.fontWeight === "bold" ? 700 : 400);
      const isLargeText = fontSize >= 24 || (fontSize >= 18.66 && fontWeight >= 700);
      const minRatio = isLargeText ? 3.0 : 4.5;

      if (ratio + 0.005 < minRatio) {
        failures.push(
          "[" + scopeLabel + "] WCAG AA contrast failure on " + describeElement(el) +
          ' ("' + text.slice(0, 40) + '"): fg=' + formatRgb(fg) +
          " bg=" + formatRgb(bg) +
          " ratio=" + ratio.toFixed(2) + ":1 (min " + minRatio.toFixed(1) + ":1).",
        );
      }
    }

    // 4. WCAG 2.2 SC 1.4.11 Non-Text Contrast (>= 3.0:1) for active borders & icons
    const borderTargets = queryAllDeep(
      root,
      'input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"]):not([type="range"]):not([type="color"]):not([type="file"]), textarea, select, .kit-input, .kit-btn:not(.kit-btn-ghost), .kit-bind-pill, .kit-pill',
    );
    for (const el of borderTargets) {
      if (!isElementVisible(el)) continue;
      if (isControlDisabledDeep(el)) continue;

      const cs = getComputedStyle(el);
      const parentBg = resolveEffectiveBackground(getParentCrossShadow(el), theme);
      const ownBg = resolveEffectiveBackground(el, theme);
      const fillRatio = contrastRatio(ownBg, parentBg);
      if (fillRatio + 0.005 >= 3.0) {
        continue;
      }

      const borderW = parseFloat(cs.borderTopWidth) || 0;
      const borderRaw = parseColor(cs.borderTopColor);
      if (borderW >= 0.5 && borderRaw.a > 0.01) {
        const resolvedBorder = compositeOver(borderRaw, parentBg);
        const borderRatio = Math.max(
          contrastRatio(resolvedBorder, parentBg),
          contrastRatio(resolvedBorder, ownBg),
        );
        if (borderRatio + 0.005 < 3.0) {
          failures.push(
            "[" + scopeLabel + "] WCAG 2.2 SC 1.4.11 border contrast failure on " + describeElement(el) +
            ": border=" + formatRgb(resolvedBorder) +
            " bg=" + formatRgb(parentBg) +
            " ratio=" + borderRatio.toFixed(2) + ":1 (min 3.0:1).",
          );
        }
      } else {
        failures.push(
          "[" + scopeLabel + "] WCAG 2.2 SC 1.4.11 control boundary contrast failure on " + describeElement(el) +
          ": fill=" + formatRgb(ownBg) +
          " bg=" + formatRgb(parentBg) +
          " ratio=" + fillRatio.toFixed(2) + ":1 (min 3.0:1).",
        );
      }
    }

    const iconTargets = queryAllDeep(
      root,
      'svg.kit-icon, button svg, [role="button"] svg, a[href] svg, .kit-btn-icon svg',
    );
    for (const svg of iconTargets) {
      if (!isElementVisible(svg)) continue;
      if (isControlDisabledDeep(svg)) continue;

      const bg = resolveEffectiveBackground(svg, theme);
      const shape = svg.querySelector("path, circle, rect, line, polyline, polygon") || svg;
      const shapeCs = getComputedStyle(shape);
      const svgCs = getComputedStyle(svg);

      let rawIconColor = "";
      if (shapeCs.stroke && shapeCs.stroke !== "none" && shapeCs.stroke !== "transparent") {
        rawIconColor = shapeCs.stroke;
      } else if (shapeCs.fill && shapeCs.fill !== "none" && shapeCs.fill !== "transparent") {
        rawIconColor = shapeCs.fill;
      } else {
        rawIconColor = svgCs.color;
      }

      const parsedIcon = parseColor(rawIconColor);
      if (parsedIcon.a <= 0.01) continue;
      const resolvedIcon = resolveEffectiveColors(svg, parsedIcon, theme);
      const iconFg = resolvedIcon.fg;
      const iconBg = resolvedIcon.bg;
      const iconRatio = contrastRatio(iconFg, iconBg);
      if (iconRatio + 0.005 < 3.0) {
        failures.push(
          "[" + scopeLabel + "] WCAG 2.2 SC 1.4.11 icon contrast failure on " + describeElement(svg) +
          ": icon=" + formatRgb(iconFg) +
          " bg=" + formatRgb(iconBg) +
          " ratio=" + iconRatio.toFixed(2) + ":1 (min 3.0:1).",
        );
      }
    }

    return failures;
  }

  async function auditTabs(scopeLabel, rootNode) {
    const failures = [];
    const root = rootNode || document;
    const tabs = queryAllDeep(root, '[role="tab"]').filter(isElementVisible);

    for (const tab of tabs) {
      tab.click();
      await waitForTransitions();

      const desc = describeElement(tab);
      const label = (tab.textContent || "").trim().slice(0, 40);
      if (tab.getAttribute("aria-selected") !== "true") {
        failures.push(
          "[" + scopeLabel + "] Clicking tab " + desc + ' ("' + label + '") did not set aria-selected="true".',
        );
        continue;
      }

      const controlsId = tab.getAttribute("aria-controls");
      let panel = null;
      if (controlsId) {
        const tabRoot = tab.getRootNode ? tab.getRootNode() : document;
        if (tabRoot && typeof tabRoot.getElementById === "function") {
          panel = tabRoot.getElementById(controlsId);
        }
        if (!panel) {
          panel = queryAllDeep(root, "[id]").find((candidate) => candidate.id === controlsId) || null;
        }
      } else {
        const tablist = tab.closest('[role="tablist"]');
        const container = tablist && tablist.parentElement ? tablist.parentElement : root;
        panel = queryAllDeep(container, '[role="tabpanel"]').find(isElementVisible) || null;
      }

      if (!panel) {
        failures.push(
          "[" + scopeLabel + "] Tab " + desc + ' ("' + label + '") has no matching tabpanel.',
        );
        continue;
      }

      const panelCs = getComputedStyle(panel);
      if (panel.hasAttribute("hidden") || panelCs.display === "none" || !isElementVisible(panel)) {
        failures.push(
          "[" + scopeLabel + "] Tab " + desc + ' ("' + label + '") controlled tabpanel is hidden or not visible.',
        );
        continue;
      }

      const panelText = (panel.textContent || "").trim();
      if (panelText.length === 0) {
        failures.push(
          "[" + scopeLabel + "] Tab " + desc + ' ("' + label + '") controlled tabpanel is empty.',
        );
        continue;
      }

      const allowsStaticOnly = panel.getAttribute("data-kit-static-panel") === "true";
      const interactiveControls = queryAllDeep(
        panel,
        'button, input, select, textarea, a[href], [role="switch"]',
      ).filter(isElementVisible);

      if (!allowsStaticOnly && interactiveControls.length === 0) {
        failures.push(
          "[" + scopeLabel + "] Tab " + desc + ' ("' + label + '") controlled tabpanel has zero interactive controls (dead/empty tab).',
        );
      }
    }

    // Restore first tab if there are multiple tabs so state is deterministic
    if (tabs.length > 1) {
      tabs[0].click();
      await waitForTransitions();
    }

    return failures;
  }

  function findSettingsTrigger() {
    const explicit = queryAllDeep(
      document,
      '[data-kit-settings-trigger], [aria-label*="Settings" i], #open-settings',
    ).filter(isElementVisible);
    if (explicit.length > 0) return explicit[0];

    const buttons = queryAllDeep(document, "button").filter(isElementVisible);
    return buttons.find((btn) => /^settings$/i.test((btn.textContent || "").trim())) || null;
  }

  function findDialog() {
    const kitDialogs = queryAllDeep(document, "dialog.kit-settings-dialog");
    if (kitDialogs.length > 0) return kitDialogs[0];
    const allDialogs = queryAllDeep(document, "dialog");
    return allDialogs.length > 0 ? allDialogs[0] : null;
  }

  function findOpenDialog() {
    return queryAllDeep(document, "dialog").find((d) => d.open === true) || null;
  }

  function isVisuallyHidden(el, cs) {
    const rect = el.getBoundingClientRect();
    if (rect.width <= 1 && rect.height <= 1 && (cs.overflow === "hidden" || cs.overflow === "clip")) return true;
    if (cs.clipPath === "inset(50%)" || cs.clip === "rect(0px, 0px, 0px, 0px)") return true;
    return false;
  }

  function isControlDisabledDeep(el) {
    let cur = el;
    while (cur) {
      if (
        (typeof cur.matches === "function" && cur.matches(":disabled")) ||
        cur.getAttribute("aria-disabled") === "true"
      ) {
        return true;
      }
      cur = getParentCrossShadow(cur);
    }
    return false;
  }

  function hasDirectNonWhitespaceText(el) {
    for (const node of el.childNodes) {
      if (node.nodeType === Node.TEXT_NODE && node.textContent && node.textContent.trim().length > 0) {
        return true;
      }
    }
    return false;
  }

  function auditContrastDeep(cfg) {
    const violations = [];
    const scenario = cfg.scenario || "default";
    const hostTheme = cfg.hostTheme === "dark" ? "dark" : "light";
    const appTheme = cfg.appTheme || "system";
    const expectedTheme = appTheme === "system" ? hostTheme : appTheme;
    const minTextRatio = typeof cfg.minTextRatio === "number" ? cfg.minTextRatio : 4.5;
    const minLargeTextRatio = typeof cfg.minLargeTextRatio === "number" ? cfg.minLargeTextRatio : 3.0;
    const minNonTextRatio = typeof cfg.minNonTextRatio === "number" ? cfg.minNonTextRatio : 3.0;
    const checkNonText = cfg.checkNonText !== false;
    const assertNoHostColorBleed = cfg.assertNoHostColorBleed !== false;
    const hostCanvas = defaultCanvasColor(hostTheme);

    // 1. Explicit Light/Dark override isolation check
    if (assertNoHostColorBleed && (appTheme === "light" || appTheme === "dark")) {
      const rootEl = document.documentElement;
      const actualDataTheme = rootEl.getAttribute("data-theme");
      if (actualDataTheme !== appTheme) {
        violations.push({
          scenario,
          kind: "theme-bleed",
          element: "html",
          message: "[" + scenario + '] Expected :root[data-theme="' + appTheme + '"] under ' + hostTheme + ' host, got "' + String(actualDataTheme) + '".',
        });
      }
      for (let i = 0; i < rootEl.style.length; i++) {
        const prop = rootEl.style.item(i);
        if (prop && prop.startsWith("--color-")) {
          const val = rootEl.style.getPropertyValue(prop).trim();
          if (val) {
            violations.push({
              scenario,
              kind: "theme-bleed",
              element: "html",
              message: "[" + scenario + "] Host inline CSS variable " + prop + "=" + val + " leaked onto :root.style during explicit " + appTheme + " override.",
            });
          }
        }
      }
      const leakedHostFonts = document.head && document.head.querySelector("style[data-kit-host-fonts]");
      if (leakedHostFonts) {
        violations.push({
          scenario,
          kind: "theme-bleed",
          element: "style[data-kit-host-fonts]",
          message: "[" + scenario + "] Host <style data-kit-host-fonts> remained mounted during explicit " + appTheme + " override.",
        });
      }
    }

    // 2. Open dialog presence check
    const openDialogs = queryAllDeep(document, "dialog").filter((d) => d.open === true && isElementVisible(d));
    if (cfg.expectOpenDialog && openDialogs.length === 0) {
      violations.push({
        scenario,
        kind: "setup",
        element: "dialog",
        message: "[" + scenario + "] Expected an open visible <dialog>, but none was open.",
      });
    }

    // 3. Determine audit root(s)
    let roots = [document];
    if (cfg.scopeSelector) {
      const matched = queryAllDeep(document, cfg.scopeSelector).filter(isElementVisible);
      if (matched.length === 0) {
        violations.push({
          scenario,
          kind: "setup",
          element: cfg.scopeSelector,
          message: "[" + scenario + '] Scope selector "' + cfg.scopeSelector + '" matched no visible elements.',
        });
        return { checkedElements: 0, openDialogs: openDialogs.length, violations };
      }
      roots = matched;
    }

    const ignoredTags = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "SVG", "OPTION", "META", "LINK", "TITLE", "HEAD", "BR", "HR"]);
    const seen = new Set();
    let checkedElements = 0;

    for (const root of roots) {
      const allEls = root === document ? queryAllDeep(document, "*") : [root, ...queryAllDeep(root, "*")];
      for (const el of allEls) {
        if (seen.has(el) || !(el instanceof Element)) continue;
        seen.add(el);
        if (ignoredTags.has(el.tagName)) continue;
        if (el.closest && el.closest("svg")) continue;
        if (!isElementVisible(el)) continue;
        if (isControlDisabledDeep(el)) continue;

        const isFormControl = el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT";
        if (isFormControl && el.tagName === "INPUT" && (el.type === "hidden" || el.type === "checkbox" || el.type === "radio" || el.type === "range" || el.type === "color")) {
          continue;
        }
        const hasText = isFormControl || hasDirectNonWhitespaceText(el);
        if (!hasText) continue;

        const cs = getComputedStyle(el);
        if (isVisuallyHidden(el, cs)) continue;

        const text = isFormControl
          ? ((el.value || el.getAttribute("placeholder") || el.tagName.toLowerCase()) + "").trim().replace(/\\s+/g, " ")
          : Array.from(el.childNodes)
              .filter((n) => n.nodeType === Node.TEXT_NODE)
              .map((n) => n.textContent || "")
              .join(" ")
              .trim()
              .replace(/\\s+/g, " ");
        if (!text) continue;

        checkedElements++;
        const fgRaw = parseColor(cs.color);
        const resolved = resolveEffectiveColors(el, fgRaw, expectedTheme, hostCanvas);
        const ratio = contrastRatio(resolved.fg, resolved.bg);
        const fontSize = parseFloat(cs.fontSize) || 14;
        const fontWeight = parseInt(cs.fontWeight, 10) || (cs.fontWeight === "bold" ? 700 : 400);
        const isLargeText = fontSize >= 24 || (fontSize >= 18.66 && fontWeight >= 700);
        const minRatio = isLargeText ? minLargeTextRatio : minTextRatio;

        if (ratio + 0.005 < minRatio) {
          const desc = describeElement(el);
          const fgStr = formatRgb(resolved.fg);
          const bgStr = formatRgb(resolved.bg);
          violations.push({
            scenario,
            kind: "text",
            element: desc,
            text: text.slice(0, 60),
            foreground: fgStr,
            background: bgStr,
            ratio: Number(ratio.toFixed(2)),
            minRatio,
            message: "[" + scenario + "] WCAG AA text contrast failure on " + desc + ' ("' + text.slice(0, 40) + '"): fg=' + fgStr + " bg=" + bgStr + " ratio=" + ratio.toFixed(2) + ":1 (min " + minRatio.toFixed(1) + ":1).",
          });
        }
      }

      if (checkNonText) {
        const seenBorders = new Set();
        const borderEls = queryAllDeep(
          root,
          'input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"]):not([type="range"]):not([type="color"]):not([type="file"]), textarea, select, .kit-input, .kit-btn:not(.kit-btn-ghost), .kit-bind-pill, .kit-pill',
        );
        for (const el of borderEls) {
          if (seenBorders.has(el) || !isElementVisible(el) || isControlDisabledDeep(el)) continue;
          seenBorders.add(el);
          checkedElements++;
          const cs = getComputedStyle(el);
          const parentBg = resolveEffectiveBackground(getParentCrossShadow(el), expectedTheme, hostCanvas);
          const ownBg = resolveEffectiveBackground(el, expectedTheme, hostCanvas);
          const fillRatio = contrastRatio(ownBg, parentBg);
          if (fillRatio + 0.005 >= minNonTextRatio) continue;

          const sides = [
            [parseFloat(cs.borderTopWidth) || 0, parseColor(cs.borderTopColor)],
            [parseFloat(cs.borderBottomWidth) || 0, parseColor(cs.borderBottomColor)],
            [parseFloat(cs.borderLeftWidth) || 0, parseColor(cs.borderLeftColor)],
            [parseFloat(cs.borderRightWidth) || 0, parseColor(cs.borderRightColor)],
          ].filter((s) => s[0] >= 0.5 && s[1].a > 0.01);

          if (sides.length > 0) {
            let bestRatio = 0;
            let bestBorder = sides[0][1];
            for (const side of sides) {
              const resolvedBorder = resolveEffectiveColors(el, side[1], expectedTheme, hostCanvas).fg;
              const sideRatio = Math.max(
                contrastRatio(resolvedBorder, parentBg),
                contrastRatio(resolvedBorder, ownBg),
              );
              if (sideRatio >= bestRatio) {
                bestRatio = sideRatio;
                bestBorder = resolvedBorder;
              }
            }
            if (bestRatio + 0.005 < minNonTextRatio) {
              const desc = describeElement(el);
              violations.push({
                scenario,
                kind: "border",
                element: desc,
                foreground: formatRgb(bestBorder),
                background: formatRgb(parentBg),
                ratio: Number(bestRatio.toFixed(2)),
                minRatio: minNonTextRatio,
                message: "[" + scenario + "] WCAG 2.2 SC 1.4.11 border contrast failure on " + desc + ": border=" + formatRgb(bestBorder) + " bg=" + formatRgb(parentBg) + " ratio=" + bestRatio.toFixed(2) + ":1 (min " + minNonTextRatio.toFixed(1) + ":1).",
              });
            }
          } else {
            const desc = describeElement(el);
            violations.push({
              scenario,
              kind: "border",
              element: desc,
              foreground: formatRgb(ownBg),
              background: formatRgb(parentBg),
              ratio: Number(fillRatio.toFixed(2)),
              minRatio: minNonTextRatio,
              message: "[" + scenario + "] WCAG 2.2 SC 1.4.11 control boundary contrast failure on " + desc + ": fill=" + formatRgb(ownBg) + " bg=" + formatRgb(parentBg) + " ratio=" + fillRatio.toFixed(2) + ":1 (min " + minNonTextRatio.toFixed(1) + ":1).",
            });
          }
        }

        const seenIcons = new Set();
        const iconEls = queryAllDeep(
          root,
          'svg.kit-icon, button svg, [role="button"] svg, a[href] svg, .kit-btn-icon svg',
        );
        for (const svg of iconEls) {
          if (seenIcons.has(svg) || !isElementVisible(svg) || isControlDisabledDeep(svg)) continue;
          seenIcons.add(svg);
          const shapes = Array.from(svg.querySelectorAll("path, circle, rect, line, polyline, polygon"));
          let paintEl = svg;
          let parsedIcon = { r: 0, g: 0, b: 0, a: 0 };
          for (const candidate of shapes) {
            const cCs = getComputedStyle(candidate);
            const hasStroke = cCs.stroke && cCs.stroke !== "none" && cCs.stroke !== "transparent";
            const hasFill = cCs.fill && cCs.fill !== "none" && cCs.fill !== "transparent";
            if (!hasStroke && !hasFill) continue;
            const rawColor = hasStroke ? cCs.stroke : cCs.fill;
            const parsed = parseColor(rawColor);
            const paintOp = parseFloat(hasStroke ? cCs.strokeOpacity : cCs.fillOpacity);
            const alpha = parsed.a * (Number.isNaN(paintOp) ? 1 : Math.max(0, Math.min(1, paintOp)));
            if (alpha > 0.01) {
              paintEl = candidate;
              parsedIcon = { r: parsed.r, g: parsed.g, b: parsed.b, a: alpha };
              break;
            }
          }
          if (parsedIcon.a <= 0.01) {
            const svgCs = getComputedStyle(svg);
            parsedIcon = parseColor(svgCs.color);
          }
          if (parsedIcon.a <= 0.01) continue;
          checkedElements++;
          const resolvedIcon = resolveEffectiveColors(paintEl, parsedIcon, expectedTheme, hostCanvas);
          const iconRatio = contrastRatio(resolvedIcon.fg, resolvedIcon.bg);
          if (iconRatio + 0.005 < minNonTextRatio) {
            const desc = describeElement(svg);
            violations.push({
              scenario,
              kind: "icon",
              element: desc,
              foreground: formatRgb(resolvedIcon.fg),
              background: formatRgb(resolvedIcon.bg),
              ratio: Number(iconRatio.toFixed(2)),
              minRatio: minNonTextRatio,
              message: "[" + scenario + "] WCAG 2.2 SC 1.4.11 icon contrast failure on " + desc + ": icon=" + formatRgb(resolvedIcon.fg) + " bg=" + formatRgb(resolvedIcon.bg) + " ratio=" + iconRatio.toFixed(2) + ":1 (min " + minNonTextRatio.toFixed(1) + ":1).",
            });
          }
        }
      }
    }

    return { checkedElements, openDialogs: openDialogs.length, violations };
  }

  globalThis.__kitSmoke = {
    unhandledRejections,
    queryAllDeep,
    describeElement,
    isElementVisible,
    waitFrames,
    waitForTransitions,
    findVisibleCenter,
    clickVisible,
    setBindHover,
    deepElementFromPoint,
    isNodeWithinCrossShadow,
    auditHiddenAndBoxModelAndContrast,
    auditContrastDeep,
    auditTabs,
    auditToastDockClearance,
    inspectBindTooltipState,
    auditNarrowPaneLayout,
    auditControlOcclusion,
    queryShadowDialogsInfo,
    findSettingsTrigger,
    findDialog,
    findOpenDialog,
  };
})();`;

function resolveViewports(opts: SmokeChecksOptions): readonly SmokeViewport[] {
  if (opts.viewports && opts.viewports.length > 0) {
    return opts.viewports;
  }
  if (opts.viewportWidths && opts.viewportWidths.length > 0) {
    return opts.viewportWidths.map((width) => ({
      width,
      height: width <= 440 ? 760 : 800,
    }));
  }
  return DEFAULT_VIEWPORTS;
}

function sanitizeSegment(raw: string): string {
  const cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return cleaned || "app";
}

export function normalizeMockToolResult(raw: unknown): Record<string, unknown> {
  if (Array.isArray(raw)) {
    return {
      content: [{ type: "text", text: JSON.stringify(raw) }],
    };
  }
  if (raw && typeof raw === "object") {
    const obj = raw as Record<string, unknown>;
    if (Array.isArray(obj.content)) {
      return obj;
    }
    if ("structuredContent" in obj || "isError" in obj) {
      const textPayload =
        obj.structuredContent !== undefined ? obj.structuredContent : obj;
      return {
        ...obj,
        content: [
          {
            type: "text",
            text:
              typeof textPayload === "string"
                ? textPayload
                : JSON.stringify(textPayload),
          },
        ],
      };
    }
    return {
      content: [{ type: "text", text: JSON.stringify(obj) }],
      structuredContent: obj,
    };
  }
  return {
    content: [{ type: "text", text: String(raw ?? "") }],
  };
}

function normalizeMockResourceResult(
  uri: string,
  raw: unknown,
): Record<string, unknown> {
  if (typeof raw === "string") {
    return {
      contents: [{ uri, mimeType: "text/plain", text: raw }],
    };
  }
  if (raw && typeof raw === "object") {
    const obj = raw as Record<string, unknown>;
    if (Array.isArray(obj.contents)) {
      return obj;
    }
    return {
      contents: [{ uri, mimeType: "application/json", text: JSON.stringify(obj) }],
    };
  }
  return { contents: [] };
}

const MOCK_HOST_WRAPPER_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="color-scheme" content="light dark" />
  <title>MCP App Kit Mock Host</title>
  <style>
    html, body { margin: 0; padding: 0; width: 100%; height: 100%; overflow: hidden; }
    iframe#kit-mock-host-app { position: fixed; inset: 0; width: 100vw; height: 100vh; border: 0; margin: 0; padding: 0; display: block; }
  </style>
</head>
<body>
  <iframe id="kit-mock-host-app" name="kit-mock-host-app" src="/app.html"></iframe>
  <script>
    (() => {
      const iframe = document.getElementById("kit-mock-host-app");
      globalThis.__kitSmokeSendNotification = (notif) => {
        if (iframe && iframe.contentWindow) {
          iframe.contentWindow.postMessage(notif, "*");
        }
      };
      window.addEventListener("message", (event) => {
        if (!iframe || event.source !== iframe.contentWindow) return;
        const msg = event.data;
        if (!msg || typeof msg !== "object" || msg.jsonrpc !== "2.0" || typeof msg.method !== "string") {
          return;
        }
        if (typeof globalThis.__kitSmokeHostRpc !== "function") return;
        Promise.resolve(globalThis.__kitSmokeHostRpc(msg))
          .then((res) => {
            if (!res || typeof res !== "object" || !iframe.contentWindow) return;
            if (res.reply) {
              iframe.contentWindow.postMessage(res.reply, "*");
            }
            if (Array.isArray(res.notifications)) {
              for (const notif of res.notifications) {
                iframe.contentWindow.postMessage(notif, "*");
              }
            }
          })
          .catch(() => {
            // Ignore post-close transport rejection.
          });
      });
    })();
  </script>
</body>
</html>`;

async function startMockHostServer(htmlPath: string): Promise<{
  hostUrl: string;
  close: () => Promise<void>;
}> {
  const htmlContent = await readFile(resolve(htmlPath), "utf8");
  const server: Server = createServer((req, res) => {
    const reqUrl = (req.url ?? "/").split("?")[0];
    if (reqUrl === "/app.html") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(htmlContent);
      return;
    }
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(MOCK_HOST_WRAPPER_HTML);
  });

  await new Promise<void>((resolveListen, rejectListen) => {
    server.once("error", rejectListen);
    server.listen(0, "127.0.0.1", () => {
      server.removeListener("error", rejectListen);
      resolveListen();
    });
  });

  const addr = server.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;
  return {
    hostUrl: `http://127.0.0.1:${port}/host`,
    close: () =>
      new Promise<void>((resolveClose) => {
        server.close(() => resolveClose());
      }),
  };
}

/**
 * Creates the canonical reusable JSON-RPC 2.0 mock MCP host responder (`ui/initialize`,
 * `ui/notifications/initialized`, `tools/call`, `resources/read`, `ui/message`,
 * `ui/update-model-context`, `ui/open-link`) with call recording and plain defaults.
 */
export function createMockHostResponder(
  opts: MockHostResponderOptions = {},
): MockHostResponder {
  const mockHost: SmokeMockHostOptions = opts;
  let activeTheme: ThemeMode = opts.theme === "dark" ? "dark" : "light";
  const calls: MockHostRecordedCall[] = [];

  const handleMessage = async (
    rawMsg: unknown,
  ): Promise<MockHostRpcResponse | null> => {
    if (!rawMsg || typeof rawMsg !== "object") {
      return null;
    }
    const msg = rawMsg as {
      jsonrpc?: string;
      id?: string | number;
      method?: string;
      params?: Record<string, unknown>;
    };
    const method = msg.method ?? "";
    const hasId = msg.id !== undefined;

    if (method === "ui/initialize") {
      calls.push({ method, params: msg.params });
      const requestedVersion =
        typeof msg.params?.protocolVersion === "string"
          ? msg.params.protocolVersion
          : "2025-11-21";
      return {
        reply: {
          jsonrpc: "2.0",
          id: msg.id,
          result: {
            protocolVersion: requestedVersion,
            hostInfo: mockHost.hostInfo ?? {
              name: "mcp-app-kit-smoke-host",
              version: "1.0.0",
            },
            hostCapabilities: mockHost.hostCapabilities ?? {
              message: {},
              serverTools: {},
              serverResources: {},
            },
            hostContext: {
              ...(mockHost.hostContext ?? {}),
              theme: activeTheme,
            },
          },
        },
      };
    }

    if (method === "ui/notifications/initialized") {
      calls.push({ method, params: msg.params });
      if (mockHost.initialToolResult) {
        return {
          notifications: [
            {
              jsonrpc: "2.0",
              method: "ui/notifications/tool-result",
              params: normalizeMockToolResult(mockHost.initialToolResult),
            },
          ],
        };
      }
      return null;
    }

    if (method === "tools/call") {
      const toolName = String(msg.params?.name ?? "");
      const toolArgs =
        msg.params?.arguments && typeof msg.params.arguments === "object"
          ? (msg.params.arguments as Record<string, unknown>)
          : {};
      calls.push({ method, toolName, args: toolArgs, params: msg.params });
      const handler = mockHost.toolHandlers?.[toolName];
      if (!handler) {
        return hasId
          ? {
              reply: {
                jsonrpc: "2.0",
                id: msg.id,
                result: {
                  isError: true,
                  content: [
                    {
                      type: "text",
                      text: `Mock MCP host: no toolHandler registered for "${toolName}".`,
                    },
                  ],
                },
              },
            }
          : null;
      }
      try {
        const out =
          typeof handler === "function"
            ? await handler(toolArgs, { name: toolName, theme: activeTheme })
            : handler;
        return hasId
          ? {
              reply: {
                jsonrpc: "2.0",
                id: msg.id,
                result: normalizeMockToolResult(out),
              },
            }
          : null;
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        return hasId
          ? {
              reply: {
                jsonrpc: "2.0",
                id: msg.id,
                result: {
                  isError: true,
                  content: [{ type: "text", text: errMsg }],
                },
              },
            }
          : null;
      }
    }

    if (method === "resources/read") {
      const uri = String(msg.params?.uri ?? "");
      calls.push({ method, uri, params: msg.params });
      const handler = mockHost.resourceHandlers?.[uri];
      if (handler === undefined) {
        return hasId
          ? {
              reply: {
                jsonrpc: "2.0",
                id: msg.id,
                error: {
                  code: -32602,
                  message: `Mock MCP host: no resourceHandler registered for "${uri}".`,
                },
              },
            }
          : null;
      }
      try {
        const out = typeof handler === "function" ? await handler(uri) : handler;
        return hasId
          ? {
              reply: {
                jsonrpc: "2.0",
                id: msg.id,
                result: normalizeMockResourceResult(uri, out),
              },
            }
          : null;
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        return hasId
          ? {
              reply: {
                jsonrpc: "2.0",
                id: msg.id,
                error: { code: -32000, message: errMsg },
              },
            }
          : null;
      }
    }

    if (method === "ui/message") {
      calls.push({ method, params: msg.params });
      try {
        const out = await mockHost.onMessage?.(msg.params ?? {});
        return hasId
          ? {
              reply: {
                jsonrpc: "2.0",
                id: msg.id,
                result:
                  out && typeof out === "object" ? out : { isError: false },
              },
            }
          : null;
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        return hasId
          ? {
              reply: {
                jsonrpc: "2.0",
                id: msg.id,
                result: { isError: true, message: errMsg },
              },
            }
          : null;
      }
    }

    if (method === "ui/update-model-context" || method === "ui/open-link") {
      calls.push({ method, params: msg.params });
      return hasId
        ? { reply: { jsonrpc: "2.0", id: msg.id, result: {} } }
        : null;
    }

    if (method.startsWith("ui/notifications/") || method.startsWith("notifications/")) {
      calls.push({ method, params: msg.params });
      return null;
    }

    calls.push({ method, params: msg.params });
    return hasId
      ? {
          reply: {
            jsonrpc: "2.0",
            id: msg.id,
            result: {},
          },
        }
      : null;
  };

  return {
    handleMessage,
    setTheme(nextTheme: ThemeMode) {
      activeTheme = nextTheme;
    },
    getCalls() {
      return calls.slice();
    },
    resetCalls() {
      calls.length = 0;
    },
  };
}

async function installMockHostBridge(
  page: PlaywrightPageLike,
  mockHost: SmokeMockHostOptions,
  theme: "light" | "dark",
): Promise<MockHostResponder | null> {
  if (typeof page.exposeFunction !== "function") {
    return null;
  }

  const responder = createMockHostResponder({ ...mockHost, theme });
  await page.exposeFunction("__kitSmokeHostRpc", responder.handleMessage);
  return responder;
}

async function callSmokeRuntime<T, Arg = unknown>(
  target: PlaywrightFrameLike,
  method: string,
  arg?: Arg,
): Promise<T> {
  const invoke = () =>
    target.evaluate(
      async (payload: { method: string; arg: Arg | undefined }) => {
        const smoke = (
          globalThis as unknown as {
            __kitSmoke?: Record<string, (a?: unknown) => unknown>;
          }
        ).__kitSmoke;
        if (!smoke) {
          return { ready: false as const, value: undefined as unknown as T };
        }
        const fn = smoke[payload.method];
        if (typeof fn !== "function") {
          throw new Error(`__kitSmoke.${payload.method} is not available.`);
        }
        return { ready: true as const, value: (await fn(payload.arg)) as T };
      },
      { method, arg },
    );

  let res = await invoke();
  if (!res.ready) {
    await target.evaluate(IN_PAGE_SMOKE_RUNTIME);
    res = await invoke();
    if (!res.ready) {
      throw new Error(`Failed to initialize __kitSmoke runtime before calling "${method}".`);
    }
  }
  return res.value;
}

async function collectUnhandledRejections(
  target: PlaywrightFrameLike,
): Promise<string[]> {
  try {
    return await target.evaluate(() => {
      const smoke = (
        globalThis as unknown as { __kitSmoke?: { unhandledRejections?: string[] } }
      ).__kitSmoke;
      return smoke?.unhandledRejections ? smoke.unhandledRejections.slice() : [];
    });
  } catch {
    return [];
  }
}

/**
 * Settles active CSS transitions and finite animations across the document and all open Shadow roots
 * before contrast, geometry, tooltip, toast, or occlusion measurements.
 */
export async function waitForTransitions(
  target: PlaywrightFrameLike,
  opts: WaitForTransitionsOptions = {},
): Promise<void> {
  await callSmokeRuntime<void>(target, "waitForTransitions", opts);
}

/**
 * Clicks the first visible element matching `selector` across light DOM and open Shadow roots
 * and settles CSS transitions. Throws a clear error if no matching visible element exists.
 */
export async function clickInShadow(
  target: PlaywrightFrameLike,
  selector: string,
  opts: { settleTransitions?: boolean } = {},
): Promise<void> {
  const found = await callSmokeRuntime<boolean>(target, "clickVisible", selector);
  if (!found) {
    throw new Error(`clickInShadow: visible element matching "${selector}" was not found.`);
  }
  if (opts.settleTransitions !== false) {
    await waitForTransitions(target);
  }
}

/**
 * Real-Chromium assertion verifying visible toasts clear the bottom dock (`toastBottom <= dockTop`)
 * and maintain opaque backgrounds even under translucent host CSS tokens.
 */
export async function assertToastDockClearance(
  target: PlaywrightFrameLike,
  opts: SmokeToastClearanceOptions = {},
): Promise<ToastClearanceAuditResult> {
  if (opts.triggerClick) {
    try {
      await clickInShadow(target, opts.triggerClick, { settleTransitions: false });
    } catch (err) {
      return {
        ok: false,
        toastCount: 0,
        maxToastBottom: null,
        dockTop: null,
        violations: [err instanceof Error ? err.message : String(err)],
      };
    }
  }
  await waitForTransitions(target);
  return callSmokeRuntime<ToastClearanceAuditResult>(target, "auditToastDockClearance", opts);
}

/**
 * Real-Chromium assertion verifying `.kit-bind-*` controls have zero native `title` leaks and
 * render a live opaque WCAG 2.2 AA tooltip when hovered/focused.
 */
export async function assertBindTooltipVisibility(
  target: PlaywrightFrameLike,
  opts: SmokeBindTooltipOptions & { page?: PlaywrightPageLike } = {},
): Promise<BindTooltipAuditResult> {
  const { page: explicitPage, ...cfg } = opts;
  const pageLike: PlaywrightPageLike | undefined =
    explicitPage ??
    (typeof target.page === "function"
      ? target.page()
      : typeof (target as Partial<PlaywrightPageLike>).mouse === "object"
        ? (target as PlaywrightPageLike)
        : undefined);

  const bindSelector = cfg.bindSelector ?? DEFAULT_BIND_SELECTOR;
  const triggerCenter = await callSmokeRuntime<{ cx: number; cy: number } | null>(
    target,
    "findVisibleCenter",
    bindSelector,
  );

  try {
    if (triggerCenter) {
      await pageLike?.mouse?.move(triggerCenter.cx, triggerCenter.cy);
      await callSmokeRuntime<void>(target, "setBindHover", { selector: bindSelector, active: true });
      await waitForTransitions(target);
    }

    return await callSmokeRuntime<BindTooltipAuditResult>(
      target,
      "inspectBindTooltipState",
      { ...cfg, bindSelector },
    );
  } finally {
    if (triggerCenter) {
      try {
        await pageLike?.mouse?.move(0, 0);
        await callSmokeRuntime<void>(target, "setBindHover", {
          selector: bindSelector,
          active: false,
        });
        await waitForTransitions(target);
      } catch {
        // Best-effort cleanup so an earlier inspection failure is never masked.
      }
    }
  }
}

/**
 * Pure real-Chromium assertion checking narrow-pane horizontal overflow and
 * right/left viewport or `overflow: hidden/clip` ancestor clipping at the current viewport size.
 */
export async function assertNarrowPaneLayout(
  target: PlaywrightFrameLike,
  opts: SmokeNarrowPaneAuditOptions = {},
): Promise<NarrowPaneAuditResult> {
  await waitForTransitions(target);
  return callSmokeRuntime<NarrowPaneAuditResult>(target, "auditNarrowPaneLayout", opts);
}

/**
 * Real-Chromium assertion verifying visible interactive controls are not occluded by
 * overlays, toasts, backdrops, or sticky chrome using Shadow-DOM-piercing hit testing.
 */
export async function assertNoControlOcclusion(
  target: PlaywrightFrameLike,
  opts: SmokeControlOcclusionOptions = {},
): Promise<ControlOcclusionAuditResult> {
  await waitForTransitions(target);
  return callSmokeRuntime<ControlOcclusionAuditResult>(target, "auditControlOcclusion", opts);
}

/**
 * Queries all `<dialog>` elements across light DOM and open Shadow DOM roots,
 * returning structured geometry, centering, accessibility, and Shadow host metadata.
 */
export async function queryShadowDialogs(
  target: PlaywrightFrameLike,
  opts: QueryShadowDialogsOptions = {},
): Promise<ShadowDialogInfo[]> {
  return callSmokeRuntime<ShadowDialogInfo[]>(target, "queryShadowDialogsInfo", opts);
}

interface LaunchedSmokeBrowser {
  browser: PlaywrightBrowserLike;
  executablePath: string;
  close: () => Promise<void>;
}

async function launchSmokeBrowser(opts: {
  executablePath?: string | null;
  requireBrowser: boolean;
  gateLabel: string;
  videoDir?: string | null;
}): Promise<{ ok: true; launched: LaunchedSmokeBrowser } | { ok: false; reason: string }> {
  const pw = await tryImportPlaywright();
  let executablePath: string | null = null;
  let missingReason: string | null = null;

  if (!pw) {
    missingReason =
      "Playwright is not installed (neither playwright nor playwright-core could be imported).";
  } else if (opts.executablePath !== undefined) {
    if (opts.executablePath && isRegularFile(opts.executablePath)) {
      executablePath = opts.executablePath;
    } else {
      missingReason = opts.executablePath
        ? `Configured Chromium executable does not exist: ${opts.executablePath}`
        : "No Chromium executable configured (executablePath override was empty/null).";
    }
  } else {
    executablePath = await detectChromiumExecutable(pw.mod);
    if (!executablePath) {
      missingReason =
        "No Chromium or Google Chrome executable found (checked PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH, ms-playwright cache, and system Chrome/Chromium paths).";
    }
  }

  if (!pw || !executablePath) {
    const reason = missingReason ?? "Headless Chromium is unavailable.";
    if (opts.requireBrowser) {
      throw new Error(
        `${opts.gateLabel}: ${reason} Install playwright-core and Chromium (for example: npm install -D playwright-core && npx playwright install chromium) or set PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH=/path/to/chrome.`,
      );
    }
    return { ok: false, reason };
  }

  let prevPlaywrightBrowsersPath: string | undefined;
  let restoredPlaywrightBrowsersPath = false;
  if (opts.videoDir) {
    mkdirSync(opts.videoDir, { recursive: true });
    if (!process.env.PLAYWRIGHT_BROWSERS_PATH) {
      const ffmpegCache = findPlaywrightFfmpegCacheDir();
      if (ffmpegCache) {
        prevPlaywrightBrowsersPath = process.env.PLAYWRIGHT_BROWSERS_PATH;
        process.env.PLAYWRIGHT_BROWSERS_PATH = ffmpegCache;
        restoredPlaywrightBrowsersPath = true;
      }
    }
  }

  const restoreEnv = (): void => {
    if (!restoredPlaywrightBrowsersPath) return;
    if (prevPlaywrightBrowsersPath === undefined) {
      delete process.env.PLAYWRIGHT_BROWSERS_PATH;
    } else {
      process.env.PLAYWRIGHT_BROWSERS_PATH = prevPlaywrightBrowsersPath;
    }
  };

  try {
    const browser = await pw.mod.chromium.launch({
      headless: true,
      executablePath,
    });
    return {
      ok: true,
      launched: {
        browser,
        executablePath,
        close: async () => {
          try {
            await browser.close();
          } finally {
            restoreEnv();
          }
        },
      },
    };
  } catch (err) {
    restoreEnv();
    throw err;
  }
}

interface IsolatedSmokePageSession {
  page: PlaywrightPageLike;
  frame: PlaywrightFrameLike;
  responder: MockHostResponder | null;
  runtimeErrors: string[];
  appFrameMissing: boolean;
}

async function withIsolatedSmokePage<T>(
  browser: PlaywrightBrowserLike,
  opts: {
    targetUrl: string;
    viewport: SmokeViewport;
    theme: ThemeMode;
    mockHost?: SmokeMockHostOptions;
    applyThemeAttr?: boolean;
    videoConfig?: { dir: string; size?: SmokeViewport; format: "auto" | "webm" | "mp4" } | null;
    videoBaseName?: string;
    videosOut?: string[];
  },
  fn: (session: IsolatedSmokePageSession) => Promise<T>,
): Promise<T> {
  const session = await openSmokePage(
    browser,
    opts.viewport,
    opts.videoConfig ?? null,
    opts.videoBaseName ?? "smoke",
    opts.videosOut ?? [],
  );
  const page = session.page;
  const runtimeErrors: string[] = [];

  page.on("pageerror", (err) => {
    runtimeErrors.push(`pageerror: ${String(err)}`);
  });
  page.on("console", (rawMsg) => {
    const msg = rawMsg as PlaywrightConsoleMessageLike;
    if (msg && typeof msg.type === "function" && msg.type() === "error") {
      runtimeErrors.push(`console.error: ${msg.text()}`);
    }
  });

  try {
    let responder: MockHostResponder | null = null;
    if (opts.mockHost) {
      responder = await installMockHostBridge(page, opts.mockHost, opts.theme);
    }
    await page.addInitScript(IN_PAGE_SMOKE_RUNTIME);
    await page.emulateMedia({ colorScheme: opts.theme });
    await page.setViewportSize(opts.viewport);
    await page.goto(opts.targetUrl, { waitUntil: "load" });

    let frame: PlaywrightFrameLike = page;
    let appFrameMissing = false;
    if (opts.mockHost && typeof page.frames === "function") {
      const appFrame = page
        .frames()
        .find((f) => typeof f.name === "function" && f.name() === "kit-mock-host-app");
      if (appFrame) {
        frame = appFrame;
      } else {
        appFrameMissing = true;
      }
    }

    if (!appFrameMissing && opts.applyThemeAttr !== false) {
      await frame.evaluate((targetTheme: ThemeMode) => {
        document.documentElement.setAttribute("data-theme", targetTheme);
        document.documentElement.style.colorScheme = targetTheme;
      }, opts.theme);
      await waitForTransitions(frame);
      if (opts.mockHost) {
        await new Promise((r) => setTimeout(r, 60));
        await waitForTransitions(frame);
      }
    }

    return await fn({ page, frame, responder, runtimeErrors, appFrameMissing });
  } finally {
    await session.close();
  }
}

let cachedFfmpegAvailable: boolean | null = null;

function isFfmpegAvailable(): boolean {
  if (cachedFfmpegAvailable !== null) {
    return cachedFfmpegAvailable;
  }
  try {
    execFileSync("ffmpeg", ["-version"], { stdio: "ignore", timeout: 3000 });
    cachedFfmpegAvailable = true;
  } catch {
    cachedFfmpegAvailable = false;
  }
  return cachedFfmpegAvailable;
}

function resolveVideoConfig(
  opts: SmokeChecksOptions,
): { dir: string; size?: SmokeViewport; format: "auto" | "webm" | "mp4" } | null {
  if (opts.recordVideo === null) {
    return null;
  }
  if (opts.recordVideo && opts.recordVideo.dir.trim().length > 0) {
    return {
      dir: resolve(opts.recordVideo.dir),
      size: opts.recordVideo.size,
      format: opts.recordVideo.format ?? "auto",
    };
  }
  const rawDir =
    opts.videoDir !== undefined
      ? opts.videoDir.trim()
      : (process.env.VIDEO_DIR ?? "").trim();
  if (!rawDir) {
    return null;
  }
  return {
    dir: resolve(rawDir),
    format: "auto",
  };
}

function finalizeRecordedVideo(
  rawWebmPath: string,
  targetDir: string,
  baseFilename: string,
  format: "auto" | "webm" | "mp4",
): string | null {
  if (!rawWebmPath || !existsSync(rawWebmPath)) {
    return null;
  }
  const wantMp4 =
    format === "mp4" || (format === "auto" && isFfmpegAvailable());
  if (wantMp4) {
    if (!isFfmpegAvailable()) {
      throw new Error(
        `videoFormat="mp4" requested, but ffmpeg was not found on PATH. Install ffmpeg or use format: "webm" / "auto".`,
      );
    }
    const mp4Path = resolve(targetDir, `${baseFilename}.mp4`);
    execFileSync(
      "ffmpeg",
      [
        "-y",
        "-i",
        rawWebmPath,
        "-c:v",
        "libx264",
        "-pix_fmt",
        "yuv420p",
        "-movflags",
        "+faststart",
        mp4Path,
      ],
      { stdio: "ignore", timeout: 60_000 },
    );
    try {
      unlinkSync(rawWebmPath);
    } catch {
      // Ignore temp cleanup failure.
    }
    return mp4Path;
  }

  const webmPath = resolve(targetDir, `${baseFilename}.webm`);
  if (resolve(rawWebmPath) !== webmPath) {
    renameSync(rawWebmPath, webmPath);
  }
  return webmPath;
}

async function openSmokePage(
  browser: PlaywrightBrowserLike,
  viewport: SmokeViewport,
  videoConfig: { dir: string; size?: SmokeViewport; format: "auto" | "webm" | "mp4" } | null,
  videoBaseName: string,
  videosOut: string[],
): Promise<{ page: PlaywrightPageLike; close: () => Promise<void> }> {
  if (videoConfig && typeof browser.newContext === "function") {
    const context = await browser.newContext({
      viewport,
      recordVideo: {
        dir: videoConfig.dir,
        size: videoConfig.size ?? viewport,
      },
    });
    const page = await context.newPage();
    return {
      page,
      close: async () => {
        const video = typeof page.video === "function" ? page.video() : null;
        let rawPath = "";
        try {
          try {
            await page.close();
          } catch {
            // Ignore crashed/already-closed page so video harvest and context cleanup still run.
          }
          if (video) {
            try {
              rawPath = await video.path();
            } catch {
              rawPath = "";
            }
          }
        } finally {
          await context.close();
        }
        if (rawPath) {
          const saved = finalizeRecordedVideo(
            rawPath,
            videoConfig.dir,
            videoBaseName,
            videoConfig.format,
          );
          if (saved) {
            videosOut.push(saved);
          }
        }
      },
    };
  }

  if (typeof browser.newContext === "function") {
    const context = await browser.newContext({ viewport });
    const page = await context.newPage();
    return {
      page,
      close: async () => {
        try {
          try {
            await page.close();
          } catch {
            // Ignore crashed/already-closed page so context cleanup still runs without masking errors.
          }
        } finally {
          await context.close();
        }
      },
    };
  }

  const page = await browser.newPage({ viewport });
  return {
    page,
    close: async () => {
      await page.close();
    },
  };
}

async function runPlaywrightSmoke(
  launched: LaunchedSmokeBrowser,
  htmlPath: string,
  opts: SmokeChecksOptions,
): Promise<HeadlessBrowserCheckResult> {
  const details: string[] = [];
  const screenshots: string[] = [];
  const videos: string[] = [];
  const baseViewports = resolveViewports(opts);
  const narrowCfg: SmokeNarrowPaneOptions | null = opts.assertNarrowPaneLayout
    ? typeof opts.assertNarrowPaneLayout === "object"
      ? opts.assertNarrowPaneLayout
      : {}
    : null;
  const narrowTarget: SmokeViewport | null = narrowCfg
    ? { width: narrowCfg.width ?? 420, height: narrowCfg.height ?? 760 }
    : null;
  const viewports: SmokeViewport[] = [...baseViewports];
  if (narrowTarget && !viewports.some((v) => v.width === narrowTarget.width)) {
    viewports.push(narrowTarget);
  }
  const themes = opts.themes ?? (["light", "dark"] as const);
  const screenshotsDir = opts.screenshotsDir ? resolve(opts.screenshotsDir) : null;
  const videoConfig = resolveVideoConfig(opts);
  const prefix = sanitizeSegment(
    opts.screenshotPrefix ?? basename(htmlPath, extname(htmlPath)),
  );

  if (screenshotsDir) {
    mkdirSync(screenshotsDir, { recursive: true });
  }

  const capturedSettingsThemes = new Set<string>();
  const capturedAuthThemes = new Set<string>();
  const widestViewport = viewports.reduce(
    (best, cur) => (cur.width >= best.width ? cur : best),
    viewports[0] ?? DEFAULT_VIEWPORTS[0]!,
  );

  let mockHostServer: { hostUrl: string; close: () => Promise<void> } | null = null;
  try {
    if (opts.mockHost) {
      mockHostServer = await startMockHostServer(htmlPath);
    }
    const targetUrl = mockHostServer
      ? mockHostServer.hostUrl
      : pathToFileURL(resolve(htmlPath)).href;

    for (const viewport of viewports) {
      for (const theme of themes) {
        const label = `${theme}@${viewport.width}x${viewport.height}`;
        await withIsolatedSmokePage(
          launched.browser,
          {
            targetUrl,
            viewport,
            theme,
            mockHost: opts.mockHost,
            videoConfig,
            videoBaseName: `${prefix}-${theme}-${viewport.width}`,
            videosOut: videos,
          },
          async ({ page, frame, runtimeErrors, appFrameMissing }) => {
          if (appFrameMissing) {
            details.push(`[${label}] Mock MCP host iframe "kit-mock-host-app" did not mount.`);
            return;
          }

          // Capture resting state screenshot
          if (screenshotsDir) {
            const shotPath = resolve(
              screenshotsDir,
              `${prefix}-${theme}-${viewport.width}.png`,
            );
            await page.screenshot({ path: shotPath, fullPage: false });
            screenshots.push(shotPath);
          }

          // 1-3: Overflow + [hidden] + Box-Model + WCAG Contrast + Main-page tabs
          const mainCheck = await frame.evaluate(
            async (arg: { theme: "light" | "dark"; label: string }) => {
              const smoke = (
                globalThis as unknown as {
                  __kitSmoke: {
                    unhandledRejections: string[];
                    queryAllDeep: (r: Node, s: string) => Element[];
                    isElementVisible: (e: Element) => boolean;
                    auditHiddenAndBoxModelAndContrast: (
                      t: string,
                      s: string,
                      r?: Node,
                    ) => string[];
                    auditTabs: (s: string, r?: Node) => Promise<string[]>;
                  };
                }
              ).__kitSmoke;

              const scrollWidth = document.documentElement.scrollWidth;
              const clientWidth = document.documentElement.clientWidth;
              const overflow = scrollWidth > clientWidth + 1;
              const issues = smoke.auditHiddenAndBoxModelAndContrast(
                arg.theme,
                arg.label,
              );
              const tabIssues = await smoke.auditTabs(`${arg.label} main`);
              const hasVisibleAuthSetup = smoke
                .queryAllDeep(document, ".kit-auth-setup")
                .some((el) => smoke.isElementVisible(el));

              return {
                overflow,
                scrollWidth,
                clientWidth,
                issues: [...issues, ...tabIssues],
                hasVisibleAuthSetup,
                rejections: [...smoke.unhandledRejections],
              };
            },
            { theme, label },
          );

          if (mainCheck.overflow) {
            details.push(
              `[${label}] Horizontal overflow: scrollWidth=${mainCheck.scrollWidth} > clientWidth=${mainCheck.clientWidth} + 1.`,
            );
          }
          for (const issue of mainCheck.issues) {
            details.push(issue);
          }
          for (const rej of mainCheck.rejections) {
            runtimeErrors.push(`unhandledrejection: ${rej}`);
          }

          if (
            screenshotsDir &&
            mainCheck.hasVisibleAuthSetup &&
            !capturedAuthThemes.has(theme)
          ) {
            capturedAuthThemes.add(theme);
            const authShotPath = resolve(
              screenshotsDir,
              `${prefix}-${theme}-auth-setup.png`,
            );
            await page.screenshot({ path: authShotPath, fullPage: false });
            screenshots.push(authShotPath);
          }

          // Opt-in read-only real-Chromium checks on resting view (mutating toast clearance runs after Step 4)
          if (opts.assertBindTooltipVisibility) {
            const tipCfg =
              typeof opts.assertBindTooltipVisibility === "object"
                ? opts.assertBindTooltipVisibility
                : {};
            const tipRes = await assertBindTooltipVisibility(frame, { ...tipCfg, page });
            for (const v of tipRes.violations) {
              details.push(`[${label}] ${v}`);
            }
          }

          if (opts.assertNoControlOcclusion) {
            const occCfg =
              typeof opts.assertNoControlOcclusion === "object"
                ? opts.assertNoControlOcclusion
                : {};
            const occRes = await assertNoControlOcclusion(frame, occCfg);
            for (const v of occRes.violations) {
              details.push(`[${label}] ${v}`);
            }
          }

          if (narrowCfg && narrowTarget && viewport.width <= narrowTarget.width) {
            const narrowRes = await assertNarrowPaneLayout(frame, narrowCfg);
            for (const v of narrowRes.violations) {
              details.push(`[${label}] ${v}`);
            }
          }

          // 4: Settings <dialog> centering, open-state checks, tabs, screenshot & Escape dismissal
          const dialogPresence = await frame.evaluate(() => {
            const smoke = (
              globalThis as unknown as {
                __kitSmoke: {
                  findSettingsTrigger: () => Element | null;
                  findDialog: () => Element | null;
                };
              }
            ).__kitSmoke;
            return {
              hasTrigger: smoke.findSettingsTrigger() !== null,
              hasDialog: smoke.findDialog() !== null,
            };
          });

          if (dialogPresence.hasTrigger || dialogPresence.hasDialog) {
            // Try clicking trigger first
            let isOpen = await frame.evaluate(async () => {
              const smoke = (
                globalThis as unknown as {
                  __kitSmoke: {
                    findSettingsTrigger: () => HTMLElement | null;
                    findOpenDialog: () => HTMLDialogElement | null;
                    waitFrames: () => Promise<void>;
                  };
                }
              ).__kitSmoke;
              const trigger = smoke.findSettingsTrigger();
              if (trigger) {
                trigger.click();
                await smoke.waitFrames();
              }
              return smoke.findOpenDialog() !== null;
            });

            // Fallback: try Control+, / Meta+, shortcut
            if (!isOpen) {
              await frame.evaluate(() => window.focus());
              await page.keyboard.press(
                process.platform === "darwin" ? "Meta+," : "Control+,",
              );
              isOpen = await frame.evaluate(async () => {
                const smoke = (
                  globalThis as unknown as {
                    __kitSmoke: {
                      findOpenDialog: () => HTMLDialogElement | null;
                      waitFrames: () => Promise<void>;
                    };
                  }
                ).__kitSmoke;
                await smoke.waitFrames();
                return smoke.findOpenDialog() !== null;
              });
            }

            // Fallback: invoke showModal() directly on present <dialog>
            if (!isOpen && dialogPresence.hasDialog) {
              isOpen = await frame.evaluate(async () => {
                const smoke = (
                  globalThis as unknown as {
                    __kitSmoke: {
                      findDialog: () => HTMLDialogElement | null;
                      findOpenDialog: () => HTMLDialogElement | null;
                      waitFrames: () => Promise<void>;
                    };
                  }
                ).__kitSmoke;
                const d = smoke.findDialog();
                if (d && typeof d.showModal === "function" && !d.open) {
                  d.showModal();
                  await smoke.waitFrames();
                }
                return smoke.findOpenDialog() !== null;
              });
            }

            if (!isOpen) {
              details.push(
                `[${label}] Settings trigger/dialog detected but no <dialog> opened.`,
              );
            } else {
              await waitForTransitions(frame);

              // Capture settings screenshot once per theme (prefer widest viewport, or first available)
              if (
                screenshotsDir &&
                !capturedSettingsThemes.has(theme) &&
                (viewport.width === widestViewport.width || viewports.length === 1)
              ) {
                capturedSettingsThemes.add(theme);
                const settingsShotPath = resolve(
                  screenshotsDir,
                  `${prefix}-${theme}-settings.png`,
                );
                await page.screenshot({ path: settingsShotPath, fullPage: false });
                screenshots.push(settingsShotPath);
              }

              const dialogAudit = await frame.evaluate(
                async (arg: { theme: "light" | "dark"; label: string }) => {
                  const smoke = (
                    globalThis as unknown as {
                      __kitSmoke: {
                        findOpenDialog: () => HTMLDialogElement | null;
                        auditHiddenAndBoxModelAndContrast: (
                          t: string,
                          s: string,
                          r?: Node,
                        ) => string[];
                        auditTabs: (s: string, r?: Node) => Promise<string[]>;
                      };
                    }
                  ).__kitSmoke;

                  const dialog = smoke.findOpenDialog();
                  if (!dialog) {
                    return [`[${arg.label}] Open <dialog> disappeared before inspection.`];
                  }

                  const errs: string[] = [];
                  const rect = dialog.getBoundingClientRect();
                  const vw = window.innerWidth;
                  const vh = window.innerHeight;
                  const centerDelta = Math.abs(rect.left + rect.width / 2 - vw / 2);

                  if (centerDelta > 16) {
                    errs.push(
                      `[${arg.label}] Settings <dialog> is not horizontally centered: delta=${centerDelta.toFixed(1)}px (left=${rect.left.toFixed(1)}, width=${rect.width.toFixed(1)}, viewport=${vw}).`,
                    );
                  }
                  if (rect.height < vh - 16 && rect.top <= 0) {
                    errs.push(
                      `[${arg.label}] Settings <dialog> is docked at top-left (top=${rect.top.toFixed(1)}, left=${rect.left.toFixed(1)}) instead of centered.`,
                    );
                  }
                  if (dialog.getAttribute("closedby") !== "any") {
                    errs.push(
                      `[${arg.label}] Settings <dialog> is missing closedby="any".`,
                    );
                  }

                  errs.push(
                    ...smoke.auditHiddenAndBoxModelAndContrast(
                      arg.theme,
                      `${arg.label} settings-dialog`,
                      dialog,
                    ),
                  );
                  errs.push(
                    ...(await smoke.auditTabs(`${arg.label} settings-dialog`, dialog)),
                  );

                  return errs;
                },
                { theme, label },
              );

              for (const issue of dialogAudit) {
                details.push(issue);
              }

              if (opts.assertNoControlOcclusion) {
                const occCfg =
                  typeof opts.assertNoControlOcclusion === "object"
                    ? opts.assertNoControlOcclusion
                    : {};
                const dlgOccRes = await assertNoControlOcclusion(frame, {
                  ...occCfg,
                  scopeSelector: undefined,
                });
                for (const v of dlgOccRes.violations) {
                  details.push(`[${label} settings-dialog] ${v}`);
                }
              }

              // Dismiss with Escape and assert dialog.open === false
              await frame.evaluate(() => window.focus());
              await page.keyboard.press("Escape");
              const stillOpen = await frame.evaluate(async () => {
                const smoke = (
                  globalThis as unknown as {
                    __kitSmoke: {
                      findOpenDialog: () => HTMLDialogElement | null;
                      waitFrames: () => Promise<void>;
                    };
                  }
                ).__kitSmoke;
                await smoke.waitFrames();
                const openDialog = smoke.findOpenDialog();
                if (openDialog) {
                  openDialog.close();
                  return true;
                }
                return false;
              });

              if (stillOpen) {
                details.push(
                  `[${label}] Settings <dialog> did not dismiss on Escape key.`,
                );
              }
            }
          }

          // Mutating toast clearance runs after Step 4 so triggered toasts never contaminate settings screenshots.
          if (opts.assertToastDockClearance) {
            const toastCfg =
              typeof opts.assertToastDockClearance === "object"
                ? opts.assertToastDockClearance
                : {};
            const toastRes = await assertToastDockClearance(frame, toastCfg);
            for (const v of toastRes.violations) {
              details.push(`[${label}] ${v}`);
            }
          }

          for (const err of runtimeErrors) {
            details.push(`[${label}] Runtime error: ${err}`);
          }
        });
      }
    }

    // 5: Optional app interaction probes
    if (opts.interactions && opts.interactions.length > 0) {
      const probeTheme = themes[0] ?? "light";
      const runSingleProbe = async (
        frame: PlaywrightFrameLike,
        probe: SmokeInteraction,
      ): Promise<string[]> => {
        return frame.evaluate(async (p: SmokeInteraction) => {
          const smoke = (
            globalThis as unknown as {
              __kitSmoke: {
                queryAllDeep: (r: Node, s: string) => Element[];
                isElementVisible: (e: Element) => boolean;
                isNodeWithinCrossShadow: (node: Node, ancestor: Element) => boolean;
                waitFrames: () => Promise<void>;
              };
            }
          ).__kitSmoke;

          const collectDeepText = (node: Node): string => {
            let text = "";
            if (node instanceof HTMLSlotElement) {
              for (const assigned of node.assignedNodes({ flatten: true })) {
                if (assigned.nodeType === Node.TEXT_NODE) {
                  text += " " + (assigned.textContent ?? "");
                } else if (
                  assigned instanceof Element &&
                  smoke.isElementVisible(assigned)
                ) {
                  text += " " + collectDeepText(assigned);
                }
              }
              return text;
            }
            if (node instanceof Element && node.shadowRoot) {
              text += " " + collectDeepText(node.shadowRoot);
            }
            for (const child of Array.from(node.childNodes)) {
              if (child.nodeType === Node.TEXT_NODE) {
                text += child.textContent ?? "";
              } else if (child instanceof HTMLSlotElement) {
                text += " " + collectDeepText(child);
              } else if (
                child instanceof Element &&
                smoke.isElementVisible(child)
              ) {
                text += " " + collectDeepText(child);
              }
            }
            return text;
          };

          const closeOpenDialogs = async (): Promise<void> => {
            const openDialogs = smoke
              .queryAllDeep(document, "dialog")
              .filter((d) => (d as HTMLDialogElement).open === true) as HTMLDialogElement[];
            if (openDialogs.length === 0) return;
            for (const d of openDialogs) {
              try {
                d.close();
              } catch {
                // Ignore already-closed dialog.
              }
            }
            await smoke.waitFrames();
          };

          if (p.resetModals) {
            await closeOpenDialogs();
          }

          let target = smoke
            .queryAllDeep(document, p.click)
            .find((el) => smoke.isElementVisible(el)) as HTMLElement | undefined;

          // If an open modal is blocking a click target that lives outside that modal,
          // reset the open modal(s) cleanly so sequential steps never get intercepted.
          if (target) {
            const openDialogs = smoke
              .queryAllDeep(document, "dialog")
              .filter((d) => (d as HTMLDialogElement).open === true);
            if (
              openDialogs.length > 0 &&
              !openDialogs.some((dlg) => smoke.isNodeWithinCrossShadow(target!, dlg))
            ) {
              await closeOpenDialogs();
              target = smoke
                .queryAllDeep(document, p.click)
                .find((el) => smoke.isElementVisible(el)) as HTMLElement | undefined;
            }
          }

          if (!target) {
            return [
              `[interaction:${p.name}] Click target "${p.click}" was not found or not visible.`,
            ];
          }

          target.click();
          await smoke.waitFrames();

          const deadline = Date.now() + (p.timeoutMs ?? 1500);
          const checkAssertions = (): string[] => {
            const errs: string[] = [];
            let visibleEl: Element | null = null;
            if (p.expectVisible) {
              visibleEl =
                smoke
                  .queryAllDeep(document, p.expectVisible)
                  .find((el) => smoke.isElementVisible(el)) ?? null;
              if (!visibleEl) {
                errs.push(
                  `[interaction:${p.name}] Expected "${p.expectVisible}" to be visible after clicking "${p.click}".`,
                );
              }
            }

            if (p.expectHidden) {
              const stillVisible = smoke
                .queryAllDeep(document, p.expectHidden)
                .some((el) => smoke.isElementVisible(el));
              if (stillVisible) {
                errs.push(
                  `[interaction:${p.name}] Expected "${p.expectHidden}" to be hidden after clicking "${p.click}".`,
                );
              }
            }

            if (p.expectText) {
              const scope = visibleEl ?? document.body;
              const fullText = collectDeepText(scope);
              if (!fullText.includes(p.expectText)) {
                errs.push(
                  `[interaction:${p.name}] Expected text "${p.expectText}" was not found after clicking "${p.click}".`,
                );
              }
            }
            return errs;
          };

          let errs = checkAssertions();
          while (errs.length > 0 && Date.now() < deadline) {
            await new Promise((r) => setTimeout(r, 30));
            await smoke.waitFrames();
            errs = checkAssertions();
          }
          return errs;
        }, probe);
      };

      if (opts.isolateInteractions) {
        for (const probe of opts.interactions) {
          const probeSlug = sanitizeSegment(probe.name);
          await withIsolatedSmokePage(
            launched.browser,
            {
              targetUrl,
              viewport: widestViewport,
              theme: probeTheme,
              mockHost: opts.mockHost,
              videoConfig,
              videoBaseName: `${prefix}-interaction-${probeSlug}`,
              videosOut: videos,
            },
            async ({ frame, runtimeErrors: probeErrors, appFrameMissing }) => {
              if (appFrameMissing) {
                details.push(`[interaction:${probe.name}] Mock MCP host iframe "kit-mock-host-app" did not mount.`);
                return;
              }
              const probeFailures = await runSingleProbe(frame, probe);
              for (const issue of probeFailures) {
                details.push(issue);
              }
              for (const err of probeErrors) {
                details.push(`[interaction:${probe.name}] Runtime error: ${err}`);
              }
            },
          );
        }
      } else {
        await withIsolatedSmokePage(
          launched.browser,
          {
            targetUrl,
            viewport: widestViewport,
            theme: probeTheme,
            mockHost: opts.mockHost,
            videoConfig,
            videoBaseName: `${prefix}-interactions`,
            videosOut: videos,
          },
          async ({ frame, runtimeErrors: probeErrors, appFrameMissing }) => {
            if (appFrameMissing) {
              details.push(`[interactions] Mock MCP host iframe "kit-mock-host-app" did not mount.`);
              return;
            }
            for (const probe of opts.interactions!) {
              const probeFailures = await runSingleProbe(frame, probe);
              for (const issue of probeFailures) {
                details.push(issue);
              }
            }
            for (const err of probeErrors) {
              details.push(`[interactions] Runtime error: ${err}`);
            }
          },
        );
      }
    }

    // 6: Optional captureStates (audit + deterministic PNGs for secondary states)
    if (opts.captureStates && opts.captureStates.length > 0) {
      for (const state of opts.captureStates) {
        const stateThemes = state.themes ?? themes;
        const stateViewport = state.viewport ?? DEFAULT_VIEWPORTS[0]!;
        const stateSlug = sanitizeSegment(state.name);

        for (const theme of stateThemes) {
          await withIsolatedSmokePage(
            launched.browser,
            {
              targetUrl,
              viewport: stateViewport,
              theme,
              mockHost: opts.mockHost,
              videoConfig,
              videoBaseName: `${prefix}-${theme}-${stateSlug}`,
              videosOut: videos,
            },
            async ({ page, frame, runtimeErrors: stateErrors, appFrameMissing }) => {
              if (appFrameMissing) {
                details.push(`[state:${stateSlug}@${theme}] Mock MCP host iframe "kit-mock-host-app" did not mount.`);
                return;
              }
              const stateIssues = await frame.evaluate(
                async (arg: {
                  click?: string;
                  setupScript?: string;
                  theme: "light" | "dark";
                  label: string;
                }) => {
                  const smoke = (
                    globalThis as unknown as {
                      __kitSmoke: {
                        queryAllDeep: (r: Node, s: string) => Element[];
                        isElementVisible: (e: Element) => boolean;
                        waitForTransitions: () => Promise<void>;
                        auditHiddenAndBoxModelAndContrast: (
                          t: string,
                          s: string,
                          r?: Node,
                        ) => string[];
                      };
                    }
                  ).__kitSmoke;

                  if (arg.setupScript) {
                    const fn = new Function(arg.setupScript);
                    await fn();
                    await smoke.waitForTransitions();
                  }
                  if (arg.click) {
                    const el = smoke
                      .queryAllDeep(document, arg.click)
                      .find((candidate) => smoke.isElementVisible(candidate)) as
                      | HTMLElement
                      | undefined;
                    if (!el) {
                      return [
                        `[${arg.label}] Capture state click target "${arg.click}" was not found or not visible.`,
                      ];
                    }
                    el.click();
                    await smoke.waitForTransitions();
                  }
                  return smoke.auditHiddenAndBoxModelAndContrast(arg.theme, arg.label);
                },
                {
                  click: state.click,
                  setupScript: state.setupScript,
                  theme,
                  label: `state:${stateSlug}@${theme}`,
                },
              );

              for (const issue of stateIssues) {
                details.push(issue);
              }
              for (const err of stateErrors) {
                details.push(`[state:${stateSlug}@${theme}] Runtime error: ${err}`);
              }

              if (screenshotsDir) {
                const shotPath = resolve(
                  screenshotsDir,
                  `${prefix}-${theme}-${stateSlug}.png`,
                );
                await page.screenshot({ path: shotPath, fullPage: false });
                screenshots.push(shotPath);
              }
            },
          );
        }
      }
    }
  } finally {
    await launched.close();
    if (mockHostServer) {
      await mockHostServer.close();
    }
  }

  return {
    executed: true,
    kind: "playwright",
    status: details.length === 0 ? "passed" : "failed",
    executablePath: launched.executablePath,
    details,
    screenshots,
    videos,
  };
}

/**
 * Reads an HTML bundle file ONCE, runs Tier 1 single-pass `auditHtmlBundle`, and executes
 * Tier 2 real-Chromium visual, contrast, box-model, Shadow-DOM, and interaction verification.
 *
 * Fail-closed semantics:
 * - `requireBrowser: true` (or `process.env.REQUIRE_BROWSER === "1"` when `requireBrowser` is omitted):
 *   throws an actionable error if `playwright`/`playwright-core` or a Chromium executable is missing.
 * - `requireBrowser: false`: honestly reports `browser.status === "skipped"` when no browser is found.
 */
export async function runSmokeChecks(
  htmlPath: string,
  opts: SmokeChecksOptions = {},
): Promise<HeadlessSmokeReport> {
  const resolvedPath = resolve(htmlPath);
  const html = await readFile(resolvedPath, "utf8");
  const audit = auditHtmlBundle(html, opts);

  const mustRunBrowser =
    opts.requireBrowser === true ||
    (opts.requireBrowser === undefined && process.env.REQUIRE_BROWSER === "1");
  const videoConfig = resolveVideoConfig(opts);

  const boot = await launchSmokeBrowser({
    executablePath: opts.executablePath,
    requireBrowser: mustRunBrowser,
    gateLabel: "Fail-closed browser QA gate failed",
    videoDir: videoConfig?.dir ?? null,
  });

  const browser: HeadlessBrowserCheckResult = boot.ok
    ? await runPlaywrightSmoke(boot.launched, resolvedPath, opts)
    : {
        executed: false,
        kind: "none",
        status: "skipped",
        reason: boot.reason,
        details: [boot.reason],
        screenshots: [],
        videos: [],
      };

  return {
    ok: audit.ok && browser.status !== "failed",
    htmlPath: resolvedPath,
    audit,
    browser,
  };
}

/**
 * Headless smoke runner wrapper around `runSmokeChecks`.
 */
export async function runHeadlessSmoke(
  opts: HeadlessSmokeOptions,
): Promise<HeadlessSmokeReport> {
  return runSmokeChecks(opts.htmlPath, opts);
}

const DEFAULT_CONTRAST_VIEWPORT: SmokeViewport = { width: 420, height: 780 };
const DEFAULT_HOST_FONTS_CSS = "/* mcp-app-kit host fonts sentinel */";

function buildDefaultContrastScenarios(
  opts: ContrastAuditOptions,
): ContrastScenario[] {
  const baseScenarios: ContrastScenario[] = [
    {
      name: "system-light",
      hostTheme: "light",
      appTheme: "system",
      hostVariables: HOST_LIGHT_VARIABLES,
    },
    {
      name: "system-dark",
      hostTheme: "dark",
      appTheme: "system",
      hostVariables: HOST_DARK_VARIABLES,
    },
    {
      name: "dark-in-light-host",
      hostTheme: "light",
      appTheme: "dark",
      hostVariables: HOST_LIGHT_VARIABLES,
    },
    {
      name: "light-in-dark-host",
      hostTheme: "dark",
      appTheme: "light",
      hostVariables: HOST_DARK_VARIABLES,
    },
  ];

  const triggers = opts.dialogTriggers ?? [];
  for (let i = 0; i < triggers.length; i++) {
    const trigger = triggers[i]!;
    baseScenarios.push(
      {
        name: `dark-in-light-host-dialog-${i + 1}`,
        hostTheme: "light",
        appTheme: "dark",
        hostVariables: HOST_LIGHT_VARIABLES,
        clicks: [trigger],
        expectOpenDialog: true,
      },
      {
        name: `light-in-dark-host-dialog-${i + 1}`,
        hostTheme: "dark",
        appTheme: "light",
        hostVariables: HOST_DARK_VARIABLES,
        clicks: [trigger],
        expectOpenDialog: true,
      },
    );
  }
  return baseScenarios;
}

/**
 * Shared fail-closed Playwright contrast audit covering:
 * - System Light & System Dark
 * - Explicit Dark Mode under a Light host (with hostile Light `--color-*` host tokens + late `host-context-changed` push)
 * - Explicit Light Mode under a Dark host (with hostile Dark `--color-*` host tokens + late `host-context-changed` push)
 * - Open modals/dialogs (`dialogTriggers` or custom `scenarios` with `clicks`/`setupScript`/`expectOpenDialog`)
 * - Accurate RGBA alpha + CSS `opacity` compositing and WCAG 2.2 AA (`>= 4.5:1` text, `>= 3.0:1` large text & non-text)
 *
 * Fails closed by default (`requireBrowser !== false`): throws an actionable error if Playwright
 * or a Chromium executable is unavailable.
 */
export async function runContrastAudit(
  opts: ContrastAuditOptions,
): Promise<ContrastAuditReport> {
  const resolvedPath = resolve(opts.htmlPath);
  const boot = await launchSmokeBrowser({
    executablePath: opts.executablePath,
    requireBrowser: opts.requireBrowser !== false,
    gateLabel: "Fail-closed contrast audit gate failed",
  });
  if (!boot.ok) {
    return {
      ok: false,
      htmlPath: resolvedPath,
      executablePath: "",
      scenariosRun: [],
      checkedElements: 0,
      violations: [
        {
          scenario: "bootstrap",
          kind: "setup",
          element: "browser",
          message: boot.reason,
        },
      ],
      screenshots: [],
    };
  }

  const { launched } = boot;
  const scenarios =
    opts.scenarios && opts.scenarios.length > 0
      ? opts.scenarios
      : buildDefaultContrastScenarios(opts);
  const defaultViewport = opts.viewport ?? DEFAULT_CONTRAST_VIEWPORT;
  const useMockHost = opts.mockHost !== false;
  const screenshotsDir = opts.screenshotsDir ? resolve(opts.screenshotsDir) : null;
  const prefix = sanitizeSegment(
    opts.screenshotPrefix ?? basename(resolvedPath, extname(resolvedPath)),
  );
  if (screenshotsDir) {
    mkdirSync(screenshotsDir, { recursive: true });
  }

  let mockHostServer: { hostUrl: string; close: () => Promise<void> } | null = null;
  const scenariosRun: string[] = [];
  const violations: ContrastViolation[] = [];
  const screenshots: string[] = [];
  let checkedElements = 0;

  try {
    if (useMockHost) {
      mockHostServer = await startMockHostServer(resolvedPath);
    }
    const targetUrl = mockHostServer
      ? mockHostServer.hostUrl
      : pathToFileURL(resolvedPath).href;

    for (const scenario of scenarios) {
      scenariosRun.push(scenario.name);
      const viewport = scenario.viewport ?? defaultViewport;
      const hostVars =
        scenario.hostVariables ??
        (scenario.hostTheme === "dark" ? HOST_DARK_VARIABLES : HOST_LIGHT_VARIABLES);
      const hostFontsCss = scenario.hostFontsCss ?? DEFAULT_HOST_FONTS_CSS;

      const scenarioMockHost: SmokeMockHostOptions | undefined = useMockHost
        ? {
            ...(typeof opts.mockHost === "object" && opts.mockHost ? opts.mockHost : {}),
            hostContext: {
              ...((typeof opts.mockHost === "object" && opts.mockHost?.hostContext) || {}),
              theme: scenario.hostTheme,
              styles: { variables: hostVars, css: { fonts: hostFontsCss } },
            },
          }
        : undefined;

      await withIsolatedSmokePage(
        launched.browser,
        {
          targetUrl,
          viewport,
          theme: scenario.hostTheme,
          mockHost: scenarioMockHost,
          applyThemeAttr: false,
        },
        async ({ page, frame: evalTarget, runtimeErrors, appFrameMissing }) => {
          if (appFrameMissing) {
            violations.push({
              scenario: scenario.name,
              kind: "setup",
              element: "iframe#kit-mock-host-app",
              message: `[${scenario.name}] Mock MCP host iframe "kit-mock-host-app" did not mount.`,
            });
            return;
          }

          if (useMockHost) {
            await new Promise((r) => setTimeout(r, 80));
          } else {
            // Standalone (non-MCP-iframe) HTML: inject opposite-theme host tokens directly onto :root.style
            // before the scenario switches app theme, matching what a real MCP host does on boot.
            await evalTarget.evaluate(
              (arg: { hostTheme: ThemeMode; hostVars: Record<string, string | undefined>; hostFontsCss: string }) => {
                const root = document.documentElement;
                root.setAttribute("data-theme", arg.hostTheme);
                root.style.colorScheme = arg.hostTheme;
                for (const [k, v] of Object.entries(arg.hostVars)) {
                  if (k.startsWith("--") && typeof v === "string" && v.length > 0) {
                    root.style.setProperty(k, v);
                  }
                }
                if (arg.hostFontsCss && document.head) {
                  const st = document.createElement("style");
                  st.setAttribute("data-kit-host-fonts", "true");
                  st.textContent = arg.hostFontsCss;
                  document.head.appendChild(st);
                }
              },
              {
                hostTheme: scenario.hostTheme,
                hostVars: hostVars as Record<string, string | undefined>,
                hostFontsCss,
              },
            );
          }

          // Apply app theme override via caller hook, or fallback to setting data-theme directly
          // (deliberately NOT stripping :root.style so unisolated apps fail the bleed & contrast check).
          if (opts.applyAppThemeScript) {
            await evalTarget.evaluate(
              async (arg: { script: string; appTheme: ThemePreference }) => {
                const AsyncFn = Object.getPrototypeOf(async function () {}).constructor as new (
                  argName: string,
                  body: string,
                ) => (val: ThemePreference) => Promise<void>;
                const fn = new AsyncFn("appTheme", arg.script);
                await fn(arg.appTheme);
              },
              { script: opts.applyAppThemeScript, appTheme: scenario.appTheme },
            );
          } else if (!scenario.setupScript && !scenario.clicksHandleTheme && scenario.appTheme !== "system") {
            await evalTarget.evaluate((targetTheme: ThemeMode) => {
              document.documentElement.setAttribute("data-theme", targetTheme);
              document.documentElement.style.colorScheme = targetTheme;
            }, scenario.appTheme);
          }

          if (scenario.setupScript) {
            await evalTarget.evaluate(async (script: string) => {
              const AsyncFn = Object.getPrototypeOf(async function () {}).constructor as new (
                body: string,
              ) => () => Promise<void>;
              const fn = new AsyncFn(script);
              await fn();
            }, scenario.setupScript);
          }

          if (scenario.clicks && scenario.clicks.length > 0) {
            for (const selector of scenario.clicks) {
              try {
                await clickInShadow(evalTarget, selector, { settleTransitions: false });
                await callSmokeRuntime<void>(evalTarget, "waitFrames");
              } catch {
                violations.push({
                  scenario: scenario.name,
                  kind: "setup",
                  element: selector,
                  message: `[${scenario.name}] Click target "${selector}" was not found or not visible.`,
                });
                break;
              }
            }
          }

          // Push a late runtime `ui/notifications/host-context-changed` notification from the host
          // to prove explicit Light/Dark overrides stay immune to subsequent host updates.
          if (useMockHost && scenario.appTheme !== "system") {
            await page.evaluate(
              (notif: Record<string, unknown>) => {
                const sender = (
                  globalThis as unknown as {
                    __kitSmokeSendNotification?: (n: Record<string, unknown>) => void;
                  }
                ).__kitSmokeSendNotification;
                sender?.(notif);
              },
              {
                jsonrpc: "2.0",
                method: "ui/notifications/host-context-changed",
                params: {
                  theme: scenario.hostTheme,
                  styles: { variables: hostVars, css: { fonts: hostFontsCss } },
                },
              },
            );
            await new Promise((r) => setTimeout(r, 40));
          }

          await waitForTransitions(evalTarget);

          const auditOut = await callSmokeRuntime<{
            checkedElements: number;
            openDialogs: number;
            violations: ContrastViolation[];
          }>(evalTarget, "auditContrastDeep", {
            scenario: scenario.name,
            hostTheme: scenario.hostTheme,
            appTheme: scenario.appTheme,
            scopeSelector: scenario.scopeSelector,
            expectOpenDialog: scenario.expectOpenDialog,
            minTextRatio: opts.minTextRatio,
            minLargeTextRatio: opts.minLargeTextRatio,
            minNonTextRatio: opts.minNonTextRatio,
            checkNonText: opts.checkNonText,
            assertNoHostColorBleed: opts.assertNoHostColorBleed,
          });
          const rejections = await collectUnhandledRejections(evalTarget);

          checkedElements += auditOut.checkedElements;
          violations.push(...auditOut.violations);
          if (
            auditOut.checkedElements === 0 &&
            !auditOut.violations.some((v) => v.kind === "setup")
          ) {
            violations.push({
              scenario: scenario.name,
              kind: "setup",
              element: "document",
              message: `[${scenario.name}] Contrast audit inspected 0 visible elements (blank or unrendered view).`,
            });
          }
          for (const err of [...runtimeErrors, ...rejections]) {
            violations.push({
              scenario: scenario.name,
              kind: "runtime",
              element: "window",
              message: `[${scenario.name}] Runtime error: ${err}`,
            });
          }

          if (screenshotsDir) {
            const shotPath = resolve(
              screenshotsDir,
              `${prefix}-${sanitizeSegment(scenario.name)}.png`,
            );
            await page.screenshot({ path: shotPath, fullPage: false });
            screenshots.push(shotPath);
          }
        },
      );
    }
  } finally {
    await launched.close();
    if (mockHostServer) {
      await mockHostServer.close();
    }
  }

  return {
    ok: violations.length === 0,
    htmlPath: resolvedPath,
    executablePath: launched.executablePath,
    scenariosRun,
    checkedElements,
    violations,
    screenshots,
  };
}

/**
 * Runs one or more browser QA scenarios against an HTML bundle with strict per-scenario
 * BrowserContext + Page isolation. Scenarios receive `{ page, frame, responder }` and call
 * the exported smoke helpers directly.
 *
 * Fails closed by default (`requireBrowser !== false`) if Playwright or Chromium is unavailable.
 */
export async function runIsolatedScenarios<T = void>(
  opts: IsolatedScenariosOptions<T>,
): Promise<IsolatedScenariosReport<T>> {
  const resolvedPath = resolve(opts.htmlPath);
  if (opts.scenarios.length === 0) {
    return {
      ok: true,
      htmlPath: resolvedPath,
      executablePath: "",
      results: [],
    };
  }
  const boot = await launchSmokeBrowser({
    executablePath: opts.executablePath,
    requireBrowser: opts.requireBrowser !== false,
    gateLabel: "Fail-closed isolated scenario runner failed",
  });
  if (!boot.ok) {
    return {
      ok: false,
      htmlPath: resolvedPath,
      executablePath: "",
      results: [{ name: "bootstrap", ok: false, errors: [boot.reason] }],
    };
  }

  const { launched } = boot;
  const defaultViewport = opts.viewport ?? { width: 420, height: 760 };
  const screenshotsDir = opts.screenshotsDir ? resolve(opts.screenshotsDir) : null;
  const prefix = sanitizeSegment(
    opts.screenshotPrefix ?? basename(resolvedPath, extname(resolvedPath)),
  );
  if (screenshotsDir) {
    mkdirSync(screenshotsDir, { recursive: true });
  }

  const needsServer = opts.scenarios.some((s) => {
    const effective = s.mockHost !== undefined ? s.mockHost : opts.mockHost;
    return effective !== false && effective !== undefined;
  });

  let mockHostServer: { hostUrl: string; close: () => Promise<void> } | null = null;
  const results: IsolatedScenarioResult<T>[] = [];

  try {
    if (needsServer) {
      mockHostServer = await startMockHostServer(resolvedPath);
    }
    const fileUrl = pathToFileURL(resolvedPath).href;

    for (const scenario of opts.scenarios) {
      const viewport = scenario.viewport ?? defaultViewport;
      const theme: ThemeMode = scenario.theme ?? "light";
      const effectiveMock =
        scenario.mockHost !== undefined ? scenario.mockHost : opts.mockHost;
      const useMockHost = effectiveMock !== false && effectiveMock !== undefined;
      const targetUrl = useMockHost && mockHostServer ? mockHostServer.hostUrl : fileUrl;

      let value: T | undefined;
      let screenshotPath: string | undefined;
      const errors: string[] = [];

      await withIsolatedSmokePage(
        launched.browser,
        {
          targetUrl,
          viewport,
          theme,
          mockHost: useMockHost ? effectiveMock : undefined,
        },
        async ({ page, frame, responder, runtimeErrors, appFrameMissing }) => {
          if (appFrameMissing) {
            errors.push(`[${scenario.name}] Mock MCP host iframe "kit-mock-host-app" did not mount.`);
            return;
          }
          try {
            value = await scenario.run({ page, frame, responder });
            if (screenshotsDir) {
              screenshotPath = resolve(
                screenshotsDir,
                `${prefix}-${sanitizeSegment(scenario.name)}.png`,
              );
              await page.screenshot({ path: screenshotPath, fullPage: false });
            }
          } catch (err) {
            errors.push(err instanceof Error ? err.message : String(err));
          } finally {
            const rejections = await collectUnhandledRejections(frame);
            for (const err of [...runtimeErrors, ...rejections]) {
              errors.push(err);
            }
          }
        },
      );

      results.push({
        name: scenario.name,
        ok: errors.length === 0,
        value,
        errors,
        screenshot: screenshotPath,
      });
    }
  } finally {
    await launched.close();
    if (mockHostServer) {
      await mockHostServer.close();
    }
  }

  return {
    ok: results.every((r) => r.ok),
    htmlPath: resolvedPath,
    executablePath: launched.executablePath,
    results,
  };
}
