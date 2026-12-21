# Release checklist

The npm package name is `duel-arena`; releases are prepared from this GitHub repository. A release changes the installed CLI version and public compatibility contract, so prepare and review the package before publishing it. Until the first npm release, install from a source checkout as shown in the main README.

## Prepare the release

1. Start from a clean branch based on `main`. Confirm the current GitHub Actions matrix passes on Node.js 22, 24, and 26 across Linux, macOS, and Windows, including the packed-package smoke test.
2. Review every entry in `CHANGELOG.md` under **Unreleased**. Move the release entries into a version heading with the release date, then leave a fresh **Unreleased** section.
3. Update `version` in `package.json` using semantic versioning. Compare report schema changes are breaking when existing `duel.compare/1` consumers would need to change; publish a new report schema version for those changes.
4. Review `engines.node`, the CI matrix, and all Node.js version references in the README and guides together. The minimum should be a supported Node.js release line.
5. Review `package.json`'s `files` allowlist. It must include the CLI entry point, runtime modules, schemas, and the guides needed by installed commands, while excluding tests, local reports, and development notes.

## Review the package

From the repository root:

```sh
npm test
npm run smoke:package
npm pack --dry-run
node bin/duel.js --version
node bin/duel.js --help
```

`smoke:package` builds and installs the real tarball in a temporary directory, then runs `duel init` and a complete comparison against a disposable Git repository. It also checks required package files and excludes tests and scripts. Inspect the `npm pack --dry-run` file list before publishing; confirm `README.md`, `LICENSE`, `bin/duel.js`, runtime files under `src/`, the compare schemas, and user-facing examples are included, while generated reports and `.git` data are absent.

Check the release diff and verify no local reports, credentials, task prompts, or unrelated changes are staged. Keep the comparison report schema and its JSON Schema definition in sync.

## Publish

After review:

1. Commit the release changes and wait for CI to pass on the release commit.
2. Create an annotated tag matching the package version, for example `v0.2.0`.
3. Publish a GitHub release from that tag using the matching changelog section.
4. Publish the npm package from the tagged commit with `npm publish`.
5. Confirm the published version and tarball contents, then add a link to the GitHub release from the project README if needed.

Do not publish a working tree with uncommitted changes. The compare HTML and JSON reports can contain prompts and source code; they are local artifacts and must not be attached to a release without an explicit review.
