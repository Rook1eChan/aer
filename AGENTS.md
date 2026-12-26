# Development Rules

## Lecture Archive

- `docs/lecture/` contains archived course material: lessons, `BUILD_PLAN.md`, `LEARNING_PLAN.md`, `SOURCE_COVERAGE.md`, and `LECTURE_AGENTS.md`.
- Do not modify files in `docs/lecture/` unless the user explicitly asks.
- `docs/RELEASE.md` is project documentation and stays outside the archive.

## Conversational Style

- Keep answers short and concise
- No emojis in commits, issues, PR comments, or code
- No fluff or cheerful filler text (e.g., "Thanks @user" not "Thanks so much @user!")
- Technical prose only, be direct
- Use concise, clear, simple language. Define unavoidable jargon before using it.
- Explain non-trivial designs and problems as: problem, concrete example or short trace, then solution. State why the solution is necessary and distinguish it from optional complexity.
- Prefer concrete behavior and small illustrations over abstract summaries, dense terminology, or unexplained lists of changes.
- When the user asks a question, answer it first before making edits or running implementation commands.
- When responding to user feedback or an analysis, explicitly say whether you agree or disagree before saying what you changed.

## Code Quality

- Read files in full before wide-ranging changes, before editing files you have not fully inspected, and when asked to investigate or audit. Do not rely on search snippets for broad changes.
- No `any` unless absolutely necessary.
- Inline single-line helpers that have only one call site.
- Check node_modules for external API types; don't guess.
- **No inline imports** (`await import()`, `import("pkg").Type`, dynamic type imports). Top-level imports only.
- Never remove or downgrade code to fix type errors from outdated deps; upgrade the dep instead.
- Use only erasable TypeScript syntax (Node strip-only mode) in code checked by the root config (`packages/*/src`, `packages/*/test`, `packages/*/examples`): no parameter properties, `enum`, `namespace`/`module`, `import =`, `export =`, or other constructs needing JS emit. Use explicit fields with constructor assignments.
- Always ask before removing functionality or code that appears intentional.
- Do not preserve backward compatibility unless the user asks for it.
- Never hardcode key checks (e.g. `matchesKey(keyData, "ctrl+x")`). Add defaults to `DEFAULT_EDITOR_KEYBINDINGS` or `DEFAULT_APP_KEYBINDINGS` so they stay configurable.
- Never modify `packages/llm/src/models.generated.ts` directly; update `packages/llm/scripts/generate-models.ts` instead, then regenerate. Including the resulting `models.generated.ts` diff is always OK, even if regeneration includes unrelated upstream model metadata changes.

## Git

Message format: `{feat,fix,docs}[(llm,tui,agent,harness,eval)]: <commit message> (optionally multiple lines)`. Message is informative and concise.

Rules:

- Do not automatically commit or push. Only execute when the user explicitly requests it.
- Before pushing, check the keys, tokens, personal information and irrelevant files.
- Prohibit `git push --force`, rewriting the remote history, `git reset --hard`, and `git clean -fd`.
- For remote conflicts, report them first and provide a solution; do not forcibly overwrite.
- After `git push`, track the result of the push. If it failed, check the reason for the failure and report it to the user, then wait for the user's instructions.

## Changelog

Location: `packages/*/CHANGELOG.md` (one per package).

Sections under `## [Unreleased]`: `### Breaking Changes` (API changes requiring migration), `### Added`, `### Changed`, `### Fixed`, `### Removed`.

Rules:

- All new entries go under `## [Unreleased]`. Read the full section first and append to existing subsections; never duplicate them.
- Released version sections (e.g. `## [0.12.2]`) are immutable; never modify them.
- Do not create changelog entries when working on a branch other than `main` or pull request
- Every commit that changes a package's code or behavior must add an entry to that package's `[Unreleased]` section in the same commit.
- After committing, report the commit hash and a concise summary of the change.

## Releasing

**Lockstep versioning**: all public packages share one version; every release updates them together. `patch` = fixes + additions, `minor` = breaking changes. Use `major` only when the user explicitly requests it.

The agent must audit changelogs as part of every release before bumping the version.

1. **Audit changelogs**: run from the repository root.
   - Find the last release tag: `git tag --sort=-version:refname | head -1`.
   - List commits since that tag: `git log <tag>..HEAD --oneline`.
   - Read the `[Unreleased]` section of every `packages/*/CHANGELOG.md`.
   - For each commit, check whether it affects a package and has a changelog entry. Skip changelog-only commits, docs-only changes, release housekeeping, and generated model catalog changes unless the commit includes an intentional user-facing change in non-generated source or docs.
   - Use `git show <hash> --stat` to determine affected packages.
   - Verify a changelog entry exists in each affected package. Add missing entries directly under the appropriate existing `[Unreleased]` subsection; never duplicate existing entries.
   - Changes in `llm`, `agent`, or `tui` that affect end users should also be reflected in the user-facing `harness` changelog.
   - Do not proceed until every commit since the last tag is accounted for. Report in the final response which entries were added or corrected.

2. **Local release smoke test**: build an unpublished release and verify it outside the repository:
   ```bash
   npm run release:local -- --out /tmp/aer-local-release --force --skip-test
   /tmp/aer-local-release/node/node_modules/.bin/aer --version
   /tmp/aer-local-release/node/node_modules/.bin/aer --help
   ```
   `--skip-test` (or `AER_RELEASE_SKIP_TESTS=1`) is the default for release preparation because the full test suite is run by the CI release workflow. Only omit it when the machine has sufficient resources and you explicitly want to run full tests locally; never retry a local full test run that crashes or gets killed for resource reasons. Confirm the isolated CLI reports the current version and starts. If provider credentials are configured, also run one real prompt; treat failures as release blockers unless the user explicitly accepts them.

3. **Run the release script**:
   ```bash
   AER_RELEASE_SKIP_TESTS=1 node scripts/release.mjs patch
   AER_RELEASE_SKIP_TESTS=1 node scripts/release.mjs minor --push
   AER_RELEASE_SKIP_TESTS=1 node scripts/release.mjs x.y.z
   ```
   The script bumps all public package versions, updates changelogs, regenerates model data and shrinkwrap, runs `check`, `build:offline`, `test` (skipped when `AER_RELEASE_SKIP_TESTS=1`), and package-install smoke, commits `Release vX.Y.Z`, tags `vX.Y.Z`, adds the next `[Unreleased]` sections, and commits them again. It does not push or publish by itself. Without `--push` it leaves the commits and tag local for review; use `--push` only after the user requests the release/push. An explicit `x.y.z` must be greater than the current version. Do not rerun the release script after the tag has been pushed. Full tests are verified authoritatively by the CI release workflow `verify` job; do not run or retry the full local test suite on resource-constrained machines.

4. **CI release**: pushing the `vX.Y.Z` tag starts `.github/workflows/release.yml`. `verify` runs build, check, tests, and builds the Linux archive, `SHA256SUMS`, and `install.sh`; `publish-npm` publishes all public packages with trusted publishing and provenance, skipping versions that are already published; `release` downloads the assets and creates the GitHub Release after npm succeeds. Report the workflow result, npm packages, and release URL. If the npm packages do not exist yet, follow the one-time local bootstrap in `docs/RELEASE.md` section 0.3: enable npm 2FA, use npm 11+ to publish the four packages with `npm publish --access public --ignore-scripts --auth-type=web` in dependency order, wait until `npm view` returns the real version for all four packages, then configure trusted publishers and the `npm-publish` environment before pushing the tag. Do not use `node scripts/publish.mjs` for the first local publish because its `--provenance` flag requires CI OIDC.

5. **If CI fails**: inspect the failed job and rerun the failed workflow or job after fixing the cause. Do not rerun `scripts/release.mjs` for the same version, and never force-push or retag. Report the failure and wait for the user's decision before touching an already-pushed tag.

## GitHub connection

- Prefer the authenticated `gh` CLI and GitHub API (`gh api`, `gh repo`, `gh run`) for repository, ref, tag, and workflow operations.
- GitHub HTTPS operations may fail with HTTP/2 framing errors, TLS resets, timeouts, or a hanging credential helper. Retry first; if `git push` fails, use `git -c http.version=HTTP/1.1 push origin <ref>`.
- If `git push` still cannot update a ref or tag, use the GitHub API instead:
  - delete a tag: `gh api -X DELETE repos/<owner>/<repo>/git/refs/tags/<tag>`
  - create a tag: `gh api --method POST repos/<owner>/<repo>/git/refs -f ref=refs/tags/<tag> -f sha=<commit>`
- If clone/fetch is needed, `https://gh-proxy.com/https://github.com/<owner>/<repo>.git` may be used as a fallback; pushes still need credentials and should retry direct access or use the API for ref updates.
