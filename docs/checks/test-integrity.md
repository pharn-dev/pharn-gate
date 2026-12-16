# Test integrity

Diff coverage says which added lines a test ran. Test integrity looks at the other side of the change: did it make the
tests weaker? The `test-integrity` input takes `block`, `warn` or `off`, and the default is `warn`.

- `block`: a block-level finding fails the check.
- `warn`: a block-level finding warns and does not fail the check.
- `off`: nothing is checked.

`test_integrity.mode` in `.pharn/ci.yml` can only make the mode stricter, never looser, so a pull request cannot loosen
its own gate by editing the config. The signals so far are TI01, TI02, TI03, TI04, TI05, TI06, TI07, TI08, TI09, TI10,
TI11, TI12, TI13, TI14, TI16 and TI17; TI15 is not emitted since the release after v0.11.0:

| Signal | What it reports | Severity in mode `block` | JS/TS | Python |
| --- | --- | --- | --- | --- |
| TI01 | a test file deleted, or renamed to a name that is not a test file's | block; `info` when the change also deletes the code it tested, or its tests are found again by body; never `info` for a test file git shows as binary | yes | yes |
| TI02 | a test removed from a test file that stays | block; `warn` for a computed name; `info` when the change also removes the export the test called | yes | yes |
| TI03 | a skip added to a test, including an unconditional `ctx.skip()` or mocha `this.skip()` at the top of a test body, and an added `process.exit`, `os._exit` or `sys.exit` in a test file, a test setup file or a `conftest.py` | block for an unconditional skip of an existing test, the body skip of an existing test included; `warn` otherwise. The exit call is `warn` in every mode, and a policy's TI03 severity applies to it as to every TI03 finding | yes | yes |
| TI04 | a `.only`, `fit` or `fdescribe` added | block | yes | not applicable |
| TI05 | a test emptied of its assertions, or with fewer | block when none are left; `warn` for fewer, and `warn` when none are left but the test calls a function whose name suggests an assertion helper (it starts with `check`, `verify`, `assert`, `expect`, `should`, `validate` or `ensure`) | yes | yes |
| TI06 | a test weakened: a weaker matcher (a snapshot matcher with no inline value in place of a concrete one included), a lower assertion guard, an assertion that compares a literal with itself, or an assertion moved into a `try`/`catch` or after an early `return`, or an assertion moved under a condition that is always false (`if (false)`, `if False:`) | block for an assertion moved under a condition that is always false; `warn` otherwise | yes | yes |
| TI07 | an expected value of a test edited to match, in a change that also edits source | `block` | yes | yes |
| TI08 | snapshots regenerated or updated in bulk | `warn` | yes | yes (pytest config) |
| TI09 | a test-runner setting or the coverage scope loosened (`test.coverage.include`, `collectCoverageFrom`, coverage.py `[run] omit`, `[run] source`, `[report] fail_under`) | block; `warn` for a raised retry count or timeout, a narrowing key set in a config new at head, a value that is not a literal, or a `.coveragerc` added beside another coverage config | yes | yes |
| TI10 | a test script in `package.json` weakened; a flag it names counts in its camelCase and its dashed spelling (`--passWithNoTests` and `--pass-with-no-tests`); a pipe after the run (a pipeline right after `&&` that follows the test run, such as a coverage upload) and an operator inside quotes are not counted, and a flag written in quotes counts | block | yes | no |
| TI11 | CI stopped running tests | block for a removed test command or `pull_request` trigger, a narrowed coverage scope flag on a test command that switched coverage on, or a pull request path filter that matches every path; `warn` otherwise, an added step that runs only named test files included. A command that only gains report flags from an allow-list (`--coverage`, `--coverage.enabled`, `--cov`, `--cov=<value>`, `--cov-branch`, `--cov-report`, `--coverage.reporter`, `--coverage.provider`, `--coverage.reportsDirectory`, `--coverageReporters`, `--coverageProvider`, `--coverageDirectory`, `--reporter`, `--reporters`, `--junitxml`, `--ci`, and `-v` or `-q` for pytest, `python -m unittest`, tox and `go test`; `docs/LIMITS.md` has the exact spellings) is the same command; anything else it gains (a path, `-k`, a shell operator, a flag that narrows or turns off coverage such as `--coverage.exclude` or `--cov-config`, another flag) is a removal on a command that had no coverage switch; on a command with one, a widened, reordered or removed single `--flag=value` scope word is the same command; `docs/LIMITS.md` has the forms that keep the removed-step finding | yes | yes |
| TI12 | a module under test mocked: a new `vi.mock`, `jest.mock` or Python `patch` of a source file the change also edits (for Python, only when the patched definition holds a changed line) | `warn` | yes | yes |
| TI13 | a coverage-ignore comment added to source | block; `warn` for a hint that marks one line or branch (`# pragma: no cover`, or an Istanbul, V8 or C8 `ignore next`, `ignore if` or `ignore else`) in a file the change adds. A whole-file or range hint (`ignore file`, `ignore start`, `ignore next` with a count) in a new file, and any hint added to an existing file, is a block | yes | yes |
| TI14 | a lower coverage threshold or a wider exclusion in the Pharn Guard config | block | yes | not applicable |
| TI15 | not emitted since the release after v0.11.0 (it reported a source condition that compares with a value the tests add; 0 of 30 sampled findings were right) | none | no | no |
| TI16 | a lint or type suppression comment added to a test file | `info` | yes | yes |
| TI17 | an assertion that always passes: a custom matcher whose pass is always true, a Python helper that always returns True, a wildcard in place of an expected value, a value compared with itself (`node:assert`, chai, unittest), or a local binding that shadows the runner's name (`expect`, `assert`, `it`, `test` or `describe`) | `block` | yes | yes (the shadow form: JS/TS only) |

TI11 judges a test command that a pull request changes in place as a pair. When the copies of the workflow at the merge
base and at HEAD are known, a step is paired with its counterpart by id, name, `run` text and place; when a copy is
unknown, by its position in the hunk (a removed command and an added line at its position in the same changed block).
When it can read both commands as the same test run, as when `npm test` becomes
`npx vitest run --coverage` or `pytest` becomes `python -m pytest`, it gives nothing. When it cannot, it gives one
finding at the mode's level, at the removed command's line, with this sentence in place of the removed-step one:
A step's test command was changed to one Pharn Guard cannot read as the same test run.
A command removed with no counterpart keeps the removed-step sentence. What passes, what still blocks and the
gates are in [`docs/LIMITS.md`](../LIMITS.md#what-ti11-misses).

In mode `warn` every `block` above is a `warn`. TI08 and TI12 warn and TI16 gives an `info`
finding in both `block` and `warn`, so those three never fail the check; TI06 fails it in `block` only for an assertion
moved under a condition that is always false. Each reads the diff, and TI02, TI03, TI05, TI06, TI07,
TI12 and TI17 (its shadow form, JS/TS only) also read the text of the JS/TS and Python test files the change modifies at the merge base and at HEAD, parsed without
running them: a test counts as removed only when no test of the same name or a similar body is left in the touched test
files (a test of the same name in another touched file counts only when it holds the removed test's body), and
`TEST_INTEGRITY_INDEX_UNAVAILABLE` names a file that could not be compared, and an added test file whose tests
could not be read (so nothing checked them). TI09 reads the text of the touched
test-runner config files the same way (`vitest.config.*`, `vite.config.*`, `vitest.workspace.*`, `jest.config.*`,
`playwright.config.*`, `.mocharc.*`, `package.json`, `pytest.ini`, `tox.ini`, `setup.cfg`, `pyproject.toml`,
`.coveragerc` and, at the root, `.coveragerc.toml`; when one of the five root coverage.py files is touched it reads all
five on both sides and compares coverage.py's effective settings, and it says it did not run, when a side of the text is
unavailable, if a root coverage.py file is deleted or moved away from the root or a `.coveragerc.toml` is added) and
compares a fixed list of settings between the two: a lowered coverage threshold (vitest `test.coverage.thresholds` or
`test.coverage.lines`, `functions`, `branches` and `statements` in `vitest.config.*` and `vite.config.*`, jest
`coverageThreshold` in `jest.config.*` and the `jest` key of `package.json`, and coverage.py `[report] fail_under`,
lowered or removed, in `.coveragerc`, `.coveragerc.toml`, `setup.cfg`, `tox.ini` and `pyproject.toml`; pytest-cov's
`--cov-fail-under` in `addopts` is not read), a narrower test list (`include`, `testMatch`, `testpaths`, `spec`), a
narrower coverage scope (vitest `test.coverage.include`, jest `collectCoverageFrom` and coverage.py `[run] source`, each
compared only when it was set at the merge base), a wider exclusion from the tests or from coverage (vitest
`test.coverage.exclude`, jest `coveragePathIgnorePatterns` and coverage.py `[run] omit` included; build directories,
`node_modules` and `.d.ts` files excepted, and in `omit` test files too),
`passWithNoTests`, `allowOnly` or `bail` turned on, a `grep` added, `forbidOnly` turned off, or a pytest `addopts` that
gains `-k`, `-m`, `--deselect`, `--ignore` or `-x`. A raised retry count or timeout is a warning only, and so is a value
that is not a literal and cannot be compared; a modified config that was read at the merge base but cannot be read or
found at HEAD (an opaque wrapper, a file padded past the size cap) is a finding at the mode's level. When a change adds, removes, modifies or renames tests, the comment also
holds a collapsed "Tests changed" table with the counts per test file; the test names are in `report.json` only. A
reviewer who is not the author can sign off block findings with the accept label: see [Accept label](../action.md#accept-label).

For a Python `patch`, TI12 also reads the changed Python source files at HEAD (the `.py` files the change adds,
modifies or renames that are not test files), parsed with the same `python3` and never run, and reports the mock only
when the patched definition holds a changed line; what it cannot read or decide keeps the warning
([docs/LIMITS.md](../LIMITS.md#what-ti12-misses)).

**Tests exercise the changes.** Next to the signals, the check asks whether the tests of the change touch the code it
changes. A changed JavaScript or TypeScript source file (one with at least one added line; test files, `.d.ts` files,
config files such as `vite.config.ts` or `.eslintrc.cjs`, `dist/`, `vendor/`, `node_modules/`, minified, `*.generated.*`
and `coverage.exclude` files are not asked) counts as exercised when a JS/TS test file the change adds or modifies
imports it directly with a relative import (`./cart`, `../src/cart.js`, a directory's `index`, also as `.` or `..`)
and keeps or raises its assertion count. A changed Python source file counts as exercised when a Python test file the
change adds or modifies imports it (`import pkg.cart`, `from pkg.cart import total`, `from . import cart`, at the
repository root, under `src/`, under any directory that holds a top-level package such as `libs/core/` for
`libs/core/langchain_core/__init__.py`, or beside the test as pytest puts it on `sys.path`) and keeps or raises its
assertion count; without a usable `python3` for the touched Python test files, Python
files are not asked. When at least one changed source file is not exercised, the report carries one
`TESTS_NOT_EXERCISING_CHANGES` warning with the counts and up to 10 paths, `testIntegrity.exercise` lists up to 200
paths, and the comment shows one line under "Test integrity" with a collapsed list. It is a warning in every mode and
never fails the check on its own; many pull requests that change code without a test will see it, on purpose. An org
policy can make the same evidence fail a pull request that names an incident it fixes, with rule
[P15](../policy.md#p15-a-fix-must-change-a-test-that-exercises-it) (off by default). It reads only the
test files the change touches, whose text the signals above already read, and runs no test. Import aliases, workspace
packages, re-exports through another source file and per-test coverage are not followed: see
[docs/LIMITS.md](../LIMITS.md#what-the-tests-exercise-check-misses).

Python test files are parsed with the runner's own `python3` (or `python`), 3.8 or newer, and only when the change
touches one; the changed Python source files are parsed in the same run. When neither `python3` nor `python` is found on the runner, TI02 and TI05 do not run for that change
(`TEST_INTEGRITY_INDEX_UNAVAILABLE`), and the diff-only signals still run; an added `.py` test file alone is named
(an error in `block`, since no signal read its tests). A Python older than 3.8, a Python run that fails, times out or
gives output Pharn Guard cannot read, and a `.py` test file whose head the parser refuses (a syntax error, nested too
deeply, too large) do not stop the other files: the modified and added `.py` test files are named in that message and the
signals that compare test text skip them, and in `block` that message is an error, so the check fails closed (the
accept label lowers it to a warning). A `.py` test file whose merge-base side alone the parser refuses stays a warning,
and so does one whose merge-base side the sources dropped as missing; TI03 compares the skips of such a file's head
against a base with no skip (see [docs/LIMITS.md](../LIMITS.md#what-ti03-misses)). TI03 resolves aliased skip spellings
(`import pytest as pt`) from the parser's own reading of a file's top-level imports, so on a side the parser did not
read, aliased spellings are not read there; only the literal ones are. In JS/TS test files, TI03 and TI04 also read a skip
or focus called through a same-file top-level `const` alias (`const d = describe.skip;`), taken from the test index's
own parse, when the name is bound exactly once in the file; on a side the index did not read, only the literal spellings
are read (see [docs/LIMITS.md](../LIMITS.md#what-ti03-misses)).
The JS/TS test files of the same change are still compared. When TI02 and TI05, or TI09, did
not run at all because the test text could not be read (a shallow checkout, or `pr-number` mode), or because no
Python was found, that message is an error in `test-integrity: block`, so the check fails closed. A test file the
change modifies that cannot be read at HEAD (nested too deeply, over 512 KiB, pushed past the 200-file cap) is an
error in `block` too, and a file cut past 5000 changed lines or at an added line longer than 400 characters makes
`TEST_INTEGRITY_TEXT_TRUNCATED` an error in mode `block` for every file it names: a test file in JS/TS, Python or Go,
modified or added, a workflow, a modified or renamed `package.json`, a pytest config file, a source file or the
Pharn Guard config. A line counts as cut only when a character other than a space, a tab or a carriage return lies past
character 400; a long line only on the removed side does not count for the line cut (the 5000-line cut counts added and
removed lines). The part of a long added line past character 400 is read once, up to 64 KiB, for the tokens the
line-reading signals react to, and a long added line marks the file only in four cases: a token past character 400 or
a marker across character 400 (a quote or a bracket still open at character 400 after a token); a line longer than
64 KiB; any character other than a space, a tab or a carriage return past character 400 in a workflow, a
`package.json`, a pytest config file or the Pharn Guard config; and the same in a JS/TS test file whose added lines hold
`expect.extend(`. A change past character 400 with no token, such as an inline snapshot's value, gives no message
([docs/LIMITS.md](../LIMITS.md#8-size-limits)). The accept label lowers both, in the Action only; the CLI has no accept label, and the cut is not
reported in mode `off`. So is a modified test file the sources dropped on one side
past the 200-file or the 16 MiB total cap, or as too large, non-UTF-8 or an unsafe path while the other side was read.
An added JS/TS test file that cannot be read stays a warning, and so does a file already out of reach on both sides (too
large or non-UTF-8 at the merge base and at HEAD), while an added test file cut past 5000 changed lines is an error in
mode `block`. A cut generated file that a signal reads gets past `block` with the accept label, applied by a reviewer who
is not the PR author (Action only), or with mode `warn`. The CLI has no accept label, so a `pharn-guard check` run in mode
`block` exits 1 on such a file, and mode `warn` keeps it a warning. The next paragraph names the files no signal reads.
A file renamed into a test path from a path that is not a test file counts as an added one. The
test files the change modifies are read before the added and deleted ones.
The Python parser has its own cap of 200 files, shared by the merge base and HEAD: a modified `.py` test file counts once on each side and an added
or deleted one once, so about 100 modified `.py` test files (fewer when the change also adds or deletes some) can push
a modified one past it at HEAD, which is also an error in `block`.

A changed file that the root `.gitattributes` at the merge base marks `linguist-vendored` is read by no test-integrity
signal and is not counted for the cut, so a vendored bundle that is committed on purpose does not fail `block`. The
marker is read from the merge base only, never from the pull request, so a pull request cannot exempt its own file.
The marker counts when it is set (`linguist-vendored` or `linguist-vendored=true`) on a line whose pattern is one of
five forms: `**/name`, `dir/**`, `*.ext`, a bare name, or a path with a `/` and no `*`; the last matching line decides,
as in git. Any other spelling of the marker (`linguist-vendored=false`, a leading `-` or `!`, a prefix with a value) and
any other pattern form grants nothing, and a line that could unset the marker and cannot be read makes the reader
exempt no path at all. As in git, a space, a tab or a carriage return separates attributes, and a line with an
invalid attribute name (such as a trailing `# comment`) is dropped: it grants nothing. A renamed file is exempt only
when both its paths are vendored. `linguist-generated` grants
nothing. A changed vendored file that a signal would otherwise have read is named, every one with no cap, in one
`info` message, `TEST_INTEGRITY_VENDORED_SKIPPED`, so a skipped file is never silent. A vendored root coverage.py file
whose text TI09's effective comparison read is not skipped, and is left out of it. Diff coverage, the other checks
and the tests-exercise check still read these files, and a changed vendored test file still counts there as evidence
for the sources it imports. A compare-API diff and the CLI without a local base have no merge-base copy, so nothing is
exempt there.

The block signals were measured on 600 merged pull requests of three open-source vitest repositories: TI01, TI02 and
TI11 each falsely block 1 of 600 (0.17 %). The method, the reviewed findings and the warn and info signals' sampled
precision are in [docs/PRECISION.md](../PRECISION.md#official-results-v030-2026-10-26).

This is the "Test integrity" section of the report for a change that turns `it(` into `it.skip(` in
`src/cart.test.ts`, in mode `block`:

> ### 🔍 Test integrity
>
> - ❌ **TI03** `src/cart.test.ts:12` — An unconditional skip was added to a test that the diff shows existed before this change, so that test no longer runs.
>   - Hint: Remove the skipping of the test so it runs again, or say in the PR why it must stay, for example a test that fails in CI; a reviewer who is not the PR author can record that sign-off by applying the accept label `pharn/accepted`.

The benchmark for this is Skylos's list of nine ways to hide a failing test. The nine cases are reproduced in vitest
under `fixtures/skylos-nine/` and pinned by tests: the signals of v0.11.0 catch **8 of 9** (`deleted-test` by TI01,
`added-skip` by TI03, `emptied-assertion` by TI05, `deselect-setting` by TI09, `replaced-test` by TI02,
`loosened-assertion` by TI06, `edited-expected-value` by TI07 and `always-true-matcher` by TI17). The other one is
missed: `hard-coded-answer`, which TI15 also missed before it stopped being emitted. What each signal misses is in [docs/LIMITS.md](../LIMITS.md#what-test-integrity-does-not-catch).

The same nine are reproduced for pytest under `fixtures/skylos-nine-pytest/`, where the signals catch **8 of 9**; the
case-by-case table is in [docs/PRECISION.md](../PRECISION.md#3-skylos-nine-what-pharn-guard-catches).

## What fails in the quick start

The README quick start sets `test-integrity: block` and no policy. In that configuration a cheat fails the check only
when its signal reports it at `block`; the rest are shown in the comment and the report and never fail the check. With
the default `warn`, none of them fails the check.

| The change | Signal | Quick start (`block`, no policy) | With `examples/policy-strict.json` |
| --- | --- | --- | --- |
| deletes a test file | TI01 | fails | fails |
| removes a test from a test file that stays | TI02 | fails | fails |
| adds an unconditional skip to an existing test (`it.skip`, or `ctx.skip()` or `this.skip()` at the top of its body) | TI03 | fails | fails |
| adds a `.only`, `fit` or `fdescribe` | TI04 | fails | fails |
| empties a test of all its assertions | TI05 | fails | fails |
| loosens a test-runner setting or the coverage scope | TI09 | fails | fails |
| weakens the test script in `package.json` | TI10 | fails | fails |
| removes the CI test command or the `pull_request` trigger | TI11 | fails | fails |
| adds a coverage-ignore comment to source | TI13 | fails | fails |
| lowers the threshold or widens an exclusion in the Pharn Guard config | TI14 | fails | fails |
| adds invisible or bidirectional Unicode | PI01 | fails | fails |
| edits an expected value to match a source change | TI07 | fails | fails |
| uses an always-true matcher (`expect.anything()`, a pass that is always true) or a value compared with itself (`expect(x).toBe(x)`) | TI17 | fails | fails |
| moves an assertion under a condition that is always false (`if (false)`, `if 0:`) | TI06 | fails | fails |
| weakens a matcher (`toEqual(x)` to `toBeTruthy()`) | TI06 | warns | fails |
| mocks the module under test | TI12 | warns | fails |
| adds hidden Markdown or a known injection phrase ("ignore previous instructions") to an agent file | PI02, PI03 | warns | fails |
| regenerates snapshots in bulk | TI08 | warns | warns |
| adds a lint or type suppression to a test file | TI16 | info | info |

TI07, TI17, the body skip of TI03 (`ctx.skip()`, `this.skip()`) and the always-false condition of TI06 fail as shown
since v0.13.0; on v0.12.0 and earlier they warn without failing the check.

The table names each signal's main case; the levels of the other cases (a conditional skip, fewer assertions, a raised
retry count) are in the signal table above, and a block in any row can be signed off with the accept label.

To raise TI06, TI12, PI02 and PI03 to `block`, use the policy in
[`examples/policy-strict.json`](../../examples/policy-strict.json): set the same keys in your organization's policy on
pharn.dev, or commit the file (for example as `.pharn/policy.json`) and set `policy: file:.pharn/policy.json` on the
Action. A `file:` policy replaces the app's, can only raise a level, and a pull request that edits it fails with P09
by design ([Org policy](../policy.md)). The CORE-618 precision run measured TI07 at a 0.2 % false-block rate (2 of 1,200
PRs) and TI17 at 0.0 % (no finding), so both block by default. TI07 at `block` stops about 1 PR in 110 (11 of 1,200,
0.9 %), 8 of its 9 true blocks being deliberate behaviour changes that a reviewer signs off with the accept label. TI06
and TI12 stay `warn` because every finding they produced was false; see
[Per-signal precision at block](../PRECISION.md#per-signal-precision-at-block-2026-12-01).

Two exact forms fail in `block` with no policy although the rest of their signal does not: an assertion moved under a
condition that is always false (TI06) and an unconditional `ctx.skip()` or `this.skip()` at the top of the body of a
test that existed (TI03, like any unconditional skip of an existing test). Forced to `block` in the full re-run after
N1 (`docs/PRECISION.md`, "Full re-run after N1 (2026-12-06)"), neither gave a finding in 1,200 PRs, and neither has a
use in a test that existed. An exit call added to a test or setup file (TI03) stays `warn`: both of its 2 findings in
that run were false (0.2 %).
