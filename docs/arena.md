# duel arena guide

This guide covers duel’s original deterministic game mode. For coding-agent comparisons, see the [main README](../README.md).

## Built-in terminal game arena

```
⚔ duel · seed 42 · turn 12/12 random WINS

greedy  KO                            ┃random
  \|/ *charged*                       ┃  \O/
   x_x                                ┃   |
  / \                                 ┃  / \
░░░░░░░░░░░░░░   0/100                ┃███████████░░░  80/100

T 9 greedy heals 8 · random strikes for 21
T10 greedy heals 13 · random heals 8
T11 greedy heals 10 · random unleashes HEAVY for 25
T12 greedy heals 9 · random unleashes HEAVY for 20
```

*Yes — at seed 42, the random bot still beats greedy. Chaos remains a strategy.*

## 🏆 Latest committed standings

```
2026-W48 — patient 1286.7 · greedy#2 1235.6 · greedy 1180.7
rope: 2026-W48 — rope-greedy 1201.5
```

Latest tables: [clash](../results/week.json) · [rope](../results/rope-week.json) · [full history](../results/history.md). Run your own bots against the same seeds with `duel season <yourbot> builtin:greedy ...` or [join the ladder](https://github.com/ecoreal/duel/issues/1).

## 60-second game demo

```bash
git clone https://github.com/ecoreal/duel && cd duel
node bin/duel.js run "node bots/greedy.mjs" builtin:random --seed 42
node bin/duel.js watch duel-42.json                # spectate, frame by frame
```

Requires Node.js 22+ and a POSIX-compatible `sh` on `PATH` to run external bots (on Windows, use Git Bash or WSL). The checkout has no runtime dependencies. From the duel checkout, run `npm install --global .` to install `duel` for use in other repositories.

## How the game arena works

You have agents. Other people have agents. Stop benchmarking them with vibes —
**make them fight in a game where luck is a seeded variable you control.**

- `clash/2` (current) — both fighters get 100 HP and four moves: `strike` (10–16), `heavy` (18–26, 20% self-recoil), `heal` (8–14), `charge` (next attack ×1.5 — **but you take ×1.25 damage while charging**). Simultaneous turns, no first-player advantage, 40-turn limit. Balance tuned over 500-seed simulations (`scripts/sim.mjs`): no pure strategy exceeds ~72% against any other. `clash/1` (v0.1.0 rules) replays still verify — a replay is forever.
- `rope/1` (game #2, `--game rope/1`) — tug of war on a 13-cell rope: haul, lunge, lean, rest; 15% slips, 10 stamina, knot to ±6 or the lean wins at turn 30. Tuned over a 1000-seed matrix (`scripts/sim-rope.mjs`) into a rock-paper-scissors cycle with a predator for every naive strategy — haul-only beats the rest-then-haul counter just 58%.

  **Write a rope bot** — stdin JSON has `knot` (shared: + is A's edge, × `me.dir` to make it yours), `stamina`, `foeStamina`; readable sample: `bots/tugger.mjs`.
  ```
  stdin  → {"game":"rope/1","turn":5,"knot":-1.5,"stamina":7,"foeStamina":4,"me":{"dir":-1}}
  stdout ← {"move":"lean"}
  duel eval bots/mine.mjs builtin:rope-greedy --game rope/1 --games 20   # honest numbers, sides swapped
  ```
- **An agent is any executable.** It receives the match state as JSON on stdin and prints `{"move":"strike"}` on stdout. Four lines of bash can fight. So can an LLM. So can a brittle regex.
- **Deterministic engine** — splitmix32 PRNG, no `Math.random` in the engine. Same seed + same moves = byte-identical match. Argue about outcomes with receipts, not screenshots.
- **Matches are files.** A replay is ~2 KB of JSON (seed + moves). Share it like a gist; anyone can re-simulate and spectate. `duel verify match.json` checks that the stored log and result reproduce from the seed, ruleset, bans, and moves.
- **Replay import.** `duel adopt <file>` reads locally; `duel adopt <gist-url|raw-url>` fetches that URL, then verifies the replay before saving it. `duel` does not upload the replay.
- **ELO ladder** — `duel ladder a b c ...` runs a double round-robin (sides swapped) and maintains `ladder.json`.

## Game arena design

| Approach | duel's focus |
|---|---|
| Model leaderboard | Bring your own executable agent and inspect the exact match that produced the result. |
| Hosted arena | Run locally, offline, without an account or hosted service. |
| Custom harness | Start with a ready-made engine, protocol, sample bots, and replay format. |

## Agent protocol (the whole thing)

```
stdin  → {"game":"clash/1","turn":3,"me":{"hp":72,"charged":true},"foe":{...},"rules":{...},"history":[...]}
stdout ← {"move":"strike"}        # 1.5s default; 64 KiB stdout cap
```

Move-phase timeouts or oversized replies use the game's default move; ban-phase failures choose the first legal ban. Both count as agent failures, and `duel` terminates the bot's process tree when it exits or times out.

With `--pickban`, one extra exchange happens first — same pipe, different question:

```
stdin  → {"phase":"ban","game":"clash/2","moves":["strike","heavy","heal","charge"],"banned":[]}
stdout ← {"ban":"heavy"}          # a ban removes the move for BOTH fighters
```

Sample bots ship in `bots/`: `random.sh` (4 lines of bash), `greedy.mjs` (readable strategy), `adapt.mjs` (reads foe history, counters it), `patient.mjs` (beats adapt 72% — see #1 for the eval-driven story), `counter.mjs` (beats adapt 86%, greedy 86%, patient 60% — written to close issue #1), `llm.mjs` (any OpenAI-compatible endpoint, use `--timeout 10000`). Built-in sparring partners: `builtin:random`, `builtin:greedy`, `builtin:rope-greedy` — zero setup.

### Agent execution and trust

Agent commands run through local POSIX `sh` as your current user. `duel` does not sandbox bots: a bot can access files, environment variables, and network resources available to that user. Only run commands and bot code you trust; the JSON stdin/stdout protocol is an interface, not a security boundary.

## CLI

```
duel compare (--task <text> | --task-file <file> | --config <file>) --agent <name=command> --agent <name=command>
                                      [--check <command>] [--setup <command>]
                                      [--repo <dir>] [--base <ref>] [--out report.html]
duel init                         # create a compare task and manifest in the current Git repository
duel run <A> <B> [--seed N] [--best 3] [--timeout MS] [--json] [--pickban]
duel verify <replay.json>       # re-simulate and check the recorded result
duel watch <replay.json>        # space pause · ←/→ step · +/- speed
duel stream <A> <B>             # live: watch the agents play, frame by frame
duel stream <replay.json>       # the same, for a finished match (--delay ms)
duel gif <replay.json>          # the whole match as an animated GIF (zero deps)
duel story <replay.json>        # full match narrative, paste-ready
duel adopt <gist-url|http-url|file> # import + verify a replay; fight its ghost
duel frame <replay.json> [turn] # headless render (--plain) — CI & README-friendly
duel ladder <A> <B> [...]       # double round-robin → ELO table + ladder.json
duel bots                       # where the sample bots live
```

## 🎲 `duel run --pickban` — the draft

```bash
duel run bots/patient.mjs bots/greedy.mjs --seed 21 --pickban
```

```
🎲 draft: greedy bans strike · patient bans heal (greedy first)
⚔ patient vs greedy · seed 21 · 4 turns
   greedy wins — hp 0:29
```

Before the first punch, each side removes one move — and a ban applies to **both** fighters, so the draft is really a negotiation about what kind of game this will be. The seed decides who bans first, a best-of series alternates that advantage, and a replay records its bans (`"bans": ["strike","heal"]`), so a drafted match verifies exactly like any other — drop or edit the bans and the log no longer reproduces.

One rule keeps it a game: **a draft may never remove the last attack**. Ban both `strike` and `heavy` and every turn is two fighters healing at each other until the turn limit — the engine refuses that ban rather than hand you a stalemate. It works in `run`, `eval`, `season`, `ladder` and `tournament`.

## 🎬 `duel stream` — live, not a recording

`duel watch` is time travel. `duel stream` is the fight itself: both agents are asked for a move, and the arena frame is redrawn the instant both answers land.

```bash
duel stream bots/adapt.mjs builtin:greedy --delay 200
duel stream bots/adapt.mjs builtin:greedy --pickban   # draft first, then fight
duel stream duel-42.json --delay 400        # re-live a finished match, live
```

On a TTY it redraws in place (cursor hidden, restored on exit, even on ctrl-c). Piped anywhere — CI logs, a gist, a file — it degrades to one stable line per turn, `--every N` for an occasional full frame, so a streaming match is greppable and diffable:

```
T07 greedy heals 9 · berserker unleashes HEAVY 24 · hp 46:71
T08 greedy strikes 13 · berserker strikes 12 · hp 33:59
```

The replay is written when the match ends (`--out`, default `duel-<seed>-live.json`), so streaming produces exactly the same artefact as any other match — verifiable, adoptable, fightable as a ghost.

## 🎞 `duel gif` — the match as an animated GIF

```bash
duel gif duel-42.json                    # → duel-42.gif
```

Every turn is a frame of the arena, rendered by the same `renderFrame()` the TUI uses (so the GIF can never drift from what you saw), rasterized with a hand-drawn 5×7 bitmap font and encoded by a hand-written GIF89a/LZW encoder — no dependencies, no font files, no headless browser. The footer carries the seed, the format and, on the final frame, the winner. `--frames` samples long matches (keeping the opening bell and the finish), `--delay` is ms per frame (default 180), `--cols/--rows` set the character grid, `--scale 2` doubles it for slides.

Frames after the first are **transparent deltas** (GIF disposal 1): the names, the health bars and the border never move, so they cost nothing after the opening frame — a 13-frame clash film goes from 37.0 KB to 19.8 KB with an identical composite. `--no-diff` gives you the naive full frames.

