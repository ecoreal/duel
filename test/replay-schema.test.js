// Every replay duel ships or writes must match schemas/replay.schema.json.
// The validator below is a deliberately small subset of JSON Schema (type,
// required, properties, items, enum, const, min/max) so the repo stays at
// zero dependencies; the schema file stays the public, machine-readable contract.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { saveReplay } from '../src/replay.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const schema = JSON.parse(readFileSync(join(root, 'schemas/replay.schema.json'), 'utf8'));

const TYPES = {
  object: v => v !== null && typeof v === 'object' && !Array.isArray(v),
  array: Array.isArray,
  integer: v => Number.isInteger(v),
  string: v => typeof v === 'string',
};

/** Returns a list of human-readable violations ([] when valid). */
export function validate(value, node, path = '$') {
  const errors = [];
  const fail = msg => errors.push(`${path}: ${msg}`);
  if (node.type) {
    const ok = TYPES[node.type]?.(value);
    if (!ok) { fail(`expected ${node.type}`); return errors; }
  }
  if (node.const !== undefined && value !== node.const) fail(`expected const ${node.const}`);
  if (node.enum && !node.enum.includes(value)) fail(`expected one of ${node.enum.join('|')}`);
  if (node.minimum !== undefined && value < node.minimum) fail(`must be >= ${node.minimum}`);
  if (node.maximum !== undefined && value > node.maximum) fail(`must be <= ${node.maximum}`);
  if (node.minLength !== undefined && value.length < node.minLength) fail(`must be longer`);
  if (node.type === 'object') {
    for (const key of node.required || []) if (!(key in value)) fail(`missing required "${key}"`);
    if (node.additionalProperties === false) {
      for (const key of Object.keys(value)) if (!(key in (node.properties || {}))) fail(`unknown property "${key}"`);
    }
    for (const [key, sub] of Object.entries(node.properties || {})) {
      if (key in value) errors.push(...validate(value[key], sub, `${path}.${key}`));
    }
  }
  if (node.type === 'array') {
    if (node.minItems !== undefined && value.length < node.minItems) fail(`needs at least ${node.minItems} items`);
    if (node.maxItems !== undefined && value.length > node.maxItems) fail(`needs at most ${node.maxItems} items`);
    if (node.uniqueItems && new Set(value.map(v => JSON.stringify(v))).size !== value.length) fail(`items must be unique`);
    if (node.items) value.forEach((item, i) => errors.push(...validate(item, node.items, `${path}[${i}]`)));
  }
  return errors;
}

const load = file => JSON.parse(readFileSync(join(root, file), 'utf8'));
const examples = readdirSync(join(root, 'examples')).filter(f => f.endsWith('.json')).map(f => `examples/${f}`);

test('every shipped example replay validates against schemas/replay.schema.json', () => {
  assert.ok(examples.length >= 3);
  for (const file of examples) {
    assert.deepEqual(validate(load(file), schema), [], file);
  }
});

test('a plain replay and a pick-ban replay written by duel validate, and bans appear only after a draft', t => {
  const dir = mkdtempSync(join(tmpdir(), 'duel-schema-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const plain = saveReplay(join(dir, 'plain.json'), {
    seed: 3, players: [{ name: 'a' }, { name: 'b' }],
    movesA: ['strike', 'heal'], movesB: ['heavy', 'charge'],
  });
  const drafted = saveReplay(join(dir, 'draft.json'), {
    seed: 3, players: [{ name: 'a' }, { name: 'b' }],
    movesA: ['strike', 'heal'], movesB: ['heavy', 'charge'], bans: ['heal', 'heavy'],
  });
  assert.deepEqual(validate(plain, schema), []);
  assert.deepEqual(validate(drafted, schema), []);
  assert.equal('bans' in plain, false);
  assert.equal('bans' in drafted, true);
});

test('the CLI writes replays that validate (run → file)', t => {
  const dir = mkdtempSync(join(tmpdir(), 'duel-cli-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const run = spawnSync(process.execPath, [join(root, 'bin/duel.js'), 'run', 'builtin:greedy', 'builtin:random', '--seed', '11', '--pickban'], { cwd: dir, encoding: 'utf8', timeout: 30_000 });
  assert.equal(run.status, 0, run.stderr);
  const file = readdirSync(dir).find(f => f.endsWith('.json'));
  assert.ok(file, 'duel run writes a replay file');
  assert.deepEqual(validate(JSON.parse(readFileSync(join(dir, file), 'utf8')), schema), []);
});

test('the schema rejects what it claims to reject', () => {
  const good = load(examples[0]);
  const broken = structuredClone(good);
  broken.version = 2;
  assert.notDeepEqual(validate(broken, schema), []);
  delete good.moves;
  assert.notDeepEqual(validate(good, schema), []);
  assert.notDeepEqual(validate({ ...load(examples[0]), extra: 1 }, schema), []);
});
