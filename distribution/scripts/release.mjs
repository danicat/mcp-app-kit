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

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const SEMVER_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const RUN_POLL_TIMEOUT_MS = 60_000;
const RUN_POLL_INTERVAL_MS = 3_000;

function usage() {
  return [
    'Usage:',
    '  node release.mjs (--version <X.Y.Z> | --bump patch|minor|major) [--dir <repo-dir>] [--execute]',
    '',
    'Options:',
    '  --version <X.Y.Z>      Explicit target SemVer version (without leading "v")',
    '  --bump <level>         Increment current plugin.json version: patch | minor | major',
    '  --dir <repo-dir>       Target plugin repository directory (default: current working directory)',
    '  --execute              Apply changes, commit/tag/push, and monitor GitHub release (default: dry-run)',
    '  -h, --help             Show this help message',
  ].join('\n');
}

function parseArgs(argv) {
  const opts = {
    dir: process.cwd(),
    version: '',
    bump: '',
    execute: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') {
      opts.help = true;
      return opts;
    }
    if (arg === '--execute') {
      opts.execute = true;
      continue;
    }
    if (arg === '--version') {
      if (i + 1 >= argv.length) throw new Error('Missing value for --version.');
      opts.version = argv[i + 1].trim();
      i += 1;
      continue;
    }
    if (arg === '--bump') {
      if (i + 1 >= argv.length) throw new Error('Missing value for --bump.');
      opts.bump = argv[i + 1].trim();
      i += 1;
      continue;
    }
    if (arg === '--dir') {
      if (i + 1 >= argv.length) throw new Error('Missing value for --dir.');
      opts.dir = path.resolve(argv[i + 1]);
      i += 1;
      continue;
    }
    throw new Error(`Unknown argument: ${arg}`);
  }

  if (opts.version && opts.bump) {
    throw new Error('Specify either --version or --bump, not both.');
  }
  if (!opts.version && !opts.bump) {
    throw new Error('Either --version <X.Y.Z> or --bump patch|minor|major is required.');
  }
  if (opts.bump && !['patch', 'minor', 'major'].includes(opts.bump)) {
    throw new Error(`Invalid --bump value "${opts.bump}": expected patch, minor, or major.`);
  }
  return opts;
}

function computeNextVersion(currentVersion, { version, bump }) {
  if (version) {
    if (!SEMVER_RE.test(version)) {
      throw new Error(`Invalid target --version "${version}": expected SemVer X.Y.Z without leading "v".`);
    }
    return version;
  }

  const match = currentVersion.match(/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)/);
  if (!match) {
    throw new Error(`Current plugin.json version "${currentVersion}" is not valid SemVer X.Y.Z.`);
  }
  let major = Number.parseInt(match[1], 10);
  let minor = Number.parseInt(match[2], 10);
  let patch = Number.parseInt(match[3], 10);

  if (bump === 'major') {
    major += 1;
    minor = 0;
    patch = 0;
  } else if (bump === 'minor') {
    minor += 1;
    patch = 0;
  } else {
    patch += 1;
  }
  return `${major}.${minor}.${patch}`;
}

function readJsonFile(filePath) {
  let raw;
  try {
    raw = fs.readFileSync(filePath, 'utf8');
  } catch (err) {
    throw new Error(`Failed to read ${filePath}: ${err.message}`);
  }
  try {
    return { raw, data: JSON.parse(raw) };
  } catch (err) {
    throw new Error(`Failed to parse JSON in ${filePath}: ${err.message}`);
  }
}

function writeFileAtomic(filePath, content) {
  const dir = path.dirname(filePath);
  const tmpPath = path.join(dir, `.${path.basename(filePath)}.tmp.${process.pid}`);
  try {
    fs.writeFileSync(tmpPath, content, 'utf8');
    fs.renameSync(tmpPath, filePath);
  } catch (err) {
    try {
      fs.unlinkSync(tmpPath);
    } catch {
      // Ignore cleanup errors.
    }
    throw err;
  }
}

function runCmd(cmd, args, { cwd, capture = false } = {}) {
  try {
    const out = execFileSync(cmd, args, {
      cwd,
      encoding: 'utf8',
      stdio: capture ? ['ignore', 'pipe', 'pipe'] : 'inherit',
    });
    return capture ? out.trim() : '';
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      throw new Error(`Required CLI "${cmd}" was not found on PATH.`);
    }
    const stderr = err && err.stderr ? `\n${String(err.stderr).trim()}` : '';
    throw new Error(`Command failed: ${cmd} ${args.join(' ')}${stderr}`);
  }
}

function validatePluginStrict(repoDir) {
  runCmd('agy', ['plugin', 'validate', '--strict', repoDir], { cwd: repoDir });
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForReleaseRunId({ repoDir, commitSha, tag, timeoutMs = RUN_POLL_TIMEOUT_MS, intervalMs = RUN_POLL_INTERVAL_MS }) {
  const deadline = Date.now() + timeoutMs;
  let lastRunsSummary = 'none';

  while (true) {
    const raw = runCmd(
      'gh',
      ['run', 'list', '--commit', commitSha, '--json', 'databaseId,headBranch,event,status'],
      { cwd: repoDir, capture: true },
    );

    let runs;
    try {
      runs = JSON.parse(raw || '[]');
    } catch (err) {
      throw new Error(`Failed to parse JSON from "gh run list --commit ${commitSha}": ${err.message}`);
    }

    if (Array.isArray(runs) && runs.length > 0) {
      lastRunsSummary = runs
        .map((r) => `${r.databaseId}(branch=${r.headBranch},event=${r.event},status=${r.status})`)
        .join(', ');

      const tagMatch = runs.find((r) => r && r.headBranch === tag && r.databaseId);
      if (tagMatch) {
        return String(tagMatch.databaseId);
      }
    }

    if (Date.now() >= deadline) {
      throw new Error(
        `Timed out after ${timeoutMs}ms waiting for GitHub Actions release workflow run for tag "${tag}" (commit ${commitSha}). Observed runs for commit: ${lastRunsSummary}.`,
      );
    }

    await delay(intervalMs);
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    process.stdout.write(usage() + '\n');
    return;
  }

  const repoDir = opts.dir;
  const pluginJsonPath = path.join(repoDir, 'plugin.json');
  const packageJsonPath = path.join(repoDir, 'package.json');

  const pluginJson = readJsonFile(pluginJsonPath);
  const pluginName = pluginJson.data.name;
  const currentVersion = pluginJson.data.version;
  if (typeof pluginName !== 'string' || !pluginName.trim()) {
    throw new Error(`${pluginJsonPath} is missing a valid "name" field.`);
  }
  if (typeof currentVersion !== 'string' || !currentVersion.trim()) {
    throw new Error(`${pluginJsonPath} is missing a valid "version" field.`);
  }

  const nextVersion = computeNextVersion(currentVersion.trim(), opts);
  if (nextVersion === currentVersion.trim()) {
    throw new Error(`Target version ${nextVersion} matches current plugin.json version; nothing to bump.`);
  }

  const hasPackageJson = fs.existsSync(packageJsonPath);
  const packageJson = hasPackageJson ? readJsonFile(packageJsonPath) : null;
  const tag = `v${nextVersion}`;
  const filesToStage = ['plugin.json', ...(hasPackageJson ? ['package.json'] : [])];

  if (!opts.execute) {
    // Dry-run validates current manifest strictly and prints exact release plan without mutating disk/git/gh.
    process.stdout.write(`[dry-run] Validating ${pluginJsonPath} with "agy plugin validate --strict"...\n`);
    validatePluginStrict(repoDir);

    const lines = [
      '',
      `Release plan for ${pluginName}: ${currentVersion} -> ${nextVersion} (tag ${tag})`,
      '',
      '1. Atomic version updates:',
      `   - plugin.json: "${currentVersion}" -> "${nextVersion}"`,
      ...(hasPackageJson ? [`   - package.json: "${packageJson.data.version ?? '(unset)'}" -> "${nextVersion}"`] : []),
      '',
      '2. Manifest validation:',
      `   agy plugin validate --strict ${repoDir}`,
      '',
      '3. Git commit, annotated tag, and push:',
      `   git add ${filesToStage.join(' ')}`,
      `   git commit -m "chore(release): ${tag}"`,
      `   git tag -a ${tag} -m "Release ${tag}"`,
      '   git push origin HEAD',
      `   git push origin ${tag}`,
      '',
      '4. Monitor workflow and verify GitHub release:',
      `   gh run list --commit <HEAD> --json databaseId,headBranch,event,status (match headBranch === ${tag})`,
      '   gh run watch <run-id> --exit-status',
      `   gh release view ${tag}`,
      '',
      '5. Local plugin cycle verification:',
      `   agy plugin validate --strict ${repoDir}`,
      `   agy plugin install ${repoDir}`,
      '',
      'Dry-run complete (no files modified, no git/gh commands executed). Re-run with --execute to release.',
    ];
    process.stdout.write(lines.join('\n') + '\n');
    return;
  }

  // --execute mode: fail fast on dirty tree or existing tag before mutating any file.
  const dirty = runCmd('git', ['status', '--porcelain'], { cwd: repoDir, capture: true });
  if (dirty) {
    throw new Error(`Git working tree is not clean; commit or stash changes before running --execute:\n${dirty}`);
  }

  const existingTag = runCmd('git', ['tag', '-l', tag], { cwd: repoDir, capture: true });
  if (existingTag === tag) {
    throw new Error(`Git tag "${tag}" already exists locally.`);
  }

  // Atomically update plugin.json and optional package.json, with rollback on validation failure.
  const updatedPlugin = JSON.stringify({ ...pluginJson.data, version: nextVersion }, null, 2) + '\n';
  const updatedPackage = hasPackageJson
    ? JSON.stringify({ ...packageJson.data, version: nextVersion }, null, 2) + '\n'
    : null;

  try {
    writeFileAtomic(pluginJsonPath, updatedPlugin);
    if (hasPackageJson && updatedPackage !== null) {
      writeFileAtomic(packageJsonPath, updatedPackage);
    }

    process.stdout.write(`Validating updated manifest with "agy plugin validate --strict"...\n`);
    validatePluginStrict(repoDir);
  } catch (err) {
    // Roll back JSON edits on any validation error before committing.
    writeFileAtomic(pluginJsonPath, pluginJson.raw);
    if (hasPackageJson) {
      writeFileAtomic(packageJsonPath, packageJson.raw);
    }
    throw err;
  }

  runCmd('git', ['add', ...filesToStage], { cwd: repoDir });
  runCmd('git', ['commit', '-m', `chore(release): ${tag}`], { cwd: repoDir });
  const commitSha = runCmd('git', ['rev-parse', 'HEAD'], { cwd: repoDir, capture: true });
  if (!commitSha) {
    throw new Error('Failed to resolve pushed commit SHA via "git rev-parse HEAD".');
  }
  runCmd('git', ['tag', '-a', tag, '-m', `Release ${tag}`], { cwd: repoDir });
  runCmd('git', ['push', 'origin', 'HEAD'], { cwd: repoDir });
  runCmd('git', ['push', 'origin', tag], { cwd: repoDir });

  process.stdout.write(`Pushed ${tag} (${commitSha}). Polling for matching GitHub Actions release workflow run...\n`);
  const runId = await waitForReleaseRunId({ repoDir, commitSha, tag });
  process.stdout.write(`Watching workflow run ${runId} for ${tag}...\n`);
  runCmd('gh', ['run', 'watch', runId, '--exit-status'], { cwd: repoDir });
  runCmd('gh', ['release', 'view', tag], { cwd: repoDir });

  process.stdout.write(`Running local plugin validation cycle...\n`);
  validatePluginStrict(repoDir);
  process.stdout.write(
    `Release ${tag} published and verified. To cycle local install: agy plugin install ${repoDir}\n`,
  );
}

main().catch((err) => {
  process.stderr.write(`Error: ${err && err.message ? err.message : String(err)}\n`);
  process.exit(1);
});
