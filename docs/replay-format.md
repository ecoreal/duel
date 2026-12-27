# Replay format (version 1)

A replay is the product: a ~2 KB JSON file that holds a whole match. Anyone
with duel can re-simulate it, spectate it, render it as a GIF, or import it as
a sparring partner — offline, with no API key. This page is the public
contract for that file. The machine-readable version is
[`schemas/replay.schema.json`](../schemas/replay.schema.json), and the test
suite validates every example in `examples/` against it.

```json
{
  "version": 1,
  "game": "clash/2",
  "seed": 7,
  "players": [{ "name": "greedy" }, { "name": "random" }],
  "bans": ["heal", "heavy"],
  "moves": [["strike", "charge"], ["heavy", "strike"]],
  "result": { "winner": "a", "hp": [44, 0], "turns": 8, "stop": "winner" },
  "log": [{ "turn": 1, "moves": ["strike", "charge"], "dmg": [18, 0], "heal": [0, 0], "recoil": [0, 0], "hp": [100, 82], "charged": [false, true] }]
}
```

## Fields

| Field | Always present | Meaning |
| --- | --- | --- |
| `version` | yes | Format version. duel writes `1`. An incompatible change bumps it; old replays stay verifiable. |
| `game` | yes | Ruleset id: `clash/2` (current), `clash/1` (v0.1.0 rules), `rope/1`. `duel rules` prints each. |
| `seed` | yes | PRNG seed. Same seed, game, bans and moves always reproduce the same `log` and `result`. |
| `players` | yes | Side A, then side B: `{ "name" }`. An optional `cmd` records which executable produced the moves, for provenance only — replays never re-run bots. |
| `bans` | only after a draft | Two moves removed from **both** fighters' move sets, in draft order. Omitted entirely when no draft happened, so plain replays stay byte-identical. |
| `moves` | yes | One `[moveA, moveB]` pair per turn. Turns are simultaneous. |
| `result` | yes | `winner` (`a`, `b` or `draw`), `turns`, `stop` (`winner`, `moves`, `maxturns`), plus `hp: [A, B]` for clash games or `knot` for `rope/1`. |
| `log` | yes | Engine output: the resolved state of every turn. Compared byte-for-byte by `duel verify`; never an input. |

## Integrity

`duel verify <file>` re-simulates `seed` + `moves` (+ `bans`) under `game`
and requires the recomputed `log` and `result` to equal the stored ones. Edit a
move, a seed or the result and the file fails verification. `clash/1` replays
from the first release still verify — a replay is forever.

`result` may be absent in legacy in-memory records; `verify` then checks the
log only. Files written by duel always include it.

## Sharing

- **File**: commit it, attach it, pass the path to `duel watch` / `duel gif` / `duel film`.
- **Gist or URL**: `duel adopt <gist-url | raw-url>` downloads, verifies and saves the replay; duel never uploads anything.
- **Ghost**: a recording can play again without its bot: `duel run ghost:match.json:0 builtin:greedy` replays side 0's recorded moves (`:1` for side B).

## Stability

Adding an optional field is backward compatible and does not bump `version`.
Renaming, removing or reinterpreting an existing field, or changing what
`log`/`result` mean for a given `game`, requires `version: 2` and a verifier
that keeps version 1 readable.
