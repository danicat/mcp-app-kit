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

interface PlaywrightConsoleMessageLike {
  type: () => string;
  text: () => string;
}

interface PlaywrightVideoLike {
  path: () => Promise<string>;
}

interface PlaywrightFrameLike {
  name?: () => string;
  evaluate: <T, Arg = unknown>(
    fn: ((arg: Arg) => T | Promise<T>) | (() => T | Promise<T>),
    arg?: Arg,
  ) => Promise<T>;
}

interface PlaywrightPageLike {
  on: (event: string, listener: (...args: unknown[]) => void) => void;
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
    fn: ((arg: Arg) => T | Promise<T>) | (() => T | Promise<T>),
    arg?: Arg,
  ) => Promise<T>;
  keyboard: {
    press: (key: string) => Promise<void>;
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

    function walk(node) {
      if (!node || visitedRoots.has(node)) return;
      visitedRoots.add(node);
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

  function isElementVisible(el) {
    if (!el || !(el instanceof Element) || !el.isConnected) return false;
    let cur = el;
    while (cur) {
      if (cur.hasAttribute("hidden")) return false;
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
  function parseColor(raw) {
    if (!raw || raw === "transparent") return { r: 0, g: 0, b: 0, a: 0 };
    const trimmed = String(raw).trim();

    // rgb(r, g, b) / rgba(r, g, b, a) / rgb(r g b / a)
    const rgbMatch = /^rgba?\\(\\s*([0-9.]+)\\s*[,\\s]\\s*([0-9.]+)\\s*[,\\s]\\s*([0-9.]+)(?:\\s*[,\\/]\\s*([0-9.]+%?))?\\s*\\)$/i.exec(trimmed);
    if (rgbMatch) {
      let a = 1;
      if (rgbMatch[4] !== undefined) {
        a = rgbMatch[4].endsWith("%") ? parseFloat(rgbMatch[4]) / 100 : parseFloat(rgbMatch[4]);
      }
      return {
        r: parseFloat(rgbMatch[1]),
        g: parseFloat(rgbMatch[2]),
        b: parseFloat(rgbMatch[3]),
        a: Number.isNaN(a) ? 1 : Math.max(0, Math.min(1, a)),
      };
    }

    // color(srgb r g b) / color(srgb r g b / a)
    const srgbMatch = /^color\\(\\s*srgb\\s+([0-9.eE+-]+)\\s+([0-9.eE+-]+)\\s+([0-9.eE+-]+)(?:\\s*\\/\\s*([0-9.eE+-]+%?))?\\s*\\)$/i.exec(trimmed);
    if (srgbMatch) {
      let a = 1;
      if (srgbMatch[4] !== undefined) {
        a = srgbMatch[4].endsWith("%") ? parseFloat(srgbMatch[4]) / 100 : parseFloat(srgbMatch[4]);
      }
      return {
        r: Math.max(0, Math.min(1, parseFloat(srgbMatch[1]))) * 255,
        g: Math.max(0, Math.min(1, parseFloat(srgbMatch[2]))) * 255,
        b: Math.max(0, Math.min(1, parseFloat(srgbMatch[3]))) * 255,
        a: Number.isNaN(a) ? 1 : Math.max(0, Math.min(1, a)),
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
    const a = fg.a + bg.a * (1 - fg.a);
    if (a <= 0) return { r: 0, g: 0, b: 0, a: 0 };
    return {
      r: (fg.r * fg.a + bg.r * bg.a * (1 - fg.a)) / a,
      g: (fg.g * fg.a + bg.g * bg.a * (1 - fg.a)) / a,
      b: (fg.b * fg.a + bg.b * bg.a * (1 - fg.a)) / a,
      a,
    };
  }

  function resolveEffectiveBackground(el, theme) {
    const layers = [];
    let cur = el;
    while (cur) {
      const bg = parseColor(getComputedStyle(cur).backgroundColor);
      if (bg.a > 0) {
        layers.push(bg);
        if (bg.a >= 0.999) break;
      }
      cur = getParentCrossShadow(cur);
    }
    const base = theme === "dark"
      ? { r: 22, g: 24, b: 31, a: 1 }
      : { r: 255, g: 255, b: 255, a: 1 };
    let acc = base;
    for (let i = layers.length - 1; i >= 0; i--) {
      acc = compositeOver(layers[i], acc);
    }
    return acc;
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

  function finishFiniteAnimationsInRoot(root) {
    if (!root || typeof root.getAnimations !== "function") return;
    let animations = [];
    try {
      animations = root.getAnimations();
    } catch {
      return;
    }
    for (const anim of animations) {
      try {
        const timing = anim.effect && typeof anim.effect.getComputedTiming === "function"
          ? anim.effect.getComputedTiming()
          : null;
        if (timing && Number.isFinite(timing.iterations)) {
          anim.finish();
        }
      } catch {
        // Ignore animations that cannot be finished synchronously.
      }
    }
  }

  async function settleTransitions() {
    await waitFrames();
    finishFiniteAnimationsInRoot(document);
    for (const el of queryAllDeep(document, "*")) {
      if (el.shadowRoot) {
        finishFiniteAnimationsInRoot(el.shadowRoot);
      }
    }
    await waitFrames();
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
    function isControlDisabled(el) {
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

    const contrastTargets = queryAllDeep(
      root,
      ".kit-btn, .kit-btn-primary, .kit-pill, .kit-status, .kit-tooltip, .kit-auth-tab, .kit-settings-scope-btn, .kit-bind-inline-error, .kit-bind-inline-error-text, .kit-notice-banner, .kit-notice-banner-text, .kit-label, .kit-input, .kit-code, .kit-connect-description, .kit-settings-card-detail, .kit-settings-scope-hint, .kit-auth-subtitle, .kit-auth-help, .kit-auth-reason, .kit-bind-lock-detail, p, label, h1, h2, h3, h4, h5, h6",
    );
    for (const el of contrastTargets) {
      if (!isElementVisible(el)) continue;
      if (isControlDisabled(el)) continue;
      const isFormControl = el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT";
      const text = isFormControl
        ? ((el.value || el.getAttribute("placeholder") || el.tagName.toLowerCase()) + "").trim().replace(/\\s+/g, " ")
        : (el.textContent || "").trim().replace(/\\s+/g, " ");
      if (!text) continue;

      const cs = getComputedStyle(el);
      const bg = resolveEffectiveBackground(el, theme);
      const fgRaw = parseColor(cs.color);
      const fg = compositeOver(fgRaw, bg);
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
      'input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"]), textarea, select, .kit-input, .kit-btn:not(.kit-btn-ghost), .kit-bind-pill, .kit-pill',
    );
    for (const el of borderTargets) {
      if (!isElementVisible(el)) continue;
      if (isControlDisabled(el)) continue;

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
      if (isControlDisabled(svg)) continue;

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
      const iconFg = compositeOver(parsedIcon, bg);
      const iconRatio = contrastRatio(iconFg, bg);
      if (iconRatio + 0.005 < 3.0) {
        failures.push(
          "[" + scopeLabel + "] WCAG 2.2 SC 1.4.11 icon contrast failure on " + describeElement(svg) +
          ": icon=" + formatRgb(iconFg) +
          " bg=" + formatRgb(bg) +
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
      await waitFrames();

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
      await waitFrames();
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

  globalThis.__kitSmoke = {
    unhandledRejections,
    queryAllDeep,
    describeElement,
    isElementVisible,
    waitFrames,
    settleTransitions,
    auditHiddenAndBoxModelAndContrast,
    auditTabs,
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

function normalizeMockToolResult(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === "object") {
    const obj = raw as Record<string, unknown>;
    if (Array.isArray(obj.content)) {
      return obj;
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

async function installMockHostBridge(
  page: PlaywrightPageLike,
  mockHost: SmokeMockHostOptions,
  theme: "light" | "dark",
): Promise<void> {
  if (typeof page.exposeFunction !== "function") {
    return;
  }

  await page.exposeFunction(
    "__kitSmokeHostRpc",
    async (rawMsg: unknown): Promise<{
      reply?: Record<string, unknown>;
      notifications?: Record<string, unknown>[];
    } | null> => {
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
                theme,
              },
            },
          },
        };
      }

      if (method === "ui/notifications/initialized") {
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
              ? await handler(toolArgs, { name: toolName, theme })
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
        return hasId
          ? { reply: { jsonrpc: "2.0", id: msg.id, result: {} } }
          : null;
      }

      if (method.startsWith("ui/notifications/") || method.startsWith("notifications/")) {
        return null;
      }

      return hasId
        ? {
            reply: {
              jsonrpc: "2.0",
              id: msg.id,
              result: {},
            },
          }
        : null;
    },
  );

  // Exposed on the top-level mock host wrapper page; receives real iframe postMessage JSON-RPC calls.
}

async function setupPageForThemeAndViewport(
  page: PlaywrightPageLike,
  targetUrl: string,
  viewport: SmokeViewport,
  theme: "light" | "dark",
  mockHost?: SmokeMockHostOptions,
): Promise<PlaywrightFrameLike> {
  if (mockHost) {
    await installMockHostBridge(page, mockHost, theme);
  }
  await page.addInitScript(IN_PAGE_SMOKE_RUNTIME);
  await page.emulateMedia({ colorScheme: theme });
  await page.setViewportSize(viewport);
  await page.goto(targetUrl, { waitUntil: "load" });

  let evalTarget: PlaywrightFrameLike = page;
  if (mockHost && typeof page.frames === "function") {
    const appFrame = page
      .frames()
      .find((f) => typeof f.name === "function" && f.name() === "kit-mock-host-app");
    if (appFrame) {
      evalTarget = appFrame;
    }
  }

  await evalTarget.evaluate(async (targetTheme: "light" | "dark") => {
    document.documentElement.setAttribute("data-theme", targetTheme);
    document.documentElement.style.colorScheme = targetTheme;
    const smoke = (
      globalThis as unknown as {
        __kitSmoke: { settleTransitions: () => Promise<void> };
      }
    ).__kitSmoke;
    await smoke.settleTransitions();
  }, theme);

  // Give connected mockHost apps a brief settle window after ui/initialize + initialToolResult.
  if (mockHost) {
    await new Promise((r) => setTimeout(r, 60));
    await evalTarget.evaluate(async () => {
      const smoke = (
        globalThis as unknown as {
          __kitSmoke: { waitFrames: () => Promise<void> };
        }
      ).__kitSmoke;
      await smoke.waitFrames();
    });
  }

  return evalTarget;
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
        await page.close();
        let rawPath = "";
        if (video) {
          try {
            rawPath = await video.path();
          } catch {
            rawPath = "";
          }
        }
        await context.close();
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

  const page = await browser.newPage({ viewport });
  return {
    page,
    close: async () => {
      await page.close();
    },
  };
}

async function runPlaywrightSmoke(
  pw: PlaywrightModuleLike,
  executablePath: string,
  htmlPath: string,
  opts: SmokeChecksOptions,
): Promise<HeadlessBrowserCheckResult> {
  const details: string[] = [];
  const screenshots: string[] = [];
  const videos: string[] = [];
  const viewports = resolveViewports(opts);
  const themes = opts.themes ?? (["light", "dark"] as const);
  const screenshotsDir = opts.screenshotsDir ? resolve(opts.screenshotsDir) : null;
  const videoConfig = resolveVideoConfig(opts);
  const prefix = sanitizeSegment(
    opts.screenshotPrefix ?? basename(htmlPath, extname(htmlPath)),
  );

  if (screenshotsDir) {
    mkdirSync(screenshotsDir, { recursive: true });
  }
  let prevPlaywrightBrowsersPath: string | undefined;
  let restoredPlaywrightBrowsersPath = false;
  if (videoConfig) {
    mkdirSync(videoConfig.dir, { recursive: true });
    if (!process.env.PLAYWRIGHT_BROWSERS_PATH) {
      const ffmpegCache = findPlaywrightFfmpegCacheDir();
      if (ffmpegCache) {
        prevPlaywrightBrowsersPath = process.env.PLAYWRIGHT_BROWSERS_PATH;
        process.env.PLAYWRIGHT_BROWSERS_PATH = ffmpegCache;
        restoredPlaywrightBrowsersPath = true;
      }
    }
  }

  let browser: PlaywrightBrowserLike;
  try {
    browser = await pw.chromium.launch({
      headless: true,
      executablePath,
    });
  } catch (err) {
    if (restoredPlaywrightBrowsersPath) {
      if (prevPlaywrightBrowsersPath === undefined) {
        delete process.env.PLAYWRIGHT_BROWSERS_PATH;
      } else {
        process.env.PLAYWRIGHT_BROWSERS_PATH = prevPlaywrightBrowsersPath;
      }
    }
    throw err;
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
        const session = await openSmokePage(
          browser,
          viewport,
          videoConfig,
          `${prefix}-${theme}-${viewport.width}`,
          videos,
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
          const frame = await setupPageForThemeAndViewport(
            page,
            targetUrl,
            viewport,
            theme,
            opts.mockHost,
          );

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

          for (const err of runtimeErrors) {
            details.push(`[${label}] Runtime error: ${err}`);
          }
        } finally {
          await session.close();
        }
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
                waitFrames: () => Promise<void>;
              };
            }
          ).__kitSmoke;

          const isInsideDialog = (node: Node, dlg: Element): boolean => {
            let cur: Node | null = node;
            while (cur) {
              if (cur === dlg) return true;
              if (cur instanceof Element && cur.assignedSlot) {
                cur = cur.assignedSlot;
                continue;
              }
              if (cur.parentNode) {
                cur = cur.parentNode;
                continue;
              }
              const root: Node | null = cur.getRootNode ? cur.getRootNode() : null;
              if (root && root instanceof ShadowRoot && root.host) {
                cur = root.host;
                continue;
              }
              break;
            }
            return false;
          };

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
              !openDialogs.some((dlg) => isInsideDialog(target!, dlg))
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
          const session = await openSmokePage(
            browser,
            widestViewport,
            videoConfig,
            `${prefix}-interaction-${probeSlug}`,
            videos,
          );
          const page = session.page;
          const probeErrors: string[] = [];
          page.on("pageerror", (err) => probeErrors.push(`pageerror: ${String(err)}`));
          page.on("console", (rawMsg) => {
            const msg = rawMsg as PlaywrightConsoleMessageLike;
            if (msg && typeof msg.type === "function" && msg.type() === "error") {
              probeErrors.push(`console.error: ${msg.text()}`);
            }
          });
          try {
            const frame = await setupPageForThemeAndViewport(
              page,
              targetUrl,
              widestViewport,
              probeTheme,
              opts.mockHost,
            );
            const probeFailures = await runSingleProbe(frame, probe);
            for (const issue of probeFailures) {
              details.push(issue);
            }
            for (const err of probeErrors) {
              details.push(`[interaction:${probe.name}] Runtime error: ${err}`);
            }
          } finally {
            await session.close();
          }
        }
      } else {
        const session = await openSmokePage(
          browser,
          widestViewport,
          videoConfig,
          `${prefix}-interactions`,
          videos,
        );
        const page = session.page;
        const probeErrors: string[] = [];
        page.on("pageerror", (err) => probeErrors.push(`pageerror: ${String(err)}`));
        page.on("console", (rawMsg) => {
          const msg = rawMsg as PlaywrightConsoleMessageLike;
          if (msg && typeof msg.type === "function" && msg.type() === "error") {
            probeErrors.push(`console.error: ${msg.text()}`);
          }
        });

        try {
          const frame = await setupPageForThemeAndViewport(
            page,
            targetUrl,
            widestViewport,
            probeTheme,
            opts.mockHost,
          );
          for (const probe of opts.interactions) {
            const probeFailures = await runSingleProbe(frame, probe);
            for (const issue of probeFailures) {
              details.push(issue);
            }
          }
          for (const err of probeErrors) {
            details.push(`[interactions] Runtime error: ${err}`);
          }
        } finally {
          await session.close();
        }
      }
    }

    // 6: Optional captureStates (audit + deterministic PNGs for secondary states)
    if (opts.captureStates && opts.captureStates.length > 0) {
      for (const state of opts.captureStates) {
        const stateThemes = state.themes ?? themes;
        const stateViewport = state.viewport ?? DEFAULT_VIEWPORTS[0]!;
        const stateSlug = sanitizeSegment(state.name);

        for (const theme of stateThemes) {
          const session = await openSmokePage(
            browser,
            stateViewport,
            videoConfig,
            `${prefix}-${theme}-${stateSlug}`,
            videos,
          );
          const page = session.page;
          const stateErrors: string[] = [];
          page.on("pageerror", (err) => stateErrors.push(`pageerror: ${String(err)}`));
          page.on("console", (rawMsg) => {
            const msg = rawMsg as PlaywrightConsoleMessageLike;
            if (msg && typeof msg.type === "function" && msg.type() === "error") {
              stateErrors.push(`console.error: ${msg.text()}`);
            }
          });

          try {
            const frame = await setupPageForThemeAndViewport(
              page,
              targetUrl,
              stateViewport,
              theme,
              opts.mockHost,
            );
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
                      waitFrames: () => Promise<void>;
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
                  await smoke.waitFrames();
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
                  await smoke.waitFrames();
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
          } finally {
            await session.close();
          }
        }
      }
    }
  } finally {
    await browser.close();
    if (mockHostServer) {
      await mockHostServer.close();
    }
    if (restoredPlaywrightBrowsersPath) {
      if (prevPlaywrightBrowsersPath === undefined) {
        delete process.env.PLAYWRIGHT_BROWSERS_PATH;
      } else {
        process.env.PLAYWRIGHT_BROWSERS_PATH = prevPlaywrightBrowsersPath;
      }
    }
  }

  return {
    executed: true,
    kind: "playwright",
    status: details.length === 0 ? "passed" : "failed",
    executablePath,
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

  let browser: HeadlessBrowserCheckResult;

  if (pw && executablePath) {
    browser = await runPlaywrightSmoke(pw.mod, executablePath, resolvedPath, opts);
  } else {
    const reason = missingReason ?? "Headless Chromium is unavailable.";
    if (mustRunBrowser) {
      throw new Error(
        `Fail-closed browser QA gate failed: ${reason} Install playwright-core and Chromium (for example: npm install -D playwright-core && npx playwright install chromium) or set PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH=/path/to/chrome.`,
      );
    }
    browser = {
      executed: false,
      kind: "none",
      status: "skipped",
      reason,
      details: [reason],
      screenshots: [],
      videos: [],
    };
  }

  const browserOk = browser.status !== "failed";
  return {
    ok: audit.ok && browserOk,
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
