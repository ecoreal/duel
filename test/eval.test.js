import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const cli = (...args) => spawnSync(process.execPath, [
  fileURLToPath(new URL('../bin/duel.js', import.meta.url)),
  ...args,
], { encoding: 'utf8', timeout: 30_000 });

test('duel eval prints a one-decimal averages line and a full percentage table', () => {
  const result = cli('eval', 'builtin:greedy', 'builtin:random', '--games', '6');
  assert.equal(result.error, undefined);
  assert.equal(result.status, 0, result.stderr);
  const plain = result.stdout.replace(/\x1b\[[0-9;]*m/g, '');
  assert.match(plain, /6 games \(sides swapped, seeds 100\+\)/);
  assert.match(plain, /greedy\s+[\d.]+%\s+random\s+[\d.]+%(?:\s+draws\s+[\d.]+%)?/);
  assert.match(plain, /avg \d+\.\d turns\/game · \d+ invalid\/late moves/);
  // Percentages are shares of the same game count, so they add up to 100
  // (the draws column is omitted when there are no draws).
  const shares = [...plain.matchAll(/([\d.]+)%/g)].map(m => Number(m[1]));
  assert.ok(Math.abs(shares.reduce((a, b) => a + b, 0) - 100) <= shares.length * 0.05 + 1e-9, shares.join(" + "));
});
