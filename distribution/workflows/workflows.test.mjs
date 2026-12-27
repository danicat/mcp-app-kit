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

import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const WORKFLOWS_DIR = path.join(REPO_ROOT, '.github', 'workflows');

function readWorkflow(name) {
  return fs.readFileSync(path.join(WORKFLOWS_DIR, name), 'utf8');
}

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

/**
 * Extracts the exact inline `node -e '...'` JavaScript body from a named step in a
 * workflow YAML file so unit tests execute the real production workflow script with zero drift.
 */
function extractStepNodeScript(workflowName, stepNameFragment) {
  const text = readWorkflow(workflowName);
  const lines = text.split(/\r?\n/);

  let stepStart = -1;
  let stepIndent = 0;
  for (let i = 0; i < lines.length; i += 1) {
    const match = lines[i].match(/^(\s*)-\s+name:\s*(.+)$/);
    if (match && match[2].includes(stepNameFragment)) {
      stepStart = i;
      stepIndent = match[1].length;
      break;
    }
  }
  assert.ok(
    stepStart >= 0,
    `Could not find step containing "${stepNameFragment}" in ${workflowName}`,
  );

  let runStart = -1;
  let runIndent = 0;
  for (let i = stepStart + 1; i < lines.length; i += 1) {
    const line = lines[i];
    if (/^\s*-\s+name:/.test(line) && (line.match(/^(\s*)/)[1].length <= stepIndent)) {
      break;
    }
    const runMatch = line.match(/^(\s*)run:\s*\|/);
    if (runMatch) {
      runStart = i + 1;
      runIndent = runMatch[1].length;
      break;
    }
  }
  assert.ok(runStart >= 0, `Could not find block run: | for step "${stepNameFragment}" in ${workflowName}`);

  const runLines = [];
  for (let i = runStart; i < lines.length; i += 1) {
    const line = lines[i];
    if (line.trim() !== '' && line.match(/^(\s*)/)[1].length <= runIndent) {
      break;
    }
    runLines.push(line);
  }
  const runBlock = runLines.join('\n');
  const scriptMatch = runBlock.match(/node -e '([\s\S]*?)'(?:\s*$|\r?\n)/);
  assert.ok(
    scriptMatch,
    `Could not extract inline node -e '...' script for step "${stepNameFragment}" in ${workflowName}`,
  );
  return scriptMatch[1];
}

function runInlineNodeScript(script, { cwd, env = {} }) {
  const outFile = path.join(cwd, `.gh-output-${process.pid}-${Math.random().toString(16).slice(2)}`);
  fs.writeFileSync(outFile, '', 'utf8');
  const res = spawnSync(process.execPath, ['-e', script], {
    cwd,
    env: {
      PATH: process.env.PATH || process.env.Path || '',
      HOME: process.env.HOME || os.homedir(),
      GOPATH: process.env.GOPATH || '',
      GOMODCACHE: process.env.GOMODCACHE || '',
      GOCACHE: process.env.GOCACHE || '',
      GITHUB_OUTPUT: outFile,
      ...env,
    },
    encoding: 'utf8',
  });
  const outputs = {};
  if (fs.existsSync(outFile)) {
    const raw = fs.readFileSync(outFile, 'utf8');
    fs.unlinkSync(outFile);
    for (const line of raw.split(/\r?\n/)) {
      const idx = line.indexOf('=');
      if (idx > 0) {
        outputs[line.slice(0, idx)] = line.slice(idx + 1);
      }
    }
  }
  return {
    status: res.status,
    stdout: res.stdout || '',
    stderr: res.stderr || '',
    outputs,
  };
}

function git(cwd, args) {
  return execFileSync('git', args, {
    cwd,
    env: {
      PATH: process.env.PATH || process.env.Path || '',
      GIT_AUTHOR_NAME: 'Test Runner',
      GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'Test Runner',
      GIT_COMMITTER_EMAIL: 'test@example.com',
    },
    encoding: 'utf8',
  }).trim();
}

function initTempGitRepo(prefix) {
  const dir = makeTempDir(prefix);
  git(dir, ['init', '-b', 'main']);
  git(dir, ['config', 'commit.gpgsign', 'false']);
  git(dir, ['config', 'tag.gpgsign', 'false']);
  return dir;
}

describe('reusable workflow structural & supply-chain invariants', () => {
  const workflowFiles = [
    'ci-go.yml',
    'ci-node.yml',
    'release-go.yml',
    'release-kit.yml',
    'release-node.yml',
    'self-ci.yml',
  ];

  it('pins all external actions to 40-char SHAs, disables checkout credential persistence, sets least-privilege permissions, and avoids run-block expression injection', () => {
    for (const file of workflowFiles) {
      const text = readWorkflow(file);
      const lines = text.split(/\r?\n/);

      // Top-level permissions: contents: read
      assert.match(
        text,
        /^permissions:\r?\n\s+contents:\s*read\b/m,
        `${file} must declare top-level permissions: contents: read`,
      );

      // Every external uses: must be pinned to a 40-char hex SHA (local ./.github/... is exempt)
      for (let i = 0; i < lines.length; i += 1) {
        const usesMatch = lines[i].match(/^\s*(?:-\s+)?uses:\s*([^\s#]+)/);
        if (!usesMatch) continue;
        const target = usesMatch[1];
        if (target.startsWith('./')) continue;
        assert.match(
          target,
          /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*@[0-9a-f]{40}$/,
          `${file}:${i + 1} external action "${target}" must be pinned to a 40-char commit SHA`,
        );

        // Every actions/checkout step must set persist-credentials: false
        if (target.startsWith('actions/checkout@')) {
          const stepSlice = lines.slice(i, i + 8).join('\n');
          assert.match(
            stepSlice,
            /persist-credentials:\s*false/,
            `${file}:${i + 1} actions/checkout must set persist-credentials: false`,
          );
        }
      }

      // No untrusted ${{ inputs.* }} or ${{ github.event.* }} inside run: | blocks
      let inRun = false;
      let runIndent = 0;
      for (let i = 0; i < lines.length; i += 1) {
        const line = lines[i];
        if (inRun) {
          if (line.trim() !== '' && line.match(/^(\s*)/)[1].length <= runIndent) {
            inRun = false;
          } else {
            assert.doesNotMatch(
              line,
              /\$\{\{\s*(?:inputs|github\.event)\./,
              `${file}:${i + 1} must pass inputs/event values through env: rather than interpolating inside run:`,
            );
          }
        }
        const runMatch = line.match(/^(\s*)run:\s*\|/);
        if (runMatch) {
          inRun = true;
          runIndent = runMatch[1].length;
        }
      }
    }

    // ci-go.yml defaults kit-ref to 'main'; self-ci.yml exercises both ci-go.yml and ci-node.yml live
    const ciGo = readWorkflow('ci-go.yml');
    assert.match(ciGo, /kit-ref:\r?\n(?:.*\r?\n){1,3}\s+default:\s*'main'/);
    const selfCi = readWorkflow('self-ci.yml');
    assert.match(selfCi, /uses:\s*\.\/\.github\/workflows\/ci-go\.yml/);
    assert.match(selfCi, /uses:\s*\.\/\.github\/workflows\/ci-node\.yml/);
  });
});

describe('ci-go.yml //go:embed tracked-file guard', () => {
  it('flags untracked or gitignored //go:embed assets, passes when tracked, and rejects unsafe go-dir/go-packages', () => {
    const script = extractStepNodeScript('ci-go.yml', 'Verify //go:embed files are tracked in Git');
    const repo = initTempGitRepo('mcp-kit-embed-');

    try {
      fs.writeFileSync(path.join(repo, 'go.mod'), 'module example.com/embedcheck\n\ngo 1.26\n');
      fs.writeFileSync(
        path.join(repo, 'main.go'),
        'package main\n\nimport _ "embed"\n\n//go:embed app.html\nvar appHTML string\n\nfunc main() { _ = appHTML }\n',
      );
      fs.writeFileSync(path.join(repo, 'app.html'), '<!doctype html><html><body>hi</body></html>\n');
      fs.writeFileSync(path.join(repo, '.gitignore'), 'app.html\n');
      git(repo, ['add', 'go.mod', 'main.go', '.gitignore']);
      git(repo, ['commit', '-m', 'init']);

      // Untracked + gitignored app.html must fail with remediation hint
      const failIgnored = runInlineNodeScript(script, {
        cwd: repo,
        env: { GO_DIR: '.', GO_PACKAGES: './...' },
      });
      assert.notEqual(failIgnored.status, 0);
      assert.match(failIgnored.stderr, /Untracked \/\/go:embed file\(s\) detected/);
      assert.match(failIgnored.stderr, /app\.html.*ignored by \.gitignore/);

      // Tracking app.html passes cleanly
      fs.writeFileSync(path.join(repo, '.gitignore'), '');
      git(repo, ['add', '.gitignore', 'app.html']);
      const passTracked = runInlineNodeScript(script, {
        cwd: repo,
        env: { GO_DIR: '.', GO_PACKAGES: './...' },
      });
      assert.equal(passTracked.status, 0, passTracked.stderr);
      assert.match(passTracked.stdout, /verified 1 \/\/go:embed file\(s\)/);

      // Unsafe go-dir / go-packages fail fast
      const badDir = runInlineNodeScript(script, {
        cwd: repo,
        env: { GO_DIR: '../escape', GO_PACKAGES: './...' },
      });
      assert.notEqual(badDir.status, 0);
      assert.match(badDir.stderr, /Invalid go-dir/);

      const badPkg = runInlineNodeScript(script, {
        cwd: repo,
        env: { GO_DIR: '.', GO_PACKAGES: './../bad' },
      });
      assert.notEqual(badPkg.status, 0);
      assert.match(badPkg.stderr, /Invalid go-packages/);
    } finally {
      fs.rmSync(repo, { recursive: true, force: true });
    }
  });
});

describe('ci-go.yml opt-in Linux-only browser smoke job', () => {
  it('defaults ui-browser-smoke-cmd to empty, gates ui-browser-smoke strictly to ubuntu-24.04, and adds zero runtime to the test job when omitted', () => {
    const ciGo = readWorkflow('ci-go.yml');

    // Input default is empty string ''
    assert.match(
      ciGo,
      /ui-browser-smoke-cmd:\r?\n(?:.*\r?\n){1,3}\s+default:\s*''/,
      'ci-go.yml must declare ui-browser-smoke-cmd with default empty string',
    );

    // Split jobs: test job must not touch playwright; ui-browser-smoke must be gated and Linux-only
    const testJobStart = ciGo.indexOf('\n  test:');
    const uiBrowserJobStart = ciGo.indexOf('\n  ui-browser-smoke:');
    assert.ok(testJobStart > 0 && uiBrowserJobStart > testJobStart, 'ci-go.yml must define test and ui-browser-smoke jobs');
    const testJobSection = ciGo.slice(testJobStart, uiBrowserJobStart);
    const browserJobSection = ciGo.slice(uiBrowserJobStart);

    assert.doesNotMatch(
      testJobSection,
      /playwright|ui-browser-smoke-cmd|REQUIRE_BROWSER/i,
      'test job must not install Playwright or reference ui-browser-smoke-cmd (zero added runtime when omitted)',
    );
    assert.match(
      browserJobSection,
      /if:\s*inputs\.ui-browser-smoke-cmd\s*!=\s*''/,
      'ui-browser-smoke job must run only when ui-browser-smoke-cmd is non-empty',
    );
    assert.match(
      browserJobSection,
      /runs-on:\s*ubuntu-24\.04\b/,
      'ui-browser-smoke job must run strictly on ubuntu-24.04',
    );
    assert.doesNotMatch(
      browserJobSection,
      /windows-latest|macos-/i,
      'ui-browser-smoke job must never schedule Windows or macOS runners',
    );
    assert.match(
      browserJobSection,
      /REQUIRE_BROWSER:\s*'1'/,
      'ui-browser-smoke job must force REQUIRE_BROWSER=1 for fail-closed browser verification',
    );
    assert.match(
      browserJobSection,
      /UI_BROWSER_SMOKE_CMD:\s*\$\{\{\s*inputs\.ui-browser-smoke-cmd\s*\}\}/,
      'ui-browser-smoke job must pass ui-browser-smoke-cmd through env:',
    );

    // Fail-closed local-only Playwright installer (never unpinned npx download)
    assert.match(
      browserJobSection,
      /npx --no-install playwright-core install --with-deps chromium/,
      'ui-browser-smoke must install Chromium via npx --no-install playwright-core',
    );
    assert.match(
      browserJobSection,
      /npx --no-install playwright install --with-deps chromium/,
      'ui-browser-smoke must support npx --no-install playwright fallback',
    );
    assert.match(
      browserJobSection,
      /exit 1/,
      'ui-browser-smoke must fail closed when neither playwright-core nor playwright is installed',
    );

    // self-ci.yml exercises the opt-in Linux browser smoke job live via consumer-smoke
    const selfCi = readWorkflow('self-ci.yml');
    assert.match(
      selfCi,
      /ui-browser-smoke-cmd:\s*'npm run qa:smoke'/,
      'self-ci.yml consumer-smoke should exercise ui-browser-smoke-cmd on ubuntu-24.04',
    );

    // examples/sidepanel-nonai declares playwright-core in devDependencies so npx --no-install resolves cleanly
    const examplePkg = JSON.parse(
      fs.readFileSync(path.join(REPO_ROOT, 'examples', 'sidepanel-nonai', 'package.json'), 'utf8'),
    );
    assert.ok(
      examplePkg.devDependencies && examplePkg.devDependencies['playwright-core'],
      'examples/sidepanel-nonai/package.json must declare playwright-core in devDependencies',
    );
  });
});

describe('ci-node.yml fail-closed preflight classifier', () => {
  it('skips code CI only on verified version-bump-only manifest commits and fails closed on code, deps, fixtures, docs-only, or shallow gaps', () => {
    const script = extractStepNodeScript('ci-node.yml', 'Classify Node version-bump-only commits');
    const repo = initTempGitRepo('mcp-kit-preflight-');

    try {
      fs.writeFileSync(path.join(repo, 'plugin.json'), JSON.stringify({ name: 'demo', version: '1.0.0' }, null, 2));
      fs.writeFileSync(
        path.join(repo, 'package.json'),
        JSON.stringify({ name: 'demo', version: '1.0.0', dependencies: { a: '1.0.0' } }, null, 2),
      );
      fs.writeFileSync(
        path.join(repo, 'package-lock.json'),
        JSON.stringify({ name: 'demo', version: '1.0.0', packages: { '': { name: 'demo', version: '1.0.0' } } }, null, 2),
      );
      fs.writeFileSync(path.join(repo, 'README.md'), '# Demo\n');
      fs.mkdirSync(path.join(repo, 'src'), { recursive: true });
      fs.writeFileSync(path.join(repo, 'src', 'index.js'), 'export const x = 1;\n');
      fs.mkdirSync(path.join(repo, 'test', 'fixtures'), { recursive: true });
      fs.writeFileSync(path.join(repo, 'test', 'fixtures', 'package.json'), JSON.stringify({ name: 'fx', version: '1.0.0' }));
      git(repo, ['add', '.']);
      git(repo, ['commit', '-m', 'base']);
      const shaBase = git(repo, ['rev-parse', 'HEAD']);

      // 1. Version-bump-only push (+ CHANGELOG.md) -> run-tests=false
      fs.writeFileSync(path.join(repo, 'plugin.json'), JSON.stringify({ name: 'demo', version: '1.0.1' }, null, 2));
      fs.writeFileSync(
        path.join(repo, 'package.json'),
        JSON.stringify({ name: 'demo', version: '1.0.1', dependencies: { a: '1.0.0' } }, null, 2),
      );
      fs.writeFileSync(
        path.join(repo, 'package-lock.json'),
        JSON.stringify({ name: 'demo', version: '1.0.1', packages: { '': { name: 'demo', version: '1.0.1' } } }, null, 2),
      );
      fs.writeFileSync(path.join(repo, 'CHANGELOG.md'), '## 1.0.1\n');
      git(repo, ['add', '.']);
      git(repo, ['commit', '-m', 'chore: bump to 1.0.1']);
      const shaBump = git(repo, ['rev-parse', 'HEAD']);

      const bumpRes = runInlineNodeScript(script, {
        cwd: repo,
        env: {
          SKIP_VERSION_BUMP: 'true',
          EVENT_NAME: 'push',
          PUSH_BEFORE: shaBase,
          HEAD_SHA: shaBump,
        },
      });
      assert.equal(bumpRes.status, 0, bumpRes.stderr);
      assert.equal(bumpRes.outputs['run-tests'], 'false');

      // 2. skip-version-bump=false always runs tests
      const disabledRes = runInlineNodeScript(script, {
        cwd: repo,
        env: {
          SKIP_VERSION_BUMP: 'false',
          EVENT_NAME: 'push',
          PUSH_BEFORE: shaBase,
          HEAD_SHA: shaBump,
        },
      });
      assert.equal(disabledRes.outputs['run-tests'], 'true');

      // 3. Zero/missing PUSH_BEFORE fails closed -> run-tests=true
      const zeroShaRes = runInlineNodeScript(script, {
        cwd: repo,
        env: {
          SKIP_VERSION_BUMP: 'true',
          EVENT_NAME: 'push',
          PUSH_BEFORE: '0'.repeat(40),
          HEAD_SHA: shaBump,
        },
      });
      assert.equal(zeroShaRes.outputs['run-tests'], 'true');

      // 4. Dependency change inside package.json alongside version bump -> run-tests=true
      fs.writeFileSync(
        path.join(repo, 'package.json'),
        JSON.stringify({ name: 'demo', version: '1.0.2', dependencies: { a: '2.0.0' } }, null, 2),
      );
      git(repo, ['add', 'package.json']);
      git(repo, ['commit', '-m', 'bump + dep']);
      const shaDep = git(repo, ['rev-parse', 'HEAD']);

      const depRes = runInlineNodeScript(script, {
        cwd: repo,
        env: {
          SKIP_VERSION_BUMP: 'true',
          EVENT_NAME: 'push',
          PUSH_BEFORE: shaBump,
          HEAD_SHA: shaDep,
        },
      });
      assert.equal(depRes.outputs['run-tests'], 'true');
      assert.match(depRes.outputs.reason, /non-version change/);

      // 5. Version change inside test/fixtures/package.json -> run-tests=true
      fs.writeFileSync(path.join(repo, 'test', 'fixtures', 'package.json'), JSON.stringify({ name: 'fx', version: '2.0.0' }));
      git(repo, ['add', 'test/fixtures/package.json']);
      git(repo, ['commit', '-m', 'fixture version']);
      const shaFixture = git(repo, ['rev-parse', 'HEAD']);

      const fxRes = runInlineNodeScript(script, {
        cwd: repo,
        env: {
          SKIP_VERSION_BUMP: 'true',
          EVENT_NAME: 'push',
          PUSH_BEFORE: shaDep,
          HEAD_SHA: shaFixture,
        },
      });
      assert.equal(fxRes.outputs['run-tests'], 'true');

      // 6. Docs-only change (README.md, no manifest) -> run-tests=true
      fs.writeFileSync(path.join(repo, 'README.md'), '# Demo updated\n');
      git(repo, ['add', 'README.md']);
      git(repo, ['commit', '-m', 'docs']);
      const shaDocs = git(repo, ['rev-parse', 'HEAD']);

      const docsRes = runInlineNodeScript(script, {
        cwd: repo,
        env: {
          SKIP_VERSION_BUMP: 'true',
          EVENT_NAME: 'push',
          PUSH_BEFORE: shaFixture,
          HEAD_SHA: shaDocs,
        },
      });
      assert.equal(docsRes.outputs['run-tests'], 'true');

      // 7. pull_request 2-parent merge commit changing only version -> run-tests=false
      git(repo, ['checkout', '-b', 'release-pr']);
      fs.writeFileSync(path.join(repo, 'plugin.json'), JSON.stringify({ name: 'demo', version: '1.1.0' }, null, 2));
      git(repo, ['add', 'plugin.json']);
      git(repo, ['commit', '-m', 'pr bump']);
      const prHead = git(repo, ['rev-parse', 'HEAD']);
      git(repo, ['checkout', 'main']);
      git(repo, ['merge', '--no-ff', 'release-pr', '-m', 'merge pr']);

      const prRes = runInlineNodeScript(script, {
        cwd: repo,
        env: {
          SKIP_VERSION_BUMP: 'true',
          EVENT_NAME: 'pull_request',
          PR_HEAD: prHead,
        },
      });
      assert.equal(prRes.status, 0, prRes.stderr);
      assert.equal(prRes.outputs['run-tests'], 'false');
    } finally {
      fs.rmSync(repo, { recursive: true, force: true });
    }
  });
});

describe('release-go.yml, release-node.yml, and release-kit.yml Gate 1 checks', () => {
  it('release-go.yml Gate 1 validates SemVer, tag parity, targets, max-workers, cmd-path, and launch.config.json companions', () => {
    const script = extractStepNodeScript('release-go.yml', 'Gate 1 — Strict SemVer, tag, targets');
    const dir = makeTempDir('mcp-kit-relgo-');

    try {
      fs.mkdirSync(path.join(dir, 'bin'), { recursive: true });
      fs.writeFileSync(
        path.join(dir, 'plugin.json'),
        JSON.stringify({ name: 'sample-app', version: '1.2.3-rc.1', repository: 'https://github.com/org/sample-app' }),
      );
      fs.writeFileSync(
        path.join(dir, 'bin', 'launch.config.json'),
        JSON.stringify({
          binaryName: 'sample-srv',
          companions: [{ name: 'helper', cmd: './cmd/helper', os: ['darwin', 'linux'] }],
        }),
      );

      const baseEnv = {
        GITHUB_REF_TYPE: 'tag',
        GITHUB_REF_NAME: 'v1.2.3-rc.1',
        INPUT_GO_DIR: '.',
        INPUT_CMD_PATH: './cmd/server',
        INPUT_TARGETS: 'linux/amd64,darwin/arm64',
        INPUT_MAX_WORKERS: 'auto',
      };

      const ok = runInlineNodeScript(script, { cwd: dir, env: baseEnv });
      assert.equal(ok.status, 0, ok.stderr);
      assert.equal(ok.outputs['plugin-name'], 'sample-app');
      assert.equal(ok.outputs['binary-name'], 'sample-srv');
      assert.equal(ok.outputs.tag, 'v1.2.3-rc.1');
      assert.equal(ok.outputs.prerelease, 'true');
      assert.equal(ok.outputs.targets, 'linux/amd64,darwin/arm64');

      // Tag mismatch fails fast
      const badTag = runInlineNodeScript(script, {
        cwd: dir,
        env: { ...baseEnv, GITHUB_REF_NAME: 'v1.2.3' },
      });
      assert.notEqual(badTag.status, 0);
      assert.match(badTag.stderr, /Tag mismatch/);

      // Invalid target & duplicate target fail fast
      assert.notEqual(
        runInlineNodeScript(script, { cwd: dir, env: { ...baseEnv, INPUT_TARGETS: 'solaris/amd64' } }).status,
        0,
      );
      assert.notEqual(
        runInlineNodeScript(script, { cwd: dir, env: { ...baseEnv, INPUT_TARGETS: 'linux/amd64,linux/amd64' } }).status,
        0,
      );

      // Invalid max-workers & path-traversal cmd-path fail fast
      assert.notEqual(
        runInlineNodeScript(script, { cwd: dir, env: { ...baseEnv, INPUT_MAX_WORKERS: '17' } }).status,
        0,
      );
      assert.notEqual(
        runInlineNodeScript(script, { cwd: dir, env: { ...baseEnv, INPUT_CMD_PATH: '../evil' } }).status,
        0,
      );

      // Companion name colliding with primary binary fails fast
      fs.writeFileSync(
        path.join(dir, 'bin', 'launch.config.json'),
        JSON.stringify({ binaryName: 'sample-srv', companions: ['sample-srv'] }),
      );
      const collide = runInlineNodeScript(script, { cwd: dir, env: baseEnv });
      assert.notEqual(collide.status, 0);
      assert.match(collide.stderr, /collides with primary binary name/);

      // +build metadata rejected
      fs.writeFileSync(
        path.join(dir, 'plugin.json'),
        JSON.stringify({ name: 'sample-app', version: '1.2.3+build1', repository: 'https://github.com/org/sample-app' }),
      );
      const buildMeta = runInlineNodeScript(script, {
        cwd: dir,
        env: { ...baseEnv, GITHUB_REF_NAME: 'v1.2.3+build1' },
      });
      assert.notEqual(buildMeta.status, 0);
      assert.match(buildMeta.stderr, /Invalid SemVer/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('release-node.yml Gate 1 validates SemVer, tag parity, and safe smoke-entry paths', () => {
    const script = extractStepNodeScript('release-node.yml', 'Gate 1 — Strict SemVer and git tag validation');
    const dir = makeTempDir('mcp-kit-relnode-');

    try {
      fs.writeFileSync(path.join(dir, 'plugin.json'), JSON.stringify({ name: 'node-app', version: '2.0.0' }));

      const ok = runInlineNodeScript(script, {
        cwd: dir,
        env: {
          GITHUB_REF_TYPE: 'tag',
          GITHUB_REF_NAME: 'v2.0.0',
          SMOKE_ENTRY: 'dist/server.mjs',
        },
      });
      assert.equal(ok.status, 0, ok.stderr);
      assert.equal(ok.outputs.tag, 'v2.0.0');
      assert.equal(ok.outputs.prerelease, 'false');

      // Unsafe smoke-entry fails fast
      for (const badEntry of ['../escape.mjs', '/abs/server.mjs', '.']) {
        const res = runInlineNodeScript(script, {
          cwd: dir,
          env: {
            GITHUB_REF_TYPE: 'tag',
            GITHUB_REF_NAME: 'v2.0.0',
            SMOKE_ENTRY: badEntry,
          },
        });
        assert.notEqual(res.status, 0, `Expected smoke-entry "${badEntry}" to be rejected`);
        assert.match(res.stderr, /Invalid smoke-entry path/);
      }

      // Tag mismatch fails fast
      const badTag = runInlineNodeScript(script, {
        cwd: dir,
        env: {
          GITHUB_REF_TYPE: 'tag',
          GITHUB_REF_NAME: 'v2.0.1',
          SMOKE_ENTRY: 'dist/server.mjs',
        },
      });
      assert.notEqual(badTag.status, 0);
      assert.match(badTag.stderr, /Tag mismatch/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('release-kit.yml Gate 1 enforces 2-file canonical version parity across ui/package.json and ui/package-lock.json', () => {
    const script = extractStepNodeScript('release-kit.yml', 'Gate 1 — Validate tag parity across canonical version files');
    const dir = makeTempDir('mcp-kit-relkit-');

    try {
      fs.mkdirSync(path.join(dir, 'ui'), { recursive: true });

      const writeVersionFiles = ({ pkgVer, lockVer, rootLockVer }) => {
        fs.writeFileSync(
          path.join(dir, 'ui', 'package.json'),
          JSON.stringify({ name: '@danicat/mcp-app-kit-ui', version: pkgVer }),
        );
        fs.writeFileSync(
          path.join(dir, 'ui', 'package-lock.json'),
          JSON.stringify({ name: '@danicat/mcp-app-kit-ui', version: lockVer, packages: { '': { version: rootLockVer } } }),
        );
      };

      // Both files match tag v0.4.0 -> PASS
      writeVersionFiles({ pkgVer: '0.4.0', lockVer: '0.4.0', rootLockVer: '0.4.0' });
      const ok = runInlineNodeScript(script, {
        cwd: dir,
        env: { GITHUB_REF_TYPE: 'tag', GITHUB_REF_NAME: 'v0.4.0' },
      });
      assert.equal(ok.status, 0, ok.stderr);
      assert.equal(ok.outputs.tarball, 'mcp-app-kit-ui-0.4.0.tgz');
      assert.equal(ok.outputs.tag, 'v0.4.0');

      // Tag mismatch fails fast
      const badTag = runInlineNodeScript(script, {
        cwd: dir,
        env: { GITHUB_REF_TYPE: 'tag', GITHUB_REF_NAME: 'v0.4.1' },
      });
      assert.notEqual(badTag.status, 0);
      assert.match(badTag.stderr, /Tag mismatch/);

      // Lockfile drift fails fast
      writeVersionFiles({ pkgVer: '0.4.0', lockVer: '0.3.6', rootLockVer: '0.4.0' });
      const badLock = runInlineNodeScript(script, {
        cwd: dir,
        env: { GITHUB_REF_TYPE: 'tag', GITHUB_REF_NAME: 'v0.4.0' },
      });
      assert.notEqual(badLock.status, 0);
      assert.match(badLock.stderr, /Lockfile version mismatch/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
