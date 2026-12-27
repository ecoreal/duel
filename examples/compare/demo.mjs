#!/usr/bin/env node
// Offline tour of `duel compare`: two pre-written candidate patches for one
// small task, compared twice from the same base commit. No model, no network,
// no API key — each "agent" is a shell command that writes a file.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../../bin/duel.js', import.meta.url));
const workspace = mkdtempSync(join(tmpdir(), 'duel-compare-demo-'));
const fixture = join(workspace, 'fixture');
const reports = join(workspace, 'reports');

const TASK = 'Write isAux(name) in rule.cjs. Flag AUX with or without an extension, ignoring case.';
const CANDIDATES = [
  // Matches the bare word only: AUX passes, but so does the common check for AUX.
  'literal=echo "module.exports = s => /^aux$/i.test(s)" > rule.cjs',
  // Matches the stem before a dot as well, so `aux.c` is flagged too.
  'stem=echo "module.exports = s => /^aux([.]|$)/i.test(s)" > rule.cjs',
];
const COMMON_CHECKS = [
  `node -e "const f = require('./rule.cjs'); if (!f('AUX') || f('auxiliary.js')) process.exit(1)"`,
];
const EDGE_CHECKS = [...COMMON_CHECKS, `node -e "if (!require('./rule.cjs')('aux.c')) process.exit(1)"`];

function git(args) {
  execFileSync('git', args, { cwd: fixture, stdio: 'ignore' });
}

function compare(name, checks) {
  const html = join(reports, `${name}.html`);
  const args = ['compare', '--repo', fixture, '--task', TASK, '--out', html];
  for (const agent of CANDIDATES) args.push('--agent', agent);
  for (const check of checks) args.push('--check', check);
  execFileSync(process.execPath, [cli, ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
  return { html, report: JSON.parse(readFileSync(html.slice(0, -5) + '.json', 'utf8')) };
}

try {
  mkdirSync(reports);
  mkdirSync(fixture);
  git(['init', '--quiet']);
  git(['config', 'user.name', 'duel demo']);
  git(['config', 'user.email', 'duel-demo@example.invalid']);
  git(['config', 'commit.gpgsign', 'false']);
  writeFileSync(join(fixture, 'README.md'), 'duel compare demo fixture\n');
  git(['add', 'README.md']);
  git(['commit', '--quiet', '-m', 'fixture']);

  const common = compare('common', COMMON_CHECKS);
  const edge = compare('edge', EDGE_CHECKS);

  // Both runs start from the same commit and produce the same two patches;
  // only the checks differ, so only the checks can explain the verdicts.
  assert.equal(edge.report.base.commit, common.report.base.commit);
  assert.deepEqual(common.report.agents.map(agent => agent.name), ['literal', 'stem']);
  for (const side of [0, 1]) {
    assert.equal(edge.report.agents[side].diff, common.report.agents[side].diff);
    assert.deepEqual(common.report.agents[side].changedFiles, ['rule.cjs']);
  }
  assert.deepEqual(common.report.agents.map(agent => agent.passed), [true, true]);
  assert.equal(common.report.winner, null);
  assert.deepEqual(edge.report.agents.map(agent => agent.passed), [false, true]);
  assert.equal(edge.report.winner, 'stem');
  for (const run of [common, edge]) assert.ok(existsSync(run.html));

  console.log('Two candidate patches for one task, compared twice from the same commit.');
  console.log('');
  console.log('  checks: AUX, auxiliary.js    literal pass   stem pass   no winner: these checks do not separate them');
  console.log('  + aux.c                     literal FAIL   stem pass   only stem passes every check');
  console.log('');
  console.log('Open the reports:');
  console.log(`  ${common.html}`);
  console.log(`  ${edge.html}`);
} finally {
  rmSync(fixture, { recursive: true, force: true });
}
