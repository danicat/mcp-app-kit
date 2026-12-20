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

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const CANONICAL_LAUNCHER = path.resolve(SCRIPT_DIR, '..', 'bin', 'launch.mjs');
const CANONICAL_TEST = path.resolve(SCRIPT_DIR, '..', 'bin', 'launch.test.mjs');

function sha256File(filePath) {
  const bytes = fs.readFileSync(filePath);
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

function usage() {
  return [
    'Usage:',
    '  node sync-launcher.mjs <target-plugin-dir> [--with-test]',
    '  node sync-launcher.mjs --check <target-plugin-dir-or-launch-mjs> [--source <canonical-launch-mjs>]',
    '',
    'Options:',
    '  --with-test            Also copy canonical launch.test.mjs into <target-plugin-dir>/bin/',
    '  --check <path>         Verify <path> (plugin dir or launch.mjs file) matches canonical launch.mjs byte-for-byte via SHA-256',
    '  --source <path>        Override canonical source launch.mjs for --check',
    '  -h, --help             Show this help message',
  ].join('\n');
}

function parseArgs(argv) {
  const opts = {
    mode: 'sync',
    target: '',
    withTest: false,
    source: CANONICAL_LAUNCHER,
    help: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') {
      opts.help = true;
      return opts;
    }
    if (arg === '--with-test') {
      opts.withTest = true;
      continue;
    }
    if (arg === '--check') {
      if (i + 1 >= argv.length) {
        throw new Error('Missing target path argument for --check.');
      }
      opts.mode = 'check';
      opts.target = path.resolve(argv[i + 1]);
      i += 1;
      continue;
    }
    if (arg === '--source') {
      if (i + 1 >= argv.length) {
        throw new Error('Missing file path argument for --source.');
      }
      opts.source = path.resolve(argv[i + 1]);
      i += 1;
      continue;
    }
    if (arg.startsWith('-')) {
      throw new Error(`Unknown flag: ${arg}`);
    }
    if (opts.target) {
      throw new Error(`Unexpected extra positional argument: ${arg}`);
    }
    opts.target = path.resolve(arg);
  }

  if (!opts.target) {
    throw new Error('Missing target path. Run with --help for usage.');
  }
  return opts;
}

function resolveCheckTarget(targetPath) {
  if (!fs.existsSync(targetPath)) {
    throw new Error(`Target launcher path not found: ${targetPath}`);
  }
  if (fs.statSync(targetPath).isDirectory()) {
    const resolved = path.join(targetPath, 'bin', 'launch.mjs');
    if (!fs.existsSync(resolved)) {
      throw new Error(`Target launcher file not found: ${resolved}`);
    }
    if (fs.statSync(resolved).isDirectory()) {
      throw new Error(`Target launcher path is a directory, expected a file: ${resolved}`);
    }
    return resolved;
  }
  return targetPath;
}

function runCheck(targetPath, sourcePath) {
  if (!fs.existsSync(sourcePath) || !fs.statSync(sourcePath).isFile()) {
    throw new Error(`Canonical launcher source not found: ${sourcePath}`);
  }
  const resolvedTarget = resolveCheckTarget(targetPath);

  const expectedHash = sha256File(sourcePath);
  const actualHash = sha256File(resolvedTarget);

  if (expectedHash !== actualHash) {
    process.stderr.write(
      [
        `Launcher drift detected for ${resolvedTarget}:`,
        `  expected SHA-256: ${expectedHash} (${sourcePath})`,
        `  actual   SHA-256: ${actualHash} (${resolvedTarget})`,
        `Remediation: run "node distribution/scripts/sync-launcher.mjs <plugin-repo>" from mcp-app-kit.`,
      ].join('\n') + '\n',
    );
    process.exit(1);
  }

  process.stdout.write(`OK: ${resolvedTarget} matches canonical launch.mjs (sha256:${actualHash})\n`);
}

function copyAtomic(src, dest, mode) {
  const dir = path.dirname(dest);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, `.${path.basename(dest)}.tmp.${process.pid}`);
  try {
    fs.copyFileSync(src, tmp);
    if (process.platform !== 'win32' && mode !== undefined) {
      fs.chmodSync(tmp, mode);
    }
    fs.renameSync(tmp, dest);
  } catch (err) {
    try {
      fs.unlinkSync(tmp);
    } catch {
      // Ignore cleanup errors.
    }
    throw err;
  }
}

function runSync(targetRepoDir, withTest) {
  if (!fs.existsSync(CANONICAL_LAUNCHER)) {
    throw new Error(`Canonical launcher source not found: ${CANONICAL_LAUNCHER}`);
  }
  if (!fs.existsSync(targetRepoDir) || !fs.statSync(targetRepoDir).isDirectory()) {
    throw new Error(`Target plugin directory does not exist or is not a directory: ${targetRepoDir}`);
  }

  const destLauncher = path.join(targetRepoDir, 'bin', 'launch.mjs');
  copyAtomic(CANONICAL_LAUNCHER, destLauncher, 0o755);
  const launcherHash = sha256File(destLauncher);
  process.stdout.write(`Synced ${destLauncher} (sha256:${launcherHash})\n`);

  if (withTest) {
    if (!fs.existsSync(CANONICAL_TEST)) {
      throw new Error(`Canonical launcher test not found: ${CANONICAL_TEST}`);
    }
    const destTest = path.join(targetRepoDir, 'bin', 'launch.test.mjs');
    copyAtomic(CANONICAL_TEST, destTest, 0o644);
    const testHash = sha256File(destTest);
    process.stdout.write(`Synced ${destTest} (sha256:${testHash})\n`);
  }
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    process.stdout.write(usage() + '\n');
    return;
  }
  if (opts.mode === 'check') {
    runCheck(opts.target, opts.source);
    return;
  }
  runSync(opts.target, opts.withTest);
}

try {
  main();
} catch (err) {
  process.stderr.write(`Error: ${err && err.message ? err.message : String(err)}\n`);
  process.exit(1);
}
