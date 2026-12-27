# ⚔ duel

[![CI](https://github.com/ecoreal/duel/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/ecoreal/duel/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-3fb96f.svg)](LICENSE)
[![dependencies](https://img.shields.io/badge/dependencies-0-339933)](package.json)

**Same commit, same task, same checks: two patches side by side. You keep the one your tests actually back.**

`duel compare` runs two coding-agent commands — two CLIs, or two setups of the same one — in separate Git worktrees of your repository, runs your own checks on each result, and writes a local HTML report with both patches. No LLM judge, no hosted leaderboard, no API key. The deterministic bot arena this project started with is still built in (further down).

## See it in one command — offline, no model

```sh
git clone https://github.com/ecoreal/duel && cd duel
node examples/compare/demo.mjs
```

The demo compares two candidate fixes for one small task (`isAux(name)` in `rule.cjs`) twice, from the same base commit. Only the checks change between the runs:

| Report | Checks | `literal` | `stem` | Verdict |
|---|---|---|---|---|
| `common.html` | flags `AUX`, ignores `auxiliary.js` | pass | pass | no winner — these checks do not separate the patches |
| `edge.html` | … and flags `aux.c` | **fail** | pass | only `stem` passes every check |

The demo prints both report paths; open them to see each patch next to its check results. Both candidates are pre-written shell commands, so this costs nothing and makes no network calls. Point `duel compare` at real coding-agent CLIs and their runs may bill you — preview the plan first with `--dry-run`.

## Compare coding agents on your repository

Give two agents the same task, run the same checks, and review their patches from a local HTML report.

`duel compare` starts both agents from the same Git commit in separate temporary worktrees. It works with command-line agents you already use, keeps the run local, and records the checks and code changes so you can inspect the result.

Use `--dry-run` to resolve the task, Git base, agent names, checks, and report paths before starting. It creates no worktrees or reports and does not run agent, setup, or check commands.

### Set up a task

Install duel from its checkout, then scaffold a task in the repository you want to compare:

```sh
git clone https://github.com/ecoreal/duel
cd duel
npm install --global .

cd /path/to/your-repo
duel init
```

`duel init` creates `.duel/tasks/fix.md` and `.duel/tasks/compare.json` at the Git root, even if run from a subdirectory. It refuses to overwrite either file. Edit the task to include a focused goal and acceptance criteria; update checks to match the project's test commands. The starter includes `npm test` and `git diff --check`; [the template guide](examples/compare/README.md) also explains how to copy the files manually. Requires Node.js 22+, Git, and POSIX `sh` on `PATH` (on Windows, use Git Bash or WSL). Install and authenticate each coding-agent CLI. Codex's non-interactive CLI is read-only by default, so the example grants workspace writes with [`--sandbox workspace-write`](https://learn.chatgpt.com/docs/non-interactive-mode). Claude Code's [`-p` mode and permission options](https://code.claude.com/docs/en/cli-reference) vary by installed version; configure its permissions for the task and required tools. Avoid unrestricted permission-bypass modes unless the agent itself runs inside a sandbox you control.

Run both commands from your target repository:

```sh
cd /path/to/your-repo
duel compare \
  --config .duel/tasks/compare.json \
  --agent 'codex=codex exec --sandbox workspace-write {task}' \
  --agent 'claude=claude -p --permission-mode acceptEdits {task}'
```

`{task}` is replaced with a safely quoted task argument; `{task_file}` and `{repo}` are available for agents that accept a file or workspace path. Wrapper commands can also read `DUEL_TASK_FILE`, `DUEL_REPO`, `DUEL_AGENT_NAME`, and `DUEL_BASE_COMMIT` from the environment. If the repository has a committed npm lockfile, use `--setup 'npm ci' --strict-setup` to install dependencies before spending an agent call.

**`--strict-setup`** runs each setup step on both sides and waits for both to pass before moving on. If either side fails, times out, or cannot start, duel exits 1 with the step number and affected agent names. Neither agent runs, checks are skipped, and any previous reports are left untouched. By default, duel continues after setup failures and counts them against the affected side. Set `"strictSetup": true` in the manifest to opt in, or override it with `--no-strict-setup`. `--dry-run` shows the effective policy without executing anything.

Each `--setup` and `--check` command runs in both worktrees; repeat either flag to run multiple commands. At least one `--check` is required. The summary is based on agent exit status and those checks; duel does not use an LLM judge. If neither agent passes, the command exits 1 after writing the report. The HTML report and JSON sidecar include the base commit, task, setup/check commands, timings, changed files, and final patches (up to 250,000 characters per patch). The JSON format is versioned as `duel.compare/1` and described by [`compare-report.schema.json`](schemas/compare-report.schema.json). The files are written locally as `duel-compare.html` and `duel-compare.json` by default; `--out reports/fix` writes `reports/fix.html` and `reports/fix.json`. On POSIX systems, report files are private to your user by default.

Both setup phases finish before the agents start; the agents run together, then checks start after both agents finish. Reported durations are useful context rather than a controlled speed benchmark. duel does not measure token use, cost, or general model quality. Checks may modify files; the report captures the final worktree after checks finish.

Logs stay out of reports by default. Pass `--include-logs` to capture the first 16 KiB each of stdout and stderr for every agent, setup, and check command; `--no-logs` overrides a manifest setting. Captured logs can contain secrets, so review them before sharing.

### Troubleshooting

- **`sh` cannot be started:** install Git for Windows and put its `usr/bin` directory on `PATH`, or run duel inside WSL. Check with `sh -c 'exit 0'` in the same terminal where you run duel.
- **An agent exits without editing files:** confirm its CLI is on `PATH`, authenticated, and configured to make workspace changes in non-interactive mode. Use `{repo}` or `DUEL_REPO` if the command needs an explicit workspace path. Re-run with `--include-logs` when the agent's output is needed to diagnose the failure.
- **Setup or checks fail because dependencies are missing:** add the same setup command for both worktrees, such as `npm ci` for a repository with a committed lockfile. Setup and check commands run with the worktree as their current directory.
- **Your local edits are missing:** duel starts each worktree from the selected base commit. Commit your changes and compare from that commit, or pass `--base <ref>` for another committed revision.
- **The report is too large or contains sensitive details:** patches are capped at 250,000 characters per agent; logs are excluded unless requested. Reports contain the task and source patch, so inspect both files before sharing them.

By default, runs start at `HEAD`. Uncommitted changes in the original checkout are excluded and noted in the report. Use `--base <ref>` to select another commit. Agent commands time out after 15 minutes by default; setup and checks time out after 5 minutes. duel terminates leftover processes from each command when that command exits or times out, so a background service started during setup will not persist into the agent or check phases. Git worktrees provide separate checkouts, not a security sandbox: agents, setup, and checks run as your user.

### Save a repeatable task

Put task details and checks in a versioned JSON file, for example `.duel/tasks/fix.json`:

```json
{
  "$schema": "https://raw.githubusercontent.com/ecoreal/duel/main/schemas/compare-config.schema.json",
  "schemaVersion": 1,
  "repo": "../..",
  "base": "HEAD",
  "taskFile": "fix.md",
  "setup": ["npm ci"],
  "strictSetup": true,
  "checks": ["npm test"],
  "out": "../../reports/fix.html"
}
```

Paths in the manifest are relative to the manifest itself. Reuse the task with different agents:

```bash
duel compare --config .duel/tasks/fix.json \
  --agent 'codex=codex exec --sandbox workspace-write {task}' \
  --agent 'claude=claude -p --permission-mode acceptEdits {task}'
```

CLI values for the repo, base, task, setup, checks, timeouts, report path, and log collection override the manifest. Agent commands stay on the CLI so the manifest can define a task without choosing which agent runs it. Manifest setup and check entries are shell commands; review them before use. Reports include task text, setup/check commands, and source patches; agent command strings are not saved. Opt-in logs may include secrets. Review the report before sharing it.

## Built-in terminal game arena

**Any executable can compete. Every match is a replayable file.**

Pit two bots against each other in your terminal with deterministic rules and seeds, spectate the fight, share the replay. A bot is any program that reads the match state as JSON on stdin and prints one move.

<img src="docs/demo.gif" alt="Terminal recording: duel run with a pick-ban draft between the greedy and random bots, then duel eval over 30 games" width="100%">

<img src="docs/match.gif" alt="A duel match rendered as a GIF: greedy vs random with HP bars and the move log; greedy wins" width="492">

### Quick start

Requires Node.js 22+.

```sh
git clone https://github.com/ecoreal/duel && cd duel && npm install --global .   # until the first npm release

duel run builtin:greedy builtin:random --seed 7
duel watch duel-7.json          # spectate: space pauses, ←/→ steps, +/- changes speed
duel gif duel-7.json --out match.gif
```

A bot is one executable. This whole file is a fighter:

```bash
#!/usr/bin/env bash
cat > /dev/null                      # the match state arrives as JSON on stdin
case $((RANDOM % 4)) in
  0) echo '{"move":"strike"}' ;;
  1) echo '{"move":"heavy"}' ;;
  2) echo '{"move":"heal"}' ;;
  3) echo '{"move":"charge"}' ;;
esac
```

```sh
duel run bots/random.sh builtin:greedy --seed 1
```

Same seed, same match: `duel verify` re-simulates a replay from its seed and moves and rejects a tampered file. The replay file is a documented, versioned format ([docs/replay-format.md](docs/replay-format.md)). Tournaments, a weekly ladder on shared seeds and an Elo table are built in — `duel --help`, [arena guide](docs/arena.md), [bot protocol](docs/arena.md#agent-protocol-the-whole-thing).


Run a match, then inspect its replay:

```bash
node bin/duel.js run "node bots/greedy.mjs" builtin:random --seed 42
node bin/duel.js watch duel-42.json
```

It includes `clash/2` and `rope/1`, sample bots, replay verification, tournaments, and ELO ladders. See the [arena guide](docs/arena.md) for game rules, bot protocol, streaming, GIF export, and standings.

## Current boundaries

`duel compare` compares two coding-agent commands on one repository task using local Git worktrees and user-provided checks. It does not measure general model quality, token cost, or billing. The game commands run and replay 1v1 executable agents in `clash/2` and `rope/1`. Neither workflow is a security sandbox for untrusted commands. On Windows, a background process left behind by a bot or compare command that has already exited successfully is not stopped (timeouts are); see [#2](https://github.com/ecoreal/duel/issues/2).

## Tech stack & why

| choice | reason |
|---|---|
| Node.js ≥ 22, ESM | runtime; external agents use POSIX `sh` and can be written in any language |
| **0 runtime dependencies** | `git clone` and play; nothing to audit |
| plain ANSI rendering | works over SSH, in CI logs, in a README (see above) |
| `node:test` | `npm test`, zero config |

## Roadmap

- ~~coding-agent comparison MVP~~ ✅ **shipped** — `duel compare` runs two commands from the same commit, checks their changes, writes an HTML report plus JSON data, and loads reusable task definitions from `schemaVersion: 1` manifests; `duel init` scaffolds a starter task.
- ~~v0.2: submit/adopt~~ ✅ **shipped** — `duel adopt <gist>`, then `duel ladder ghost:adopted.json:0 builtin:greedy` — fight the recording in your own ladder.
- ~~v0.3: game #2~~ ✅ **shipped** — `rope/1`, tug of war (`--game rope/1`): the engine interface really is game-agnostic. Best-of-N with pick/ban still open.
- ~~v0.4: `duel stream`~~ ✅ **shipped** — live spectate while the agents play (TTY redraw, or one line per turn on a pipe), with the replay written at the end. `duel gif` turns any match into an animated GIF with a zero-dep GIF89a encoder (transparent delta frames: the static arena is paid for once).
- ~~pick/ban~~ ✅ **shipped** — `--pickban` on run/eval/season/ladder/tournament: one ban per side, seed-decided order, bans stored in the replay, and an engine rule that refuses to draft away the last attack.
- next: validate repeat use of `duel compare`; consider maintained CLI adapters and a GitHub Action based on user feedback. Keep adding games only when they improve the agent-comparison workflow.

## Contributing

Useful contributions include reusable coding-agent task/check examples, CLI adapters, new arena bots, and render themes. The first priority is examples that help a developer run and understand a comparison quickly.

MIT © 2026 duel contributors
