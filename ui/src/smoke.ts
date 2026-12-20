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

import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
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
}

export interface SmokeChecksOptions extends HtmlAuditOptions {
  /** When true, throws an actionable error if Playwright is not installed. Defaults to false. */
  requireBrowser?: boolean;
  /** Narrow and desktop widths to verify when Playwright is available. Defaults to `[380, 720]`. */
  viewportWidths?: readonly number[];
  /** Themes to verify when Playwright is available. Defaults to `["light", "dark"]`. */
  themes?: readonly ("light" | "dark")[];
}

export interface HeadlessSmokeOptions extends SmokeChecksOptions {
  htmlPath: string;
}

export interface HeadlessBrowserCheckResult {
  executed: boolean;
  kind: "playwright" | "none";
  status: "passed" | "failed" | "skipped";
  reason?: string;
  details: string[];
}

export interface HeadlessSmokeReport {
  ok: boolean;
  htmlPath: string;
  audit: HtmlAuditReport;
  browser: HeadlessBrowserCheckResult;
}

interface PlaywrightModuleLike {
  chromium: {
    launch: (opts?: Record<string, unknown>) => Promise<{
      newPage: (opts?: Record<string, unknown>) => Promise<{
        on: (event: string, listener: (...args: unknown[]) => void) => void;
        goto: (url: string, opts?: Record<string, unknown>) => Promise<unknown>;
        setViewportSize: (size: { width: number; height: number }) => Promise<void>;
        evaluate: <T>(fn: (...args: unknown[]) => T, ...args: unknown[]) => Promise<T>;
        close: () => Promise<void>;
      }>;
      close: () => Promise<void>;
    }>;
  };
}

const PLAYWRIGHT_MISSING_REASON = "playwright is not installed";

async function tryImportPlaywright(): Promise<PlaywrightModuleLike | null> {
  try {
    const pkgName = "playwright";
    const mod = (await import(pkgName)) as { chromium?: unknown };
    if (mod && typeof mod.chromium === "object" && mod.chromium !== null) {
      return mod as PlaywrightModuleLike;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Detects whether Playwright is installed for real headless browser verification.
 */
export async function detectHeadlessBrowser(): Promise<DetectedHeadlessBrowser> {
  const pw = await tryImportPlaywright();
  return pw ? { kind: "playwright" } : { kind: "none" };
}

async function runPlaywrightSmoke(
  pw: PlaywrightModuleLike,
  htmlPath: string,
  widths: readonly number[],
  themes: readonly ("light" | "dark")[],
): Promise<HeadlessBrowserCheckResult> {
  const details: string[] = [];
  const browser = await pw.chromium.launch({ headless: true });
  try {
    const fileUrl = pathToFileURL(resolve(htmlPath)).href;
    for (const width of widths) {
      for (const theme of themes) {
        const page = await browser.newPage({ viewport: { width, height: 720 } });
        const pageErrors: string[] = [];
        page.on("pageerror", (err) => {
          pageErrors.push(String(err));
        });
        try {
          await page.goto(fileUrl, { waitUntil: "load" });
          await page.setViewportSize({ width, height: 720 });
          const metrics = await page.evaluate(
            (targetTheme: unknown, targetWidth: unknown) => {
              const t = String(targetTheme);
              const w = Number(targetWidth);
              document.documentElement.setAttribute("data-theme", t);
              document.documentElement.style.colorScheme = t;
              const scrollWidth = document.documentElement.scrollWidth;
              const dialog = document.querySelector("dialog");
              let dialogOk = true;
              if (dialog) {
                dialog.showModal();
                dialogOk =
                  dialog.open === true &&
                  dialog.getAttribute("closedby") === "any";
                dialog.close();
              }
              return {
                overflow: scrollWidth > w,
                scrollWidth,
                dialogOk,
              };
            },
            theme,
            width,
          );
          if (metrics.overflow) {
            details.push(
              `Horizontal overflow at ${width}px (${theme}): scrollWidth=${metrics.scrollWidth}.`,
            );
          }
          if (!metrics.dialogOk) {
            details.push(
              `Modal <dialog> failed showModal() or closedby="any" check at ${width}px (${theme}).`,
            );
          }
          for (const err of pageErrors) {
            details.push(`Page error at ${width}px (${theme}): ${err}`);
          }
        } finally {
          await page.close();
        }
      }
    }
  } finally {
    await browser.close();
  }

  return {
    executed: true,
    kind: "playwright",
    status: details.length === 0 ? "passed" : "failed",
    details,
  };
}

/**
 * Reads an HTML bundle file ONCE, runs single-pass `auditHtmlBundle`, and executes
 * real Playwright headless layout/theme/modal verification when Playwright is installed.
 *
 * When Playwright is absent:
 * - `requireBrowser: true`: fails fast with an actionable install error.
 * - `requireBrowser: false` (default): reports `browser.status === "skipped"` with
 *   `reason: "playwright is not installed"` (never reports `"passed"` without a real run).
 */
export async function runSmokeChecks(
  htmlPath: string,
  opts: SmokeChecksOptions = {},
): Promise<HeadlessSmokeReport> {
  const resolvedPath = resolve(htmlPath);
  const html = await readFile(resolvedPath, "utf8");
  const audit = auditHtmlBundle(html, opts);

  const pw = await tryImportPlaywright();
  let browser: HeadlessBrowserCheckResult;

  if (pw) {
    browser = await runPlaywrightSmoke(
      pw,
      resolvedPath,
      opts.viewportWidths ?? [380, 720],
      opts.themes ?? ["light", "dark"],
    );
  } else {
    if (opts.requireBrowser) {
      throw new Error(
        "Playwright is not installed. Install Playwright (for example: npm install -D playwright && npx playwright install chromium) to run headless browser smoke checks.",
      );
    }
    browser = {
      executed: false,
      kind: "none",
      status: "skipped",
      reason: PLAYWRIGHT_MISSING_REASON,
      details: [PLAYWRIGHT_MISSING_REASON],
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
