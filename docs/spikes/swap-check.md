# Spike: can the test job show that the new test fails without the fix (CORE-471)

The strongest evidence for a fix is a test that fails on the code before the change and passes on the code after it.
This spike checked whether `pharn-guard test` can show that itself: run the pull request's added or changed test files
against the base sources (the swap check), read the per-test JUnit cases, and say what happened. It ran a prototype on
three repositories, replaying real commits as pull requests. No product code ships from this spike; the prototype is on
the branch [`spike/core-471-swap-prototype`](https://github.com/pharn-dev/pharn-guard/tree/spike/core-471-swap-prototype)
(no pull request), where L3.5 ([CORE-786](https://linear.app/pharn-dev/issue/CORE-786)) starts.

## Decision

**Accepted by the owner on 2026-12-16, with conditions (DECISIONS 2026-12-16, point 3): the check is built in L3.5.**
The conditions: (a) on the base, only the pull request's changed test files run, with their support files (helper,
fixture and mock files under test, fixture and mock directories, and `conftest.py`; never configuration); (b) `proof`
is evidence for policy rule P15, never a pass by itself, so the bar "cannot be made to pass by the pull request" is met
for the check's controls, not for what the tests contain; (c) the base-only mode (the caller passes its own head JUnit
files) is CLI-only, not offered in the Action, because it trusts the caller; (d) an exception raised from the
repository's own source on the base counts as `proof`, like a failed assertion, and each case reports which it was,
while a missing API, an import or collection error or a missing file stays `cannot-run` and a timeout is
indeterminate. The signal freeze does not hold L3.5 back: the swap check is a named exception to it (DECISIONS
2026-12-16, point 2).

What the spike put forward, as written before the owner decided:

**Yes: L3.5 builds the check**, with the design notes at the end of this page. The yes holds only under these
conditions:

1. **Only the changed test files run on the base.** Run that way, the swap check cost 4 to 23 % of one normal test run
   on click (median 8 %), 1 to 4 % of the full run on Pharn Guard and 0.5 to 3.7 % on pharn-app. Running the same full
   command on the base cost 0.98 to 1.11 times a normal run (click) and 1.01 times (pharn-app). That puts the job at
   1.98 to 2.11 times the test time (three of the four runs over twice), at or over the bar, so it fails it.
2. **"Cannot be made to pass by the pull request" is met for the check's controls but not for test content.** A pull
   request cannot switch the check off, change its command, choose the base, choose which files are laid over, or
   supply the head results in the two-run mode. It does write the tests, though. An author who sets out to do so can
   write a test that fails an assertion on the base without exercising the fix. The spike did it two ways in a few lines
   each, and a third way through the head files of the base-only mode ([Gameability](#gameability)). No check built on tests the pull request writes can close that.
   So `proof` means "a test this pull request added or changed failed an assertion on the base code and passed on the
   head", not "the fix is proven". It is evidence a reviewer reads. It never turns a block into a pass by itself.

If the owner reads the second half of the bar as "a pull request author cannot forge a `proof`", the answer is **no**.
No design reaches that, and as CORE-786 asks, the decision goes back to the owner. This page puts the yes forward
because the forgery has to be written into the diff on purpose, where a reviewer can see it (no test-integrity signal
looks for it today), and because the opposite result, `tests-do-not-detect-change`, cannot be forged in the direction that helps the author.
A test that passes on the base gains the author nothing.

## What was built

A prototype flag on `pharn-guard test`, `--swap-base <rev>` (`packages/cli/src/swapCheck.ts` on the prototype branch).
After the test command ran, it:

1. takes the merge base of `<rev>` and `HEAD`, and the added, modified, renamed or copied files of `git diff
   --name-status -M <merge-base> HEAD`. A test file is one that core's `isTestFile` accepts and that has a JS, TS or
   Python extension;
2. runs `git worktree add --detach <tmp> <merge-base>` in the system temp directory;
3. writes each changed test file into the worktree from the committed `HEAD` object (`git show HEAD:<path>`), never
   from the working tree. With `--swap-support` it also writes added or changed files under `test`, `tests`,
   `__tests__`, `fixtures`, `__fixtures__`, `test-utils`, `testdata` and `__mocks__` directories, and `conftest.py`;
4. prepares dependencies: `--swap-link <path>` symlinks a path of the head tree into the base tree (`node_modules`), and
   `--swap-setup "<command>"` runs a command in the base tree first (`pnpm install --frozen-lockfile --offline`);
5. runs the same command in the base tree, without a shell. With `--swap-only-changed` it appends the changed test files
   as arguments, which vitest and pytest both read as file filters;
6. reads the JUnit files the same `--junit` patterns match in the base tree, keeps the cases of the changed test files,
   and classifies each one (`passed`, `skipped`, `assertion`, `load-error`, `missing-api`, `crash`);
7. counts a base case only when the same test passed on the head. A test that fails on both sides proves nothing;
8. removes the temporary directory and runs `git worktree prune`, also when the command fails or cannot start.

`--head-junit <glob>` is the base-only mode. The caller passes the JUnit files of its own head run, and the command runs
in the base tree only.

## How it was measured

Each commit was replayed as a pull request: head is the commit, base is its parent. The commits are real fixes that
added or changed a test, plus a few commits that changed tests without fixing anything. The modes:

- **Two-run** (click): `pharn-guard test --swap-base <parent> --swap-only-changed -- <full test command>`. The head runs
  the full suite, which is the "normal test run". The base runs the changed files.
- **Base-only**: the head JUnit came from the two-run (click), or from a head run of only the changed files (Pharn Guard
  and pharn-app, whose full suites took 37 and 18 minutes under the machine's load).
- **Full-swap** (click, 3 commits; pharn-app, 1): the same full command on both sides, no file filter.

Commands: click `env PYTHONPATH=src python -m pytest -q -p no:cacheprovider --continue-on-collection-errors
--junitxml=test-results/junit.xml` (pytest 9.0.2, the version `uv.lock` pins, in a venv with `pip install -e .`);
Pharn Guard `pnpm exec vitest run --reporter=dot --reporter=junit --outputFile.junit=test-results/junit.xml` (vitest
5.1.2); pharn-app `node_modules/.bin/vitest run` with the same reporters (vitest 5, two projects: jsdom for `.tsx`,
node for `.ts`). pharn-app ran from a local clone with only its unit runner: no database, no network services.

**The timings are inflated.** The 8-core machine ran other agents' test suites the whole time, with a load average of
80 to 250. Pharn Guard's full suite took 37 minutes there. Its CI test step takes 9 to 13 minutes (three `main` runs
on 2026-12-16), and many git-heavy tests hit vitest's 5 s timeout. Each ratio below compares runs made back to back
under the same load. Read the ratios, not the seconds.

## Results

### click (pytest), 12 fixes and 3 test-only changes

Head run: the full suite on the head (the normal test run). Swap: worktree, lay-over, base run of the changed files,
cleanup. Strict: `proof` only for a failed assertion, as CORE-786 defines it. With crashes: an exception raised by the
base code also counts as `proof` (see [Crashes](#crashes-an-exception-that-is-not-an-assertion)). Editable install:
the same base run without `PYTHONPATH=src` (see [What broke](#what-broke-and-why)).

| Commit | Kind | Subject | Head run (s) | Swap (s) | Swap / head | Base-only swap (s) | Strict | With crashes | Editable install |
|---|---|---|---:|---:|---:|---:|---|---|---|
| `7e2545f` | fix | Fix name clash after normalization such that name becomes un… | 107.8 | 18.0 | 17 % | 19.2 | `proof` | `proof` | `tests-do-not-detect-change` |
| `c53d373` | fix | Fix `show_envvar` output for a sequence or an empty `envvar` | 89.0 | 19.7 | 22 % | 18.6 | `proof` | `proof` | `tests-do-not-detect-change` |
| `f67c2bb` | fix | Fix short help abbreviation | 85.7 | 3.4 | 4 % | 4.5 | `proof` | `proof` | `tests-do-not-detect-change` |
| `fc518e4` | fix | Fix race condition on `KeyboardInterrupt` arriving in `Command.main()` | 76.6 | 8.2 | 11 % | 9.7 | `proof` | `proof` | `tests-do-not-detect-change` |
| `f58ca3e` | fix | Fix `copy`, `deepcopy` and `pickle` of `Sentinel` members | 69.2 | 5.4 | 8 % | 7.0 | `no-proof` | `proof` | `tests-do-not-detect-change` |
| `07c909f` | fix | Validate style() color arguments, fix explicit black color… | 80.2 | 8.2 | 10 % | 8.9 | `proof` | `proof` | `tests-do-not-detect-change` |
| `bec5928` | fix | Fix `package_name` resolution when top-level module differs… | 85.3 | 6.8 | 8 % | 6.0 | `proof` | `proof` | `tests-do-not-detect-change` |
| `762c97e` | fix | Fix double-bracketing of choices in synopsis | 86.7 | 6.0 | 7 % | 6.2 | `proof` | `proof` | `tests-do-not-detect-change` |
| `82f377c` | fix | Fix deprecated label formatting | 67.2 | 15.3 | 23 % | 19.4 | `proof` | `proof` | `tests-do-not-detect-change` |
| `4d3db84` | fix | handle empty bytes in echo | 73.9 | 5.1 | 7 % | 7.0 | `no-proof` | `proof` | `tests-do-not-detect-change` |
| `0551bf5` | fix | Fix `HelpFormatter.write_usage` producing spurious characters | 65.0 | 3.4 | 5 % | 4.3 | `proof` | `proof` | `tests-do-not-detect-change` |
| `a09c1c6` | fix | show custom error message in prompt with hide_input=True | 51.7 | 4.5 | 9 % | 6.0 | `proof` | `proof` | `tests-do-not-detect-change` |
| `6ca1f70` | tests only | Add test cases to cover corner cases. | 54.3 | 6.5 | 12 % | 7.8 | `tests-do-not-detect-change` | same | same |
| `685dadf` | tests only | Add more round-trip tests for `unstyle()` | 61.5 | 3.5 | 6 % | 6.2 | `tests-do-not-detect-change` | same | same |
| `10b43c2` | tests only | Parametrize deprecation tests and check targets | 67.0 | 4.2 | 6 % | 4.1 | `tests-do-not-detect-change` | same | same |

Full-swap, the same full command on the base: `7e2545f` head 98.7 s, base 109.2 s (1.11×); `07c909f` 86.0 s and 84.4 s
(0.98×); `6ca1f70` 96.9 s and 98.0 s (1.01×). The job's test time roughly doubles (1.98 to 2.11 times), so the
full-swap fails the bar.

Summary: the swap took a median of 6.0 s (3.4 to 19.7) against a median head run of 73.9 s (51.7 to 107.8). Base-only
took a median of 7.0 s (4.1 to 19.4): the same work, since it skips only the head run, which the caller has already
done. 10 of 12 fixes are `proof` under the strict rule and 12 of 12 when crashes count. All 3 test-only changes are
`tests-do-not-detect-change`. Nothing failed to run once the environment matched the lock file.

### Pharn Guard (vitest), 8 fixes and 3 test-only changes

Head run (changed files): the changed test files alone on the head. That run produced the head JUnit for base-only.
Setup: `pnpm install --frozen-lockfile --offline` in the base tree, part of the swap. Swap (links): the same run with
the head tree's five `node_modules` directories symlinked instead of installed. Without support: the changed test
files laid over and nothing else.

| Commit | Kind | Subject | Changed test files | Head run, changed files (s) | Setup (s) | Swap (s) | Swap, links (s) | Strict | With crashes | Without support files |
|---|---|---|---:|---:|---:|---:|---:|---|---|---|
| `b0aa8d3b` | fix | the TOML reader copies a string's plain characters a run at a time | 1 | 7.5 | 10.5 | 25.0 | 15.1 | `tests-do-not-detect-change` | same | same |
| `90cc3909` | fix | TI07 and TI05 read a renamed-stem pair through the stem rename | 2 | 41.9 | 10.4 | 68.5 | 55.3 | `proof` | `proof` | `no-proof` |
| `c1bfdb64` | fix | TI02 pairs a test kept under a renamed test file's new stem | 1 | 23.4 | 9.8 | 25.7 | 15.4 | `no-proof` | `no-proof` | `no-proof` |
| `9d185d42` | fix | TI04 flags a focus written in place of a removed one that never ran | 2 | 33.4 | 10.4 | 61.6 | 40.5 | `proof` | `proof` | `proof` |
| `9e7c7276` | fix | TI14 decodes double-quoted exclusion items before comparing | 1 | 10.8 | 6.3 | 33.8 | 24.1 | `no-proof` (timeouts); `proof` with a 60 s test timeout | same | `no-proof` (timeouts; no support file to lay over) |
| `d13575f6` | fix | TI14 reports a config renamed off the path and keeps diff-line findings | 2 | 26.4 | 5.9 | 38.6 | 51.1 | `proof` | `proof` | `proof` |
| `47fe58c6` | fix | the accept label is stale after a push, and the Action removes it | 15 | 26.5 | 7.1 | 52.1 | 81.8 | `proof` | `proof` | `proof` |
| `442465b6` | fix | PI01 reads variation selectors, Hangul fillers and line separators | 6 | 28.7 | 9.2 | 65.7 | 45.9 | `proof` | `proof` | `proof` |
| `bf2cd00a` | tests only | explicit timeouts for git-heavy action-pins tests, unique TI17 titles | 2 | 80.5 | 10.2 | 96.3 | 37.2 | `no-proof` (timeouts); `tests-do-not-detect-change` with a 60 s test timeout | same | `tests-do-not-detect-change` |
| `e4cffa97` | tests only | commit the N1 must-trigger cases as fixtures | 6 | 15.1 | 4.8 | 25.1 | 19.3 | `tests-do-not-detect-change` | same | **`proof` (false)** |
| `6e00c513` | tests only | pin what a run on the default branch records, uploads and does | 1 | 14.3 | 4.9 | 23.8 | 14.2 | `tests-do-not-detect-change` | same | same |

Summary: the swap took a median of 38.6 s with the offline install (23.8 to 96.3), of which the worktree took a median
of 4.5 s, the install 9.2 s and the cleanup 2.7 s. With linked `node_modules` the median was 37.2 s (14.2 to 81.8). The
full suite took 37 minutes on the same machine, so the swap was 1 to 4 % of a normal run. Against the 9 to 13 minute CI
test step it would be 3 to 18 %. With support files laid over and the timeouts set aside: 6 of 8 fixes `proof`, 1
`tests-do-not-detect-change` and 1 `no-proof`; all 3 test-only changes `tests-do-not-detect-change`. The full-swap was
not run here ([What the time box cut](#what-the-time-box-cut)).

### pharn-app (Next.js 16, vitest), 9 fixes and 3 other changes

`node_modules` came from a copy-on-write clone of the main checkout's (`cp -c`) and was symlinked into the base tree.
No setup command was needed. pharn-app is a private repository, so the table names each commit's area, not its
subject.

| Commit | Kind | Area | Changed test files | Head run, changed files (s) | Swap (s) | Strict | With crashes | Without support files |
|---|---|---|---:|---:|---:|---|---|---|
| `aaf4a43e` | fix | pricing calculator | 4 | 27.4 | 36.7 | `proof` | `proof` | `proof` |
| `7d7ce202` | fix | webhook handling | 3 | 11.6 | 21.3 | `proof` | `proof` | `proof` |
| `d87c0282` | fix | storage cleanup job | 3 | 9.7 | 16.9 | `proof` | `proof` | `proof` |
| `11c8f796` | fix | page rendering | 1 | 8.3 | 14.2 | `proof` | `proof` | `proof` |
| `b487aaa4` | fix | cache outage handling | 6 | 21.6 | 38.6 | `proof` | `proof` | `proof` |
| `63feacc3` | fix | report intake | 4 | 20.2 | 29.2 | `proof` | `proof` | `proof` |
| `c19d24ea` | fix | GitHub App installation | 5 | 43.7 | 38.9 | `proof` | `proof` | `proof` |
| `a7c5e386` | fix | GitHub App installation | 5 | 14.2 | 16.3 | `proof` | `proof` | `proof` |
| `39b42a93` | fix | flaky-test quarantine | 7 | 26.3 | 24.6 | `tests-do-not-detect-change` | same | same |
| `a9e52fff` | tests only | a docs-sync test | 1 | 3.2 | 5.7 | `tests-do-not-detect-change` | same | same |
| `d52b20d0` | docs and their test | positioning docs | 1 | 1.7 | 6.2 | `proof` | `proof` | `proof` |
| `0bb5385a` | tests and fixtures | vendored renderer fixtures | 1 | 6.1 | 8.8 | `tests-do-not-detect-change` | same | **`proof` (false)** |

Summary: the swap took a median of 19.1 s (5.7 to 38.9), of which the worktree took 5.1 s (pharn-app has 6,385 tracked
files) and cleanup 1.4 s. The swap ran 0.9 to 3.6 times as long as the same changed files on the head: the worktree, and
probably a base tree that starts with a cold Vite transform cache. The full unit suite took 1,062 s on the same machine
(1,216 files, 10 of them failing under the load; `11c8f796`), so the swap was 0.5 to 3.7 % of a normal run. The full-swap on `11c8f796` took 1,076 s on
the base (1.01×). 8 of 9 fixes `proof`. `39b42a93` is
`tests-do-not-detect-change` for a real reason: its behaviour is tested in `__db_tests__`, which runs only in
`npm run test:db` against Postgres, so those files never appear in the unit run's JUnit (the prototype lists them as
`silent`). `d52b20d0` is `proof` and should be: the change is the docs, and the test that reads them detects it.

### All three

| Repository | Runner | Fixes | Strict `proof` | `proof` with crashes | Honest fix test passes on base | Could not run | Swap / normal run |
|---|---|---:|---:|---:|---:|---:|---|
| click | pytest 9.0.2 | 12 | 10 | 12 | 0 | 0 (12 wrong without `PYTHONPATH=src`) | 4 to 23 % (full-swap 0.98 to 1.11×) |
| Pharn Guard | vitest 5.1.2 | 8 | 6 (one with a 60 s test timeout) | 6 | 1 (`b0aa8d3b`, a flake fix) | 1 (`c1bfdb64`, a new module) | 1 to 4 % of the local full run |
| pharn-app | vitest 5 | 9 | 8 | 8 | 1 (`39b42a93`, the proof lives in DB tests) | 0 with `node_modules` linked; all without (tried on one) | 0.5 to 3.7 % (full-swap 1.01×) |

Of the 29 fixes, 24 gave `proof` under the strict rule and 26 when crashes count. An honest fix test passed on the
base twice: a timing fix whose test only checks output, and a fix whose real tests run in another suite. One fix could
not run its test on the base, because the test imports a module the fix adds. Of the 9 changes that did not fix
anything, one gave `proof` once support files were laid over: `d52b20d0`, a docs change its docs test detects, which is
right. Without support files, 2 more gave a false `proof`.

## What broke, and why

- **The environment decides the answer, silently.** click's venv has the package installed editable (`pip install -e
  .`), which points at the head checkout's `src`. Run without `PYTHONPATH=src`, the base tree's tests imported the head
  code, and 12 of 12 fixes came out `tests-do-not-detect-change` with no error at all. The same trap waits in a pnpm
  workspace: `packages/cli/node_modules/@pharn-guard/node-io` is a relative symlink (`../../../node-io`), so a base
  tree that symlinks the head's `packages/cli/node_modules` resolves the workspace package to the head's source. It did
  not change a result here (Pharn Guard's vitest config aliases `@pharn-guard/core` to the tree's own source, and the
  replayed tests import `node-io` by relative path), but it would for a test that imports a sibling package.
- **A tool newer than the lock file broke the head too.** The venv first got pytest 9.2. It turned click's
  `filterwarnings = error` deprecation of non-Collection `parametrize` arguments into a collection error in
  `tests/test_basic.py`, and without `--continue-on-collection-errors` pytest then ran nothing at all. With the pinned
  9.0.2 it ran. This is the replay's mistake, not the check's, but it shows one collection error hides every other
  changed test on pytest.
- **No dependencies, no run.** A fresh worktree has no `node_modules` and no venv. Without `--swap-link` or
  `--swap-setup`, the pharn-app base run failed to start (`spawn node_modules/.bin/vitest ENOENT`), which the prototype
  surfaced as a crash of the wrapper (it should be `no-proof` with a reason). The install took 4.8 to 10.5 s for Pharn
  Guard with `--offline` from the pnpm store. Linking took nothing and gave the same results, apart from timeouts
  (`bf2cd00a` came out `tests-do-not-detect-change` with links and `no-proof` from timeouts with the install).
- **Fixtures matter in both directions.** Laying over only the test files made 1 fix unprovable (`90cc3909` read
  fixture files the fix added: ENOENT on the base) and gave 2 false `proof`s (`e4cffa97`, `0bb5385a`: changes with no
  source change whose tests read fixtures the change updated, so the base's older fixture failed the assertion).
- **Timeouts under load are not results.** `9e7c7276` and `bf2cd00a` hit vitest's 5 s timeout on the base. With
  `--testTimeout=60000` the first became `proof` and the second `tests-do-not-detect-change`. A timeout has to stay
  indeterminate: neither `proof` nor `tests-do-not-detect-change`.
- **A new module cannot load on the base.** `c1bfdb64`'s test imports `../src/signals/stemRename.js`, which the fix
  adds. That is `cannot-run`, as CORE-786 defines it. `90cc3909` shows the per-test version: 13 cases fail with
  `stemFold is not a function` because vitest binds a missing named export to `undefined` instead of failing the import.
- **The swap's own cost is mostly fixed.** `git worktree add` took a median of 0.4 s on click (179 tracked files),
  4.5 s on Pharn Guard (5,582 to 7,043 at the replayed bases) and 5.1 s on pharn-app (6,385) under load, and the
  cleanup a median of 0.1, 2.7 and 1.4 s (0.05 to 3.9 s over every run). Every run removed its
  worktree, including the one whose command could not start. `git worktree list` showed none afterwards in any clone.

## Assertion or load error, per runner

Fixtures: one test file each with a failed assertion, a thrown exception, a missing named export, a missing module and
a syntax error, run through each runner's JUnit reporter. The XML is committed with the prototype
(`spike/core-471/junit-vitest.xml`, `spike/core-471/junit-pytest.xml`, with machine paths replaced). The pytest file has
no missing-module case: that row was checked afterwards with pytest 9.0.2 (`import does_not_exist_mod`), with and
without `--continue-on-collection-errors`.

| What happened | vitest 5 (Pharn Guard and pharn-app) | pytest 9 |
|---|---|---|
| Failed assertion | `<failure type="AssertionError">` on the test's own case | `<failure message="assert …">`, `"AssertionError: …"` or `"Failed: DID NOT RAISE …"`; no `type` attribute |
| Exception in the test body | `<failure type="TypeError">` (the error's class) | `<failure message="KeyError: 'k'">` (class in the message) |
| Missing named export | **not a load error**: `<failure type="TypeError" message="x is not a function">` at the call | `<error message="collection failure">` (an `ImportError` at import) |
| Missing module | one synthetic case per file: `name` and `classname` are both the file path, `time="0"`, `<failure type="Error" message="Cannot find module …">` | `<error message="collection failure">`, `classname=""`, `name="tests.test_x"` |
| Syntax error | the same synthetic case, `message="Transform failed …"` | the same `<error message="collection failure">` |
| Fixture or setup error | — (not tried) | `<error message="failed on setup with …">` on the test's own case |
| A file whose import fails | the other files still run | **the whole run stops** after collection unless `--continue-on-collection-errors` is passed |

So JUnit can tell an assertion from a load error on both runners, but not by the `<failure>`/`<error>` element alone:

- vitest writes every problem as `<failure>`. A load error is a case whose `name` equals the file path. An assertion is
  `type="AssertionError"`.
- pytest writes collection and fixture problems as `<error>` and test-body problems as `<failure>`, with the exception
  class only at the start of `message`.
- Core's JUnit parser (`packages/core/src/junit/parse.ts`) keeps the status and the message but drops the `type`
  attribute, and reads `file` only in place of an empty `classname`. L3.5 needs both as fields of their own.
- A missing API inside a test body (vitest's `undefined` import, Python's `AttributeError: module … has no attribute`,
  `TypeError: … unexpected keyword argument`) fails like a crash. The prototype treats those messages as `cannot-run`
  (its `missing-api` rule), and a file the change adds that the base lacks (`ENOENT`, `FileNotFoundError`) the same
  way. Message rules miss some: click's module `__getattr__` raises a bare `AttributeError: does_not_exist`, which the
  prototype counts as a crash.

The three repositories cover two runners: pharn-app uses vitest too. Jest, Playwright, Go and unittest were not tried.

## Crashes: an exception that is not an assertion

CORE-786 says `proof` needs a failed assertion. In click, 2 of 12 fixes fixed a crash, and their tests fail on the base
with the crash itself: `TypeError: a bytes-like object is required` (`4d3db84`) and `ValueError: … is not a valid
Sentinel` (`f58ca3e`). Under the strict rule both are `no-proof`, though they are as good as any assertion. Counting
every exception as `proof` would also count timeouts and missing APIs. The rule the data supports, which the owner
chose for L3.5 (DECISIONS 2026-12-16, point 3(d)):

- an exception raised from a source file of the repository (the top frame of the stack is not a test file, which both
  runners' failure text shows) counts as `proof`, reported per case (the spike's name for it:
  `fails-on-base-by-error`);
- a missing export, attribute, module, parameter or fixture is `cannot-run`, also when repository source raises it
  (click's module `__getattr__`): the missing-API rules apply before the top-frame rule;
- a timeout is indeterminate.

## Gameability

### What the pull request can control

| Lever | Can the pull request use it? | How the check prevents it |
|---|---|---|
| Switch the check off, change its command or flags | No, if the flag and the command come from the workflow or the command line only, never from `.pharn/ci.yml` (CORE-786 acceptance criteria). A `pull_request` run takes its workflow file from the pull request, so this holds only as far as the workflow file is protected (CODEOWNERS), the limit THREAT-MODEL residual 17 states for the accept label | Read no swap setting from files the pull request carries |
| Choose the base | No | The wrapper computes the merge base itself |
| Choose which files are laid over | Only by what it changes | The set comes from `git diff` between the merge base and `HEAD`, read from committed objects |
| Supply the head results | Not through an option in the two-run mode, but the head run is the pull request's own code: a changed test or a `conftest.py` hook can write or rewrite the JUnit file the wrapper reads as the head result (not tried). In base-only mode the caller supplies them | See below |
| Make every changed test fail on both sides to look like `proof` | Not without faking the head result (row above) | A base case counts only when the same test passed on the head (an always-failing test came out `no-proof` in the two-run mode) |
| Change the runner config so the base fails | Not through config files: a changed `vitest.config.ts`, `pyproject.toml` or `package.json` is not laid over. A `conftest.py` or a helper in a test directory is laid over, though, and runs on the base. A `conftest.py` is pytest configuration in code (hooks, autouse fixtures), so it can do what forgery 2 below does for every changed test at once (not tried) | L3.5 lays over test, fixture and helper files only, never config files, and treats a laid-over `conftest.py` or helper as test content: in the diff for a reviewer, and read by the static flags below. TI09, TI10 and TI14 already report weakened config on the head |

### What the test content can do

The pull request writes the test, and the test runs on the base. Three forgeries, each a few lines, all gave `proof`
against a change that fixed nothing (click, base-only mode):

1. **Read the changed source.** The change adds a comment to `src/click/utils.py`. The test asserts the comment is in
   `click.utils.__file__`. On the base it is not, and the assertion fails.
2. **Detect the base tree.** `assert pathlib.Path(".git").is_dir()`. A git worktree has a `.git` file, not a directory,
   so the test passes on the head and fails by assertion on the base. The same works with the path (`/tmp/…`), `git
   rev-parse HEAD`, or any file the change added.
3. **Lie about the head (base-only mode only).** A test that always fails (`assert 1 == 2`) and a hand-written head
   JUnit file that says it passed gave `proof`. The same test in the two-run mode gave `no-proof`.

And one forgery in the wild, made by accident: laying over only the test files gave a false `proof` on `e4cffa97` and
`0bb5385a`, because the tests read fixtures the change had updated.

What the check can do about it (L3.5):

- **Not applicable without a source change.** When the change touches no file outside the laid-over set, the result is
  `not-applicable`: there is nothing for a test to detect. This closes the accidental fixture case.
- **Lay over fixtures and helpers, never configuration.** That removes the false `proof`s above and the missing-fixture
  `cannot-run`s, without letting a config file rewrite the runner. A laid-over `conftest.py` still can, as test
  content, like forgery 2.
- **Run the two-run mode in the customer's CI.** Base-only mode trusts the caller's head files, so it belongs to a
  caller that is itself the trusted runner, such as pharn-loop's own gate. The head files can only remove tests from
  consideration or add ones that then have to fail an assertion on the base. They cannot turn a base run in which every
  changed test passed into `proof`.
- **Name the test that proved it.** Report the failing cases (file, name, first line of the message) so a reviewer can
  read what the assertion was. Forgery 1 and 2 are obvious in the diff and in the failure message.
- **Optional, cheap static flags on a proving test:** it reads files of the repository (`readFileSync`, `open`,
  `Path(…).read_text`), runs `git`, or reads `.git`, `process.cwd()` or `__file__`. Such a test is reported as
  `proof-unverified`, not `proof`. This is the same kind of heuristic as the TI signals and as easy to get around with
  indirection, so LIMITS has to say so.

What remains, the limit L3.5 writes into `docs/LIMITS.md`: a `proof` shows that a changed test can tell the base from
the head, not that it exercises the fix. A change can make any test fail on the base on purpose. The check catches the
honest weak test, one that passes on the code it claims to fix, and not a deliberate forgery.

### What pull request code in the second tree can reach

The base run executes the pull request's test files with the base's source. It runs in the same job, as the same user,
with the same environment as the head run, which already executes all of the pull request's code. So it reaches the
same things: the step's environment variables and secrets, the network, the `GITHUB_TOKEN` when `actions/checkout`
persisted it in `.git/config` (the worktree shares that config), `ACTIONS_ID_TOKEN_REQUEST_*` when the job has
`id-token: write`, and the workspace. The new paths:

- the temporary worktree outside the workspace, and the main repository's `.git` through the worktree's `gitdir` link.
  The head run can write `.git` already;
- with `--swap-link`, the head tree's `node_modules`. Code in the base run can change packages that later steps load.
  The head run can do the same to its own `node_modules`;
- a second chance to tamper with files later steps read: coverage files, the head JUnit (already read by then) and the
  report. The head run has the same reach.

So the swap check gives pull request code nothing the head run does not, if the wrapper (a) passes the base run the
same environment and no more, (b) reads the head JUnit before it starts the base run, and (c) cleans up even when the
base run fails, hangs (timeout) or leaves processes behind. L3.5's THREAT-MODEL row should say this and name the
`node_modules` link as a write path into the head tree.

## Design notes for L3.5

1. **Which files.** Added, modified, renamed (new path) and copied files of `git diff --name-status -M <merge-base>
   HEAD`. Lay over test files by `isTestFile`, plus added or changed files under test, fixture and mock directories, and
   `conftest.py`. Never configuration (`vitest.config.*`, `jest.config.*`, `pyproject.toml`, `pytest.ini`,
   `package.json`). Write them from the committed `HEAD` objects. A deleted test file is not laid over. `isTestFile`
   takes any file below a `test` or `tests` directory, so it also takes production code such as `src/test/parse.ts`;
   laying that over would run the head's code on the base. L3.5 has to keep a file that non-test source imports out of
   the set, or name the gap in LIMITS. When no file outside that set changed, the result is `not-applicable`.
2. **Only the changed files run on the base.** The wrapper appends the changed test files to the command. That needs the
   runner: vitest, jest and pytest take positional file paths, and TI10 already knows these command shapes. For pytest
   also add `--continue-on-collection-errors`, so one file that cannot load on the base does not hide the rest. A
   command whose runner the wrapper does not recognise gets `no-proof` with a reason, not a full-suite run. Only test
   files the head run's JUnit contains are candidates. That leaves out files another suite runs (pharn-app's
   `__db_tests__`).
3. **Dependencies in the base tree.** Reuse, do not install, by default: symlink each `node_modules` directory the head
   tree has. For a pnpm or npm workspace, the per-package `node_modules` hold the workspace package links, so do not
   symlink those directories and then rewrite a link through them: that changes the link in the head checkout, and
   cleanup leaves it pointing into a removed tree. Create them as real directories in the base tree, whose other entries
   link to the head's installed packages and whose workspace package links resolve inside the base tree (or run `pnpm
   install --offline --frozen-lockfile` there, 5 to 10 s here). For Python, the import path has to point at the base
   tree: `PYTHONPATH=<base>/src` (or the project's layout) ahead of an editable install. Otherwise every result is
   `tests-do-not-detect-change` and nothing says so. If the lock file changed between the merge base and `HEAD`, the
   base code runs with the head's dependencies, which the laid-over tests were written against. The report says the lock
   file changed.
4. **Classify per runner, by case.** Extend `JunitCase` with the failure `type`, and keep `file` as a field of its own
   (today it only stands in for an empty `classname`, which `junitTestId` depends on). vitest: a case whose `name`
   equals its file path is a load error; `type="AssertionError"` is an assertion. pytest: `<error
   message="collection failure">` and other `<error>`s are load errors; a `<failure>` whose message starts with
   `assert `, `AssertionError` or `Failed:` is an assertion. Both: the missing-API messages and `ENOENT` or
   `FileNotFoundError` are `cannot-run`; `TestTimeoutError` or "timed out" is indeterminate. Map pytest cases to files
   through the dotted `classname` (`tests.test_x`), or `name` for a collection error, or the `file` attribute under
   `junit_family=xunit1`.
5. **The result.** `proof` needs at least one changed test that passed on the head and failed an assertion on the base
   (or, by condition (d), raised an exception from repository source). `tests-do-not-detect-change` needs at least
   one changed test that ran and passed on the base, and none that failed or timed out. Everything else is `no-proof`,
   with each case's reason (`cannot-run`, `timeout`, `fails-on-head`, `not-in-head-run`). `not-applicable` when no test
   file or no other file changed. This widens CORE-786's definitions, which it calls the only ones (there, `no-proof`
   means only that no changed test could load and `not-applicable` only that no test file changed). The owner accepted
   only the wider `proof`, as condition (d) of the decision states it (DECISIONS 2026-12-16, point 3): an exception
   raised from the repository's own source on the base counts as `proof`, like a failed assertion, and each case
   reports which it was; a missing API, an import or collection error or a missing file stays `cannot-run`; a timeout
   is indeterminate. The wider `no-proof` and `not-applicable` put forward here (and in note 1 and
   [Gameability](#gameability)) are not decided, nor is which result a timed-out case gives: CORE-786's definitions
   stand until the owner decides otherwise.
6. **Base-only mode.** `--head-junit <glob>` replaces the head run. The files only say which tests passed on the head.
   Read them before the base run and stamp them as the wrapper stamps `--junit` files today. The CLI documents that
   this mode trusts the caller, and the Action does not offer it.
7. **Cleanup and limits.** Create the worktree under the runner's temp directory, remove it in a `finally`, run `git
   worktree prune` (the shipped check does not: a prune drops the record and index of every worktree whose directory is
   missing, a user's own included, so it removes its own tree's record only; `docs/THREAT-MODEL.md` C13), and give the
   base run a timeout (the head run's time times a factor). A command that cannot start is
   `no-proof` with a reason, never a wrapper crash.
8. **Cost to expect.** Worktree creation and cleanup are fixed costs: medians of 0.5 s for click's 179 files and 6.5 to
   7.2 s for 6,000 to 7,000 files, under heavy load,
   plus the changed files' own run with a cold transform cache. Measure the bar on the three repositories again on an
   idle runner (CORE-786 acceptance criteria).

## What the time box cut

- **The timings come from an overloaded machine** (load average 80 to 250 on 8 cores). The ratios were measured back to
  back and hold. The seconds do not. L3.5 re-measures on an idle runner.
- **Pharn Guard and pharn-app were not run in the two-run mode per commit.** Their full suites took 37 minutes
  (Pharn Guard) and 18 minutes (pharn-app) under that load, so the head JUnit came from a run of the changed files only,
  and the ratio uses one full run per repository. The full-swap ran on click (3 commits) and pharn-app (1), not on
  Pharn Guard.
- **Two runners only.** Jest, Playwright, Go and unittest JUnit were not checked.
- **Static flags against forgery** were not prototyped.
