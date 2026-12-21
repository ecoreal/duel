# Product brainstorm: make duel useful on real repositories

Date: 2026-12-06

## Starting point

`duel` began as a deterministic terminal arena where executable bots play small games. It already has replay verification, tournaments, ladders, a live spectator, and GIF export. Those features make the game mode polished, but the user must write or configure a bot before the project becomes useful.

The GitHub pages checked on 2026-12-06 showed 0 stars for `duel`, 3 for [rts-arena](https://github.com/Nipale-ai/rts-arena), 0 for [cli-tower-defense](https://github.com/kikugo/cli-tower-defense), and 1 for the coding-agent-oriented [harness-arena](https://github.com/ucsandman/harness-arena). Broader task benchmarks had stronger adoption signals: [SWE-bench](https://github.com/swe-bench/SWE-bench) showed about 6.3k stars and [Terminal-Bench](https://github.com/harbor-framework/terminal-bench-1) about 2.6k. The adjacent creative project [OpenGame](https://github.com/leigest519/OpenGame), which generates playable web games from prompts, showed about 3.6k stars.

These counts are directional signals, not proof that a product pivot will earn stars. They suggest that duel should test a practical developer workflow and give people an artifact they can inspect and share.

## Product directions considered

1. **Keep expanding the game arena.** Strong fit with existing code and visual demos, with a small audience of people who build game-playing agents.
2. **Generate games and pit agents against each other.** Highly demoable, with a much larger scope and overlap with game-generation tools.
3. **Compare coding agents on a user's own repository.** A developer provides one task, two agent commands, and checks. Both agents start at the same commit; the developer compares patches and test outcomes.

## Decision

Prioritize direction 3. Keep the deterministic game arena as a built-in demo and a lightweight example of the existing executable-agent protocol.

**Product promise:** “Run two coding agents on the same task in your repo. Compare their patches and checks locally.”

The initial audience is developers who already use coding-agent CLIs and want evidence before changing a model, prompt, or agent configuration. The intended repeat-use case is running the same repository tasks after an agent or project changes.

## MVP scope

Implement `duel compare` with these guarantees:

- Exactly two agent commands run from separate temporary Git worktrees at the same commit.
- The task is supplied with `--task` or `--task-file`. Agent commands can use `{task}`, `{task_file}`, or `{repo}` placeholders; `DUEL_TASK_FILE`, `DUEL_REPO`, `DUEL_AGENT_NAME`, and `DUEL_BASE_COMMIT` are also available to wrapper scripts.
- Optional setup commands and required checks run independently in each worktree.
- The verdict comes from process exit codes and user-provided checks. There is no LLM judge.
- A local HTML report and JSON sidecar record the commit, task, checks, status, duration, changed files, and patches.
- Process logs are excluded by default; an explicit opt-in captures bounded stdout/stderr for diagnosing and sharing failures.
- Agent edits are made in temporary worktrees. The HTML and JSON reports are written to the selected output path (in the current directory by default). A dirty checkout is allowed, but its uncommitted changes are excluded; the report warns about this.
- A `schemaVersion: 1` JSON manifest can keep repo, task, setup, and check definitions reusable. Agent commands remain explicit CLI arguments.

Out of scope for this first iteration: hosted runs, public leaderboards, built-in provider SDKs, automatic cost accounting, GitHub Actions, and public task-pack hosting. Add those only after repeat use is demonstrated.

## Validation gate

Invite 10 developers who use coding-agent CLIs to compare agents on a real repository task. Continue expanding the product if at least 5 complete a run and at least 3 return to run another comparison within the next week. Ask repeat users to contribute reusable task and check examples. If repeat use is below 3, revisit the target workflow before adding infrastructure.

Stars are an acquisition signal. Repeat runs, contributed tasks, and reports shared by users are stronger early evidence that the product is useful.

## Risks and constraints

- A Git worktree gives each agent a separate checkout, but it is not a security sandbox. Agent, setup, and check commands run as the current user and may access that user's files, credentials, and network.
- Different agents need different CLI flags and permission settings. Keep the first interface command-based and add maintained presets after confirming demand.
- Setup time, model versions, token usage, and billing can affect comparisons. The first report records observable process outcomes and duration; it does not claim to measure token cost or model quality in general.
- Setup runs in both worktrees before either agent starts; agents run concurrently; checks wait until both agents finish. This avoids one agent coding while the other installs or checks, though shared machine/network load still makes timings context rather than a controlled speed benchmark. Reports capture the final tree after checks because checks may run formatters or generators.
- Reports contain task text, check commands, and source patches. Review them for private details before sharing.
- Setup, agent, and check commands run in separate process groups/trees; leftover children are terminated when each command exits. A service started in the background during setup cannot be shared with later phases.

## Maturity follow-ups

- Validate the compare workflow with developers who use multiple coding-agent CLIs; prioritize repeated task runs and contributed task manifests over adding provider integrations.
- Add focused regression coverage for config loading, CLI overrides, report escaping/permissions, timeouts, worktree cleanup, and initializer safety before calling the comparison workflow stable. Local coverage now includes these cases and successful-command background-child cleanup paths for compare and game agents; all 85 tests pass on Linux with Node.js 22, 24, and 26. Run the full CI OS/Node matrix before treating cross-platform behavior as proven.
- Keep the game arena as a secondary demo surface; new game features need to strengthen the executable-agent protocol or the comparison story.
