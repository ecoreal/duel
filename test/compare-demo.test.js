import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const shellAvailable = spawnSync('sh', ['-c', 'exit 0'], { stdio: 'ignore' }).status === 0;
const demo = fileURLToPath(new URL('../examples/compare/demo.mjs', import.meta.url));

test('compare demo writes both reports offline and removes its fixture', { skip: !shellAvailable }, t => {
  const home = mkdtempSync(join(tmpdir(), 'duel-compare-demo-test-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));

  const result = spawnSync(process.execPath, [demo], {
    encoding: 'utf8',
    timeout: 120_000,
    env: { ...process.env, TMPDIR: home, TMP: home, TEMP: home },
  });

  assert.equal(result.error, undefined);
  assert.equal(result.status, 0, result.stderr);
  assert.doesNotMatch(result.stdout, /\u001b\[/);
  const [workspace] = readdirSync(home);
  assert.match(workspace, /^duel-compare-demo-/);
  const reports = join(home, workspace, 'reports');
  assert.deepEqual(readdirSync(join(home, workspace)), ['reports'], 'only the reports survive; the fixture repository is removed');

  for (const [name, winner, passed] of [['common', null, [true, true]], ['edge', 'stem', [false, true]]]) {
    const report = JSON.parse(readFileSync(join(reports, `${name}.json`), 'utf8'));
    assert.equal(report.schema, 'duel.compare/1');
    assert.equal(report.winner, winner);
    assert.deepEqual(report.agents.map(agent => agent.passed), passed);
    assert.ok(existsSync(join(reports, `${name}.html`)));
    assert.ok(result.stdout.includes(join(reports, `${name}.html`)), 'the demo prints the path of each report');
  }
});
