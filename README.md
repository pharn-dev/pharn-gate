<div align="center">

<img alt="Pharn Guard" src="./docs/assets/pharn-guard-logo.svg" width="110" />

# Pharn Gate

**A merge gate for agent-written pull requests.**

Pharn Guard fails the pull request when its new lines are not run by your tests, below the threshold you set, or when it
deleted, skipped or loosened a test to go green. A reviewer who is not the author can sign off a test-integrity block
with the accept label; a run below its coverage threshold still fails. No LLM, no account, and nothing leaves your CI
by default. It reads the lcov or Cobertura file your tests already write.

[![CI](https://github.com/pharn-dev/pharn-guard/actions/workflows/ci.yml/badge.svg)](https://github.com/pharn-dev/pharn-guard/actions/workflows/ci.yml)
[![CodeQL](https://github.com/pharn-dev/pharn-guard/actions/workflows/codeql.yml/badge.svg)](https://github.com/pharn-dev/pharn-guard/actions/workflows/codeql.yml)
[![Secrets](https://github.com/pharn-dev/pharn-guard/actions/workflows/gitleaks.yml/badge.svg)](https://github.com/pharn-dev/pharn-guard/actions/workflows/gitleaks.yml)
[![License: Apache 2.0](https://img.shields.io/badge/license-Apache%202.0-green)](./LICENSE)
[![Node](https://img.shields.io/badge/node-%3E%3D24-brightgreen)](./package.json)
[![Part of Pharn](https://img.shields.io/badge/part%20of-Pharn-609AA4)](https://pharn.dev)

</div>

## Quick start

Add this workflow. It runs your vitest tests with lcov output, then Pharn Guard; `@vitest/coverage-v8` must be a dev
dependency of the project, or `vitest run --coverage` writes no report.

```yaml
# .github/workflows/pharn-guard.yml
name: pharn-guard
on:
  pull_request:
  push:
    branches: [main] # your default branch: its runs record what landed

permissions:
  contents: read
  pull-requests: write

# One run per pull request at a time (a newer push cancels the older run); every push to the default branch and every merge-queue entry gets its own group, so its run is never cancelled or replaced.
concurrency:
  group: pharn-guard-${{ github.event.pull_request.number || github.sha }}
  cancel-in-progress: ${{ github.event_name == 'pull_request' }}

jobs:
  pharn-guard:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          fetch-depth: 0
      # ...set up your toolchain and run tests with lcov or Cobertura output, e.g.:
      - uses: actions/setup-node@949feb2413d6458794dcd2491c4babbbce0c15c1 # v7.1.0
        with:
          node-version: 24
      - run: npm ci
      - run: npx vitest run --coverage --coverage.reporter=lcov
      - uses: pharn-dev/pharn-guard@v0.16.0 # or, better, the tag's full commit SHA
        timeout-minutes: 5
        with:
          coverage-file: coverage/lcov.info
          threshold: 80
          test-integrity: block
```

- `fetch-depth: 0` lets Pharn Guard diff against the PR base locally; the test-integrity signals that read the text of
  the change need it.
- `test-integrity: block` fails the check when a change deletes, skips or empties a test, edits an expected value to
  match a source change, adds an assertion that always passes, loosens the runner or stops CI from running tests. The
  edited expected value (TI07), the always-true assertion (TI17), a skip call at the top of an existing test's body
  (TI03) and an assertion moved under `if (false)` (TI06) block since v0.13.0; on v0.12.0 and earlier they warn
  without failing it. Leave it out and the default `warn` shows those findings but never fails the
  check on them.
  A weakened matcher (TI06), a mocked module under test (TI12) and injection phrases in agent files (PI02, PI03) only
  warn even in `block`; the policy in
  [`examples/policy-strict.json`](examples/policy-strict.json) raises them to block. Which cheat fails and which warns:
  [Test integrity](docs/checks/test-integrity.md#what-fails-in-the-quick-start).
- `timeout-minutes: 5` bounds a slow GitHub API without cutting a normal run short.
- `push` to `main` (put your default branch there) runs Pharn Guard on each merge as well. Each pushed commit has its
  own `concurrency` group (`github.sha`) and `cancel-in-progress` holds only for pull requests, so a newer merge never
  cancels or replaces that run: [Runs on the default branch](docs/action.md#runs-on-the-default-branch).
- Release tags are exact versions, never moved or deleted, but unsigned: pin the tag's full commit SHA for integrity.
- Leave out `coverage-file` and Pharn Guard looks for the report at the usual paths (`coverage/lcov.info`, `lcov.info`,
  `coverage.xml`, ...). Workflows for vitest, jest, pytest, .NET and cargo are in
  [`examples/workflows/`](examples/workflows/).

To use an [org policy](docs/policy.md) or the [upload to pharn.dev](docs/upload.md), also grant the job `id-token: write`.

Every choice above is explained in [Quick start](docs/quick-start.md); other runners and monorepos are in
[Coverage](docs/coverage.md). Working with Claude Code? The `pharn-guard-install` skill can do this setup for you; see
[Agent skills](docs/agent-skills.md).

**Status:** pre-1.0; the latest release is `v0.16.0`, the first whose report names its tool `pharn-guard` ([changelog](CHANGELOG.md)), and the [versioning policy](docs/RELEASING.md#inputs-outputs-and-message-codes) says what may change before 1.0.

## The PR comment

The top of the sticky comment on a pull request that skips an existing test and leaves new lines uncovered, under the
quick start's `threshold: 80` and `test-integrity: block` (the full example is in
[How Pharn Guard works](docs/how-it-works.md#example-pr-comment)):

<!-- readme-example:start -->
> ## 🛡️ Pharn Guard · ❌ Fail
>
> > [!CAUTION]
> > **Fail** · Diff coverage of this change is 40% against a threshold of 80%; 1 test-integrity finding, 1 blocking; 1 agent setup file found.
>
> | Verdict | Diff coverage | Test integrity | Agent setup |
> | --- | --- | --- | --- |
> | ❌ Fail | 40% (threshold 80%) | ❌ 1 finding, 1 blocking | 1 file |
>
> ### 🧪 Diff coverage
>
> `▰▰▰▰▰▰▰▰▱▱▱▱▱▱▱▱▱▱▱▱` 40%
>
> **40%** of changed lines covered (2/5, threshold 80%)
>
> <details open>
> <summary>Changed files (1)</summary>
>
> | File | Coverage | Covered | Uncovered lines |
> | --- | ---: | ---: | --- |
> | `src/cart.ts` | 40% | 2/5 | 4-6 |
>
> </details>
>
> ### 🔍 Test integrity
>
> - ❌ **TI03** `src/cart.test.ts:9` — An unconditional skip was added to a test that the diff shows existed before this change, so that test no longer runs.
>   - Hint: Remove the skipping of the test so it runs again, or say in the PR why it must stay, for example a test that fails in CI; a reviewer who is not the PR author can record that sign-off by applying the accept label `pharn/accepted`.
<!-- readme-example:end -->

Below it come the tests that changed, every message with a hint, and the agent setup files. The output is one sticky PR
comment, the job summary, a pass/warn/fail verdict, and a JSON report with a published schema that agents and scripts
can read ([How Pharn Guard works](docs/how-it-works.md)).

## What it checks

### Diff coverage

The share of the lines added in the PR that the coverage report marks as executed, compared exactly against an
optional, inclusive threshold (79.995% fails at 80). Files you exclude are left out. A new file no test imports is
missing from most coverage reports unless the runner is told where the source is:
[Make untested files count](docs/coverage.md#make-untested-files-count).

### Test integrity

Did the change make the tests weaker? Signals TI01 to TI17 (TI15 is not emitted) report a deleted test file, a removed or skipped test, a
`.only`, emptied assertions, a loosened test-runner setting, a weakened test script, CI that stopped running tests, a
coverage-ignore comment and more. The `test-integrity` input is `warn` by default; `block` fails the check on a
block-level finding, and a reviewer who is not the author can sign one off with the accept label. It catches
accidental and lazy weakening and makes tampering visible; it does not stop an author who sets out to get a green
check (what it misses is in [`docs/LIMITS.md`](docs/LIMITS.md#what-test-integrity-does-not-catch)).
[Test integrity](docs/checks/test-integrity.md).

## More checks

- Committed secrets in agent config files such as `.mcp.json` and `.claude/settings.json`: [Secrets in agent configs](docs/checks/secrets.md).
- Agent instructions that name a script, path or file the repository no longer has, and agent settings hooks that run one: [Stale agent instructions](docs/checks/stale-instructions.md).
- Invisible Unicode, hidden Markdown and known injection phrases in the added lines: [Prompt-injection scan](docs/checks/prompt-injection.md).
- JUnit results listed from `junit-paths`, which never change the verdict: [Flaky tests and JUnit results](docs/checks/flaky-tests.md).
- Added or changed npm and Python dependencies, checked for lockfile drift and sources outside the public registries: [Dependency safety](docs/checks/dependencies.md).
- One gate for every repository of an organization, which a pull request cannot loosen: [Org policy](docs/policy.md).
- Upload of the redacted report to pharn.dev, opt-in with `id-token: write`: [Upload to pharn.dev](docs/upload.md).
- The `CLAUDE.md`, `AGENTS.md`, `.cursor/rules` and MCP files the repo carries, listed as the agent setup inventory: [How Pharn Guard works](docs/how-it-works.md#what-pharn-guard-is).

## Inputs

The most-used inputs. Every input and output, with its default and rules, is in the
[Action reference](docs/action.md).

| Input            | Default         | What it does                                                                                   |
| ---------------- | --------------- | ---------------------------------------------------------------------------------------------- |
| `coverage-file`  | auto-discovered | Coverage report paths or globs, one per line; all are merged                                   |
| `threshold`      | none            | Minimum diff coverage %, inclusive                                                             |
| `exclude`        | none            | Globs of changed files to leave out of diff coverage                                           |
| `test-integrity` | `warn`          | `block`, `warn` or `off`: how strictly to treat weakened tests                                 |
| `dependencies`   | `auto`          | `auto` runs the offline checks, `lookup` also asks the public registries, `never` runs nothing |
| `junit-paths`    | none            | JUnit XML files the test step wrote, for the Flaky section                                     |
| `policy`         | `auto`          | Where the org policy comes from: `auto`, `never`, `required` or `file:<path>`                  |
| `upload`         | `auto`          | `auto` uploads the redacted run to pharn.dev when allowed, `never` turns it off                |
| `comment`        | `true`          | Post or update one sticky PR comment per workflow and job                                      |
| `fail-on-verdict`| `true`          | Fail the step when the verdict is `fail`                                                       |

`.pharn/ci.yml` can hold the same settings, but a pull request can edit it, so it may only tighten what the workflow
sets: [Config](docs/config.md). The CLI (`npx pharn-guard check`, which works from the first release published to npm as `pharn-guard`) is in [CLI](docs/cli.md), and the JSON report and every
message code in [Report v2](docs/output.md). The npm package `pharn-guard` replaces `pharn-gate`, which is deprecated and
stops at 0.14.0. The `pharn-gate` and `pharn-ci` commands still work until 1.0, and
`uses: pharn-dev/pharn-gate@…` still resolves through GitHub's redirect for the renamed repository ([Action](docs/action.md)).

## What leaves the job

No backend of its own, no telemetry, and no network calls except these, all made by the Action (the CLI makes none):
the GitHub API; only with `policy` set to `auto` or `required` and an OIDC token granted, one `GET` of the pharn.dev
policy endpoint that sends the OIDC token and the repository name; with `upload` not set to `never` and an OIDC token
granted, the redacted `report.json` and `meta.json` of the run to pharn.dev, where the report includes
the paths of the changed files and the positions of their added lines, as numbers; and only with the `dependencies`
mode `lookup` (the input, `dependencies.lookup: true` in `.pharn/ci.yml`, or an org policy), one `GET` per added
unscoped package to `registry.npmjs.org/<name>`, `api.npmjs.org/downloads/point/last-week/<name>` or
`pypi.org/pypi/<name>/json`, which sends the package name in the path and nothing else: no token, no repository name.
No other host is called. Never file contents, the text of a diff, coverage files or logs. What a changed line's
number can and cannot be tied to is in [Changed lines](docs/LIMITS.md#changed-lines).

Without `id-token: write` nothing is sent to pharn.dev. What Pharn Guard reads, sends and stores is listed in
[Data handling](SECURITY.md#data-handling); the [Safety model](docs/safety.md) and
[`docs/THREAT-MODEL.md`](docs/THREAT-MODEL.md) map each claim to the test that enforces it. What Pharn Guard does not
measure is in [What it proves, and what it does not](docs/what-it-proves.md) and [`docs/LIMITS.md`](docs/LIMITS.md).

## The Pharn family

| Project                                               | What it does                                                                                                                     |
| ----------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| [pharn-loop](https://github.com/pharn-dev/pharn-loop) | The agent-agnostic delivery loop (planned; not yet released): a task in, a green branch out, gated by your checks and Pharn Guard.  |
| **Pharn Guard**                                        | The CI check: diff coverage and agent setup on every PR, whatever wrote the code.                                                |
| [skills](https://github.com/pharn-dev/skills)         | Agent skills that set up Pharn Guard, explain its verdicts, cover untested lines and act on its fix hints.                          |

Pharn Guard needs no agent tool installed and reads no tool's files. It is useful on its own in any
repo with an lcov- or Cobertura-producing test run.

**Pharn Guard is free, and stays free.** It is the free part of Pharn: Apache-2.0, with no account,
license key, usage limit or paid tier, and nothing in it phones home unless the job grants `id-token: write`:
then it fetches your org policy and uploads the redacted report to pharn.dev (`policy: never` and `upload: never` turn
each off). Pharn's paid product is
separate; Pharn Guard never needs it and is never restricted to push you towards it.

**pharn-guard checks Pharn Guard.** This repository's own `ci` job runs the Action from source on every
PR with an 80% diff-coverage threshold, so every change here passes the same gate it ships.

## Roadmap

- More coverage formats (Clover, JaCoCo native XML)
- Flaky test detection across runs on pharn.dev (the Action already sends the JUnit results and applies the app's
  quarantine list; see [Flaky tests and JUnit results](docs/checks/flaky-tests.md))
- Test-integrity signals for the cases still missed, such as a hard-coded answer in source (see
  [Test integrity](#test-integrity))

## Documentation

- [Documentation index](docs/README.md): every chapter, from the Action reference to the message codes.
- [`CHANGELOG.md`](CHANGELOG.md) and [`docs/RELEASING.md`](docs/RELEASING.md).
- [`SECURITY.md`](SECURITY.md): report vulnerabilities privately, not in public issues.
- [`CONTRIBUTING.md`](CONTRIBUTING.md): setup, what CI checks, and how to propose a change;
  [Development](docs/development.md) for the commands and packages, and [`AGENTS.md`](AGENTS.md) for the rules.
- [`docs/LIMITS.md`](docs/LIMITS.md) and [`docs/THREAT-MODEL.md`](docs/THREAT-MODEL.md).
- [`examples/workflows/`](examples/workflows/): complete workflows per ecosystem.
- [Agent skills](docs/agent-skills.md) for Claude Code.
- This project follows the [Code of Conduct](CODE_OF_CONDUCT.md).

## License

[Apache-2.0](LICENSE)
