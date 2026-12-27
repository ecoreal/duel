import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const rootPath = fileURLToPath(new URL('../', import.meta.url));
const packageJson = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

function npm(args, cwd) {
  const executable = process.env.npm_execpath;
  const result = executable
    ? spawnSync(process.execPath, [executable, ...args], { cwd, encoding: 'utf8', timeout: 120_000 })
    : spawnSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', args, {
      cwd,
      encoding: 'utf8',
      timeout: 120_000,
      ...(process.platform === 'win32' ? { shell: true } : {}),
    });
  if (result.error || result.status !== 0) {
    throw new Error(`npm ${args[0]} failed:\n${result.stderr || result.error?.message || `exit ${result.status}`}`);
  }
  return result.stdout;
}

function cli(node, entry, args, cwd) {
  const result = spawnSync(node, [entry, ...args], { cwd, encoding: 'utf8', timeout: 60_000 });
  if (result.error || result.status !== 0) {
    throw new Error(`duel ${args[0]} failed:\n${result.stderr || result.error?.message || `exit ${result.status}`}`);
  }
  return result.stdout;
}

function git(args, cwd) {
  execFileSync('git', args, { cwd, stdio: 'ignore' });
}

const tempRoot = mkdtempSync(join(tmpdir(), 'duel-package-smoke-'));
try {
  const packOutput = npm(['pack', '--json', '--pack-destination', tempRoot], rootPath);
  const packed = JSON.parse(packOutput)[0];
  const included = new Set(packed.files.map(file => file.path));
  for (const path of [
    'README.md', 'LICENSE', 'bin/duel.js', 'src/init.js',
    'examples/compare/compare.json', 'examples/compare/fix.md',
    'schemas/compare-config.schema.json', 'schemas/compare-report.schema.json',
  ]) assert.ok(included.has(path), `package is missing ${path}`);
  assert.ok(!packed.files.some(file => file.path.startsWith('test/') || file.path.startsWith('scripts/')), 'development files must stay out of the package');

  const installRoot = join(tempRoot, 'install');
  mkdirSync(installRoot);
  const tarball = join(tempRoot, packed.filename);
  npm(['install', '--prefix', installRoot, '--no-audit', '--no-fund', tarball], rootPath);

  const installedCli = join(installRoot, 'node_modules', packageJson.name, 'bin', 'duel.js');
  const commandShim = join(installRoot, 'node_modules', '.bin', process.platform === 'win32' ? 'duel.cmd' : 'duel');
  assert.ok(existsSync(commandShim), `npm install did not create the duel command shim at ${commandShim}`);
  assert.equal(cli(process.execPath, installedCli, ['--version'], installRoot).trim(), `duel ${packageJson.version}`);
  assert.match(cli(process.execPath, installedCli, ['--help'], installRoot), /duel init/);

  const target = join(tempRoot, 'target');
  mkdirSync(target);
  git(['init', '--quiet'], target);
  git(['config', 'user.name', 'duel package smoke'], target);
  git(['config', 'user.email', 'duel-package-smoke@example.invalid'], target);
  git(['config', 'commit.gpgsign', 'false'], target);
  writeFileSync(join(target, 'README.md'), 'package smoke fixture\n');
  git(['add', 'README.md'], target);
  git(['commit', '--quiet', '-m', 'fixture'], target);

  cli(process.execPath, installedCli, ['init'], target);
  const reportDir = join(target, 'reports');
  const reportPath = join(reportDir, 'package-smoke.json');
  cli(process.execPath, installedCli, [
    'compare', '--config', '.duel/tasks/compare.json',
    '--agent', 'first=true', '--agent', 'second=true',
    '--setup', 'test -f README.md', '--strict-setup',
    '--check', 'git diff --check', '--out', join(reportDir, 'package-smoke.html'),
  ], target);
  const report = JSON.parse(readFileSync(reportPath, 'utf8'));
  assert.equal(report.schema, 'duel.compare/1');
  assert.deepEqual(report.agents.map(agent => agent.passed), [true, true]);

  console.log(`package smoke passed: ${packageJson.name}@${packageJson.version} (${packed.entryCount} files; install, init, compare)`);
} finally {
  rmSync(tempRoot, { recursive: true, force: true });
}
