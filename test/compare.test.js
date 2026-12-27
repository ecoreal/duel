import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { accessSync, constants, existsSync, lstatSync, mkdtempSync, mkdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { compareAgents, loadCompareConfig } from '../src/compare.js';
import { main } from '../src/cli.js';
import { initializeCompareTask } from '../src/init.js';

const shellAvailable = spawnSync('sh', ['-c', 'exit 0'], { stdio: 'ignore' }).status === 0;
// Windows has no process groups: after a command exits, `taskkill /T` cannot reach
// the grandchildren it left behind. Tracked in https://github.com/ecoreal/duel/issues/2.
const windowsOrphanCleanup = process.platform === 'win32'
  && 'background children left by an exited command are not cleaned up on Windows yet (#2)';

function tempDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'duel-compare-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function git(args, cwd) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

function makeRepo(dir) {
  mkdirSync(dir, { recursive: true });
  git(['init', '--quiet'], dir);
  git(['config', 'user.name', 'duel test'], dir);
  git(['config', 'user.email', 'duel-test@example.invalid'], dir);
  writeFileSync(join(dir, 'README.md'), 'fixture\n');
  git(['add', 'README.md'], dir);
  git(['commit', '--quiet', '-m', 'fixture'], dir);
}

function quote(value) {
  return `'${String(value).replaceAll("'", "'\\''")}'`;
}

function executableFromPath(name) {
  for (const directory of (process.env.PATH || '').split(delimiter)) {
    const candidate = join(directory, name);
    try { accessSync(candidate, constants.X_OK); return candidate; }
    catch {}
  }
  throw new Error(`cannot find ${name} on PATH`);
}

test('compare config resolves file paths relative to the manifest and rejects unknown fields', t => {
  const dir = tempDir(t);
  const configDir = join(dir, 'config');
  mkdirSync(configDir);
  const manifest = join(configDir, 'task.json');
  writeFileSync(manifest, JSON.stringify({
    schemaVersion: 1,
    repo: '../repo',
    taskFile: 'fix.md',
    out: 'reports/fix',
    checks: ['git diff --check'],
  }));

  const config = loadCompareConfig(manifest);
  assert.equal(config.repo, join(dir, 'repo'));
  assert.equal(config.taskFile, join(configDir, 'fix.md'));
  assert.equal(config.out, join(configDir, 'reports/fix'));

  writeFileSync(manifest, JSON.stringify({ schemaVersion: 1, task: 'x', unexpected: true }));
  assert.throws(() => loadCompareConfig(manifest), /unknown compare config field: unexpected/);

  writeFileSync(manifest, JSON.stringify({ schemaVersion: 1, task: 'x', agentTimeout: 2_147_483_648 }));
  assert.throws(() => loadCompareConfig(manifest), /agentTimeout must be a positive number of milliseconds/);
});

test('strictSetup must be a boolean in manifests and API calls, even for a preview', async t => {
  const manifest = join(tempDir(t), 'task.json');
  for (const strictSetup of ['false', 1, null]) {
    writeFileSync(manifest, JSON.stringify({ schemaVersion: 1, task: 'x', strictSetup }));
    assert.throws(() => loadCompareConfig(manifest), /strictSetup must be a boolean/);
    await assert.rejects(compareAgents({
      task: 'x', agents: ['one=true', 'two=true'], checks: ['true'], dryRun: true, strictSetup,
    }), /strictSetup must be a boolean/);
  }
});

test('compare keeps equals signs inside unnamed agent commands', { skip: !shellAvailable }, async t => {
  const dir = tempDir(t);
  const repo = join(dir, 'repo');
  makeRepo(repo);
  const command = `node -e "require('node:fs').writeFileSync(process.env.DUEL_REPO + '/equals.txt', 'ok')"`;

  const { report } = await compareAgents({
    repo,
    task: 'Run an unnamed command containing an equals sign.',
    agents: [command, 'second=true'],
    checks: ['git diff --check'],
    out: join(dir, 'equals.html'),
  });

  assert.equal(report.agents[0].name, 'node');
  assert.equal(report.agents[0].passed, true);
  assert.ok(report.agents[0].changedFiles.includes('equals.txt'));
});

test('compare rejects timeouts above Node timer limits before creating worktrees', async t => {
  const dir = tempDir(t);
  const repo = join(dir, 'repo');
  makeRepo(repo);
  await assert.rejects(compareAgents({
    repo,
    task: 'Reject an unsupported timer value.',
    agents: ['one=true', 'two=true'],
    checks: ['true'],
    agentTimeout: 2_147_483_648,
    out: join(dir, 'report'),
  }), /agent-timeout must be a positive number of milliseconds/);
  assert.equal(git(['worktree', 'list', '--porcelain'], repo).split('\n').filter(line => line.startsWith('worktree ')).length, 1);
});

test('compare rejects unknown arguments and unrelated known options before side effects', async () => {
  await assert.rejects(main(['compare', '--mispelled-option']), /unexpected compare argument: --mispelled-option/);
  await assert.rejects(main(['compare', '--timeout', '1000']), /unsupported compare option: --timeout/);
});

test('compare dry run validates the plan without creating worktrees, reports, or running commands', t => {
  const dir = tempDir(t);
  const repo = join(dir, 'repo');
  const marker = join(dir, 'agent-ran');
  const reportDirectory = join(dir, 'reports');
  makeRepo(repo);

  const result = spawnSync(process.execPath, [
    fileURLToPath(new URL('../bin/duel.js', import.meta.url)),
    'compare', '--repo', repo, '--task', 'Check the planned task.',
    '--agent', `alpha=touch ${quote(marker)}`, '--agent', 'beta=true',
    '--setup', `touch ${quote(marker)}`, '--check', `touch ${quote(marker)}`,
    '--out', join(reportDirectory, 'dry-run'), '--strict-setup', '--dry-run',
  ], { cwd: dir, encoding: 'utf8', timeout: 10_000 });

  assert.equal(result.error, undefined);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /compare dry run/);
  assert.match(result.stdout, /setup policy: strict/);
  assert.match(result.stdout, /no worktrees were created and setup, agent, and check commands were not run/);
  assert.equal(existsSync(marker), false);
  assert.equal(existsSync(reportDirectory), false);
  assert.equal(git(['worktree', 'list', '--porcelain'], repo).split('\n').filter(line => line.startsWith('worktree ')).length, 1);
});

test('strict setup stops both sides at a failed step and preserves earlier reports', { skip: !shellAvailable }, t => {
  const dir = tempDir(t);
  const repo = join(dir, 'repo');
  makeRepo(repo);
  const out = join(dir, 'result');
  for (const ext of ['html', 'json']) writeFileSync(`${out}.${ext}`, `old ${ext}`);
  // Worktree cleanup must not erase the evidence of any unexpected command.
  const marker = join(dir, 'unexpected');
  const mark = `touch ${quote(marker)}`;
  const result = spawnSync(process.execPath, [
    fileURLToPath(new URL('../bin/duel.js', import.meta.url)),
    'compare', '--repo', repo, '--task', 'Stop before spending.', '--strict-setup',
    '--setup', 'true', '--setup', 'if [ "$DUEL_AGENT_NAME" = left ]; then exit 23; fi',
    '--setup', mark, '--agent', `left=${mark}`, '--agent', `right=${mark}`,
    '--check', mark, '--out', out,
  ], { encoding: 'utf8', timeout: 30_000 });

  assert.equal(result.error, undefined);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /setup step 2 failed.*left: exit 23/);
  assert.match(result.stderr, /no new report/i);
  assert.doesNotMatch(result.stderr, /DUEL_AGENT_NAME|right: exit/);
  assert.equal(existsSync(marker), false);
  for (const ext of ['html', 'json']) assert.equal(readFileSync(`${out}.${ext}`, 'utf8'), `old ${ext}`);
  assert.equal(git(['worktree', 'list'], repo).trim().split('\n').length, 1);
});

test('strict setup identifies both timed-out sides without writing a report', { skip: !shellAvailable }, async t => {
  const dir = tempDir(t);
  const repo = join(dir, 'repo');
  makeRepo(repo);
  const marker = join(dir, 'unexpected');
  const mark = `touch ${quote(marker)}`;
  const out = join(dir, 'result');
  await assert.rejects(compareAgents({
    repo, task: 'Require setup.', strictSetup: true, setup: ['sleep 5'], stepTimeout: 100,
    agents: [`one=${mark}`, `two=${mark}`], checks: [mark], out,
  }), /setup step 1 failed.*one: timed out.*two: timed out/);
  assert.equal(existsSync(marker), false);
  assert.equal(existsSync(`${out}.html`), false);
  assert.equal(existsSync(`${out}.json`), false);
  assert.equal(git(['worktree', 'list'], repo).trim().split('\n').length, 1);
});

test('a manifest can require setup; CLI opt-out restores the default continue policy', { skip: !shellAvailable }, async t => {
  const dir = tempDir(t);
  const repo = join(dir, 'repo');
  makeRepo(repo);
  const config = {
    repo, task: 'Compare identical commands.', setup: ['test "$DUEL_AGENT_NAME" != left'],
    checks: ['test -f result.txt'], out: join(dir, 'result'),
  };
  const agents = ['left=echo ran > result.txt', 'right=echo ran > result.txt'];
  const { report } = await compareAgents({ ...config, agents });
  assert.equal(report.winner, 'right');
  assert.deepEqual(report.agents.map(a => a.checks[0].exitCode), [0, 0]);

  const manifest = join(dir, 'task.json');
  writeFileSync(manifest, JSON.stringify({ schemaVersion: 1, ...config, strictSetup: true }));
  const args = ['compare', '--config', manifest, '--agent', agents[0], '--agent', agents[1]];
  await assert.rejects(main(args), /setup step 1 failed.*left: exit 1/);
  const result = spawnSync(process.execPath, [
    fileURLToPath(new URL('../bin/duel.js', import.meta.url)), ...args, '--no-strict-setup',
  ], { encoding: 'utf8', timeout: 30_000 });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /right passed every configured check/);
});

test('strict setup does not short-circuit checks or change their verdict', { skip: !shellAvailable }, async t => {
  const dir = tempDir(t);
  const repo = join(dir, 'repo');
  makeRepo(repo);
  for (const [check, passed, winner] of [
    ['true', [true, true], null], ['false', [false, false], null],
    ['test "$DUEL_AGENT_NAME" = one', [true, false], 'one'],
  ]) {
    const { report } = await compareAgents({
      repo, task: 'Run all checks.', strictSetup: true, setup: ['echo ready > ready', 'test -s ready'],
      agents: ['one=true', 'two=true'], checks: [check, 'true'], out: join(dir, 'result'),
    });
    assert.equal(report.winner, winner);
    assert.deepEqual(report.agents.map(a => a.passed), passed);
    assert.ok(report.agents.every(a => a.setup.length === 2 && a.checks.length === 2));
    assert.equal(report.schema, 'duel.compare/1');
    assert.ok(!('strictSetup' in report));
  }
});

test('duel init creates task files at the repository root from a nested directory', t => {
  const dir = tempDir(t);
  const repo = join(dir, 'repo');
  const nested = join(repo, 'packages', 'app');
  makeRepo(repo);
  mkdirSync(nested, { recursive: true });

  const result = initializeCompareTask(nested);
  const taskPath = join(repo, '.duel', 'tasks', 'fix.md');
  const configPath = join(repo, '.duel', 'tasks', 'compare.json');
  const config = JSON.parse(readFileSync(configPath, 'utf8'));

  // Git reports the canonical path: /private/var instead of /var on macOS, long names instead of 8.3 names on Windows.
  const canonicalRepo = resolve(execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: nested, encoding: 'utf8' }).trim());
  assert.equal(result.repoRoot, canonicalRepo);
  assert.deepEqual(result.files, ['.duel/tasks/fix.md', '.duel/tasks/compare.json']);
  assert.match(readFileSync(taskPath, 'utf8'), /Acceptance criteria/);
  assert.equal(config.repo, '../..');
  assert.equal(config.taskFile, 'fix.md');
});

test('duel init CLI prints the created paths and follow-up command', t => {
  const dir = tempDir(t);
  const repo = join(dir, 'repo');
  makeRepo(repo);
  const result = spawnSync(process.execPath, [
    fileURLToPath(new URL('../bin/duel.js', import.meta.url)),
    'init',
  ], { cwd: repo, encoding: 'utf8', timeout: 10_000 });

  assert.equal(result.error, undefined);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /\.duel\/tasks\/fix\.md/);
  assert.match(result.stdout, /\.duel\/tasks\/compare\.json/);
  assert.match(result.stdout, /duel compare --config \.duel\/tasks\/compare\.json/);
});

test('duel init refuses to overwrite existing task files', t => {
  const dir = tempDir(t);
  const repo = join(dir, 'repo');
  const taskDirectory = join(repo, '.duel', 'tasks');
  mkdirSync(taskDirectory, { recursive: true });
  makeRepo(repo);
  const taskPath = join(taskDirectory, 'fix.md');
  writeFileSync(taskPath, 'keep my task');

  assert.throws(() => initializeCompareTask(repo), /will not overwrite existing file: \.duel\/tasks\/fix\.md/);
  assert.equal(readFileSync(taskPath, 'utf8'), 'keep my task');
  assert.equal(existsSync(join(taskDirectory, 'compare.json')), false);
});

test('duel init requires a Git working tree', t => {
  const dir = tempDir(t);
  assert.throws(() => initializeCompareTask(dir), /must run inside a Git working tree/);
  assert.equal(existsSync(join(dir, '.duel')), false);
});

test('duel init rejects unsupported CLI options', async () => {
  await assert.rejects(main(['init', '--timeout', '100']), /unsupported init option: --timeout/);
});

test('compare report shows command launch errors on the affected steps', { skip: process.platform === 'win32' }, async t => {
  const dir = tempDir(t);
  const repo = join(dir, 'repo');
  const fakePath = join(dir, 'bin');
  const out = join(dir, 'report');
  mkdirSync(fakePath);
  makeRepo(repo);
  symlinkSync(executableFromPath('git'), join(fakePath, 'git'));

  const result = spawnSync(process.execPath, [
    fileURLToPath(new URL('../bin/duel.js', import.meta.url)),
    'compare', '--repo', repo, '--task', 'Show command launch failures.',
    '--agent', 'alpha=true', '--agent', 'beta=true', '--check', 'true', '--out', out,
  ], {
    cwd: process.cwd(),
    env: { ...process.env, PATH: fakePath },
    encoding: 'utf8',
    timeout: 10_000,
  });

  assert.equal(result.error, undefined);
  assert.equal(result.status, 1);
  const report = JSON.parse(readFileSync(`${out}.json`, 'utf8'));
  assert.ok(report.agents.every(agent => agent.checks[0].error?.includes('spawn sh ENOENT')));
  const html = readFileSync(`${out}.html`, 'utf8');
  assert.ok(html.includes('class="fail">could not start: spawn sh ENOENT</span>'));

  const strict = spawnSync(process.execPath, [
    fileURLToPath(new URL('../bin/duel.js', import.meta.url)),
    'compare', '--repo', repo, '--task', 'Stop on launch failure.', '--strict-setup', '--setup', 'true',
    '--agent', 'alpha=true', '--agent', 'beta=true', '--check', 'true', '--out', out,
  ], { env: { ...process.env, PATH: fakePath }, encoding: 'utf8', timeout: 10_000 });
  assert.equal(strict.status, 1);
  assert.match(strict.stderr, /setup step 1 failed.*alpha: could not start: spawn sh ENOENT/);
  assert.equal(readFileSync(`${out}.html`, 'utf8'), html);
});

test('compare fails instead of hiding untracked files when Git cannot stage intent-to-add', { skip: process.platform === 'win32' }, async t => {
  const dir = tempDir(t);
  const repo = join(dir, 'repo');
  const fakePath = join(dir, 'bin');
  const out = join(dir, 'report');
  mkdirSync(fakePath);
  makeRepo(repo);
  const realGit = executableFromPath('git');
  symlinkSync(executableFromPath('sh'), join(fakePath, 'sh'));
  const wrapper = [
    '#!/bin/sh',
    'if [ "$1" = add ] && [ "$2" = -N ]; then echo "intent-to-add blocked" >&2; exit 42; fi',
    'exec ' + quote(realGit) + ' "$@"',
    '',
  ].join('\n');
  writeFileSync(join(fakePath, 'git'), wrapper, { mode: 0o755 });

  const result = spawnSync(process.execPath, [
    fileURLToPath(new URL('../bin/duel.js', import.meta.url)),
    'compare', '--repo', repo, '--task', 'Report every new file.',
    '--agent', 'alpha=printf new > "$DUEL_REPO/new.txt"',
    '--agent', 'beta=printf new > "$DUEL_REPO/new.txt"',
    '--check', 'true', '--out', out,
  ], {
    cwd: process.cwd(),
    env: { ...process.env, PATH: fakePath },
    encoding: 'utf8',
    timeout: 10_000,
  });

  assert.equal(result.error, undefined);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /intent-to-add blocked/);
  assert.equal(existsSync(out + '.html'), false);
  assert.equal(existsSync(out + '.json'), false);
  assert.equal(git(['worktree', 'list', '--porcelain'], repo).split('\n').filter(line => line.startsWith('worktree ')).length, 1);
});

test('compare CLI loads relative manifest paths and lets explicit flags override them', { skip: !shellAvailable }, async t => {
  const dir = tempDir(t);
  const repo = join(dir, 'repo');
  const configDir = join(dir, 'config');
  mkdirSync(configDir);
  makeRepo(repo);
  writeFileSync(join(configDir, 'task.md'), 'Read this task from the manifest.\n');
  const manifest = join(configDir, 'compare.json');
  writeFileSync(manifest, JSON.stringify({
    schemaVersion: 1,
    repo: '../repo',
    taskFile: 'task.md',
    checks: ['false'],
    includeLogs: true,
    out: 'reports/from-config',
  }));

  const output = [];
  const originalLog = console.log;
  const originalExitCode = process.exitCode;
  console.log = (...parts) => output.push(parts.join(' '));
  try {
    await main([
      'compare', '--config', manifest,
      '--agent', 'alpha=true', '--agent', 'beta=true',
      '--check', 'test -f "$DUEL_TASK_FILE"', '--no-logs',
    ]);
  } finally {
    console.log = originalLog;
    process.exitCode = originalExitCode;
  }

  const jsonPath = join(configDir, 'reports', 'from-config.json');
  const report = JSON.parse(readFileSync(jsonPath, 'utf8'));
  assert.equal(report.repo, 'repo');
  assert.equal(report.task, 'Read this task from the manifest.\n');
  assert.deepEqual(report.checkCommands, ['test -f "$DUEL_TASK_FILE"']);
  assert.equal(report.includeLogs, false);
  assert.deepEqual(report.agents.map(agent => agent.passed), [true, true]);
  assert.ok(output.some(line => line.includes('report →')));
});

test('compare phases are synchronized and report the post-check tree', { skip: !shellAvailable }, async t => {
  const dir = tempDir(t);
  const repo = join(dir, 'repo with spaces');
  const state = join(dir, 'state');
  mkdirSync(state);
  makeRepo(repo);

  const setup = `STATE=${quote(state)}; if [ "$DUEL_AGENT_NAME" = slow ]; then sleep 0.25; fi; touch "$STATE/setup-$DUEL_AGENT_NAME"`;
  const agent = name => `STATE=${quote(state)}; test -f "$STATE/setup-fast" && test -f "$STATE/setup-slow" || exit 11; test "$DUEL_REPO" = {repo} || exit 13; test -f "$DUEL_TASK_FILE" || exit 14; printf '%s' "$DUEL_TASK_FILE" > "$STATE/task-file-path"; touch "$STATE/started-${name}"; sleep ${name === 'slow' ? '0.3' : '0.05'}; touch "$STATE/done-${name}"; printf '${name}' > "$DUEL_REPO/answer.txt"; printf '%s' {task} > "$DUEL_REPO/task.txt"`;
  const check = `STATE=${quote(state)}; test -f "$STATE/done-fast" && test -f "$STATE/done-slow" || exit 12; printf checked > "$DUEL_REPO/generated.txt"`;
  const output = join(dir, 'reports', 'comparison');
  const task = `Keep this exact: ' $(touch ${join(dir, 'injected')})`;
  const { report, htmlPath, jsonPath } = await compareAgents({
    repo,
    task,
    agents: [`fast=${agent('fast')}`, `slow=${agent('slow')}`],
    setup: [setup],
    checks: [check],
    out: output,
  });

  assert.deepEqual(report.agents.map(result => result.passed), [true, true]);
  assert.deepEqual(report.agents.map(result => result.agentLogs), [undefined, undefined]);
  for (const result of report.agents) {
    assert.ok(result.changedFiles.includes('generated.txt'));
    assert.ok(result.diff.includes('generated.txt'));
    assert.ok(result.diff.includes(task));
  }
  assert.equal(existsSync(join(dir, 'injected')), false);
  assert.equal(existsSync(readFileSync(join(state, 'task-file-path'), 'utf8')), false);
  assert.equal(htmlPath, `${output}.html`);
  assert.equal(jsonPath, `${output}.json`);
  assert.equal(report.schema, 'duel.compare/1');
  assert.equal(JSON.parse(readFileSync(jsonPath, 'utf8')).agents.length, 2);
  const reportSchema = JSON.parse(readFileSync(new URL('../schemas/compare-report.schema.json', import.meta.url), 'utf8'));
  assert.deepEqual(Object.keys(report).sort(), Object.keys(reportSchema.properties).sort());
  for (const required of reportSchema.required) assert.ok(Object.hasOwn(report, required));
  assert.equal(git(['worktree', 'list', '--porcelain'], repo).split('\n').filter(line => line.startsWith('worktree ')).length, 1);
  if (process.platform !== 'win32') {
    assert.equal(statSync(htmlPath).mode & 0o777, 0o600);
    assert.equal(statSync(jsonPath).mode & 0o777, 0o600);
  }
});

test('compare truncates large patches without buffering the whole git diff', { skip: !shellAvailable }, async t => {
  const dir = tempDir(t);
  const repo = join(dir, 'repo');
  makeRepo(repo);
  const writeLargeFile = `node -e "require('node:fs').writeFileSync(process.env.DUEL_REPO + '/large.txt', 'x'.repeat(9000000))"`;
  const { report } = await compareAgents({
    repo,
    task: 'Produce a large fixture diff.',
    agents: [`large=${writeLargeFile}`, 'small=true'],
    checks: ['true'],
    out: join(dir, 'large-report'),
  });

  assert.equal(report.agents[0].diffTruncated, true);
  assert.ok(report.agents[0].diff.includes('diff truncated at 250000 characters'));
  assert.ok(statSync(join(dir, 'large-report.json')).size < 1_000_000);
});

test('compare captures opt-in logs and escapes them in HTML', { skip: !shellAvailable }, async t => {
  const dir = tempDir(t);
  const repo = join(dir, 'repo');
  makeRepo(repo);
  const payload = '<img src=x onerror=alert(1)>';
  const { report, htmlPath } = await compareAgents({
    repo,
    task: 'Keep output safe.',
    agents: [`one=printf '${payload}'`, `two=printf '${payload}'`],
    checks: ['git diff --check'],
    includeLogs: true,
    out: join(dir, 'report.html'),
  });

  assert.equal(report.includeLogs, true);
  assert.equal(report.agents[0].agentLogs.stdout.text, payload);
  const html = readFileSync(htmlPath, 'utf8');
  assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;'));
  assert.ok(!html.includes(payload));
});

test('compare replaces report symlinks without writing through them', { skip: !shellAvailable || process.platform === 'win32' }, async t => {
  const dir = tempDir(t);
  const repo = join(dir, 'repo');
  const protectedFile = join(dir, 'protected.txt');
  const htmlPath = join(dir, 'report.html');
  makeRepo(repo);
  writeFileSync(protectedFile, 'leave this file alone');
  symlinkSync(protectedFile, htmlPath);

  await compareAgents({
    repo,
    task: 'Write a safe report.',
    agents: ['one=true', 'two=true'],
    checks: ['true'],
    out: htmlPath,
  });

  assert.equal(readFileSync(protectedFile, 'utf8'), 'leave this file alone');
  assert.equal(lstatSync(htmlPath).isSymbolicLink(), false);
  assert.equal(statSync(htmlPath).mode & 0o777, 0o600);
});

test('compare replaces existing report files on reruns', { skip: !shellAvailable }, async t => {
  const dir = tempDir(t);
  const repo = join(dir, 'repo');
  const htmlPath = join(dir, 'report.html');
  const jsonPath = join(dir, 'report.json');
  makeRepo(repo);
  writeFileSync(htmlPath, 'previous HTML');
  writeFileSync(jsonPath, 'previous JSON');

  await compareAgents({
    repo,
    task: 'Regenerate a prior report.',
    agents: ['one=true', 'two=true'],
    checks: ['true'],
    out: htmlPath,
  });

  assert.match(readFileSync(htmlPath, 'utf8'), /<title>duel compare/);
  assert.equal(JSON.parse(readFileSync(jsonPath, 'utf8')).schema, 'duel.compare/1');
});

test('compare terminates background children after a successful agent command', { skip: !shellAvailable || windowsOrphanCleanup }, async t => {
  const dir = tempDir(t);
  const repo = join(dir, 'repo');
  const lateMarker = join(dir, 'late-child-marker');
  makeRepo(repo);
  const background = `node -e "setTimeout(() => require('node:fs').writeFileSync(process.argv[1], 'late'), 1000)" ${quote(lateMarker)} &`;
  const check = `node -e "setTimeout(() => { if (require('node:fs').existsSync(process.argv[1])) process.exitCode = 1 }, 400)" ${quote(lateMarker)}`;

  const { report } = await compareAgents({
    repo,
    task: 'Stop successful commands from leaving background children running.',
    agents: [`one=${background}`, `two=${background}`],
    checks: [check],
    includeLogs: true,
    out: join(dir, 'background.html'),
  });

  assert.deepEqual(report.agents.map(result => result.passed), [true, true]);
  assert.equal(existsSync(lateMarker), false, 'a child must not outlive its successful agent command');
});

test('compare kills timed-out agent process trees and removes temporary worktrees', { skip: !shellAvailable }, async t => {
  const dir = tempDir(t);
  const repo = join(dir, 'repo');
  const lateMarker = join(dir, 'late-child-marker');
  makeRepo(repo);
  const { report } = await compareAgents({
    repo,
    task: 'Timeout process-tree cleanup fixture.',
    agents: [`one=(sleep 1; touch ${quote(lateMarker)}) & wait`, `two=(sleep 1; touch ${quote(lateMarker)}) & wait`],
    checks: ['git diff --check'],
    agentTimeout: 100,
    out: join(dir, 'timeout.html'),
  });

  assert.deepEqual(report.agents.map(result => result.timedOut), [true, true]);
  assert.equal(git(['worktree', 'list', '--porcelain'], repo).split('\n').filter(line => line.startsWith('worktree ')).length, 1);
  await new Promise(resolvePromise => setTimeout(resolvePromise, 1200));
  assert.equal(existsSync(lateMarker), false, 'a child process must not outlive the timeout and write its marker');
});
