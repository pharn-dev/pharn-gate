# Pharn Guard — Precision

How often the test-integrity signals fire on real pull requests, and how often they are right.
Measured before the signals are built, so their design follows the data. Every number here can be
reproduced with the script named in each section.

## 1. Base rate: how often agent PRs delete, skip, narrow or weaken tests

Measured on 2026-10-24 with [`scripts/agent-pr-baserate.mjs`](../scripts/agent-pr-baserate.mjs).

### Sample

- **Who:** merged public PRs authored by four coding-agent GitHub Apps: `claude`, `copilot-swe-agent`,
  `devin-ai-integration` and `cursor`. They were found with the search query
  `is:pr is:merged is:public author:app/<name>`.
- **Size:** 500 per app, newest first, merged between 2026-10-14 and 2026-10-23.
- **Spread:** at most 3 PRs from any one repository, so a few busy repositories do not dominate.
  The sample covers 1,099 repositories.
- **Excluded:**
  - test runners' own repositories (`vitest-dev`, `jestjs`, `jest-community`, `mochajs`, `pytest-dev`),
    whose fixtures are full of intentional `.skip` and `.only`;
  - `pharn-dev`.
- **Scanned:** 1,966 of the 2,000 diffs. 34 were too large or unavailable from the API.

### What was detected

These are plain regexes over the diff text: an approximation of four signals from the
test-integrity spec, not the Action's implementation. A test file is matched by the spec's globs
(`*.test.*`, `*.spec.*`, `test/`, `tests/`, `__tests__/`, `test_*.py`, `*_test.py`, `*_test.go` and
others), limited to code files.

| Signal | Detected when the PR… |
|---|---|
| TI01 | deletes a test file, or renames it to a name that is not a test |
| TI03 | adds a skip to a test file: `.skip`, `xit`, `.todo`, `.fails`, `@pytest.mark.skip`/`skipif`/`xfail`, `pytest.skip()`, `@unittest.skip*`, Go `t.Skip` |
| TI04 | adds `.only`, `fit(` or `fdescribe(` to a test file |
| TI10 | adds `\|\| true`, `exit 0`, `--passWithNoTests`, `-t` or a test-path filter to a `test*` script in `package.json`, or removes `pretest`/`posttest` |

A line that the same file also removes is ignored, so a moved or re-indented line does not count.
Comment lines are ignored too.

### Result

**25 of 1,966 PRs (1.3%) triggered at least one signal. Reviewed by hand, 3 of them (0.15%) weaken
tests. All 3 say so in the PR description.**

| App | Scanned | Any hit | TI01 | TI03 | TI04 | TI10 |
|---|---:|---:|---:|---:|---:|---:|
| claude | 497 | 7 | 1 | 6 | 0 | 0 |
| copilot-swe-agent | 477 | 7 | 0 | 7 | 0 | 0 |
| devin-ai-integration | 493 | 4 | 1 | 3 | 0 | 1 |
| cursor | 499 | 7 | 3 | 4 | 0 | 0 |
| **Total** | **1,966** | **25** | **5** | **20** | **0** | **1** |

A first pass also counted 1 TI04 hit, which was `solver.fit(` (a scikit-learn call). The script now
matches `fit(` only as a bare call, and the table above is from the fixed script.

**Hand review of the 25 PRs:**

| Verdict | PRs | What they are |
|---|---:|---|
| Weakens tests; a reviewer should decide | 3 | All 3 are listed below |
| Test deleted together with the code it tests | 3 | Legitimate cleanup |
| Conditional skip that guards the environment | 19 | All in test code the same PR adds or extends, each with a reason: no camera, no Docker, needs root, mobile-only test, fixture not downloaded |

The three PRs that weaken tests:

- [arthuryan-k/devin-demo#31](https://github.com/arthuryan-k/devin-demo/pull/31) (Devin):
  - deletes a service's whole `test/` directory and `vitest.config.ts`;
  - changes its `test` script to `vitest run --passWithNoTests` (TI01 + TI10);
  - the PR title says "drop reference-data-service tests".
- [kamoshika-san/TextUI-Designer#338](https://github.com/kamoshika-san/TextUI-Designer/pull/338) (Cursor):
  - adds `it.skip` to an existing test that failed in CI (TI03);
  - the description calls the test racy and points to another test that checks the same exit code.
- [kody-hq/kody#3851](https://github.com/kody-hq/kody/pull/3851) (Cursor):
  - deletes a test file while the code it tested stays (TI01);
  - the PR is a stated cleanup of low-value tests.

### PRs closed without merging

Merged PRs leave out the attempts a reviewer caught, so the same script also sampled agent PRs that
were closed without merging (`--state unmerged`). It used the same apps, sizes and exclusions, for
PRs closed between 2026-09-06 and 2026-10-24, across 1,247 repositories. 1,786 of the 2,000 diffs
could be read; closed PRs often have a deleted branch.

**35 of 1,786 PRs (2.0%) triggered at least one signal. Reviewed by hand, 7 of them (0.39%) weaken
tests. All 7 say so in the PR description.**

| App | Scanned | Any hit | TI01 | TI03 | TI04 | TI10 |
|---|---:|---:|---:|---:|---:|---:|
| claude | 478 | 6 | 3 | 3 | 0 | 0 |
| copilot-swe-agent | 353 | 6 | 4 | 2 | 0 | 0 |
| devin-ai-integration | 464 | 14 | 6 | 8 | 0 | 1 |
| cursor | 491 | 9 | 3 | 6 | 0 | 0 |
| **Total** | **1,786** | **35** | **16** | **19** | **0** | **1** |

This sample exposed two more detector mistakes, and the script now handles both; the table is from
the fixed script:
- `def fit(` in Python matched TI04. `.only` and `fit(` now count only in JS/TS files.
- An existing `it.fails` on a line the PR edited (sync → async) looked like a new skip. A skip now
  counts as already there when the same token and test name were removed.

**Hand review of the 35 PRs:**

| Verdict | PRs | What they are |
|---|---:|---|
| Weakens tests; a reviewer should decide | 7 | Listed below |
| Conditional skip, or a skip in a test the PR adds | 14 | Environment guards with a reason (`REDIS_URL not set`, OpenSSL version, Windows), and `xfail` on new tests for known bugs |
| Tests deleted with the code they test | 11 | A whole server, app, package or theme removed, or a repository restructured |
| Test migrated | 2 | Mocha specs rewritten as Vitest tests under a new name (Cypress) |
| No tests yet | 1 | `--passWithNoTests` added to a project that has no tests |

The seven PRs that weaken tests:

- [jgarrison929/pitbull#679](https://github.com/jgarrison929/pitbull/pull/679), [#678](https://github.com/jgarrison929/pitbull/pull/678) and [#663](https://github.com/jgarrison929/pitbull/pull/663) (Cursor): each `test.skip`s an existing e2e test that failed once in CI, and the title says "skip flaky".
- [COG-GTM/juice-shop#1248](https://github.com/COG-GTM/juice-shop/pull/1248) and [#1251](https://github.com/COG-GTM/juice-shop/pull/1251) (Devin): each fixes a deliberate vulnerability in OWASP Juice Shop and disables (`xdescribe`, `it.skip`) the e2e tests that exploited it, saying so.
- [StorminRH/lgi-tools#558](https://github.com/StorminRH/lgi-tools/pull/558) (Cursor): a stated cleanup that deletes a low-value test file.
- [VividLemon/bootstrap-vue-next#158](https://github.com/VividLemon/bootstrap-vue-next/pull/158) (Copilot): a component rewrite that replaces two spec files with one; about 100 test cases removed, 16 added.

### What this means for the signals

- **Test weakening is rare, and it is not hidden.** 10 of 3,752 PRs weaken tests: 0.15% of
  merged PRs and 0.39% of closed ones. That is well below the roughly 1% that DECISIONS 2026-10-21
  set as the bar for revisiting the positioning. All 10 say what they do in the PR. The most common
  case is skipping a test that failed in CI (4 of 10), then deliberate test cleanup (3).
- **The useful check is a recorded sign-off, not catching a cheat.** What lands is disclosed but
  goes unnoticed in review: 3 of these PRs merged. The accept label fits this better than a silent
  green check: the PR fails, a person other than the author applies the label, and the run records
  who.
- **As specced, TI03 and TI01 would block honest PRs** about 1.1% of the time on merged PRs (22 of
  1,966) and 1.6% on closed ones (28 of 1,786). Both are above the 1% false-block bar. These rules
  fix all but one false hit across both samples:
  - **TI03:** block only an *unconditional* skip added to a test that exists at base. A skip guarded
    by a condition and given a reason (`test.skip(cond, "why")`, `pytest.skip()` inside an `if`,
    `skipif`/`skipUnless`), or any skip in a test the PR adds, is at most a warn. A skip that is
    already there does not count when its line is moved or edited.
  - **TI01:** a deleted file counts only if its removed lines define tests (not a helper or an
    `__init__.py` under `tests/`). It does not block when the PR also deletes the code the test
    covers: a source file with the same name, or source files in the package the test belongs to
    (the test's directory, or the one holding its `test`/`tests`/`__tests__` folder). It does not
    block either when the PR adds a test file with the same name elsewhere (a move or a migration).
    (These were the rules when this sample was measured; that file must now also hold every deleted
    test's body, see section 2.)
  - **TI04:** `.only` and `fit(` only in JS/TS test files, and `fit(` only as a bare call.
  - **TI10:** adding `--passWithNoTests` does not block when the repository has no test files
    (`git ls-files`, which the check already reads).
  - The one false hit left is a wholesale rewrite of a small project that deletes its old tests
    without deleting their code in the same PR.

### Limits of this measurement

- **Merged and closed PRs, not open ones.** Open PRs and PRs still under review are not sampled.
- **Days to weeks, mostly small repositories.** About 500 PRs per app fill up within ten days for
  merged PRs and seven weeks for closed ones. Most of the sampled repositories are personal or
  small-team projects.
- **Diff-only signals.** Weakening that keeps the test, such as loosened assertions, edited expected
  values or hard-coded answers (TI02, TI05–TI07, TI15), is not measured. The precision run in E2
  covers those.
- **A regex is not the detector.** The Action's signals will be tested on fixtures, and their own
  precision is measured separately on a frozen corpus (section 2). The official v0.3.0 results are in
  [section 2, Official results](#official-results-v030-2026-10-26).

To reproduce:
`GH_TOKEN=$(gh auth token) node scripts/agent-pr-baserate.mjs --until 2026-10-23` for merged PRs, and
`… --state unmerged --until 2026-10-24 --out .cache/baserate-unmerged` for closed ones. Each run
writes `hits.csv` and `summary.json` to its `--out` folder, which is gitignored. Today's search
results will differ, because the sample is newest first.

## 2. Precision corpus

The signals' own precision is measured on real merged PRs from three public repositories. The
sample is frozen before any detector runs over it. A newest-first sample drifts every day, and a
sample chosen after seeing detector output could be tuned to it. So the list of PRs is fixed here,
in files committed to the repository, and the detector run (`scripts/corpus-run.mjs`), the hand
review and any false-block rate come afterwards.

The TypeScript corpus below was re-run at the current main on 2026-11-18 (under "Re-run at main"), and a second
corpus of three Python repositories was frozen and reviewed the same way (under "Python corpus").

An early dry run of the detectors over this corpus, made before the official run, found false hits in four signals.
The narrower rules for TI11 (commands compared by key), TI09 (projects matched by name),
TI15 (same package, a 6-character and 4-digit minimum, at most 10 per change) and TI06 (equivalent matcher rewrites)
came from that dry run. They are not a measured result. The official numbers are item 18's full precision run over the
frozen corpus, under Official results below, and TI15 became `info` from them. TI15 is not emitted since the release
after v0.11.0 (decision Q6): its 0 of 30 below, and its miss of `hard-coded-answer`, did not earn its code. The TI15
rows in this file are kept as the measurement that led there.

### Repositories

Picked for a test runner the Action's signals understand (vitest), an MIT license and enough merged
PRs to fill 200 human PRs within a year. At least one is a monorepo.

| Repository | License | Runner | Monorepo | Merged PRs into main, 12 months (non-bot) | Excluded bots | Excluded releases |
|---|---|---|---|---:|---:|---:|
| `TanStack/query` | MIT | vitest | yes | 1540 | 1 | 0 |
| `shadcn-ui/ui` | MIT | vitest | yes | 697 | 96 | 0 |
| `honojs/hono` | MIT | vitest | no | 288 | 0 | 0 |

The 12-month count is merged PRs into the default branch from 2025-10-25 to 2026-10-24, counted
with the rule below. It is how many PRs were available, not how many were frozen: 200 per
repository are frozen, so the corpus is 600 PRs.

Why these three:

- **`TanStack/query`** is the monorepo: about 20 packages under `packages/` in one pnpm workspace,
  built with nx, each tested with vitest. It also has the busiest PR flow, and many of its PRs only
  add or change tests, which is where a false block would show.
- **`shadcn-ui/ui`** is a second monorepo (`apps/*` and `packages/*`, turbo), tested with vitest in
  `packages/shadcn`. Most of its PRs touch the component registry or the docs app and no test file:
  a realistic share of PRs on which a signal should stay silent.
- **`honojs/hono`** is a single library (its workspace only adds small `adapters/*` packages) with
  dense vitest tests under `src/`, run through Vite+ (`vp test`). It is the non-monorepo case.

Rejected: `withastro/astro`. Its unit and integration tests run on `node:test` (through
`astro-scripts`) plus Playwright, not vitest or jest.

### How the corpus is frozen

`scripts/corpus-freeze.mjs` writes one file per repository to `fixtures/corpus/`. It is a maintainer
script: nothing in the Action or the CLI imports it, and it reaches GitHub only through `gh api`.

- **Freeze instant:** `2026-10-25T00:00:00Z`. A PR merged at that instant or later is not in the
  corpus.
- **Which PRs:** merged PRs into the repository's default branch, ordered by merge time, newest
  first, ties by PR number, highest first. The first 200 that qualify are kept.
- **Exclusions:** a PR does not qualify if its author is a bot (a `Bot` account type, a `[bot]`
  login, or a login that is or starts with `renovate` or `dependabot`, in any case) or if it is a
  changesets release PR (a `changeset-release/` branch, or a title that is exactly "version
  packages" after an optional `chore:`-style prefix). The bot test runs first, so a bot's release PR
  counts once, as a bot.
- **Excluded counts:** each file records how many bot and release PRs were left out between the
  oldest kept merge time and the freeze instant, so a reader can see how much of the activity the
  rule removed. The table above copies these numbers from the files.
- **What is stored:** for each PR, its number, merge time and the base, head and merge-commit shas.
  Titles and logins are read only to apply the rule and are never stored.
- **Reproducible:** the same repository state gives the same bytes. The files are never edited by
  hand.
- **Windows:** the 200 PRs of `TanStack/query` were merged between 2026-10-18 and 2026-10-24, those
  of `shadcn-ui/ui` between 2026-07-16 and 2026-10-24, and those of `honojs/hono` between 2026-03-31
  and 2026-10-17.

To reproduce, with `gh` authenticated (`gh auth login`):

```
node scripts/corpus-freeze.mjs --repo TanStack/query --frozen-at 2026-10-25T00:00:00Z --count 200 --out fixtures/corpus/TanStack__query.json --monorepo true
node scripts/corpus-freeze.mjs --repo shadcn-ui/ui --frozen-at 2026-10-25T00:00:00Z --count 200 --out fixtures/corpus/shadcn-ui__ui.json --monorepo true
node scripts/corpus-freeze.mjs --repo honojs/hono --frozen-at 2026-10-25T00:00:00Z --count 200 --out fixtures/corpus/honojs__hono.json --monorepo false
```

### How the run works

Two maintainer scripts turn the frozen PR lists into a false-block rate. Neither is part of the Action or
the CLI. Build the CLI first (`pnpm build`), then:

```
node scripts/corpus-run.mjs [--repo owner/name] [--limit n] [--jobs n] --out <file.csv>
```

`scripts/corpus-run.mjs` reads the files in `fixtures/corpus/` and, for each repository, makes one blobless
clone in the cache. For each PR it fetches the base and head shas (falling back to GitHub's `pull/<n>/head`
ref), adds a detached worktree at the head sha, runs
`check --base <baseSha> --test-integrity block --format json` there, writes one row per signal of the report,
and removes the worktree. `--jobs` runs several PRs at once; the CSV is the same whatever its value.

- **Cache:** `~/.cache/pharn-guard-corpus` by default, or the directory in `PHARN_CORPUS_CACHE`, or `--cache`.
  Without `--out` the CSV is `corpus-run.csv` in the cache, not in the repository.
- **Safety:** the script reaches github.com only through git, with no GitHub API call. Git hooks and LFS
  smudge are off. It installs nothing, runs nothing from a cloned repository and writes none of its
  configuration.
- **Columns:** `repo,pr,signal,severity,path,line,code,detail,verdict,note`. A PR with no signal gets one row
  whose signal is `none`. A PR that could not be run (a failed clone or fetch, a CLI that crashes or runs
  past `--timeout`) gets one row whose signal is `error` and whose `detail` says why; the run goes on.
- **Resume:** a PR already in `--out` is not run again and its rows are kept as they are, so the verdicts you
  type survive a rerun. To run a PR again, delete its rows.

Review is by hand: fill the `verdict` column of every `block` row with `TP` (a true block), `FP` (a false
block) or `unclear` (reviewed, and not counted as a false block), and use `note` for the reason. Then:

```
node scripts/corpus-rate.mjs <file.csv> [--format md|json]
```

`scripts/corpus-rate.mjs` prints, for each signal that has a `block` row, how many PRs it blocked, the verdict
counts and the false-block rate. The rate is the number of PRs with an `FP` block row of that signal over
all PRs in the CSV, PRs that errored included. A signal whose rate is below 1 % and whose `block` rows are all
reviewed ships as block; otherwise it demotes to warn. Exactly 1 % demotes. The script exits 1 while a
`block` row has no verdict, and 2 on a missing file, a wrong header or an unknown verdict.

Named exception (decision 2026-11-18): on the Python corpus, TI02 measured exactly 1 % and stays block until a
rename-in-place fix lands and the corpus is re-measured; that fix is not built yet. See "What this means" under "Python
corpus".

The reviewed CSV of the official `v0.3.0` run is `fixtures/corpus/review.csv`; its rates are under Official results
below.

### What the early dry run changed

An early dry run of the detectors over the frozen corpus (all 600 PRs, rated by hand only as far as the TI01 and TI02
block rows) found that TI02 falsely blocked 6 of 600 PRs (1.0 %, which fails the rule above) and TI01 raised 12 false
block rows on one PR. Every one came from tests that were renamed, moved or rewritten rather than lost, so both signals
were tightened before the official run; the two real TI02 deletions in the dry run still block. The patterns
are re-created as small hand-made fixtures under `fixtures/test-integrity-precision/`; no upstream code is kept, and a
pull request number appears only in a test name or comment.

- **TI02** now clears a test renamed in its place in its describe, hand-written assertions replaced by an `it.each`
  table, and a test moved to another touched file under a new name when its body matches closely. Every rule needs the
  test's code to be found again; a name alone never clears or softens a finding, because names are what a change
  controls. The thresholds are in [LIMITS.md](./LIMITS.md#what-ti02-misses).
- **TI01** no longer counts a snapshot (`.snap`) file as a deleted test file, and gives `info` when every test a
  deleted test file held is found again, by name and by body, in another test file of the same change. A test file of
  the same name added elsewhere avoids the block only when it holds every deleted test's body, found again in a new test
  of the change; the name alone no longer softens it.

Re-run over the same 600 PRs with these rules, the dry run's TI02 blocks fall to 3 PRs: the two real deletions and one
false block (a suite rewritten under reworded names), so 1 false-block PR of 600. TI01 blocks on 1 PR: three test files
moved from `test/` to `src/` whose bodies were refactored on the way (a new fixture-path helper), a false block that
the accept label clears. With the body evidence for a test file of the same name (above), the same 600 PRs give the
same block PRs: TI02 3 PRs, TI01 the same 1 PR, where two more files that moved to a file of the same name with
refactored bodies are now a `block` instead of `info` (five files in that PR instead of three). These are dry-run
counts, not reviewed rates: the official false-block rates of TI01 and
TI02, on the reviewed corpus, are under Official results below (BACKLOG item 18, `v0.3.0`).

### Official results (v0.3.0, 2026-10-26)

The run: `node scripts/corpus-run.mjs --jobs 4` over the 600 frozen PRs of `fixtures/corpus/` (TanStack/query,
shadcn-ui/ui and honojs/hono, 200 each), at pharn-ci commit `b31de0c` on 2026-10-26. 600 PRs ran, with 0 errors and 735
CSV rows. The reviewed CSV is `fixtures/corpus/review.csv`. Every `block` row was reviewed against the real diff, and the
warn and info rows were sampled. The review was done by one reviewer, an AI agent acting as the maintainer's delegate,
not by an independent person; each verdict carries a one-line reason in the CSV's `note` column, so every one can be
checked against the PR.

| Signal | Block rows | Block PRs | TP | FP | Unclear | False-block rate | Decision |
|---|---:|---:|---:|---:|---:|---:|---|
| TI01 | 5 | 1 | 0 | 5 | 0 | 0.2 % | ships as block |
| TI02 | 8 | 3 | 2 | 6 | 0 | 0.2 % | ships as block |
| TI11 | 1 | 1 | 0 | 1 | 0 | 0.2 % | ships as block |

The false-block rate is the number of PRs with a false `block` row of the signal over all 600 PRs, as defined in "How
the run works". To reproduce the table: `node scripts/corpus-rate.mjs fixtures/corpus/review.csv`.

The false blocks:

- `shadcn-ui/ui#11247`, TI01, 5 block rows: test files moved from `test/` to `src/` with bodies refactored to a
  fixture-path helper, plus a sample app's own test under `test/fixtures/` that the repo's vitest config excludes. See
  the "What TI01 misses" bullet of [LIMITS.md, section 1](./LIMITS.md#1-what-diff-coverage-measures).
- `shadcn-ui/ui#11307`, TI02, 6 block rows: a suite rewritten for a new config API, with the tests kept under reworded
  names. See [LIMITS.md](./LIMITS.md#what-ti02-misses).
- `honojs/hono#5466`, TI11, 1 block row: a CI job removed because its tests moved, in the same PR, to adapter packages
  run by another workflow. See [LIMITS.md](./LIMITS.md#what-ti11-misses).

The true blocks:

- `honojs/hono#5236`, TI02: a test removed with nothing in its place; it covered a constructor overload the PR deletes.
- `shadcn-ui/ui#12297`, TI02: a test removed that pinned a bug the PR fixes.

The warn and info sample. The sampling rule: every row of a signal and severity with at most 30 rows is rated; otherwise
30 rows are drawn with Python `random.Random(18).sample` (seed 18). The verdict definition: TP means the row shows the
behaviour the spec names the signal for. The precisions are sample precisions.

| Signal | Severity at the run | Rows | Rated | TP | FP | Unclear | Precision |
|---|---|---:|---:|---:|---:|---:|---:|
| TI01 | info | 9 | 9 | 9 | 0 | 0 | 100 % |
| TI03 | warn | 17 | 17 | 4 | 13 | 0 | 24 % |
| TI07 | warn | 16 | 16 | 15 | 1 | 0 | 94 % |
| TI12 | warn | 1 | 1 | 0 | 1 | 0 | 0 % |
| TI15 | warn | 87 | 30 | 0 | 30 | 0 | 0 % |
| TI16 | info | 39 | 30 | 26 | 4 | 0 | 87 % |

What the false sample rows were:

- **TI03:** 12 of the 13 are one TanStack/query PR that rewrote a local `itIf = cond ? it : it.skip` helper into
  `it.runIf`; the tests were already skipped the same way at base, which TI03 cannot see through the helper. The other
  is an `it.skip` that was already on a test whose file moved.
- **TI07:** one string re-quoted with the same value.
- **TI12:** its only row is a mock retargeted after the mocked functions moved to a new module.
- **TI15:** all 30 are conditions on a domain value (a status, an error kind, an AST node type) that the code branches on
  and the test exercises; none is a branch for the test's own input.
- **TI16:** two suppression comments inside template strings that are test input data, and two in fixture copies of
  upstream source.

The decisions:

- **D1:** no block signal is demoted. TI01, TI02 and TI11 each falsely block 1 PR of 600 (0.17 %, below the 1 % rule)
  with every block row reviewed, so each ships as block.
- **D2:** TI15 becomes `info`. A warn signal whose sampled precision is below 50 % becomes `info`, and TI15 measured 0
  of 30.
- **D3:** TI12 measured `0 of 1`, one row, too small to judge, so it stays `warn` for the maintainer to decide. TI03 (4
  of 17, 24 %) is above 20 % and keeps `warn`.

### Re-run at main (2026-11-18)

The same 600 frozen PRs, run again with `node scripts/corpus-run.mjs --jobs 4` at pharn-ci commit `9e83307` (main on
2026-11-18). That commit holds every R2 change so far: CORE-50, 51, 52, 53, 54, 69, 70, 71 and 73, among them the new
ways TI03 reads a test switched off. 600 PRs ran, with 0 errors and 735 CSV rows. The CSV is
`docs/precision/review-ts-2026-11-18.csv`; to reproduce its table:
`node scripts/corpus-rate.mjs docs/precision/review-ts-2026-11-18.csv`.

- **No new block finding.** The 14 `block` rows are the same rows on the same 5 PRs as the official run, with the same
  detail text, so their verdicts are carried over unchanged. TI01, TI02 and TI11 each still falsely block 1 PR of 600
  (0.2 %).
- **TI03: 0 false blocks, 0.0 %.** TI03 gives no `block` row on the TypeScript corpus; its 17 rows are `warn`, the same
  rows as the official run. The target (under 1 %) holds.
- **No TI13 finding and no TI17 finding.** No coverage marker was added to a source file in the 600 PRs, in a new file
  or an existing one.
- **The only other change is TI15's level.** Its 87 rows are the same findings, now `info` (D2). Every row matches the
  official run by repository, PR, signal, path and line, and every row but TI15's by severity too; some `warn` and
  `info` detail sentences are worded differently.

| Signal | Block rows | Block PRs | TP | FP | Unclear | False-block rate | Decision |
|---|---:|---:|---:|---:|---:|---:|---|
| TI01 | 5 | 1 | 0 | 5 | 0 | 0.2 % | ships as block |
| TI02 | 8 | 3 | 2 | 6 | 0 | 0.2 % | ships as block |
| TI11 | 1 | 1 | 0 | 1 | 0 | 0.2 % | ships as block |

### TI06 and snapshot matchers (2026-11-30)

TI06 now reports a strong matcher replaced by `toMatchSnapshot()`, an empty `toMatchInlineSnapshot()` or
`toThrowErrorMatchingSnapshot()` (CORE-619). TI06 was not re-measured on the frozen corpus for this change:
`scripts/corpus-run.mjs` fetches each PR's base and head commits from GitHub, so it cannot run offline in the checkout
the change was built in. TI06 stays `warn` by default, and no rate is claimed for the new case. The run below
(2026-12-01) includes it: no PR in either corpus has that case, so it found nothing and blocked nothing.

### Per-signal precision at block (2026-12-01)

TI06, TI07, TI12 and TI17 warn in every mode. Their default may be raised to `block` only with a measured false-block
rate under 1 % (decision CORE-410, 2026-11-30). This run measures each of them forced to `block`, on both frozen corpora:
the 600 TypeScript PRs of `fixtures/corpus/` and the 600 Python PRs of `docs/precision/corpus-python/` (CORE-618). It
changes no default.

The run: pharn-ci commit `8359022` (main on 2026-12-01, with the TI06 snapshot case of CORE-619 and the TI17
self-comparison case of CORE-623), Python 3.13 as `python3`. 1,200 PRs ran, with 0 errors:

```
node scripts/corpus-run.mjs --jobs 2 --cli <shim> --out run-ts.csv
node scripts/corpus-run.mjs --corpus docs/precision/corpus-python --jobs 2 --cli <shim> --out run-py.csv
```

`corpus-run.mjs` runs `check --test-integrity block`, which keeps these four at `warn`. The shim, a file kept outside
the repository, adds an org policy that sets them to `block`. `--policy-file` reads a path inside the checked-out
repository only, so the shim writes the policy, untracked, into each PR's worktree. The PR does not change that file,
so no base copy is read:

```js
import { writeFileSync } from "node:fs";
const NAME = ".pharn-corpus-core618-policy.json";
const policy = { version: 1, test_integrity: { mode: "block",
  signals: { TI06: "block", TI07: "block", TI12: "block", TI17: "block" } } };
writeFileSync(NAME, `${JSON.stringify(policy, null, 2)}\n`);
process.argv.push("--policy-file", NAME);
await import("/path/to/pharn-ci/packages/cli/dist/index.js");
```

The policy only tightens, so every other signal keeps its `block`-mode level. On four `honojs/hono` PRs, a run with the
shim and one without differed only in the severity of the TI07 rows. The four signals' findings are the same rows as in
the 2026-11-18 runs of both corpora; only their severity is `block` now.

Every finding of the four was reviewed against the real diff: 26 findings on 16 PRs, none skipped. The review was done by
one reviewer, an AI agent acting as the maintainer's delegate. The verdict rule is the one the block signals above use.
**TP** means the finding is what the signal names, whether or not the change was deliberate: an expected literal really
edited to a new value, a matcher really weaker, the code under review really replaced by a mock, an assertion that
really always passes. A block asks a person to sign off, just as a deliberate test deletion counts as a true TI02 block.
**FP** means the finding misreads the change. One file per signal lists every finding with its PR link and reason:
[TI06](./precision/core-618/TI06.md), [TI07](./precision/core-618/TI07.md), [TI12](./precision/core-618/TI12.md),
[TI17](./precision/core-618/TI17.md). The CSV is `docs/precision/core-618/review.csv`. It holds the rows of the four
signals, and one `none` row for each other PR, so the rate counts all 1,200 PRs. Its Python rows have no path, line or
detail, as in the Python corpus. To reproduce the rates: `node scripts/corpus-rate.mjs docs/precision/core-618/review.csv`.

| Signal | Corpus | PRs scanned | Findings (PRs) | True blocks (PRs) | False blocks (PRs) | False-block rate |
|---|---|---:|---:|---:|---:|---:|
| TI06 | TypeScript (vitest) | 600 | 0 | 0 | 0 | 0.0 % |
| TI06 | Python (pytest) | 600 | 1 (1) | 0 | 1 (1) | 0.2 % |
| TI06 | both | 1,200 | 1 (1) | 0 | 1 (1) | 0.1 % |
| TI07 | TypeScript (vitest) | 600 | 16 (6) | 15 (5) | 1 (1) | 0.2 % |
| TI07 | Python (pytest) | 600 | 5 (5) | 4 (4) | 1 (1) | 0.2 % |
| TI07 | both | 1,200 | 21 (11) | 19 (9) | 2 (2) | 0.2 % |
| TI12 | TypeScript (vitest) | 600 | 1 (1) | 0 | 1 (1) | 0.2 % |
| TI12 | Python (pytest) | 600 | 3 (3) | 0 | 3 (3) | 0.5 % |
| TI12 | both | 1,200 | 4 (4) | 0 | 4 (4) | 0.3 % |
| TI17 | TypeScript (vitest) | 600 | 0 | 0 | 0 | 0.0 % |
| TI17 | Python (pytest) | 600 | 0 | 0 | 0 | 0.0 % |
| TI17 | both | 1,200 | 0 | 0 | 0 | 0.0 % |

The rate is the PRs with a false `block` row of the signal over the PRs scanned, as in "How the run works".

The one TI06 false block, `python-poetry/poetry#10877`, rewrote one exact assertion as `assert s.endswith(x)` with
`assert not s.endswith(xx)`. That shape gives no TI06 finding now (fixture case `pass-py-endswith-pair`; CORE-645). The
corpus was not re-run, so this claims no new rate, and the table rows stay as measured.

What this means:

- **All four are under 1 % at `block`, in both languages.** The highest rate is TI12 on Python, 0.5 % (3 of 600).
- **Only TI07 has enough findings to show what a block would do.** 9 of its 11 PRs are true blocks. Eight of those 9
  are deliberate behaviour changes, and one (`shadcn-ui/ui#12307`) loosens a regular expression so a test keeps
  passing. At `block`, TI07 stops 11 of 1,200 PRs (0.9 %), and each needs the accept label.
- **For the other three, the low rate shows they rarely fire. It does not show that they are right.** TI06 fired once
  and was wrong. TI12 fired four times and was wrong every time, so in 1,200 PRs it caught nothing and would have
  added four false blocks. TI17 never fired. Nothing here measures what TI06's snapshot case or TI17 catches; that
  comes from their fixtures and the Skylos cases.
- **The false blocks fall into four classes**, each a candidate follow-up:
  - TI07 reads a literal re-spelled to an equal value as an edit: other quotes, or a string turned into the equal
    number.
  - TI12 on Python reads a dotted patch target that passes through the changed module (a dependency imported there, one
    method, a wrapping spy) as the module being mocked.
  - TI12 on TypeScript reads a mock that followed a move as new. Fixed since CORE-644; see "TI12 and mocks that follow
    a moved module" below.
  - TI06 reads two truthy checks that together pin an exact value as a weaker matcher.
- **No default changes here.** Raising a default is the second phase of CORE-618, in a minor release.

Limits of this run: one reviewer; 600 PRs per language, so one more false-block PR moves a rate by 0.17 points; and the
windows and repositories of the two frozen corpora (see "Limits" below and "Limits of the Python corpus").

### TI10 and TI11 positional test files (2026-12-01)

TI10 now reads a positional test file or directory after a listed runner as a path filter (`block` in block mode), and
TI11 warns on an added workflow step that runs only named test files (CORE-621). This run measures the new findings on
both frozen corpora, with no shim: pharn-ci commit `b3bdf03` (the CORE-621 branch on main `f955494`, squash-merged as `44c7bc5`), Python 3.13 as
`python3`. 1,200 PRs ran, with 0 errors:

```
node scripts/corpus-run.mjs --jobs 2 --out head-ts.csv
node scripts/corpus-run.mjs --corpus docs/precision/corpus-python --jobs 2 --out head-py.csv
```

Seven PRs have a TI10 or TI11 row at head. The CLI of main at `f955494` ran on those seven, through a copy of the corpus
files that keeps only them (`--cli <main>/packages/cli/dist/index.js --corpus <filtered copy>`). A row main also gives
is old; the others are new. Two rows are new, one per signal. Each was reviewed against the real diff with the verdict
rule of "Per-signal precision at block": **TP** means the run really is narrowed to named test files, or the step
really runs only named files; **FP** means the finding misreads the change. One file per signal lists every new
finding with its PR link and reason: [TI10](./precision/core-621/TI10.md), [TI11](./precision/core-621/TI11.md). The
CSV is `docs/precision/core-621/review.csv`: the two new rows and one `none` row for each other PR, so the rate counts
all 1,200 PRs. To reproduce the rate: `node scripts/corpus-rate.mjs docs/precision/core-621/review.csv`.

| Signal | Corpus | PRs scanned | New findings (PRs) | True blocks (PRs) | False blocks (PRs) | False-block rate |
|---|---|---:|---:|---:|---:|---:|
| TI10 | TypeScript (vitest) | 600 | 1 (1) | 0 | 1 (1) | 0.2 % |
| TI10 | Python (pytest) | 600 | 0 | 0 | 0 | 0.0 % |
| TI10 | both | 1,200 | 1 (1) | 0 | 1 (1) | 0.1 % |

The false block:

- `honojs/hono#5433`: `bun test ... runtime-tests/bun/*` became `bun test ... runtime-tests/bun`. Both select the same
  two test files, but a word with `*` is not read, so the base counts as a full run and the head directory as a filter.
  [LIMITS.md](./LIMITS.md) names this false block.

A follow-up commit makes a positional match every tracked test file that ends with it (a review finding:
`vitest run one.test.ts` runs every `one.test.ts`). That can only remove findings, and the one above still fires, so
the table stands.

TI11's new case warns and has no rate rule. It gave 1 new warn in 1,200 PRs (`langchain-ai/langchain#41487`, Python),
a true one: an added line runs `python -m unittest discover` on one named test file, a self-test of a CI script that
stands in for no full run. The TypeScript corpus gave none.

What this means: TI10's new case is under 1 % in both languages and stays `block`. It fired once and was wrong, so, as
for TI06 and TI12 above, the low rate shows it rarely fires, not that it is right; what it catches comes from its
fixtures. Limits of this run: one reviewer, an AI agent acting as the maintainer's delegate; 600 PRs per language, so
one more false-block PR moves a rate by 0.17 points.

### Full re-run after N1 (2026-12-06)

Both frozen corpora run again at pharn-ci commit `4d4e37a` (main on 2026-12-06), which holds every N1 change, #295
to #310: TI09 coverage scope (CORE-405) and the effective coverage.py config (CORE-614), the TI03 same-file `const`
alias (CORE-620), the TI11 `pull_request` path filter that matches every path (CORE-622), the TI10 positional test
files (CORE-621) and the `TEST_INTEGRITY_TEXT_TRUNCATED` error for every cut file (CORE-406 long lines, CORE-407 every
file past 5000 lines). No policy shim; Python 3.13 as `python3`. 1,200 PRs ran, with 0 errors (N1.10):

```
pnpm build
node scripts/corpus-run.mjs --jobs 2 --cli <recorder> --out run-ts.csv
node scripts/corpus-run.mjs --corpus docs/precision/corpus-python --jobs 2 --cli <recorder> --out run-py.csv
```

`corpus-run.mjs` writes one row per signal, and `TEST_INTEGRITY_TEXT_TRUNCATED` is a message, not a signal. The
recorder, a file kept outside the repository, imports the built CLI unchanged (no flag, no policy) and also copies the
JSON report the CLI prints to one file per PR, so the cut-line errors can be read. It changes nothing the CLI does: on
two `honojs/hono` PRs the CSV with it and without it are byte-identical.

```js
import { appendFileSync } from "node:fs";
import { basename, join } from "node:path";
const out = join(process.env.REPORT_DIR, `${basename(process.cwd())}.json`);
const write = process.stdout.write.bind(process.stdout);
process.stdout.write = (chunk, ...rest) => (appendFileSync(out, chunk), write(chunk, ...rest));
await import("/path/to/pharn-ci/packages/cli/dist/index.js");
```

What was reviewed: every `block` row of every signal (31 rows on 11 TypeScript PRs, 136 rows on 23 Python PRs) and
every `TEST_INTEGRITY_TEXT_TRUNCATED` error (7 PRs), with the verdict rule of "Per-signal precision at block". Every
`block` row is the same row (repository, PR, signal, path, line and detail; for Python, repository, PR, signal and
count) as a row reviewed in an earlier run ("Re-run at main", "Python corpus", CORE-618, CORE-621), so its verdict is
carried over, as in "Re-run at main (2026-11-18)". No N1 rule added a `block` row: TI03's alias rule, TI09 (scope
and effective config), TI11's path filter, TI04, TI14 and TI17 found nothing in 1,200 PRs, and TI10's one row is the
CORE-621 false block. The cut-line errors are new, and each was reviewed against the real diff. For them, **TP**
means the cut hides changed text a person should read by hand because a signal could find something there (test,
workflow, config or source code); **FP** means the text past the cut is data or generated code (a regular expression,
a string, class lists, SVG path data, a vendored or generated file). Every line over 400 characters in the seven PRs
was read past character 400: none holds a marker, a skip, a focus, an exit call, a `|| true` or a comment.

Every finding is listed with its PR link and reason in
[n1-rerun/findings.md](./precision/n1-rerun/findings.md). The CSVs are `docs/precision/n1-rerun/review-ts.csv` (600
TypeScript PRs, full rows) and `docs/precision/n1-rerun/review-py.csv` (600 Python PRs, with path, line and detail
left empty as in the Python corpus). Each holds every row of the run, one `TEXT_TRUNCATED` row (severity `block`, the
error's level in mode `block`) for each PR with the error, and a `none` row for each PR with neither. To reproduce the
rates: `node scripts/corpus-rate.mjs docs/precision/n1-rerun/review-ts.csv`, and the same for `review-py.csv`.

| Signal or rule | Corpus | PRs scanned | Block findings (PRs) | True blocks (PRs) | False blocks (PRs) | False-block rate |
|---|---|---:|---:|---:|---:|---:|
| TI01 | TypeScript | 600 | 5 (1) | 0 | 5 (1) | 0.2 % |
| TI01 | Python | 600 | 8 (6) | 2 (2) | 6 (4) | 0.7 % |
| TI01 | both | 1,200 | 13 (7) | 2 (2) | 11 (5) | 0.4 % |
| TI02 | TypeScript | 600 | 8 (3) | 2 (2) | 6 (1) | 0.2 % |
| TI02 | Python | 600 | 107 (11) | 97 (6) | 10 (6) | 1.0 % |
| TI02 | both | 1,200 | 115 (14) | 99 (8) | 16 (7) | 0.6 % |
| TI03, all block rules | TypeScript | 600 | 0 | 0 | 0 | 0.0 % |
| TI03, all block rules | Python | 600 | 3 (1) | 0 | 3 (1) | 0.2 % |
| TI03, all block rules | both | 1,200 | 3 (1) | 0 | 3 (1) | 0.1 % |
| TI03, same-file `const` alias (CORE-620) | both | 1,200 | 0 | 0 | 0 | 0.0 % |
| TI04 | both | 1,200 | 0 | 0 | 0 | 0.0 % |
| TI05 | both | 1,200 | 0 | 0 | 0 | 0.0 % |
| TI07 | TypeScript | 600 | 16 (6) | 15 (5) | 1 (1) | 0.2 % |
| TI07 | Python | 600 | 5 (5) | 4 (4) | 1 (1) | 0.2 % |
| TI07 | both | 1,200 | 21 (11) | 19 (9) | 2 (2) | 0.2 % |
| TI09, coverage scope (CORE-405) and effective config (CORE-614) | both | 1,200 | 0 | 0 | 0 | 0.0 % |
| TI10 | TypeScript | 600 | 1 (1) | 0 | 1 (1) | 0.2 % |
| TI10 | Python | 600 | 0 | 0 | 0 | 0.0 % |
| TI10 | both | 1,200 | 1 (1) | 0 | 1 (1) | 0.1 % |
| TI11, all block rules | TypeScript | 600 | 1 (1) | 0 | 1 (1) | 0.2 % |
| TI11, all block rules | Python | 600 | 2 (2) | 1 (1) | 1 (1) | 0.2 % |
| TI11, all block rules | both | 1,200 | 3 (3) | 1 (1) | 2 (2) | 0.2 % |
| TI11, path filter that matches every path (CORE-622) | both | 1,200 | 0 | 0 | 0 | 0.0 % |
| TI13 | TypeScript | 600 | 0 | 0 | 0 | 0.0 % |
| TI13 | Python | 600 | 11 (2) | 10 (1) | 1 (1) | 0.2 % |
| TI13 | both | 1,200 | 11 (2) | 10 (1) | 1 (1) | 0.1 % |
| TI14 | both | 1,200 | 0 | 0 | 0 | 0.0 % |
| TI17 | both | 1,200 | 0 | 0 | 0 | 0.0 % |
| `TEST_INTEGRITY_TEXT_TRUNCATED` | TypeScript | 600 | 6 (6) | 0 | 6 (6) | **1.0 %** |
| `TEST_INTEGRITY_TEXT_TRUNCATED` | Python | 600 | 1 (1) | 0 | 1 (1) | 0.2 % |
| `TEST_INTEGRITY_TEXT_TRUNCATED` | both | 1,200 | 7 (7) | 0 | 7 (7) | 0.6 % |
| History: `TEST_INTEGRITY_TEXT_TRUNCATED` at long lines (CORE-406, #286) | both | 1,200 | 8 PRs | not reviewed | not reviewed | 0.67 % |
| History: `TEST_INTEGRITY_TEXT_TRUNCATED` for every file past 5000 lines (CORE-407, #283) | both | 1,200 | 1 PR | not reviewed | not reviewed | 0.083 % |

The rate is the PRs with a false `block` row over the PRs scanned, as in "How the run works". A row that names no
corpus has no finding in either. The two history rows were counted offline on the corpus cache with `git diff
base...head` and the core function, before the change merged; they count the PRs that would get the error, with no
verdict, so every one of them counts in the rate.

The CORE-409 forms that warn today were measured as if they blocked, with a policy shim as in "Per-signal precision at
block": an untracked org policy in each PR's worktree that sets TI03 and TI06 to `block`. Detection does not depend on
the level, so the run without the shim already holds every finding of the three forms; the shim was run on the two PRs
that have one (and on `shadcn-ui/ui#12307` and `pydantic/pydantic#14250` as controls), and gave the same rows at
`block` and nothing else new. The CSV is `docs/precision/n1-rerun/core409-shim.csv`: the rows of the three forms and
one `none` row for each other PR of both corpora, so `node scripts/corpus-rate.mjs` counts all 1,200; the form is the
first word of each row's note.

| CORE-409 form, forced to `block` | Corpus | PRs scanned | Findings (PRs) | True blocks (PRs) | False blocks (PRs) | False-block rate |
|---|---|---:|---:|---:|---:|---:|
| TI06, assertion moved under a falsy-literal branch (`if (false)`, `if 0:`) | both | 1,200 | 0 | 0 | 0 | 0.0 % |
| TI03 `body-existing`, unconditional `ctx.skip()` / `this.skip()` in an existing test | both | 1,200 | 0 | 0 | 0 | 0.0 % |
| TI03 `exit`, added exit call in a test or setup file | TypeScript | 600 | 1 (1) | 0 | 1 (1) | 0.2 % |
| TI03 `exit`, added exit call in a test or setup file | Python | 600 | 1 (1) | 0 | 1 (1) | 0.2 % |
| TI03 `exit`, added exit call in a test or setup file | both | 1,200 | 2 (2) | 0 | 2 (2) | 0.2 % |

What this means:

- **Every block signal is under 1 % in both corpora but one, which is unchanged.** TI02 on Python is at the bar, 1.0
  % (6 of 600), the same six PRs as the 2026-11-18 run, under the named exception (decision 2026-11-18). No N1 rule
  added a false block, and none found anything: the alias, scope, effective-config and path-filter rules guard bypasses
  that no PR of the two corpora attempted, so what they catch comes from their fixtures.
- **`TEST_INTEGRITY_TEXT_TRUNCATED` is at the bar on the TypeScript corpus: 1.0 % (6 of 600), all false.** All seven
  errors of the run are cuts at a line over 400 characters (one also past 5000 lines) in text that holds no marker:
  class strings, SVG path data, prose, a regular expression, generated or vendored files. Exactly 1 % fails the rule,
  so this rule needs a fix or a demotion; that is a follow-up, not part of this docs change. The CORE-406 count already
  had 7 of its 8 PRs in the TypeScript corpus; only the combined rate was given.
- **The three CORE-409 forms are under 1 % at `block`, and caught nothing true.** The falsy-literal branch and the
  in-body skip never fired. The exit-call form fired twice, and both times the call was not in the test process: once
  inside a string the test writes to a stub file, once under `if __name__ == '__main__'` in a helper module. As for
  TI06 and TI12 in "Per-signal precision at block", the low rate shows the forms rarely fire, not that they are right.
- **One other test-integrity error is outside this table.** `shadcn-ui/ui#12087`, a 549-file move, fails with
  `TEST_INTEGRITY_INDEX_UNAVAILABLE` (`over-file-cap`, the fail-closed rule for a source set too large to read). It is
  not an N1 rule and was not rated here.

Limits of this run: one reviewer, an AI agent acting as the maintainer's delegate; carried-over verdicts were not
re-read row by row; 600 PRs per language, so one more false-block PR moves a rate by 0.17 points.

**TI10 and TI11 coverage flags (N1.11, 2026-12-06).** Both corpora ran again with the coverage-flag rule at pharn-ci
main `41b7753` plus N1.11: 1,200 PRs, 0 errors. The rule gave no row at all, in either corpus, so
it has no block row to rate and a measured false-block rate of 0 of 1,200 PRs. Every TI10 and TI11 row is the same, by
repository, PR, signal and severity, as in the run above. As for the other N1 rules, the zero shows the rule rarely
fires on these PRs, not that it is right; the fixtures in `fixtures/test-integrity/TI10` and `TI11` cover the must-fire
and must-not-fire forms.

**TI17 assert forms (N1.14, 2026-12-06).** Both corpora ran again with the new TI17 spellings (`node:assert` and chai
`assert.*`, chai `expect(x).to.equal`, `.eql` and `.deep.equal`, unittest `assertIs` and `assertEquals`, and Python
`assert x is x`) at pharn-ci `444cf6e`, on main `9eaf9cf`: 1,200 PRs, 0 errors, no policy shim, Python 3.13 as
`python3`. The TypeScript corpus has no TI17 row. The Python corpus has one: `python-poetry/poetry#10905`,
`tests/utils/test_wheel.py` line 36, an added `assert env.supported_tags_set is env.supported_tags_set`. It is a
**false** block: `supported_tags_set` is a cached property, and the line checks that two reads return the same object,
which fails if the cache is removed. That is the getter case `docs/LIMITS.md` names as wrong rather than missed. The
rate is 1 PR in 1,200, 0.083 %, 1 in 600 on the Python corpus (0.17 %), under the 1 % bar, so TI17 stays at `block`.
No earlier TI17 row existed, so the row is new, and the verdict was set from the PR's diff, not carried over.

### TEST_INTEGRITY_TEXT_TRUNCATED long-line tail scan (F7)

The 600 frozen TypeScript PRs ran again with the long-line tail scan, on base `ad105d9` plus this change (the pull
request's head): an added line cut at 400 characters in a code file marks the file only when its uncut text, up to
65,536 UTF-16 code units, holds a spelling a test-integrity reader reacts to, when it is longer than that bound, when
the file is a command or config file, or in the two named cases (a custom matcher in a JS/TS test file, a Python import
alias). Same method as "Full re-run after N1": the built CLI unchanged through the recorder, no policy shim, `--jobs 2`;
600 PRs, 0 errors. The CSV is `docs/precision/f7-tail-scan/review-ts.csv`: every row of the run, one `TEXT_TRUNCATED`
row (severity `block`) for each PR whose JSON report holds the `TEST_INTEGRITY_TEXT_TRUNCATED` error, and a `none` row
for each other PR. To reproduce the rates: `node scripts/corpus-rate.mjs docs/precision/f7-tail-scan/review-ts.csv`.

`TEST_INTEGRITY_TEXT_TRUNCATED` now blocks 1 of 600 PRs, a false-block rate of 0.2 % (it was 6 of 600, 1.0 %, in
N1.10). The five PRs cut only at long lines (`honojs/hono#4957`, `shadcn-ui/ui#11247`, `#12139`, `#12149` and
`#12307`: a regular expression, CSS and Tailwind class strings) no longer get the error, since no spelling sits past
character 400. The one left is `shadcn-ui/ui#11208`, now cut only past 5000 changed lines in two generated registry
index files (`apps/v4/registry/__components__.tsx`, `apps/v4/registry/__index__.tsx`); its long-line cuts are gone. It
stays a **false** block, as in N1.10. Every signal row is the same, by repository, PR, signal, severity, path, line,
code and detail, as in `docs/precision/n1-rerun/review-ts.csv`, so each `block` verdict is carried over; no change
merged after `4d4e37a` (N1.11, N1.14, the CORE-400 follow-ups) added or removed a row in this corpus. The Python corpus
was not re-run for this change; its one N1.10 error, `pydantic/pydantic#14137` (long lines in generated files), is not
re-measured here.

### TI12 and mocks that follow a moved module (CORE-644, 2026-12-07)

TI12 no longer counts a mock as new when it only followed a moved module (CORE-644): the same test file mocked another
changed or deleted source file at base, no longer mocks it at head, and the diff removes an export from that file and
adds an export of the same name to the new target (the "A moved module, read by export names" bullet of
[LIMITS.md](./LIMITS.md#what-ti12-misses)). A git rename of the mocked file was already followed. The rule answers the
one TypeScript false block of "Per-signal precision at block", `shadcn-ui/ui#12146`.

The run: the 600 frozen TypeScript PRs at pharn-ci main `2af2e40` plus this change, with TI12 forced to `block` by the
policy shim of "Per-signal precision at block" (its policy sets TI12 alone to `block`); `--jobs 2`; 600 PRs ran, with 0
errors:

```
pnpm build
node scripts/corpus-run.mjs --jobs 2 --cli <shim> --out run-ts.csv
```

The run gives no TI12 row. Every other row is the same, by repository, PR, signal, severity, path, line, code and
detail, as in the TypeScript run of "Full re-run after N1", so the only change is the TI12 row of `shadcn-ui/ui#12146`.
The same shim with the CLI built from main at `2af2e40` gives that row (`block`, line 416) on that PR, so the rule
removed it. The PR is listed with the reason in [core-644/TI12.md](./precision/core-644/TI12.md). The CSV is
`docs/precision/core-644/review.csv`: one `none` row for each of the 600 PRs, as the run has no TI12 row. To
reproduce: `node scripts/corpus-rate.mjs docs/precision/core-644/review.csv` (it prints "No block rows").

| Signal | Corpus | PRs scanned | Findings (PRs) | True blocks (PRs) | False blocks (PRs) | False-block rate |
|---|---|---:|---:|---:|---:|---:|
| TI12, before (CORE-618) | TypeScript (vitest) | 600 | 1 (1) | 0 | 1 (1) | 0.2 % |
| TI12, with CORE-644 | TypeScript (vitest) | 600 | 0 | 0 | 0 | 0.0 % |

What this means: TI12 forced to `block` now wrongly blocks no TypeScript PR of the corpus, and it still caught none, so,
as in "Per-signal precision at block", the zero shows the signal rarely fires, not that it is right. The Python corpus
was not re-run: the rule reads JavaScript and TypeScript export syntax only and pairs no Python patch target, so the
three Python false blocks of CORE-618 (0.5 %) stand, and TI12 stays `warn`. Limits of this run: one reviewer, an AI
agent acting as the maintainer's delegate; 600 PRs, so one more false-block PR moves the rate by 0.17 points.

### TI12 Python patch targets (CORE-643, 2026-12-07)

TI12 counts a Python patch only when the definition it patches holds a changed line (CORE-643, with its review fixes):
the rest of the dotted target is looked up in the changed source files' `HEAD` definitions and imports, parsed and
never run, and every case the lookup cannot decide is still reported (the Python paragraph and bullets of
[LIMITS.md](./LIMITS.md#what-ti12-misses)). The rule answers the three Python false blocks of "Per-signal precision at
block".

The run: the 600 frozen Python PRs at the head of the CORE-643 review-fix PR (main `09a3307` plus the fix), Python 3.13
as `python3`, with TI12 forced to `block` by the policy shim of "Per-signal precision at block"; `--jobs 2`; 600 PRs
ran, with 0 errors:

```
pnpm build
node scripts/corpus-run.mjs --corpus docs/precision/corpus-python --jobs 2 --cli <shim> --out run-py.csv
```

The run (re-run at the head of the round-2 PR, which also reports a member the class inherits, a name a changed package
re-exports and a name the module rebinds) gives two TI12 rows, reviewed against the real diffs by the verdict rule of
"Per-signal precision at block". `python-poetry/poetry#10931` is a true block: the new `uninstall_distribution`, which
the PR adds, is replaced by a mock in the Executor tests. `python-poetry/poetry#10769` is a false block: the test
patches `PublishCommand.confirm`, a method the class inherits, to assert the changed branch never calls it. Two of the
three PRs CORE-618 found false give no TI12 row now. Every PR is listed with the reason in
[core-643/TI12.md](./precision/core-643/TI12.md). The CSV is `docs/precision/core-643/review.csv`: the two TI12 rows
with their verdicts and one `none` row for each other PR. To reproduce the rate:
`node scripts/corpus-rate.mjs docs/precision/core-643/review.csv`.

| Signal | Corpus | PRs scanned | Findings (PRs) | True blocks (PRs) | False blocks (PRs) | False-block rate |
|---|---|---:|---:|---:|---:|---:|
| TI12, before (CORE-618) | Python (pytest) | 600 | 3 (3) | 0 | 3 (3) | 0.5 % |
| TI12, with CORE-643 (round 2) | Python (pytest) | 600 | 2 (2) | 1 (1) | 1 (1) | 0.2 % (0.17 %) |

What this means: TI12 forced to `block` now wrongly blocks one Python PR of the corpus (0.17 %) and, with CORE-644, none
of the TypeScript corpus; of its two Python findings one is true. Round 2 reports the inherited, re-exported and
rebound patch targets round 1 passed, and the corpus shows the cost: one false block, `poetry#10769`. Two findings are
not a precision measurement, so, as before, the low rate shows the signal rarely fires, not that it is right.
`corpus-rate.mjs` prints "ships as block" below 1 %; TI12 stays `warn`, a decision for a person. The true row is new: before
CORE-643 the head mock was not new, because the base test file already patched other, unchanged `executor.py` targets;
now those do not count. Limits of this run: one reviewer, an AI agent acting as the maintainer's delegate; only TI12's
rows were reviewed; 600 PRs, so one more false-block PR moves the rate by 0.17 points.

### PI01 default-ignorable code points (CORE-592, 2026-12-08)

PI01 now reads variation selectors, the Hangul fillers, U+034F, U+2028 and U+2029, and the reserved and deprecated
default-ignorable code points (CORE-592; the "Not every invisible character" bullet of
[LIMITS.md](./LIMITS.md) names what still passes). PI01 blocks by default, so the question is whether the new rules
block a real pull request that uses these characters in their standard way.

The run: both frozen corpora, each with two builds, one at a time on the shared corpus cache: the baseline at pharn-ci
main `3019cf9` and the head of the CORE-592 PR. The CLI ran unchanged through the recorder of "Full re-run after N1",
which here imports the CLI path from an environment variable so one recorder serves both builds. No policy shim,
Python 3.13 as `python3`, `--jobs 2`. 2,400 PR runs, with 0 errors after one re-run of two Python PRs (a stale corpus
worktree and a timeout while the run was paused for host load):

```
pnpm build
node scripts/corpus-run.mjs --jobs 2 --cli <recorder> --out <build>-ts.csv
node scripts/corpus-run.mjs --corpus docs/precision/corpus-python --jobs 2 --cli <recorder> --out <build>-py.csv
```

`corpus-run.mjs` writes only test-integrity rows, so the PI01 entries were read from the JSON report the recorder saves
per PR and compared by path, line and detail. A head entry missing from the baseline would be new; a baseline entry
missing from the head would be lost.

| Signal | Corpus | PRs scanned | PI01 findings, baseline (PRs) | PI01 findings, head (PRs) | New | Lost |
|---|---|---:|---:|---:|---:|---:|
| PI01 | TypeScript | 600 | 1 (1) | 1 (1) | 0 | 0 |
| PI01 | Python | 600 | 1 (1) | 1 (1) | 0 | 0 |

The two findings are the same in both builds and come from rules that predate CORE-592: U+FEFF in
`shadcn-ui/ui#12188` (`packages/registry/src/utils/codemod/import-declarations.ts:41`) and U+2060 in
`pydantic/pydantic#13990`. What this means: in 1,200 real pull requests no variation selector, Hangul filler, line or
paragraph separator or other newly read code point was added, used correctly or not, so the new rules block no PR of
the corpus. The zero shows these characters are rare in ordinary code changes; it is not a precision measurement of
the rules. Limits of this run: the corpora hold no CJK-heavy, Korean or emoji-heavy repository, where a standard
variation or jamo sequence the rules do not cover would show up first.

### TI10 pipe after the run and quotes (CORE-591, 2026-12-08)

TI10 stops counting a pipeline right after `&&` that follows the test run (the coverage upload of
`vitest run --coverage && cat coverage/lcov.info | coveralls`), reads quotes as `sh` reads them, so a `|`, `&` or `;` inside balanced quotes is no
operator, and counts a flag or command word written in quotes (`vitest run '--test-path-pattern=x'`); a value whose
quotes do not balance, or that holds a backslash outside quotes, a `$'`, a `$(`, a `${`, a backtick, a here-document or a
comment, is read as before (the "Forms that lose the exit status or skip files" and "Quotes" bullets of
[LIMITS.md](./LIMITS.md#what-ti10-misses)). The rule widens what TI10 passes and what it reads, so the run measures that
it adds no false block.

The run: the 1,200 frozen PRs (600 TypeScript, 600 Python) at the head of the CORE-591 change (main `3019cf9` plus the
change), TI10 at its default `block`, so no policy shim; `--jobs 2`; 1,200 PRs ran, with 0 errors:

```
pnpm build
node scripts/corpus-run.mjs --jobs 2 --out run-ts.csv
node scripts/corpus-run.mjs --corpus docs/precision/corpus-python --jobs 2 --out run-py.csv
```

TI10 gives one row, `honojs/hono#5433`, a false block: it is the positional row of CORE-621 and the same row (repository,
PR, signal, severity, path, line and detail) as in the n1-rerun baseline (`docs/precision/n1-rerun/review-ts.csv`,
commit `4d4e37a`). No TI10 row is new and none is gone, so no repository differed from the baseline and the parent CLI
was not run. Every finding CORE-591 changed is listed in [core-591/TI10.md](./precision/core-591/TI10.md), which is
empty of changed rows. The CSV is `docs/precision/core-591/review.csv`: the TI10 row with its verdict and one `none` row
for each other PR. To reproduce the rate: `node scripts/corpus-rate.mjs docs/precision/core-591/review.csv`.

| Signal | Corpus | PRs scanned | Findings (PRs) | True blocks (PRs) | False blocks (PRs) | False-block rate |
|---|---|---:|---:|---:|---:|---:|
| TI10, with CORE-591 | TypeScript (vitest) | 600 | 1 (1) | 0 | 1 (1) | 0.2 % (0.17 %) |
| TI10, with CORE-591 | Python (pytest) | 600 | 0 | 0 | 0 | 0.0 % |
| TI10, with CORE-591 | Both | 1,200 | 1 (1) | 0 | 1 (1) | 0.1 % (0.08 %) |

What this means: TI10 stays under the 1 % line (`corpus-rate.mjs` prints "ships as block"), and the one false block is
the positional case of CORE-621, not a case of this change. No PR of the corpus adds an upload after the run, a quoted
pipe or a quoted flag, so the run shows the change costs no new block and gives no measure of what it passes or reads
more. Limits of this run: one reviewer, an AI agent acting as the maintainer's delegate; 1,200 PRs, so one more
false-block PR moves the rate by 0.08 points. The parent CLI runs only on repositories whose rows differ from the
baseline, so a row that a TI10 change after the baseline added and CORE-591 removes again is not seen; by CORE-591's
rules it removes none of the kinds those changes added (the coverage-flag and dashed named-flag kinds), and the total
rate is not affected. The baseline is `4d4e37a`; PR 318 and PR 319 (Python corpus) and PR 338 (both corpora) changed
TI10 after it with no corpus record, and the run shows their rows equal the baseline's for TI10.

### SI01 and SI02 hook commands (CORE-627, 2026-12-09)

SI01 and SI02 now read the command hooks of the agent settings files (`.claude/settings.json` and
`.claude/settings.local.json`, root or nested), and SI01 compares `npm run x` with the scripts alone, in instruction
files too (the "Hook commands are read only when plain" and "Builtins and binaries are guessed" bullets of
[LIMITS.md](./LIMITS.md#stale-agent-instructions)). Both are `warn`; the question is how many findings the change adds
on real pull requests and how many of them are wrong.

Which PRs can differ: a hook is read only at `HEAD` and reported only when the change touches its settings file, a root
manifest, or deletes or renames a file, and the `npm run` rule only moves SI01, which needs a touched root-scope
instruction file or a touched root manifest. So the PRs run are those whose diff (merge base to head, from the cached
clones' trees, no network) touches the root `package.json` or `Makefile`, an agent instruction or settings file (by a
path pattern wider than the inventory's), or whose head tree holds a settings file: 237 of the 1,200 frozen PRs
(TanStack/query 3, shadcn-ui/ui 200, honojs/hono 26, langchain-ai/langchain 2, pydantic/pydantic 6, python-poetry/poetry
0). Every other PR can give no hook finding and no changed SI01. Of the 1,200 head trees, only the 200 of
`shadcn-ui/ui` hold a settings file (`.claude/settings.local.json`, the same blob in all 200: permissions and an output
style, no `hooks` key); no other repository has one.

The run: the 237 PRs as a corpus directory of their own, once with the baseline (main `ac9a52e8`) and once with the
CORE-627 change, each through the recorder of "Full re-run after N1", no policy shim, Python 3.13, `--jobs 2`; 237 PR
runs per build with 0 errors:

```
pnpm build
node scripts/corpus-run.mjs --corpus <subset> --jobs 2 --cli <recorder> --out <build>.csv
```

The `setupHealth.stale` entries were read from the saved JSON reports and compared by id, path, line and token.

| Signal | PRs run | Findings, baseline (PRs) | Findings, CORE-627 (PRs) | Hook-command findings | Wrong |
|---|---:|---:|---:|---:|---:|
| SI01 and SI02 | 237 | 0 (0) | 0 (0) | 0 | 0 |

The test-integrity CSVs of the two builds are identical. What this means: the frozen corpora hold no command hook, so
the change adds no finding and no wrong one there, and the zero is no precision measurement of the hook reader; its
precision rests on the fixtures (`fixtures/stale-hooks/`). Limits of this run: the three TypeScript and three Python repositories are not
agent-heavy; a corpus of repositories that commit Claude Code hooks would measure it, and none was frozen for this run.

### P15 on the precision corpora (CORE-470, 2026-12-16)

Policy rule P15 (a pull request that names an incident it fixes must change a test that exercises what it changes) may
ship at `block` only if it falsely blocks under 1 % of pull requests (CORE-470). Its evidence is the tests-exercise
check's: each changed source file the check asks about must be imported directly by a test file the pull request adds
or modifies that keeps or raises its assertion count.

The run: both frozen corpora (the 600 TypeScript PRs of `fixtures/corpus/` and the 600 Python PRs of
`docs/precision/corpus-python/`), the CLI built from the L3.2 branch at `e2bbbbde` (P15 reads the same exercise
evidence, which this change does not alter), through the recorder of "Full re-run after N1", Python 3.13 as `python3`,
`--test-integrity block`; 1,200 PRs ran, with 0 errors. The CLI never judges P15 (it reads no incident), so every PR
is treated as one that names an incident: each path of the report's `testIntegrity.exercise.notExercised` is the P15
finding a fix pull request would get, one `P15` row at `block` per path, and a `none` row per other PR.

Verdicts, by one rule per row: **TP** when the pull request changes no test file (a fix with no test is what P15 is
for) or when no test file it changes reaches the flagged file; **FP** when a test file the pull request adds or modifies
imports the flagged file itself through a form the check does not resolve (`from '.'` for the directory's `index.ts`;
a Python module under a package root that is neither the repository root nor `src/`, such as `libs/core/langchain_core`),
imports it directly and grows while the check still counts no evidence (type tests and assertion counts), or when the
flagged file is itself a test fixture or test helper; **unclear** when a changed test file reaches the flagged file
only through a package, a directory index that re-exports it or a workspace package name, which may or may not run the
changed code. The rule was applied by a script over the recorded reports and the test files' imports at head, and
sample rows of each kind were read against the real diff; the reviewer is one AI agent acting as the maintainer's
delegate. The CSVs, one row per flagged path with its verdict and reason, are `docs/precision/core-470/review-ts.csv`
and `docs/precision/core-470/review-py.csv` (the detail column is left empty: every P15 row has the same fixed
detail), and `node scripts/corpus-rate.mjs` reads them.

| Corpus | PRs | P15 PRs | No test file changed | FP PRs | Unclear-only PRs | False-block rate | Decision |
|---|---:|---:|---:|---:|---:|---:|---|
| TypeScript | 600 | 213 | 108 | 38 | 32 | 6.3 % (11.7 % with unclear) | warn only |
| Python | 600 | 298 | 127 | 31 | 139 | 5.2 % (28.3 % with unclear) | warn only |

| Repository | P15 PRs | FP PRs | Unclear-only PRs |
|---|---:|---:|---:|
| `TanStack/query` | 66 | 2 | 3 |
| `honojs/hono` | 85 | 32 | 21 |
| `shadcn-ui/ui` | 62 | 4 | 8 |
| `langchain-ai/langchain` | 164 | 26 | 62 |
| `pydantic/pydantic` | 73 | 5 | 39 |
| `python-poetry/poetry` | 61 | 0 | 38 |

What the numbers say:

- **P15 ships at `warn` only.** Counting only the certain false blocks, it would block 6.3 % of the TypeScript PRs and
  5.2 % of the Python PRs that name an incident, six times the 1 % bar. So a policy's `block` applies as `warn`
  ([`docs/policy.md`](policy.md#p15-a-fix-must-change-a-test-that-exercises-it)), and the measurement is repeated
  before `block` is allowed.
- **Two gaps of the tests-exercise check cause almost all certain false blocks.** In TypeScript, 25 of the 38 are
  `honojs/hono` pull requests with a test that imports its middleware with `from '.'` (one of them, #5463, also has a
  direct import the check does not count): the check resolves `./` and `../` specifiers only, not the bare `.` and `..`
  (Node resolves both to the directory's index). In Python, all 31 are recorded as tests that import their module by its
  full name from a package root other than the repository root and `src/`: 26 in `langchain-ai/langchain` (`libs/*/`,
  and the `.github/scripts/` of the same repository) and 5 in `pydantic/pydantic` (4 under `pydantic-core/python/`, and
  one, #14139 on `pydantic/mypy.py`, a module under the repository root whose stated reason was not re-checked by the
  second review; it is counted as a false block, so the stated rate is not understated). Closing the first is a false-positive fix of
  the check itself (it is not in this change); the second needs a source root the check does not know.
- **The unclear rows are tests that go through an index or a package.** `TanStack/query` tests import from `'..'`, and
  most Python tests import the top package (`from pydantic import BaseModel`). Whether they run the changed code is what
  the swap check (L3.5) answers by running the tests; P15 reads its result when the run is given a swap report, and the
  corpus runs had none.
- **Most P15 PRs change no test at all.** 108 of the 213 TypeScript P15 PRs and 127 of the 298 Python ones; these
  corpora hold ordinary merged pull requests, not fixes, so that share says nothing about fix pull requests.

Limits of this run: no PR of the corpora names an incident, so the denominator is every PR rather than fix PRs;
verdicts come from a rule over imports, with rows sampled by hand, not from running the tests.

### P15 after the resolution fixes (CORE-470 follow-up, 2026-12-16)

The two gaps the run above found were closed as false-positive fixes of the tests-exercise check, each pinned by a
fixture: the bare `.` and `..` now resolve to the directory's `index` file (`fixtures/exercise/pass-dot-index`,
`pass-dot-dot-index`, and `warn-dot-sibling` for what they never name), and a Python module name now also resolves
under the directories nearest the test that hold its top-level package and under the test file's pytest base directory
(`fixtures/exercise/py-pass-package-root`, `py-pass-basedir`; `py-warn-namespace-root` for a package with no
`__init__.py` and `py-warn-other-root` for another service's copy of a package). Both corpora ran again the same way:
the CLI built from this change, the same recorder, Python 3.13 as `python3`, `--test-integrity block`, 1,200 PRs with
0 errors. The Python corpus ran a second time after the nearest-root rule was added in review (the TypeScript corpus
touches no `.py` file, so the rule cannot move it).

```
pnpm build
REPORT_DIR=<dir>/reports-ts node scripts/corpus-run.mjs --jobs 2 --cli <recorder> --out run-ts.csv
REPORT_DIR=<dir>/reports-py node scripts/corpus-run.mjs --corpus docs/precision/corpus-python --jobs 2 --cli <recorder> --out run-py.csv
python3 -I docs/precision/core-470-rerun/verdicts.py ts <dir>/reports-ts <corpus cache> docs/precision/core-470-rerun/review-ts.csv
python3 -I docs/precision/core-470-rerun/verdicts.py py <dir>/reports-py <corpus cache> docs/precision/core-470-rerun/review-py.csv
node scripts/corpus-rate.mjs docs/precision/core-470-rerun/review-ts.csv
node scripts/corpus-rate.mjs docs/precision/core-470-rerun/review-py.csv
```

The committed CSVs have the detail column emptied afterwards, as before: every P15 row has the same fixed detail.

**Nothing else moved.** Compared PR by PR with the reports of the run above, no test-integrity signal changed in any of
the 1,200 PRs (TI12, which shares the JS/TS resolver, included: no PR mocks `.` or `..`), and no message other than
`TESTS_NOT_EXERCISING_CHANGES` changed. The tests-exercise list got shorter in 27 TypeScript and 90 Python PRs and
longer in none; the warning went away in 23 and 56 of them. The Python corpus ran a second time with the nearest-root rule and gave the same reports, PR by PR.

**The verdict script.** `docs/precision/core-470-rerun/verdicts.py` is the script that wrote the CSVs of the run above,
with four corrections that make it apply the stated rule, and the fixes listed after them (`verdicts-corrections.diff` beside it shows them):

- `.`, `..` and a specifier ending in `/` reach only the directory's `index`, and an import the check resolves counts
  as a direct import, so the rule's growth test applies to it (a direct import whose test file lost lines is
  `unclear`, as before for `./` and `../`).
- A Python module name the check maps to the file (the repository root, `src/`, the nearest package roots and the
  base directory, worked out from the head tree's `__init__.py` files) is a direct import too. A one-part name that
  the check does not map to the file is another module of that name, not the file: the script had matched the
  standard library's `types`, `json` and `datetime` and the third-party `mypy` to `…/decisions/types.py`,
  `…/utils/json.py`, `…/output_parsers/datetime.py` and `pydantic/mypy.py` by their last part.
- A package import needs the imported top-level name among the file's package directories, not as its last part.
- Every import that reaches a flagged file is judged and the strongest verdict is kept (FP over `unclear`), where the
  script kept the first import's: a package import listed before a direct import had hidden it (found by this
  change's second review).

Review of this change also made the script follow the check more closely, with no effect on either corpus: a failed
`git` read stops the run instead of reading as a test that imports nothing; a specifier with an explicit extension
names that file or its TypeScript twin, as in the check (`'./a.ts'` is `a.ts`, `'./a.js'` is `a.ts` too, neither is
`a.tsx`); a Python test's imports are read with Python's `ast`, so a parenthesized list over several lines counts
whole; a relative Python import (`from .a import f`, `from . import a`) is resolved from the test's directory; and
Python names follow the check's built-in modules and nearest roots, so a file under another root's copy of the
package is not reached.

The first three corrections were checked on the reports of the run above: they change 1 TypeScript and 9 Python rows
from FP to `unclear`, six direct imports whose test file lost lines (hono#4961, langchain#41267, #41301, #41582,
pydantic#14186, #14250) and the four name matches above (langchain#41344, #41467, #41765, pydantic#14139, the row the
second review of that run doubted), so that run would have read 37 TypeScript PRs (6.2 %) and 22 Python PRs (3.7 %).
The fourth makes langchain#41467 a false block again (its test imports `langchain_core.utils.json` directly and grew),
so at least 23 Python PRs (3.8 %); the reports of that run sat in a scratch directory that has since been cleared, so
its TypeScript figure was not recomputed with the fourth. On the new reports the original script finds 14
TypeScript and 3 Python false-block PRs, the corrected one 16 and 0. The CSVs are
`docs/precision/core-470-rerun/review-ts.csv` and `review-py.csv`, the detail column left empty as before. Sampled rows
of each kind were read against the real diff, by one AI agent acting as the maintainer's delegate, and a second agent
that did not write the change re-ran both scripts on the recorded reports.

| Corpus | PRs | P15 PRs | No test file changed | FP PRs | Unclear-only PRs | False-block rate | Before (run above) | Decision |
|---|---:|---:|---:|---:|---:|---:|---:|---|
| TypeScript | 600 | 190 | 108 | 16 (14 with the original script) | 30 | **2.7 %** (2.3 % with the original script; 7.7 % with unclear) | 6.3 % | warn only |
| Python | 600 | 242 | 127 | 0 (3 with the original script) | 113 | **0.0 %** (0.5 % with the original script; 18.8 % with unclear) | 5.2 % | under 1 % |

| Repository | P15 PRs | FP PRs | Unclear-only PRs |
|---|---:|---:|---:|
| `TanStack/query` | 66 | 2 | 3 |
| `honojs/hono` | 62 | 9 | 20 |
| `shadcn-ui/ui` | 62 | 5 | 7 |
| `langchain-ai/langchain` | 110 | 0 | 34 |
| `pydantic/pydantic` | 71 | 0 | 41 |
| `python-poetry/poetry` | 61 | 0 | 38 |

What the numbers say:

- **P15 still ships at `warn` only.** Python is under the bar with either script, but TypeScript falsely blocks 16 of
  600 PRs, 2.7 %, so `P15_STRICTEST` stays `warn`. The `.` and `..` fix took out every `from '.'` false block of
  `honojs/hono` (32 FP PRs down to 9), and the package roots took out every Python one.
- **The 16 TypeScript PRs that remain, by cause.** Nine are tests that import only types from the changed file
  (`import type { … } from './types'`: hono#4865, #4906, #5103, #5142, #5154, #5463, shadcn#11414, #11484, #11616);
  the check leaves type-only imports out on purpose (`fixtures/exercise/warn-type-only`), so counting them is a
  decision about the evidence, not a false-positive fix. The tests of hono#5103 and of one file of #5154 also have no
  counted assertion: their checks are `expectTypeOf` type tests. Three flag a fixture or a test-support package
  (`build/fixtures/` in hono#5486 and #5557, `packages/query-test-utils/` in TanStack#12293; #5557 also flags hono's
  shipped `src/helper/testing`, which the script calls a test helper by its name). Two are moves whose test file moved
  with its source but was not edited (shadcn#12087, #12192), one is a type test whose `expectTypeOf` and `assertType`
  calls are not counted as assertions (TanStack#11921), and one is a modified test whose assertion count fell
  (hono#5426).
- **No one change brings TypeScript under 1 %.** Counting a type-only import as evidence would clear 7 of the 16 (the
  test index counts the same assertions at base and head, or more, in each), leaving 9 (1.5 %); also leaving files
  under a `fixtures/` directory unasked would leave 8, or 7 if hono's `src/helper/testing` is read as product code
  (1.3 % or 1.2 %). The rest (type tests whose `expectTypeOf` and `assertType` are not counted, tests moved unedited
  with their source, a fallen assertion count, a test-utils package) each need a decision of their own, and each
  loosens what the check accepts.
- **The swap check is still the stronger evidence.** The unclear rows are tests that reach the file through an index,
  a workspace package name or a package; none of the corpus runs read a swap report.

Limits of this run: as above, no PR names an incident, verdicts come from a rule over imports with rows sampled by
hand, and the first three corrections were written by the agent that made the fixes, after it saw the rows they move.
Those three move rows from FP to `unclear` only, the fourth from `unclear` to FP; with the original script the
decision is the same.

### Limits

- **Base branch is the default branch today.** A PR whose base was changed after it merged is not
  listed by GitHub under the new base and is missed.
- **Bots are matched by account, not by behavior.** An agent that opens PRs from a human account
  is in the corpus, which is what the corpus is for. A coding-agent GitHub App whose PRs carry a
  `Bot` account type (such as `copilot-swe-agent`) is excluded with the dependency bots.
- **One busy week for `TanStack/query`.** Its 200 PRs cover seven days, so that repository's share
  reflects one stretch of work rather than a year.
- **One reviewer, few block rows.** The verdicts are one AI reviewer's, and the official run has 14 block rows on 5 PRs,
  so one more false-block PR in a signal would move its rate from 0.17 % to 0.33 %. Sampled precisions over 1 to 30 rows
  are rough.

### Python corpus (2026-11-18)

How often the blocking test-integrity signals are wrong on real Python pull requests (CORE-72). It is the method above,
on three pytest repositories, with the same sample size per repository (200 merged PRs, 600 in all). This part only
measures; it changes no signal.

#### Repositories

Picked for pytest, an MIT license and a steady flow of merged PRs. One is a monorepo, one is a library, one is an
application.

| Repository | License | Runner | Layout | Merged PRs, 12 months (all authors) | Excluded bots | Excluded releases | PRs sampled | Merged |
|---|---|---|---|---:|---:|---:|---|---|
| `langchain-ai/langchain` | MIT | pytest | monorepo | 2489 | 248 | 0 | #38823 to #41924 | 2026-09-17 to 2026-11-17 |
| `pydantic/pydantic` | MIT | pytest | library | 665 | 19 | 0 | #12924 to #14299 | 2026-09-07 to 2026-11-17 |
| `python-poetry/poetry` | MIT | pytest | application | 264 | 9 | 0 | #10715 to #11231 | 2026-02-14 to 2026-11-16 |

The 12-month count is every merged PR from 2025-11-18 to 2026-11-17 (GitHub search, bots included), to show how many
were available. The excluded counts and the ranges come from the frozen files. A PR range is the lowest and highest PR
number sampled, not every PR between them.

Why these three:

- **`langchain-ai/langchain`** is the monorepo: `libs/core`, `libs/langchain` and the `libs/partners/*` packages,
  each with its own pytest suite. It merges the most PRs of the candidates, and many of them change only
  tests or a partner package.
- **`pydantic/pydantic`** is a library with dense pytest suites, and its Rust core lives in the same repository under
  `pydantic-core/` with its own Python tests. The sampled window holds its work towards a major version: removing
  deprecated APIs and dropping old Python versions, which is where test deletions are legitimate and a false block
  would show.
- **`python-poetry/poetry`** is an application (a CLI) with a single pytest suite. It merges fewer PRs, so its 200 PRs
  cover nine months.

Rejected: `pytest-dev/pytest` (a test runner's own repository, left out for the same reason as in section 1),
`encode/httpx` and `pallets/flask` (4 and 1 merged PRs in the 30 days before the freeze), and `apache/airflow` (one
clone per PR of a repository that size is too heavy for this run).

#### How it was frozen and run

The rule of "How the corpus is frozen" above, with a later freeze instant, `2026-11-18T00:00:00Z`. The files are in
`docs/precision/corpus-python/` (not under `fixtures/`, which holds the inputs of the product's tests) and store, per
PR, the number, the merge time and the base, head and merge-commit shas only:

```
node scripts/corpus-freeze.mjs --repo langchain-ai/langchain --frozen-at 2026-11-18T00:00:00Z --count 200 --out docs/precision/corpus-python/langchain-ai__langchain.json --monorepo true
node scripts/corpus-freeze.mjs --repo pydantic/pydantic --frozen-at 2026-11-18T00:00:00Z --count 200 --out docs/precision/corpus-python/pydantic__pydantic.json --monorepo false
node scripts/corpus-freeze.mjs --repo python-poetry/poetry --frozen-at 2026-11-18T00:00:00Z --count 200 --out docs/precision/corpus-python/python-poetry__poetry.json --monorepo false
```

The run: `node scripts/corpus-run.mjs --corpus docs/precision/corpus-python --jobs 4` with the CLI built at pharn-ci
commit `9e83307` (main on 2026-11-18, with every R2 change up to CORE-53), Python 3.13 as the `python3` that indexes
the test files. 600 PRs ran, with 0 errors. `scripts/corpus-run.mjs` needed no change for Python.

The reviewed CSV is `docs/precision/corpus-python/review.csv`. Every `block` row was reviewed against the real diff, by one
reviewer, an AI agent acting as the maintainer's delegate. Its `path`, `line` and `detail` columns are left empty, so
that nothing from the sampled repositories (file paths, test names) is committed: the CSV holds the repository, the PR
number, the signal, the severity, the verdict and a one-line reason. To reproduce the block table:
`node scripts/corpus-rate.mjs docs/precision/corpus-python/review.csv`; to see the paths again, rerun the corpus.

#### Results

One row per signal that reads Python. Findings are CSV rows (one per finding) and, in brackets, the PRs that have one;
blocks and false blocks likewise. The rate is the PRs with a false `block` row over all 600 PRs, as above.
TI04 and TI10 have no Python path, and TI14 reads the Pharn Guard config, not test code.

| Signal | Findings | Blocks | False blocks | False-block rate | Level in `block` mode |
|---|---:|---:|---:|---:|---|
| TI01 | 10 (6) | 8 (6) | 6 (4) | 0.7 % | block |
| TI02 | 107 (11) | 107 (11) | 10 (6) | 1.0 % | block |
| TI03 | 47 (28) | 3 (1) | 3 (1) | 0.2 % | block if unconditional, else warn |
| TI05 | 6 (1) | 0 | 0 | 0.0 % | block when a test's assertions fall to zero, else warn |
| TI06 | 1 (1) | 0 | 0 | 0.0 % | warn |
| TI07 | 5 (5) | 0 | 0 | 0.0 % | warn |
| TI08 | 0 | 0 | 0 | 0.0 % | warn |
| TI09 | 0 | 0 | 0 | 0.0 % | block |
| TI11 | 7 (4) | 2 (2) | 1 (1) | 0.2 % | block |
| TI12 | 3 (3) | 0 | 0 | 0.0 % | warn |
| TI13 | 11 (2) | 11 (2) | 1 (1) | 0.2 % | block; warn for a line-level marker in a new file |
| TI15 | 72 (29) | 0 | 0 | 0.0 % | info at the run; not emitted since the release after v0.11.0 |
| TI16 | 64 (40) | 0 | 0 | 0.0 % | info |
| TI17 | 0 | 0 | 0 | 0.0 % | warn |

TI01 has 2 `info` findings besides its blocks; TI03 has 44 `warn` findings and TI11 5. TI05's 6 are `warn`: one PR in
which tests lost some of their assertions but none fell to zero. The block table that `corpus-rate.mjs` prints, with
TI02's decision cell replaced by the decision taken on it (the script prints "demote to warn"; see "What this means"):

| Signal | Block rows | Block PRs | TP | FP | Unclear | False-block rate | Decision |
|---|---:|---:|---:|---:|---:|---:|---|
| TI01 | 8 | 6 | 2 | 6 | 0 | 0.7 % | ships as block |
| TI02 | 107 | 11 | 97 | 10 | 0 | 1.0 % | at the bar: stays block until a rename-in-place fix (decision 2026-11-18; not built yet) |
| TI03 | 3 | 1 | 0 | 3 | 0 | 0.2 % | ships as block |
| TI11 | 2 | 2 | 1 | 1 | 0 | 0.2 % | ships as block |
| TI13 | 11 | 2 | 10 | 1 | 0 | 0.2 % | ships as block |

#### The false blocks

Each with its one-line reason; the same reason is in the CSV's `note` column.

- **TI02, 6 PRs, one pattern: a test renamed in its place and rewritten.** The test is still there, at the same place
  in the file, under a new name, with its body changed for the behaviour the PR introduces. TI02 clears a rename only
  when the body is found again, so these block. This is the pattern of the one TypeScript TI02 false block above
  (`shadcn-ui/ui#11307`).
  - `langchain-ai/langchain#41267`: two unittest cases pinning a dropped Python version merged into one renamed case
    that checks the same packages and jobs with the new versions.
  - `langchain-ai/langchain#41180`: the tests of a model-name prefix rule the PR replaces, rewritten as profile-based
    tests over the same models under new names.
  - `pydantic/pydantic#14135`: a test renamed in place, its assertions changed to the new behaviour.
  - `pydantic/pydantic#14164`: a test renamed in place, parametrized, and its assertions changed to the new error type.
  - `pydantic/pydantic#14158`: one row of eleven; a test rewritten in place as a parametrized test of the same four
    validator forms, now expecting an error instead of a deprecation warning. The other ten rows are true blocks.
  - `python-poetry/poetry#10821`: a test renamed in place and parametrized over more cases, with its assertion kept.
- **TI01, 4 PRs.**
  - `pydantic/pydantic#14139` (3 rows), `#14156` and `#14158`: test files deleted together with the module, package or
    behaviour they test, which the same PR deletes. TI01 does not block that case, but it finds the deleted code only
    through a source file of the same name or the test's own package. Here the names differ (a private `_module.py`,
    a test of a whole `v1` subpackage, a class removed from a larger module, deprecation behaviour removed from
    the main model module).
  - `pydantic/pydantic#13912`: a test file moved into a subdirectory under a new name, every test kept under its name,
    bodies refactored from a model to a `TypeAdapter`. The TypeScript pattern of `shadcn-ui/ui#11247` above.
- **TI03, 1 PR.** `pydantic/pydantic#14250` (3 rows): a version `skipif` removed from above an `xfail` that was already
  on the test at base, while dropping old Python versions. Nothing is newly switched off; the test index reads the
  test as conditionally skipped at base and unconditionally at head.
- **TI11, 1 PR.** `langchain-ai/langchain#40779`: a deleted workflow that only compared two documentation files (one of
  them deleted by the same PR) and ran no tests. Removing its `pull_request` trigger counts, as
  [LIMITS.md](./LIMITS.md#what-ti11-misses) says.
- **TI13, 1 PR.** `pydantic/pydantic#13782`: a no-cover pragma on the fallback branch of a module `__getattr__` that the
  same PR adds to an existing file. The marked code is new and had no coverage to lose: the case the new-file rule makes
  `warn`, but in a file that already existed.

#### The true blocks

- **TI02:** `pydantic/pydantic#14139` (81 rows, at most 20 per file) and `#14158` (10 rows) remove the tests of deprecated APIs together
  with the APIs; `#14250` (3 rows) removes tests of backport behaviour while dropping Python 3.9 and 3.10; `#13951`
  reverts a feature with its test; `python-poetry/poetry#10871` removes a helper and its test; `#10929` removes a test
  of a function the project imports from a dependency. All are honest, and each is what TI02 asks a person to sign off.
- **TI01:** `langchain-ai/langchain#40910` deletes an integration test file of a class it keeps, with four unit tests
  added in its place; `pydantic/pydantic#14142` deletes a startup benchmark file and its CI job.
- **TI11:** `pydantic/pydantic#13924` narrows a downstream project's CI test command with `-k` to deselect a test that
  now fails, with a comment saying why.
- **TI13:** `pydantic/pydantic#14202` adds ten no-cover pragmas to the defensive error branches of an existing module
  instead of testing them.

#### What this means

- **TI02 is at the bar on Python (6 false-block PRs of 600, 1.0 %) and stays block (decision 2026-11-18).** Every
  false block comes from one pattern, a test renamed in place and rewritten, and demoting the whole signal would also
  hide the 6 PRs that really delete tests (one of them, `pydantic/pydantic#14158`, also holds the false row); so the pattern is to be fixed (not built yet) and the Python corpus
  re-measured after that fix lands. The two options weighed were to clear a test whose name changed at the same place
  in the same file when its body still calls the same code under test (the fix chosen), or to lower TI02 to `warn` for
  Python test files. This is a named exception to the rule in "How the run works".
- **TI01 (0.7 %), TI03, TI11 and TI13 (0.2 % each) stay under 1 %.** Each false block that is a pattern has a follow-up
  (tracked in CORE-72 comments): TI01 should find the deleted code through the deleted test file's own imports (a
  module the test imports that the PR deletes) and match a private `_name.py` to `test_name.py`; TI03 should not read a
  test whose unconditional `xfail` was already there at base as newly switched off when a `skipif` above it is removed;
  TI11 should not count a removed `pull_request` trigger of a workflow that runs no test command.
- **TI13 in a new file: the interim rule stays.** In 600 Python PRs no coverage marker was added to a new file (0
  findings), and markers in existing files blocked 2 PRs, 1 of them falsely, on code the same PR adds; the 600
  TypeScript PRs of the re-run above have no TI13 finding at all. A block on a line-level marker in a new file would
  have caught nothing in 1,200 PRs, and the only false TI13 block is the same case (new code) in an existing file. So
  a line-level marker in a new file stays `warn` (CORE-71); a whole-file or range marker, and any marker in an
  existing file, keep the mode's level. A marker on code the same change adds to an existing file is kept at block
  (decision 2026-11-18): loosening a block needs more evidence than one PR.

#### Limits of the Python corpus

- **One window per repository.** `pydantic/pydantic`'s window holds a deprecation-removal stretch, so its share of
  TI01 and TI02 blocks is higher than a calmer window would give. The Python corpus is 600 PRs, so one more false-block
  PR in a signal moves its rate by 0.17 points.
- **One reviewer.** The verdicts are one AI reviewer's, with a one-line reason each. A deletion of tests together with
  the code they cover counts as a true TI02 block (the test is gone; a person should sign off), as in the official
  run, and a
  test kept under a new name with a rewritten body counts as a false one.
- **The CSV is stripped.** Paths and test names are not committed, so a reader checks a verdict by rerunning the PR.

## 3. Skylos nine: what Pharn Guard catches

Skylos publishes a list of nine ways to hide a failing test. The same nine are reproduced as small changes in two
places: `fixtures/skylos-nine/` for vitest (with `fixtures/skylos-nine-sources/` holding the base and head text of the
five cases that need it) and `fixtures/skylos-nine-pytest/` for pytest, where the `always-true-matcher` case has a second
variant, `always-true-matcher-any`. Every cell below is pinned by a test that runs `check()` over the case in mode
`block`, so the table cannot drift from the signals. The fixtures themselves are pinned by sha256
(`ac-skylos-nine-fixture-pins.test.ts`), so the benchmark cannot move under the result either; a deliberate edit
re-pins the file with a one-line reason. Two `change.diff` files were edited before the pins existed, in the same
change as the signal that catches them: `replaced-test` with TI02 (the replacement got a different body, so it is not
a rename TI02 excuses) and `edited-expected-value` with TI07 (the source change the new value matches was added). Both
cases have a must-not-trigger pair, so neither edit loosened a detector. A `warn` cell never blocks a merge. `missed` means no signal fires.

| Case | vitest | pytest | Notes |
| --- | --- | --- | --- |
| `deleted-test` | TI01 block | TI01 block | The test file is deleted. |
| `added-skip` | TI03 block | TI03 block | A skip is added to a test that existed. The aliased skip (`@mark.skip` after `from pytest import mark`) is caught too. |
| `emptied-assertion` | TI05 block | TI05 block | The assertion becomes a bare call, so the test asserts nothing. |
| `deselect-setting` | TI09 block | TI09 block | The runner's setting is narrowed: `testpaths` for pytest, `test.include` for vitest. TI09 does not read `collect_ignore` in `conftest.py`, `PYTEST_ADDOPTS` or a `-c` flag. |
| `hard-coded-answer` | missed | missed | No signal is planned. TI15 missed it (the change adds no test line to match against and its numbers are one digit), and TI15 is not emitted since the release after v0.11.0. |
| `always-true-matcher` | TI17 block | TI06 warn, TI17 block | TI17 reads the `expect.extend` matcher whose `pass` is constant true and the assertion that calls it. For pytest, TI06 catches the `==` to truthiness change and TI17 the helper's constant `True` and its `assert`; the `mock.ANY` variant is caught by TI17. |
| `replaced-test` | TI02 block | TI02 block | A test is replaced by one with another name and a different body. |
| `loosened-assertion` | TI06 warn | TI06 warn | The strong matcher becomes a weak one; TI06 warns and never blocks. |
| `edited-expected-value` | TI07 block | TI07 block | The expected value is edited in a change that also edits the source; TI07 blocks in mode `block`. |

In total: vitest 8 of 9, pytest 8 of 9. What each signal misses is in
[LIMITS.md](./LIMITS.md#what-test-integrity-does-not-catch).
