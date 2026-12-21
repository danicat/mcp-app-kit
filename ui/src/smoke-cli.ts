#!/usr/bin/env node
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

import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { runSmokeChecks, type SmokeChecksOptions } from "./smoke.js";

export interface SmokeCliParsedArgs {
  help: boolean;
  htmlPath?: string;
  screenshotsDir?: string;
  videoDir?: string;
  videoFormat?: "auto" | "webm" | "mp4";
  prefix?: string;
  requireBrowser?: boolean;
  requireSettingsDialog: boolean;
  forbidLayeredKit: boolean;
  json: boolean;
}

const USAGE = `Usage: mcp-app-kit-smoke --html <path> [options]

Options:
  --html <path>              Path to the single-file MCP App HTML bundle (required)
  --screenshots-dir <dir>    Directory to save Light/Dark/Settings PNG screenshots
  --video-dir <dir>          Directory to save Playwright QA videos (.webm, or .mp4 if ffmpeg is on PATH)
  --video-format <fmt>       Video format: auto (default), webm, or mp4
  --prefix <name>            Filename prefix for saved screenshots and videos
  --require-browser          Fail closed if Playwright or Chromium is unavailable
  --no-require-browser       Allow skipping Tier 2 browser checks if Chromium is absent
  --require-settings-dialog  Fail Tier 1 static audit if no Settings <dialog> is present
  --forbid-layered-kit       Treat @layer kit as a Tier 1 error instead of a warning
  --json                     Print full report as JSON to stdout
  -h, --help                 Show this help message
`;

export function parseSmokeCliArgs(argv: readonly string[]): SmokeCliParsedArgs {
  const parsed: SmokeCliParsedArgs = {
    help: false,
    requireSettingsDialog: false,
    forbidLayeredKit: false,
    json: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg) continue;

    switch (arg) {
      case "-h":
      case "--help":
        parsed.help = true;
        break;
      case "--html": {
        const next = argv[++i];
        if (!next || next.startsWith("-")) {
          throw new Error("Missing value for --html <path>.");
        }
        parsed.htmlPath = next;
        break;
      }
      case "--screenshots-dir": {
        const next = argv[++i];
        if (!next || next.startsWith("-")) {
          throw new Error("Missing value for --screenshots-dir <dir>.");
        }
        parsed.screenshotsDir = next;
        break;
      }
      case "--video-dir": {
        const next = argv[++i];
        if (!next || next.startsWith("-")) {
          throw new Error("Missing value for --video-dir <dir>.");
        }
        parsed.videoDir = next;
        break;
      }
      case "--video-format": {
        const next = argv[++i];
        if (next !== "auto" && next !== "webm" && next !== "mp4") {
          throw new Error("Invalid --video-format value (expected auto, webm, or mp4).");
        }
        parsed.videoFormat = next;
        break;
      }
      case "--prefix": {
        const next = argv[++i];
        if (!next || next.startsWith("-")) {
          throw new Error("Missing value for --prefix <name>.");
        }
        parsed.prefix = next;
        break;
      }
      case "--require-browser":
        parsed.requireBrowser = true;
        break;
      case "--no-require-browser":
        parsed.requireBrowser = false;
        break;
      case "--require-settings-dialog":
        parsed.requireSettingsDialog = true;
        break;
      case "--forbid-layered-kit":
        parsed.forbidLayeredKit = true;
        break;
      case "--json":
        parsed.json = true;
        break;
      default:
        if (arg.startsWith("-")) {
          throw new Error(`Unknown option: ${arg}`);
        }
        if (!parsed.htmlPath) {
          parsed.htmlPath = arg;
        } else {
          throw new Error(`Unexpected positional argument: ${arg}`);
        }
    }
  }

  return parsed;
}

export async function runSmokeCli(argv: readonly string[]): Promise<number> {
  let args: SmokeCliParsedArgs;
  try {
    args = parseSmokeCliArgs(argv);
  } catch (err) {
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n\n${USAGE}`);
    return 2;
  }

  if (args.help) {
    process.stdout.write(USAGE);
    return 0;
  }

  if (!args.htmlPath) {
    process.stderr.write(`Missing required --html <path> argument.\n\n${USAGE}`);
    return 2;
  }

  const opts: SmokeChecksOptions = {
    requireBrowser: args.requireBrowser,
    requireSettingsDialog: args.requireSettingsDialog,
    forbidLayeredKit: args.forbidLayeredKit,
    screenshotsDir: args.screenshotsDir,
    screenshotPrefix: args.prefix,
    recordVideo: args.videoDir
      ? { dir: args.videoDir, format: args.videoFormat ?? "auto" }
      : undefined,
  };

  try {
    const report = await runSmokeChecks(args.htmlPath, opts);

    if (args.json) {
      process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    } else {
      const tier1Errors = report.audit.issues.filter((i) => i.severity === "error");
      const tier1Warnings = report.audit.issues.filter((i) => i.severity === "warning");
      const lines: string[] = [
        `Bundle: ${report.htmlPath} (${report.audit.byteSize} bytes)`,
        `Tier 1 Static Audit: ${report.audit.ok ? "PASS" : "FAIL"} (${tier1Errors.length} errors, ${tier1Warnings.length} warnings)`,
      ];
      for (const issue of report.audit.issues) {
        lines.push(`  [${issue.severity.toUpperCase()}] ${issue.code}: ${issue.message}`);
      }

      const browserStatus = report.browser.status.toUpperCase();
      lines.push(
        `Tier 2 Real Browser: ${browserStatus}${report.browser.executablePath ? ` (${report.browser.executablePath})` : ""}`,
      );
      if (report.browser.reason) {
        lines.push(`  Reason: ${report.browser.reason}`);
      }
      for (const detail of report.browser.details) {
        if (detail !== report.browser.reason) {
          lines.push(`  - ${detail}`);
        }
      }
      if (report.browser.screenshots.length > 0) {
        lines.push(`Screenshots (${report.browser.screenshots.length}):`);
        for (const shot of report.browser.screenshots) {
          lines.push(`  ${shot}`);
        }
      }
      if (report.browser.videos.length > 0) {
        lines.push(`Videos (${report.browser.videos.length}):`);
        for (const vid of report.browser.videos) {
          lines.push(`  ${vid}`);
        }
      }
      process.stdout.write(`${lines.join("\n")}\n`);
    }

    return report.ok ? 0 : 1;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (args.json) {
      process.stdout.write(
        `${JSON.stringify({ ok: false, error: message }, null, 2)}\n`,
      );
    } else {
      process.stderr.write(`ERROR: ${message}\n`);
    }
    return 1;
  }
}

function isDirectInvocation(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return pathToFileURL(realpathSync(resolve(entry))).href === import.meta.url;
  } catch {
    return pathToFileURL(resolve(entry)).href === import.meta.url;
  }
}

if (isDirectInvocation()) {
  runSmokeCli(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
