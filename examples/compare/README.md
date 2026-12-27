# Coding-agent comparison starter

From an installed duel command, run `duel init` inside the target Git repository to create these two files automatically. The command refuses to overwrite existing files.

Copy `compare.json` and `fix.md` into `.duel/tasks/` in the repository you want to compare:

To watch a comparison without any agent CLI, run `node examples/compare/demo.mjs` from the duel checkout: it builds a throwaway Git repository, compares two pre-written candidate fixes, and prints two report paths.

```sh
mkdir -p .duel/tasks
cp /path/to/duel/examples/compare/compare.json .duel/tasks/compare.json
cp /path/to/duel/examples/compare/fix.md .duel/tasks/fix.md
```

Replace the task template with a concrete goal and acceptance criteria. Update `checks` for the target repository; the sample uses `npm test` and expects a Node.js project. The `repo` and `out` paths are relative to the manifest and assume it lives in `.duel/tasks/`.

If you add setup commands, consider `"strictSetup": true` alongside `"setup"` in the manifest. A failed setup on either side then stops the comparison before either agent starts. Preview the policy and output paths with `--dry-run`.

Run the task with two installed and authenticated coding-agent CLIs:

```sh
duel compare --config .duel/tasks/compare.json \
  --agent 'codex=codex exec --sandbox workspace-write {task}' \
  --agent 'claude=claude -p --permission-mode acceptEdits {task}'
```

See the [main README](../../README.md) for command behavior, setup commands, report contents, and safety boundaries.
