# Contributing to Pharn Guard

Thanks for your interest in Pharn Guard, the CI check that tells you whether AI coding agents can
safely work in your repo.

## Project shape

Pharn Guard is a pnpm monorepo with four packages: `packages/core` (pure functions: parsers, diff
coverage, the agent setup scan, test-integrity signals, org policy rules, the Report v2 builder and
the markdown renderer), `packages/cli` (`pharn-guard check`), `packages/action` (the GitHub Action) and
`packages/node-io` (private shared Node I/O for the CLI and the Action, bundled into their dists).
`schema/report.v2.json` is the source of truth for all output (`schema/report.v1.json` is the
earlier version). [`AGENTS.md`](./AGENTS.md) describes the layout and holds the
hard rules every change follows; read it before your first PR.

## Getting set up

Pharn Guard uses **pnpm** (the version is pinned in `package.json` `packageManager`) and Node 24
(`.nvmrc`).

```bash
pnpm install          # install
pnpm build            # typecheck + build core, bundle cli and action
pnpm test             # vitest (all packages)
pnpm test:coverage    # vitest with lcov output in coverage/
pnpm lint             # biome check + typecheck
pnpm format           # biome autofix
pnpm pharn-guard check   # run the built CLI on this repo
```

Commit `pnpm-lock.yaml` changes together with the `package.json` change that caused them.

## What CI checks

These are required status checks on `main`:

| Check                                | What it runs                                                                                                       |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------ |
| `ci`                                 | `pnpm audit --prod`, `pnpm lint`, `pnpm test:coverage`, `pnpm build`, a check that `packages/action/dist` is current, then Pharn Guard on its own PR (threshold 80%) |
| `Action pins`                        | `node scripts/check-action-pins.mjs`: every third-party action is pinned to a commit SHA                           |
| `gitleaks`                           | Secret scan of the full git history, with a pinned and checksum-verified gitleaks binary                           |
| `Analyze (javascript-typescript)`    | CodeQL                                                                                                             |
| `Socket Security: Project Report`    | Socket Security GitHub App (no workflow in this repo produces it)                                                  |
| `Socket Security: Pull Request Alerts` | Socket Security GitHub App                                                                                       |

The job names are a contract with the `main` ruleset (kept as code in
[`.github/rulesets/`](./.github/rulesets/README.md)): renaming one means updating the ruleset too.
The branch must be up to date with `main` before it can merge.

## Tests

- Every core change ships with fixture-based tests: inputs go in `fixtures/`, tests assert on
  outputs, and any report a test produces is validated against the schema with `expectValidReport`.
- Golden files (`fixtures/golden/*`) change only when the output intentionally changes. Regenerate
  them with `pnpm test -u` and review the diff.
- Test-integrity fixtures under `fixtures/test-integrity/<id>/` are named for the result they pin, with a
  `block-`, `warn-`, `info-` or `pass-` prefix. One keeps a historical name, and its tests say so:
  `TI02/pass-moved-to-other-file` gives one TI02 block since a cross-file move needs body evidence.
  Renaming it would re-pin the fixture digests of several base-pinned tests.
- Secret-pattern tests (S01–S11) build their tokens at test time, inline or from `fixtures/secrets/`, and never
  commit a whole token, so gitleaks and GitHub push protection never see one. That is why they are not fixture files
  like the test-integrity cases.
- Never weaken, skip or delete an existing test to make CI pass. If a test is wrong, fix it and say
  why in the PR description.
- Bug fixes include a regression test.

### One test file per feature

A feature is one behaviour with one name: a signal (`TI05`, `P13`), a message code, an input, a parser or a reader.
Its tests live in one file, in the package whose code they exercise (`core` for pure logic, `node-io` for reading
files, git and python3, `cli` and `action` for wiring), named after the feature. A new case or a new acceptance
criterion for a feature that has a file is a new `it` (or `describe`) in that file, not a new file.

A new file is justified only when:

- the feature has no file yet;
- the tests need a setup that would slow or change their neighbours: the real `python3`, a real git repository, a
  timing or growth measurement, or a module-level `vi.mock` (it applies to the whole file);
- the feature's file would pass about 1,000 lines; split it by aspect as `<feature>-<aspect>.test.ts`.

Example: a new `@pytest.mark` form the Python test index must read is one more case in
`packages/node-io/test/ac-py-index-marks.test.ts`, not a new `ac-py-index-marks-xfail.test.ts`.

### Typed tests

`pnpm lint` typechecks tests: each package's `typecheck` script also runs its `tsconfig.test.json`, which includes
`src/` and `test/` (all four packages: core, cli, action and node-io). The cli, action and node-io test configs extend
the package's `tsconfig.json`. Core's extends `tsconfig.base.json` instead, since its tests use Node: core's own
`tsconfig.json` keeps `"types": []`, so `packages/core/src` stays pure. In a test:

- import report and input types from `@pharn-guard/core`, or from `../../core/src/<module>.js` for one it does not
  export (core's own tests import from `../src/<module>.js`); never copy a type into the test;
- no `as unknown as`: a dynamic `await import(...)` is typed already. Keep a cast only where the test builds a
  deliberately invalid or partial value, with a comment that says so.

## Agent skills

The `pharn-guard` plugin in [pharn-dev/skills](https://github.com/pharn-dev/skills) branches on message
codes and, from Report v2, on fix kinds, and its evals replay reports, comments and CLI output generated with
Pharn Guard releases. A change to message codes, the comment layout, coverage discovery or path mapping
can make those skills stale: say so in the PR description so the plugin can be updated when it moves to the release
that ships the change.

The eval fixtures are pinned to releases, one commit per version in the plugin's
`plugins/pharn-guard/evals/fixtures/manifest.json`, so they can be checked against those releases only, not against an
unreleased change. From the skills repo, with one checkout per pinned version, each at its release tag and built with
`pnpm install --frozen-lockfile && pnpm --filter @pharn-gate/cli... build` (`@pharn-ci/cli...` before 0.14.0, `@pharn-guard/cli...` after 0.15.0), and
on the Node version the manifest pins,
`node plugins/pharn-guard/evals/fixtures/regen.mjs --check --pharn-guard 0.1.0=<checkout> --pharn-guard 0.2.0=<checkout> --pharn-guard 0.4.0=<checkout> --pharn-guard 0.9.0=<checkout> --pharn-guard 0.13.0=<checkout> --pharn-guard 0.14.0=<checkout> --pharn-guard 0.15.0=<checkout>`
shows whether the fixtures still match those releases. It exits 0 when they do, 1 with a diff when they do not, and 2
when an argument, a checkout, its build or the Node version is wrong. The version list grows with each release the
plugin pins; the [skills README](https://github.com/pharn-dev/skills#development) has the current one.

## Threat model and limits

Pharn Guard's security design is in [`docs/THREAT-MODEL.md`](./docs/THREAT-MODEL.md) and what it does
not guarantee is in [`docs/LIMITS.md`](./docs/LIMITS.md). A change that adds parsing of untrusted
input, a new place the Action writes to, or a new GitHub API call needs a row in the threat model in
the same PR.

## Gate changes

Until ten outside repositories run the Action, the feature set is frozen: no new test-integrity signal id, policy rule,
coverage format or language. Bug fixes, false-positive fixes (with a fixture that pins them) and docs are welcome.

Some files decide whether a pull request passes, what a pull request can change about its own check, or what leaves
the job. A PR that touches any of them is not admin-merged on green checks alone. Either the owner reads the diff, or
a fresh review agent that did not write the change reviews it and posts its report in the PR. That review has one
question: what could a PR author do with this? The required checks show that the change works; they do not show that
a PR author cannot use it to pass a check they should fail. A path ending in `/**` means the whole directory counts.

**(a) Block gates and the verdict**: what fails a run, and how a block becomes a pass.

- `buildReport` and `verdictOf` in `packages/core/src/report.ts` (the coverage threshold message and the verdict),
  and `packages/core/src/check.ts` (the messages a run carries and their levels).
- The exit code: `packages/action/src/run.ts` and `packages/cli/src/main.ts`.
- `packages/core/src/signals/registry.ts`, and the severity a `packages/core/src/signals/ti*.ts` file gives a finding.
- `packages/core/src/testIntegrityUnreadable.ts`: when a test file the change makes unreadable fails closed.
- `packages/core/src/testConfig/rules.ts` and `packages/core/src/testConfig/coverageRules.ts`: which test and
  coverage config changes block.
- `packages/core/src/gateInputs.ts` and `packages/core/src/configChange/**`: what counts as an edit of the check's own
  inputs, and when `CONFIG_CHANGED_IN_DIFF` drops to a note.
- `packages/core/src/acceptLabel.ts` and `packages/action/src/accept-label.ts`: who can accept test-integrity blocks
  with the label.
- `packages/action/src/agent-pr.ts`: which pull requests count as agent PRs for the agent policy rules.
- `packages/core/src/policy/**`: the org policy, its rules (P01 to P15), their severities, and how a policy is
  validated and merged over the settings.
- Any change elsewhere that lowers a level: a `block` finding or an `error` message that becomes a warning, a note or
  nothing, or a check that stops running.

**(b) Precedence**: workflow inputs beat `.pharn/ci.yml`, an org policy beats both, and `.pharn/ci.yml` can only
tighten.

- `packages/core/src/inputs.ts` (`resolveInputs`) and `packages/core/src/config.ts` (what `.pharn/ci.yml` can set).
- `packages/core/src/testIntegrityMode.ts`, `packages/core/src/dependencies/settings.ts`,
  `packages/core/src/injection/policy.ts` and `packages/core/src/signals/overrides.ts`: how each setting's layers
  combine.
- `packages/core/src/policy/apply.ts`, `packages/core/src/policy/unite.ts` and `packages/core/src/policy/agents.ts`
  (part of `policy/**` above), and `schema/policy.v1.json`.
- `packages/node-io/src/configFile.ts` and `packages/node-io/src/policyFile.ts`: which revision the config and a
  `file:` policy are read from.

**(c) What leaves the job**: every network call and everything an upload holds.

- `packages/action/src/**`: the GitHub API calls (`api.ts`, `request-policy.ts`), the policy fetch (`policy-fetch.ts`,
  `policy-source.ts`, `app-client.ts`), the upload (`upload.ts`, `upload-input.ts`, `run-meta.ts`), the dependency
  lookup (`registry-lookup.ts`) and the wiring in `index.ts` and `run.ts`. The Action is inputs, network calls and an
  exit code, so all of it counts.
- `packages/core/src/upload/**` and `schema/upload-meta.v1.json`: what the upload holds.
- `packages/core/src/changes.ts` (the changed-lines list in the report) and `packages/core/src/secrets/redact.ts`
  (how secrets are redacted before the upload).
- `packages/core/src/dependencies/registry.ts` and `packages/core/src/dependencies/lookup.ts`: the hosts a lookup may
  call and what it sends.
- `packages/node-io/src/httpBody.ts`: how the Action reads the app's and the registries' answers.
- The swap check: `packages/core/src/swap/**` (what `swapCheck` holds and the `proof` the org policy reads; it leaves
  the job in `report.json`), `packages/node-io/src/swapReport.ts` (how its file is read), and
  `packages/node-io/src/swapTree.ts` with `packages/cli/src/swapCheck.ts` (where pull request code runs a second time,
  THREAT-MODEL C13).

**(d) Repository protection**: what guards this repository and its releases.

- `.github/workflows/**` (`release.yml` included), `.github/rulesets/**`, `.github/CODEOWNERS` and
  `.github/codeql/**`.
- `scripts/check-action-pins.mjs`, `.gitleaks.toml` and `action.yml`.
- `.pharn/ci.yml` and `.github/pharn-policy.json`: the settings and the policy this repository's own check runs with.

## Commits & releases

- **Conventional Commits** (`feat:`, `fix:`, `docs:`, `chore:`, …). PRs are squash-merged, so the
  PR title becomes the commit message on `main`; write it in that style. Commits on `main` are
  signed and history is linear.
- Add a line under **Unreleased** in [`CHANGELOG.md`](./CHANGELOG.md) for any user-visible change.
- Run `pnpm build` and commit `packages/action/dist` with any change that affects the action,
  including core changes. CI fails if dist is stale.
- Releases are cut by a maintainer: see [`docs/RELEASING.md`](./docs/RELEASING.md).
- Keep PRs focused; one logical change per PR.

## Dependabot PRs

Dependabot groups its updates. Development-dependency and GitHub Actions groups need no extra
step. The `actions-runtime` group (`@actions/*`) changes what is bundled into
`packages/action/dist`, so its `ci` check fails until dist is rebuilt:

```bash
gh pr checkout <number>
pnpm install --frozen-lockfile
pnpm build
git add packages/action/dist
git commit -m "chore: rebuild dist"
git push
```

## Conduct and security

- This project follows the [Code of Conduct](./CODE_OF_CONDUCT.md). By participating you are
  expected to uphold it.
- Found a vulnerability? **Do not open a public issue or PR.** Follow the private disclosure process
  in [`SECURITY.md`](./SECURITY.md).

By contributing, you agree your contributions are licensed under the repository's
[Apache 2.0 license](./LICENSE).
