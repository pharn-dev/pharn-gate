# AGENTS.md

Instructions for AI coding agents (and humans) working in this repo. They govern all changes.

## What this is

Pharn Guard is a GitHub Action + CLI that checks whether AI coding agents can safely work in a
repo: diff coverage of the change under review, whether the change weakened the tests, committed secrets in
agent configs, hidden prompt injections, risky dependencies, and an inventory of agent setup files. It is
AI-agnostic, with no telemetry. It keeps no state of its own; with `id-token: write` the action fetches an org
policy from pharn.dev and uploads the redacted report there (rule 5).

## Layout

- `packages/core` — pure functions: lcov, Cobertura, JUnit and unified-diff parsing, diff coverage, agent
  setup scan, test-integrity signals, secret, prompt-injection and dependency checks, org policy rules, Report v2
  builder, markdown renderer, config parser. Entry point: `check()` in `src/check.ts`. The test-integrity signals
  are listed once, in `src/signals/registry.ts`: a new signal adds one entry there.
- `packages/cli` — `pharn-guard check` and `pharn-guard test`: reads files, runs git and `python3`, calls core, prints
  output.
- `packages/action` — thin GitHub Action wrapper: inputs, PR diff, sticky comment, job summary, exit code.
- `packages/node-io` — private shared Node I/O for cli and action: git, file reads, directory listing, the
  coverage-file reading loop, the `python3` subprocess that indexes Python test files, and the spawn of the command
  `pharn-guard test` wraps (`runCommand`); `gatherSources()` decides once what the checks read from git (the test,
  config, manifest, agent and changed workflow files, and the JS/TS source modules a change edits next to a JS/TS
  test file, at the merge base and `HEAD`); bundled into their dists.
- `schema/` — JSON Schemas: `report.v2.json` (the report the tools write; `report.v1.json` is the earlier version),
  `policy.v1.json` (the org policy), `upload-meta.v1.json` (the upload's `meta.json`) and `fix-task.v1.json` (the fix
  task pharn-app and pharn-loop write and pharn-loop reads; `docs/fix-task.md`). **Source of truth for all output.**
- `fixtures/` — hand-written lcov files, diffs and golden outputs used by tests.
- `action.yml` — Action metadata; runs `packages/action/dist/index.js`.

## Rules

1. **core is pure: no I/O.** No `fs`, `process`, `child_process`, network, clocks or randomness in
   `packages/core/src`. All I/O lives in `packages/cli`, `packages/action` and `packages/node-io`
   (the Node I/O helpers they share); cli and action gather inputs and pass plain data to core. This is enforced by core's tsconfig (`"types": []`), a Biome
   import ban and `packages/core/test/purity.test.ts`.
2. **`schema/report.v2.json` is the source of truth.** Changing it is a versioned decision. Within
   v2 you may only add optional fields, message codes or setup kinds (and document them: fields and
   setup kinds in the schema, message codes in the code table of `docs/output.md`, which the schema's
   `code` description links to). Never remove, rename or retype a field; never silently break consumers. Update the
   TypeScript types in `packages/core/src/report.ts` to match. Message `code`s are stable API.
3. **Every core change ships with fixture-based tests.** Put inputs in `fixtures/` and assert on
   outputs. Reports produced in tests must be validated against the schema (`expectValidReport`).
4. **Never weaken, skip or delete an existing test to make CI pass.** If a test is wrong, fix it
   and explain why in the PR description. Golden files (`fixtures/golden/*`) change only when the
   output intentionally changes; regenerate with `pnpm test -u` and review the diff.
5. **No network calls except the GitHub API inside the action and the pharn.dev calls named here. No telemetry.**
   The policy GET happens only when the `policy` input is `auto` or `required` and the runner grants an OIDC token
   (`id-token: write`); it is retried once on a network error or a 5xx, and it sends the token and the repository name
   and nothing else, never a file, a diff, a coverage file or a log. `policy: never` and `policy: file:<path>` make no
   call. With `upload: auto` and the same token, the action also sends `POST /api/v1/runs/upload-url`, a `PUT` of the
   redacted `report.json` and `meta.json` to the signed URL the app returns, and `POST /api/v1/runs` (SECURITY.md, Data
   handling); `upload: never` makes none of them. With the `dependencies` mode `lookup` (the input, `.pharn/ci.yml`
   `dependencies.lookup: true`, or an org policy), the action also sends one `GET` per added unscoped package to
   `registry.npmjs.org/<name>`, `api.npmjs.org/downloads/point/last-week/<name>` or `pypi.org/pypi/<name>/json`: the
   package name in the path and nothing else (no token, no repository name); `auto` and `never` make none (SECURITY.md,
   Data handling; THREAT-MODEL row D8). The CLI makes none. The OIDC token itself comes from the runner's GitHub token
   service, and on a partial clone git may fetch missing objects from the remote, in the action and the CLI
   (SECURITY.md, Data handling). No other host is called.
6. **Keep dependencies minimal; justify every new one** in the PR. Direct runtime deps
   today: `@actions/core`, `@actions/github` (action only; bundled into `packages/action/dist` with
   their transitive dependencies) and `typescript5` (core; `npm:typescript@5.9.3`, separate from the
   TypeScript 7 compiler the repo builds with, used only through `createSourceFile` to parse JS/TS test
   and config files and the JS/TS source modules a change edits, never to compile or run them, and inlined into the CLI dist only: the Action ships it
   as the sha256-pinned `packages/action/dist/typescript.js`, loaded on the first parse, and bumping
   `typescript5` means refreshing `packages/action/src/vendored-typescript-pin.ts`; docs/THREAT-MODEL.md
   G1 and residual 19). Parsers (lcov, Cobertura XML, diff, config YAML subset) are hand-written on purpose.
7. **`packages/action/dist` is committed.** Run `pnpm build` before committing any change that
   affects the action (including core). CI fails if dist is stale.

## Repo protection

`main` and `v*` tags are protected by GitHub rulesets (no direct pushes, no force-push, no deletion;
squash-merge only, signed commits, linear history; a PR needs one approval including a code owner).
A PR can merge only when these checks pass: `ci`, `Action pins`, `gitleaks`,
`Analyze (javascript-typescript)`, and the two Socket Security app checks (`Socket Security: Project
Report`, `Socket Security: Pull Request Alerts`). The job names in `.github/workflows/` are a contract
with the ruleset: renaming one blocks every PR until the ruleset is edited to match. Third-party
actions must be pinned to a commit SHA (`scripts/check-action-pins.mjs`). Never weaken the rulesets to
get a change through. The rulesets are kept as code in `.github/rulesets/` (committing them does not
apply them; see its README).

Release tags are exact `vX.Y.Z`, cut by `.github/workflows/release.yml` and never moved or deleted
(`docs/RELEASING.md`). That workflow's job names must not collide with the required check names.
Add a line under **Unreleased** in `CHANGELOG.md` for every user-visible change. A change that adds
parsing of untrusted input, a new place the action writes to, or a new GitHub API call updates
`docs/THREAT-MODEL.md` in the same PR.

## Commands

```bash
pnpm install          # install
pnpm build            # typecheck + build core, bundle cli and action
pnpm test             # vitest (all packages)
pnpm test:coverage    # vitest with lcov output in coverage/
pnpm lint             # biome check + typecheck
pnpm format           # biome autofix
pnpm pharn-guard check   # run the built CLI on this repo
```

## Conventions

- TypeScript strict, ESM, Node 24. Relative imports use `.js` extensions.
- Workspace packages resolve to TypeScript sources via the `source` export condition, so tests
  and typechecks need no prior build.
- Paths in reports are repo-relative with forward slashes.
- Exit codes (CLI): 0 pass/warn, 1 fail, 2 usage or runtime error.
