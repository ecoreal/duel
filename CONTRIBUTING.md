# Contributing to duel

Small, sharp tool — same rules apply. Thanks for helping!

## Development setup

```bash
git clone https://github.com/ecoreal/duel && cd duel
npm test                  # node:test, offline
npm run smoke:package     # packed install, init, and compare workflow
```

Node ≥ 22, **zero runtime dependencies** — stdlib only. If a feature needs a
package, explain the maintenance and install cost in the proposal first.

## Modules

`compare.js` (coding-agent worktrees and reports) · `engine.js` (game rules) ·
`agent.js` (bot spawn/protocol) · `film.js`/`gif.js` (replay→GIF) ·
`render.js` · `season`/`tournament`/`elo`

## Ground rules

- **Engine math is FROZEN** (`clash/1` + `clash/2` replay compatibility): don't touch RNG consumption, ordering or rounding in `playClash`.
- **Keep comparison claims narrow.** `duel compare` reports command exits, configured checks, and patches. It does not establish overall model quality or a controlled speed/cost ranking.
- **Protect report contents.** Compare reports contain prompts, commands, and source changes; avoid adding credential-bearing fields or transmitting reports without explicit opt-in.
- **Bots must be executable** (`chmod +x`, shebang) — the engine runs them via `sh -c`.
- **Never spread large arrays** (frames are ~200k pixels); node:test worker stacks overflow on macOS.
- **Bots are content.** New bots welcome as one file in `bots/`, any language — plus eval numbers in the description.
- **Cover behavior changes.** Add focused `node:test` coverage for CLI parsing, compare configuration, report contents, and cleanup when changing those paths.

## Commit style

Short, imperative, emoji-prefixed to match the house style:
`✨ features · 🐛 fixes · 📝 docs · 🔧 CI/build`.

## Filing issues

Include: the exact command, `--json` output where applicable (redact anything
private), Node version, and what you expected vs got.

## Releasing

Use the [release checklist](docs/releasing.md) when preparing an npm or GitHub release. Keep the package version, changelog, Node.js support policy, CI matrix, and compare report schema aligned.
