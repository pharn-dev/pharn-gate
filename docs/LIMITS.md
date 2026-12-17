# Pharn Guard — Limits

What Pharn Guard does **not** guarantee, stated plainly. Pharn Guard is pre-1.0 (releases: [`CHANGELOG.md`](../CHANGELOG.md)).
These are the design's inherent limits and the known gaps in what is built. For the security design
see [`THREAT-MODEL.md`](./THREAT-MODEL.md).

## 1. What diff coverage measures

- **Coverage is not test quality.** A covered line was executed by some test; nothing says a test
  asserted anything about it. A suite that runs code without checking results scores 100%.
- **Only added lines count.** Removed lines and unchanged context are not measured (a moved line
  counts as added at its new position). A change that deletes the tests for code it leaves in place
  does not lower diff coverage. Pharn Guard names a deleted test file, or one renamed to a name that is
  not a test file, in `TEST_FILES_DELETED` (info only; the verdict is unchanged), and reports the
  ones whose removed lines define tests as TI01 (see "What TI01 misses" below). A test file is
  recognized only by name: `.test.` or `.spec.` with a JavaScript or TypeScript extension (`.js`, `.jsx`, `.ts`,
  `.tsx`, `.mjs`, `.cjs`, `.mts` or `.cts`), `.e2e.ts`, `.pw.ts`, `test_*.py`, `*_test.py`, `*_test.go`, or any file in a
  `test`, `tests` or `__tests__` directory. An added skip or focus marker in a test file is TI03 or TI04. A test case deleted from a file that stays is
  TI02, an emptied test body or fewer assertions TI05, and a weakened assertion TI06 (see "What TI02 misses", "What
  TI05 misses" and "What TI06 misses" below).
- **What TI01 misses.** TI01 reads line patterns, not syntax. (1) A test file counts only if its
  removed lines start with `it(`, `test(`, `describe(`, `context(`, `specify(`, `def test_` or
  `func Test`; a test written another way (a custom wrapper, a `Deno.test(` call) reads as not
  defining tests. (2) A source file of the same name deleted anywhere in the change makes the
  finding `info`, so an unrelated `foo.ts` deleted beside `foo.test.ts` exempts it. (3) A rename
  shows only the lines it edits, never the tests the file keeps, so a test renamed to a path that is
  not a test file counts on its path alone, edited or not, and a helper renamed out of `tests/`
  counts too. A test file whose name matched a test basename pattern and is renamed so that its
  name matches no test basename pattern counts as renamed away even when it stays in a `test`,
  `tests` or `__tests__` directory (`src/cart.test.ts` to `src/__tests__/cart.test.ts.bak`); a file
  whose name matched no pattern renamed inside such a directory does not. TI01 decides this by name
  and does not read the runner's settings, so a runner that still collects the new name keeps
  running the tests (Jest's default `testMatch` collects every JS/TS file under `__tests__`, so
  `src/cart.test.ts` renamed to `src/__tests__/cart.ts` still runs): a known false block, cleared
  with the accept label. (4) A test file emptied but not deleted is not TI01; TI02 reports
  the tests it removed. (5) Text is kept for at most 5000 lines per file and 400 characters per
  line; a deleted JS/TS, Python or Go file cut at that bound (past 5000 lines, or at a long line) with no test-defining line kept still
  counts, so a huge test file is never waved through, while a cut fixture, snapshot or data file
  under a test directory does not. (6) Only deleted JS/TS and Python source files of the package make a deleted test
  file `info` (a deleted `NOTES.md` or data file does not), and only when no JS/TS or Python file remains under the
  package directory at head, read from the tracked-file list; when that list is empty (`git ls-files` failed) no file
  is seen to remain. A package in another language deleted whole is therefore a `block` (`warn` in mode `warn`):
  `pkg/cart/cart_test.go` deleted with `pkg/cart/price.go` blocks, and so does a test file found only by its `test`,
  `tests` or `__tests__` directory deleted with package files of no JS/TS or Python extension. That is a known false
  block, cleared with the accept label; a source file of the same name deleted with the test still makes it `info`,
  see (2). A package that is the repository root never exempts a deletion. (7) A snapshot file (a basename that ends
  in `.snap`) is never a TI01 candidate, deleted or renamed away, because it holds stored output and no test; the `TEST_FILES_DELETED` message and `deletedTestFiles` still list it by its old
  path, and TI08 owns snapshot churn. A test file that stores tests in a `.snap` file is not read. (8) A deleted JS/TS or
  Python test file is `info`, not `block`, when the change keeps the base text of the file, every test name and every
  group name it held is added, in a test with at least one assertion, in another test file of the change (a test of an
  added file, or a test of a modified file whose full name is not at base), and every test it held is found again in a
  distinct one of those tests by its body: a body-token Jaccard of at least 4/5, or a new body that holds at least 4/5
  of the old body's distinct tokens and every assertion chain it held. Each test of the deleted file is compared by body
  with at most 256 not-yet-paired new tests with an assertion, in head order, after the first 256 of its leaf name; a
  test whose match lies past that bound keeps the file at the mode's level (`block`, `warn` in mode `warn`). A name
  alone never qualifies, so a file deleted
  and re-added under the same names with trivial assertions blocks; the moved tests are also judged by TI05, TI06 and
  TI07 as pairs. A test moved and refactored past those thresholds (a new fixture helper, say) keeps the file a
  `block`: a known false block, cleared with the accept label. A name added in a file the change does not touch does
  not count. The rule is off when the sources are missing, the base text was dropped, a compared file could not be
  read, or the Python interpreter was not found. A file with a same-name test file added has no name requirement, see
  (9). (9) A deleted test file for which the change adds a test file of the same name (the same stem, in another
  directory), or renames a file to one, is `info` only on body evidence, as in (8) and with no name check: every test it
  held must be found again, by body, in a distinct new test with an assertion (a Jaccard of at least 4/5, or a body that
  holds at least 4/5 of the old body's distinct tokens and every assertion chain it held). A test file of the same name
  alone softens nothing. Otherwise the file stays a `block` (`warn` in mode `warn`), and it blocks too when no sources
  are given or the text could not be compared, so a diff-only run never softens it. A test file renamed to a path that
  is not a test file is never softened by a same-name file. The tests found again are judged as pairs by TI05, TI06 and
  TI07. A replacement whose tests were rewritten past those thresholds is a known false block, cleared with the accept
  label. (10) TI01 does not read the test runner's include or exclude settings, so deleting a test file the runner
  never ran (a sample app's own test inside a `fixtures/` directory the vitest config excludes, say) still blocks: a
  known false block seen on the precision corpus ([PRECISION.md](./PRECISION.md#official-results-v030-2026-10-26)),
  cleared with the accept label. (11) A deleted or renamed-away JS/TS, Python or Go test file that git shows as binary
  (a `-diff` or `binary` attribute in `.gitattributes`, or non-text content) counts at the mode's level on its path
  alone, with no `info` softening: the diff shows no removed line, so its text was not read, and a change that hides a
  test file's text is the evasion this closes. The reason is fail closed, not "no text": a same-name source or the rest
  of the package deleted alongside, or a moved test, are evidence the same change controls, so they do not lower it. The
  known false blocks, each cleared with the accept label: a binary helper file under a test directory (`conftest.py`, a
  `.d.ts` or a helper module, which a text diff would not count), a binary test file deleted with its same-name source
  or with its whole package, and a test file deleted or renamed away under a `-diff` or `binary` attribute the
  repository already carried. A binary test file in another language, an image, a `.bin`, a `.json` or a `.snap` file
  is not counted.
- **Only lines the coverage report knows count.** An added line with no valid `DA` entry in the lcov file
  or no class-level `<line>` record in a Cobertura file (a comment, a type, a blank line, a
  declaration the tool does not instrument) is left out of the denominator. What is "coverable" is
  decided by your coverage tool, not by Pharn Guard.
- **Files missing from the coverage report are invisible.** A new source file that no test imports
  is often absent from the coverage report entirely, so it adds nothing to the denominator instead
  of counting as 0%. Configure your coverage tool to include all source files if you want untested files to count:
  [Make untested files count](coverage.md#make-untested-files-count) gives the setting for vitest (`coverage.include`;
  vitest 4 removed `coverage.all`), jest (`collectCoverageFrom`) and pytest-cov (`[tool.coverage.run] source`).
- **Deleted and binary files are skipped.** Renamed files are measured under their new path; a
  pure rename adds no lines. Rename detection is git's default similarity (`--find-renames`) and git's default rename
  limit since 2.33 (`-l1000`).
- **The diff is the whole repository's, and git's settings do not shape it, except a binary attribute.** It is
  `git diff --no-relative -O/dev/null --unified=0 --inter-hunk-context=0 --no-color --no-ext-diff --no-textconv
  --submodule=short --ignore-submodules=none --diff-algorithm=myers --indent-heuristic --find-renames -l1000
  --src-prefix=a/ --dst-prefix=b/ <base>...HEAD`, and git runs without `GIT_DIFF_OPTS`, `GIT_GLOB_PATHSPECS`,
  `GIT_ICASE_PATHSPECS`, `GIT_LITERAL_PATHSPECS` and `GIT_NOGLOB_PATHSPECS` in its environment; the rest of the
  environment, `GIT_DIR` included, is passed on. Neither the git config of the machine nor a line the change adds to
  `.gitattributes` or `.gitmodules` changes which files are read, in which order, which of them are renames, or which
  lines they add: not `diff.relative` (CORE-1249: run from a subdirectory, git listed only that directory's files),
  `diff.orderFile`, `diff.noprefix`, `diff.mnemonicPrefix`, `diff.context`, `diff.interHunkContext`,
  `diff.suppressBlankEmpty`, `color.diff`, `diff.external`, `diff.renames` or `diff.renameLimit`; not
  `diff.submodule`, `diff.ignoreSubmodules`, `submodule.<name>.ignore`, `diff.algorithm` or `diff.indentHeuristic`;
  and not the `textconv`, `command` or `algorithm` of a `diff.<driver>` that `.gitattributes` names. No textconv or
  external diff program runs. The order matters because the prompt-injection scan spends its added-text budgets in
  diff order. The rename limit matters because a missed rename is a delete and an add, which adds every line of the
  file and which TI01 and TI14 judge apart from a rename. `-l1000` is git's default since 2.33 (2.30 to 2.32 used
  400): past it, git finds only exact renames and, from 2.33, moves that keep the file name. An attribute that makes
  git show a file as binary still hides its lines: `-diff` or `binary`, from a `.gitattributes` the change adds or
  edits, from the machine (`core.attributesFile`, `$GIT_DIR/info/attributes`, `attr.tree`, `GIT_ATTR_SOURCE`), or a
  driver's `binary`. With a threshold, a covered source file shown so fails (`DIFF_BINARY_COVERED_FILE`). A test
  file, `package.json`, a workflow or the Pharn Guard config shown so has its own binary rule (TI01,
  `TEST_INTEGRITY_INDEX_UNAVAILABLE`, TI10, TI11 and TI14 in [output.md](output.md)). An agent instruction or Markdown
  file shown so is not scanned for prompt injection, and no message says so
  ([Prompt-injection scan](#prompt-injection-scan)).
- **Pharn Guard needs git 2.30 or later.** It resolves the base with `git rev-parse --end-of-options`, which git 2.30
  added. With an older git the base does not resolve: the CLI exits `2`, or with `--base` on git 2.28 or 2.29
  measures the diff without reading anything at the merge base; the Action takes the diff from the GitHub compare
  API, as for a shallow checkout ([section 2](#2-when-an-input-is-missing)).
- **No coverable changes passes.** When none of the added lines are tracked by the coverage report,
  the verdict is `pass` with `NO_COVERABLE_CHANGES`, even with a threshold of 100. This holds only
  when the coverage report's paths match tracked files; a report whose paths match none is
  `COVERAGE_PATHS_UNMATCHED` instead (section 7). TI10 and TI11 report a test command whose coverage flags narrow the
  scope (a `--coverage.include`, `--collectCoverageFrom` or `--cov=<value>` that leaves the changed file out, for
  instance). A changed file absent from the head coverage report is still not counted as uncovered: the base coverage
  report is not available, so whether the base setup would have measured it cannot be decided.
- **Exclusions apply to changed files only.** Patterns from `coverage.exclude`, `--exclude` and the
  Action's `exclude` input (merged, never overriding each other) remove matching changed files from
  every count and from the table. They are listed in `diffCoverage.excludedFiles` and in the
  comment's "Excluded" summary; a deleted file is never listed. The agent setup inventory and
  `COVERAGE_FILE_EMPTY` are unaffected, and a change whose every file is excluded is the
  `NO_COVERABLE_CHANGES` pass.
- **The glob subset is small.** `*`, `**` as a whole segment and `?`, anchored at the repository
  root, matching the whole path, case-sensitively. Not supported, and rejected with an error rather
  than matched literally: braces, `[...]` classes, negation (`!`), backslashes, unanchored
  gitignore-style patterns (`foo/` or `*.ts` matching in subdirectories: use `**/*.ts`), `..`
  segments, and case-insensitive matching.
- **A pattern has at most 1,024 characters.** An exclusion glob (from `coverage.exclude`, `--exclude`, the Action's
  `exclude` input, a coverage-file glob or a `--junit` glob) longer than 1,024 characters after trimming is a config
  error (exit 2 on the CLI) that names the limit and quotes only the pattern's first 40 characters.
- **Coverage paths must be relative to the repository root.** `SF:` paths are matched exactly
  (case-sensitive) against repo-relative diff paths. Absolute paths under the repo root are
  relativized. In a monorepo, a coverage file whose paths are relative to a package directory
  matches nothing unless a coverage root is set. The same holds for Cobertura `filename` values:
  they are joined to the report's `<source>` entries, and a report made inside a package directory
  yields paths relative to that package, which match nothing unless a coverage root is set.
  Section 7 describes the check that reports this and the setting that fixes it. A relative
  `filename` that starts with `..`
  (after normalization) is joined only to the first 16 distinct `<source>` entries; past them it
  is used as written. Other filenames are joined to every source.
- **Percentages are rounded to two decimals, but the threshold is compared exactly.** 15,999 of
  20,000 lines (79.995%) fails a threshold of 80. When rounding up would show a failing coverage as
  reaching the threshold, it is rounded down instead (79.99%), so the number shown agrees with the
  verdict. 100% and 0% are reserved for exactly all and exactly none covered.
- **Threshold 0 gates no percentage.** Any measured coverage meets it, and the report says so with
  `DIFF_COVERAGE_UNGATED`, as it does without a threshold. Unlike no threshold, it still makes a
  missing coverage file or diff an error (below).

### What TI14 misses

TI14 compares the config's committed copies at the merge base and at HEAD (CORE-426): the CLI with `--base` and the
Action read both from git objects, parse them as the config is parsed, and report a threshold the head copy lowers or
drops and a `coverage.exclude` pattern only the head copy has. An edit that exists only in the working tree changes
nothing, and a line padded past the kept-line cap, a threshold written `080` or an item of `coverage.file` that equals an
exclusion no longer matters. The diff lines still say which line a finding sits on.

TI14 falls back to reading the added and removed lines of the config, one line at a time, in these cases: a copy at HEAD
that cannot be read or does not parse (a symbolic link, a file or a submodule on the way to the config at HEAD, a blob
over 1 MiB, text that is not UTF-8, or an object the clone does not hold), an unreadable copy at the merge base (a
shallow checkout, a link), a diff given to `check()` without the copies, a config renamed onto or off the config path (off it
only while another file takes its place at HEAD), a run without `--base`, and a binary config. The fallback never reads "nothing changed". The local diff is
`--unified=0`, so there are no context lines. The misses below apply only when it falls back to the diff lines, except
where one says otherwise.

- **No context lines.** Only when it falls back to the diff lines: a bare `- item` line added to a list cannot be tied
  to its key. It counts as an exclusion only when it follows an added `exclude:` key line in the same hunk, or when its
  value is one of the exclusion patterns the check was given or, when the check ran with the config's copy at the merge
  base, one of the `coverage.exclude` patterns of the copy the change leaves (CORE-95). So a pattern also given by the
  workflow input can make an item added to `coverage.file` read as an exclusion (an item of `coverage.file` read as an
  exclusion), and an exclusion appended to a list is missed when neither names it (a list item that cannot be tied to
  its key; a copy the change leaves that does not parse names none).
- **Two copies compared.** In the fallback, when the CLI or the Action has both working-tree copies, TI14 also
  compares the `coverage.exclude` lists of the config's copy at the merge base and the copy the change leaves (the
  working tree's), so an added exclusion is found whatever the length of the line, even when the line is padded past the
  kept-line cap. Both copies here means the copy at the merge base (or none for a config the change adds, an empty list)
  and a copy the change leaves that parses. It does not apply when the committed copies decide. There is at most one
  exclusion finding per config, the diff-line one when both rules fire.
- **The diff lines still count.** When the committed copies decide and the diff lines read a threshold lowered or
  removed, or a pattern added in an `exclude: [..]` list or under an added `exclude:` key, that the copies do not show
  (copies given to `check()` that do not match the diff), the diff-line finding is kept: the copies never drop a finding
  the diff lines give. A bare list item that only a known pattern makes an exclusion, and a threshold the line reader
  cannot compare, are not kept; the copies settle those. An exclusion item in the diff lines is read as the config
  reads it, a double-quoted item decoded (`"gen/\u002a\u002a"` is `gen/**`), so an escaped pattern rewritten in plain
  form, or the other way round, is no new pattern.
- **Where a finding sits.** When the committed copies decide, an exclusion finding is on the line that holds a new
  pattern: the added line of the first new pattern, else the first added `exclude:` line. A `coverage.file` item that
  equals an exclusion pattern is not that line, so with such an item and a real new exclusion in one change the finding
  moves to the new exclusion's line. A number only a parsed copy gives (a threshold whose line was padded) is written in
  plain decimal form, the shortest that reads back as the same number, so trailing zeros are dropped (`92.50` is
  `92.5`) and more than about 17 significant digits are rounded.
- **What it reports applies later.** Since 0.12.0 a change that edits the config is checked with the config at the
  merge base, so a looser setting TI14 reports does not loosen this pull request's own check; it applies to every pull
  request after this one merges, which is what the finding asks the reviewer to confirm.
- **Threshold by line.** Only a plain decimal number on a `threshold:` line counts, read as the config reads it:
  the key and the value may be quoted, a double-quoted value is decoded (`"\u0037\u0030"` is 70), and any number of
  decimals is read. A value moved onto another key, and a threshold set by the workflow input (which the config can
  only raise, and which is out of the diff's reach) are not seen. A config renamed with no edits shows no lines, so
  the fallback gives it no threshold finding; with the committed copies, a config renamed off the config path with
  nothing in its place (to `ci.yaml`, `CI.yml` or another directory, none of which Pharn Guard reads) is compared as a
  deleted one, so a threshold it had is a removed threshold, on the line it had at the merge base. In the
  fallback, a removed threshold whose replacement the line cannot be read as a plain number (an empty value, a value
  padded past the 400-character kept-line cap, a padded threshold line) is a finding too: TI14 fails closed rather than
  guess what the config read. When the committed copies decide, the copies are compared as numbers, so a padded value
  that went up gives no finding, and an emptied `threshold:` (no value, so no threshold) is a removed threshold,
  reported on the line it had at the merge base.
- **A binary config.** A config that git shows as binary (a `-diff` or `binary` attribute in `.gitattributes`, or
  non-text content) and that the change modifies, renames or deletes is one finding with a fixed sentence and no line
  number, because the diff shows no line to read. An added binary config gives nothing; a text diff of an added config
  has no base threshold to compare, so only an `exclude:` list it adds is a finding.
- **One comment rule.** TI14 and the config reader end a value at the same `#`: one that starts the line or follows a
  space or a tab, as YAML says. A `#` after any other Unicode space (U+00A0, U+3000, U+FEFF, ...) is not a comment
  to YAML, and the config refuses it with an error naming the character, so `threshold: 50<U+00A0># lowered` can no
  longer set a gate TI14 does not see.
- **The config path is matched exactly.** TI14 and `CONFIG_CHANGED_IN_DIFF` find the config in the diff by its exact
  repo-relative path, case included. A `config` input or `--config` that names `.pharn/CI.yml` on a case-insensitive file
  system while git holds `.pharn/ci.yml` reads the file but gives neither for an edit to it. The operator sets that
  input, not the pull request; name the config as git stores it.
- **Any new pattern counts.** An exclusion that swaps one generated directory for another is reported like one that
  hides source; the finding is a prompt for a reviewer, and the exclusion's pattern is not judged.
- **Kept text is capped** at 5000 lines per file and 400 characters per line (section 8). A diff that reaches
  `check()` already parsed without kept text (not through `readDiffChunks` or a diff text) yields no TI14. The
  comparison of the two copies does not depend on the cap.

### What TI11 misses

TI11 compares the triggers, jobs and steps of each changed workflow's committed copies at the merge base and at `HEAD`
(`.github/workflows/*.yml` and `*.yaml`). The copies are read from git objects and never from the working tree, under
the caps of the path-filter read (below), and a text the diff reader cuts (a line past 400 characters, a file past 5000
lines) hides nothing in them. It matches a step inside its job by id, then name, then `run` text, then place. TI11
reads the diff lines only for a workflow with an unknown copy: no copy read (the compare-API diff, `pr-number` mode, a
shallow checkout), a copy past a size cap, a binary file, a copy the sources dropped, or a shape the reader refuses
(anchors, aliases, tags, merge keys, a second document, tab indentation, a flow or a quoted scalar that does not
close). The rest of this list says what each reading misses, and says which reading it describes.

- **An unknown copy.** A workflow with an unknown copy keeps every miss of the line reading: the diff-line bullets below
  (a removed step excused by a matching line elsewhere in the diff, the position of a line in its hunk, a flag line
  that cannot be tied to a step) describe it, and the other copies of the same diff are still decided from their
  parsed copies. A workflow renamed out of `.github/workflows/` with no edit whose merge-base copy is unknown gives no
  finding, because it has no diff line to read; one whose merge-base copy is known is judged from that copy (a removed
  trigger and a removed step), under the entry's new path, and so is a deleted workflow.
- **Gains are a job's or a step's own key.** `continue-on-error`, `if` and `timeout-minutes` are read only as a job's or
  a step's own key, and a gain is a key the node has that its counterpart lacks with the same value. A job whose id
  changes has no counterpart, so such a key it already had is reported as added; so is the key of a step moved into
  another job. An `if:` other than a literal false or an event-name test, a job-level condition written another way and
  a timeout of 2 minutes are not seen. These rules are `warn` in every mode but `off`. In the line reading of an
  unknown copy an added line cannot be tied to a test step or to the job it sits in.
- **A binary workflow.** A workflow file that git shows as binary (a `-diff` or `binary` attribute in
  `.gitattributes`, or non-text content) has no text to read, and TI11 reads only text. Whether the PR adds,
  changes, renames or deletes it, it is one finding with a fixed sentence and no line number, at the mode's level. A
  long-standing attribute on a workflow therefore blocks every PR that touches that file; the accept label clears it.
- **Steps are paired, not lines.** A step with no counterpart by id, name or `run` text is paired with the step at its
  place in the job, so a test step replaced by another step gives the changed-command sentence, and a step with no
  id, name or `run` text that stands where a deleted test step stood is paired with it. Only a step's `run` text is a
  test command: text under a step's `with:` is not read, so a test command an action runs from an input is not seen,
  and a package list under `with:` or a block of text under `env:` never keeps or loses a step. Command text inside a
  step's script (a heredoc) still counts as a test command, a command folded over several lines in a `>` block and one
  continued with a backslash at the end of a line are read line by line, as the line reading reads them, so a flag on a
  continuation line is not part of the key. A removed test step is kept by a test command that more steps of a
  changed workflow run at HEAD than at the merge base (a count per workflow file, so swapping two steps' `id` or `name`
  keeps nothing), or, in its own workflow, by another step that gains the command in its `run` text, whether or not that
  step has a counterpart (a step of the same job first, each gain making up one loss).
- **Test commands by name.** A removed command counts only if it is a package-manager test script (`npm test`,
  `npm t`, `pnpm -r test`, `pnpm --filter core test`, `yarn test:unit`, ...), `vitest`, `jest`, `mocha` or
  `playwright test` (directly or through `npx`, `pnpm`, `pnpm exec`, `yarn`, `bunx` or `bun x`), `node --test`,
  `bun test`, `deno test`, `pytest`, `python -m pytest`, `python -m unittest`, `tox` or `nox` (directly or through
  `uv`, `poetry`, `pipenv`, `pdm`, `hatch` or `rye run`) or `go test`, alone or in a `&&`/`;` chain. A script run
  another way (`make check`, a shell script, a task runner such as `turbo run test` or `nx test`) is not seen.
- **Moved steps.** A test step removed from one place whose command is added on the `run` line of a step in any
  changed workflow of the same diff counts as moved: a step moved into a job that does not run on pull requests still
  counts as moved. For a workflow with an unknown copy the added lines of the diff decide, a matching line elsewhere in
  the diff excuses a removed step there, and a line that is no step (a block of text under `env:`, a `with:` input)
  can excuse it too. A step removed from a workflow whose copies are read is kept only by a command more steps of a
  read workflow run at `HEAD`, or by an added line whose key is `run` (or a line of the block an added `run: |` or
  `run: >` opens) in a workflow with an unknown copy: its other added lines keep nothing there, since a pull request
  decides which copies are unknown (one YAML anchor is enough). The line is keyed on the word `run` anywhere in that
  file, not on a step's `run:`, so an `env:` variable or a `with:` input named `run`, or a `run:` line inside an `env:`
  or `with:` block scalar, still keeps the step, as in the line reading. A command added inside such a workflow's
  `run: |` block below an unchanged `run:` line keeps nothing, a known false block. A step added to a local reusable
  workflow under `.github/workflows/` that the same diff adds or changes (one whose top-level `on:` names `workflow_call` and none of
  `pull_request`, `pull_request_target` or `push`) counts only when a job calls it (`uses: ./.github/workflows/test.yml`)
  in a workflow TI11 can read: an added line of the diff, or the head copy of a changed workflow. Moved into a reusable
  workflow that no readable job calls, the step is a removal and blocks; when the only caller is a workflow the diff
  does not change, that is a known false block, which the accept label clears. When the head copy of the reusable
  workflow cannot be read, its added lines decide whether it is one, so a modified reusable workflow whose `on:` the
  diff does not show counts as moved. A call is a job's own `uses:` key or its flow mapping, read from the `jobs:` of a
  copy TI11 holds whole (a head copy, or an added file); for a modified caller with no head copy only a `uses:` key
  indented four spaces counts, so a call laid out another way there is a false block. A `uses:` under `env:`, `with:`,
  a step or a `run:` block is no call. Whether the calling workflow itself runs on pull requests is not checked. A test
  job moved into a reusable workflow the diff does not change, a reusable workflow in another repository or a
  composite action (a local `.github/actions/<name>/action.yml` added in the same diff included) is a removal of its
  steps and blocks: neither a called workflow outside the diff nor an action file is read. That is a known false block
  for a real move, which the accept label clears.
- **A narrowed command with nothing removed.** A modified test command that gains a positional path (`vitest run` to
  `vitest run src/one.test.ts`) is a removal. An added step that runs only named test files
  (`npx vitest run src/one.test.ts` in a new step or a new workflow file) is a `warn`, in every mode, unless a full run
  of the same command (the key without the test files) is added on another line of the diff, or the same step is
  removed elsewhere in it; a file that gives the removed-step signal or the narrowed-scope signal gets no warn. Directories and globs are not judged
  (`npx jest src/cart`), and a full run in an unchanged workflow is not read, so a new narrow step beside an old full
  run warns. Added lines are read one at a time, so a test command continued with a backslash
  (`npx vitest run \` with the file on the next line) gives no warn. Two false warns: a flag value whose name is a test
  name counts as a named test file
  (`npx vitest run --config vitest.config.e2e.ts`), and a full run kept on another added line with any extra flag, a
  report flag included (`npx vitest run --coverage` beside `npx vitest run src/smoke.test.ts`), does not excuse the
  step.
- **Commands compared by key.** Each test part of a `&&`/`;` chain gets a key, and a removed line is a loss when one of
  its parts has a key that no added line of the diff has. A package-manager script run keys on the script with its
  workspace flags and arguments (`npm run test`, `npm t`, `yarn test` and `pnpm test` are one key, `bun run test` too;
  `pnpm --filter core test` and `pnpm test src/a` are different keys), and a runner keys on its command without the
  launcher (`npx vitest run`, `pnpm exec vitest run` and `vitest run` are one key). A swap of package manager
  therefore passes, and a narrowed run is still a removal. Bare `bun test` starts bun's own runner, not a script, so it
  keeps its text as its key.
- **Report flags added to a test command.** A removed command is kept by an added one that equals it plus flags from an
  allow-list of flags that only turn reports on: exactly `--coverage`, `--coverage=true`, `--coverage.enabled`,
  `--coverage.enabled=true`, `--cov`, `--cov=<value>`, `--cov-branch` and `--ci`; the name alone or the name with
  `=<value>` of `--coverage.reporter`, `--coverage.provider`, `--coverage.reportsDirectory`, `--coverageReporters`,
  `--coverageProvider`, `--coverageDirectory`, `--cov-report`, `--reporter`, `--reporters` and `--junitxml`; and `-v`
  or `-q` only where the runner reads them as verbosity (pytest, `python -m pytest`, `python -m unittest` and tox,
  directly or through an environment wrapper, and `go test`). It is a list, not a prefix match: a flag that narrows
  what coverage measures or turns it off (`--coverage.exclude=...`, `--coverage.include=...`,
  `--coveragePathIgnorePatterns=...`, `--collectCoverageFrom=...`, `--cov-config=...`, a threshold such as
  `--cov-fail-under=0`, `--coverage=false`, `--coverage.enabled=false`, `--no-cov`) is not on it. On a command with no
  coverage switch, adding one is a removal, as before; on a command with one it is a narrowed scope or a kept form
  (the next bullet). So `pytest` to `pytest --cov=src --cov-report=xml`,
  `vitest run` to `vitest run --coverage` and `jest` to `jest --ci --coverage` give nothing. The flags may sit anywhere
  after the runner, every flag the removed command had must still be there (dropping one is a removal, a coverage scope
  flag of a command read with certainty excepted), and the other tokens must be the same, in order. A separate value counts only after `--cov-report`, `--junitxml`, `--reporter` or
  `--reporters`, which always take one, and only when it does not start with `-`: `pytest --cov src` and
  `vitest run --coverage src/billing` are removals, because `src` may be a test path. A flag or value with a shell
  operator, a quote, a glob or a `$` in it is no flag (`--cov=src||true` is `--cov=src || true` to the shell). For
  vitest, jest, mocha, Playwright, `node --test` and package-manager scripts, `-v` prints the version and runs no test,
  so it is a removal there. Anything else the command gains (a path, `-k`, `|| true`, `--passWithNoTests`,
  `--exclude`, any other flag) is a removal. `--cov=<value>` names what pytest-cov measures, so only a first
  `--cov=<value>` (`pytest` to `pytest --cov=tests`) still passes TI11 when the value leaves the changed source out;
  the changed lines then have no coverage data for the diff coverage gate to grade. One removed command is compared with
  at most 16 added commands that differ from it only in such flags; past that it is a removal.
- **A test command changed in place.** A removed test command whose step has a counterpart (matched by id, name, `run`
  text or place) is judged by the pair, not by the keys. For a workflow with an unknown copy the pair is the added line
  at its position in the same changed block (the same number of unchanged lines before it in the hunk, the n-th removed
  line with the n-th added one). When TI11 cannot read the pair as the same test run it gives one finding
  at the mode's level, at the removed command's line, with its own sentence:
  `A step's test command was changed to one Pharn Guard cannot read as the same test run.`
  A command that is removed with no counterpart keeps the removed-step sentence. A respelled test command is a finding
  where its step or its job gains `continue-on-error: true`, a disabling `if:` or a timeout of 0 or 1, so the excuse
  below is withdrawn there. It is one too, for a parsed copy as for an unknown one, where its changed block in the diff
  (the changed lines at its position in the hunk) also adds `continue-on-error: true` or a disabling `if:` on any line,
  a neighbouring step's included.
  - **What passes.** Both lines are one-line `run:` steps with plain tokens, and both read as the same run: the same
    runner with the same arguments in the same order, and every report flag of the removed command (exactly
    `--coverage`, `--cov`, and `--coverage.reporter=`, `--cov=`, `--cov-report=`, `--junitxml=` and `--reporter=` with a
    value) among the replacement's. A launcher is read (`npx`, `bunx`, `pnpm exec`, `pnpm dlx`, `bun x`, `npm exec`,
    and bare `pnpm` or `yarn` before a runner), and so are `python -m pytest`, `python -m unittest`, `uv run` and
    `poetry run`. A root script is read at HEAD (`npm test`, `npm run <name>`, `pnpm test:coverage`, `yarn run <name>`)
    through at most four scripts, so `npm test` to `npm run test:coverage` passes when the script is
    `vitest run --coverage`. A `vitest` with no subcommand (nothing after it, or a flag first) reads as `vitest run`,
    because vitest runs once and does not watch when `CI` is set, so `npm test` with the script `vitest` to
    `npx vitest run --coverage` passes; `vitest watch`, `vitest dev` and a filter do not. A pair that passes gives no
    finding, and its added line is not judged as a new step that runs named test files.
  - **What still blocks.** `make test`, `tox` or `nox` in place of another runner, a task runner or a script file
    (`./scripts/test.sh`), a command that gains an argument (`-t`, `-k`, a path, `--grep`, `--passWithNoTests`), a
    shell operator (`&&`, `;`, `|`, `||`), a dropped report flag or a changed report flag value, a command that
    narrows coverage (`--coverage.exclude=src`), `vitest watch` against `vitest run`, a multi-line `run:` block, a step with
    a `working-directory` (the step's own key or a `defaults.run` of the job or workflow), a line inserted before the
    new command (the pair shifts; in the line reading of an unknown copy only, because a parsed copy pairs the steps by
    id, name, `run` text and place), a file cut at the diff reader's line bounds, and a step or a job that gains
    `continue-on-error: true`, a disabling `if:` or a `timeout-minutes` of 0 or 1 (and, in both readings, a changed block
    that also adds `continue-on-error: true` or a disabling `if:`). With the diff from the compare API (the compare-API fallback) no
    workflow or script text is read, so a script respelling blocks there; a respelling that reads no script
    (`pytest` to `python -m pytest`) still passes.
  - **The gates.** Any respelling, a direct one (`pytest` to `python -m pytest`) included, blocks when the diff adds or
    removes a `working-directory:` line anywhere in the same workflow (a step's, a job's or a `defaults.run`), since
    the command may then run another directory's tests. A script respelling blocks in a pull request that also
    touches a root package-manager config file (`.npmrc`, `.yarnrc`, `.yarnrc.yml`, `.pnpmfile.cjs`,
    `pnpm-workspace.yaml`, anything under `.yarn/`) or whose
    workflow names an `npm_config_`, `yarn_` or `pnpm_config_` setting, because those change what the script runs. A
    bare `pnpm` or `yarn` before a runner is read only when the root scripts can be read and none is named after the
    runner. A `uv run`, `poetry run` or `python -m` respelling blocks in a pull request that also touches, at any
    depth, a `pyproject.toml`, `setup.py`, `setup.cfg`, `uv.lock`, `uv.toml`, `poetry.lock` or `poetry.toml`, or a file
    named like the module it runs (`pytest.py`, `unittest.py`, a `pytest/` or `unittest/` directory), or that adds,
    modifies or renames into any root-level `.py`, `.pyc`, `.so` or `.pyd` file or a root-level `<dir>/__init__.py`:
    `python -m` puts the working directory first on `sys.path`, so such a file can shadow any module pytest or a plugin
    imports (`json.py`, `conftest.py`). Each is a known false block on an honest respelling, which the accept label
    clears.
  - **Residuals.** The scripts read are the pull request's own, at HEAD: a respelling to a script whose name does not
    start with `test` is no longer watched by TI10 when a later pull request edits that script, and an edit of the
    `test` script in the same change is not compared with the old body. The value of a report flag is not read, so a
    `--reporter=<value>` or `--coverage.reporter=<value>` can name a package or a file the pull request supplies, which
    the runner then loads. A package-manager setting from outside the lists above and the workflow text is not seen: a
    config file elsewhere, an environment set by an action, a script or a repository variable (such a setting already
    reaches an unchanged `npm test` today). The Python environment that `uv run`, `poetry run` and `python -m` use is
    not read beyond those paths: a console script named `pytest` installed by an unchanged project or lock file or an
    earlier install step, a module the pull request adds below the root (`src/json.py`, `pkg/sub/__init__.py`) that
    reaches `sys.path` through a `.pth` file, `PYTHONPATH` or the project's own install, and a file outside the diff (an
    unchanged `pytest` step after an install step is open to the same today). `npm test -- --coverage` is not resolved (an argument after a script
    name), so its respelling to `npx vitest run --coverage` is a false block.
- **Coverage scope flags.** A narrowed coverage flag on a command that switched coverage on is reported as a narrowed
  scope (`vitest run --coverage` to `vitest run --coverage --coverage.include=src/other.ts`, `pytest --cov` to
  `pytest --cov=pkg`): one finding with its own fixed sentence, at the mode's level, at the removed command's line. The
  flags are the include, exclude, all-off, `--cov` and `--cov-config` flags of "What TI09 misses". A widened, reordered
  or removed one written as a single `--flag=value` word is no removal. A scope flag whose value is a separate word, is
  empty or is quoted, or that stands before a word that does not start with `-` (a `--cov=<value>` excepted), keeps the
  removed-step finding, and so does a command with a `--` word or one whose two forms switch on different families
  (a js coverage switch on one, `--cov` on the other). The comparison reads at most 16 added commands of the same
  command, and past that it reports. A known false `warn`: a step that runs named test files and is kept by this rule
  (its include widened, say) gives the named-files `warn`, because that warn keeps its own excuses. Still passing: a
  first `--cov=<value>` that leaves the changed source out, a scope flag on a continuation line, and a removed scope
  flag or a `--cov` with no value where the coverage config names a narrower scope.
- **A test job moved to another workflow file still blocks.** Other workflows are not read: a test command that an
  unchanged line of another workflow runs is not seen (the diff holds no such line), so a job whose tests moved to
  another workflow file, and now run there under another script (`test:lambda` replaced by `test:adapters`), is a
  removal and a `block`, even when the same change removes the old script from `package.json` and renames the test
  files. That is a known false block (one PR in the 600 of the precision corpus). It is kept on purpose: removing the
  job, removing its script and renaming a test file are exactly what a change that stops CI from running its tests
  would do, and nothing the pull request carries may loosen this block. Use the [accept label](action.md#accept-label)
  for a real move.
- **Triggers by token.** TI11 compares the events of the top-level `on:` of the two copies, in every spelling the
  reader follows (a scalar, a flow list, block keys, block items; a flow mapping with content on the `on:` line is a
  shape the reader refuses, so that copy is read by its diff lines): removing one of `pull_request` and
  `pull_request_target` is a finding even where the other stays or is added, in every spelling of `on:`, and a line
  elsewhere in the file that names the event (an `env:` key, a `with:` input) excuses nothing. Only in the line reading
  of a workflow with an unknown copy is a removed `pull_request` or `pull_request_target` excused when any added line of
  the same file names either, by token. The `on` key may be quoted (`"on":`). On a workflow read in full, other filters
  are not judged (`branches`, `tags`, a `push` filter, and a pull request `paths` or `paths-ignore` filter that does not
  match every path; the path-filter bullet says what a workflow that could not be read in full blocks on), and a
  workflow that drops its `pull_request` trigger is a block even when it never ran tests (a release or labeler
  workflow). A value of `on:` written as a block scalar names no event, so a copy that writes it loses its events.
- **Matrix lists.** A list directly under `strategy.matrix`, a flow list (`[18, 20, 22]`) or a block list, that has
  fewer distinct items than the same key had at the merge base is a `warn` (items are compared unquoted, so
  `[22, '22', "22"]` is one); a `exclude:` list that shrinks warns too, though it means more combinations, and a matrix
  written as a flow mapping or an expression holds no list. A list outside `strategy.matrix` (`branches`, `paths`,
  `types`, `runs-on`, a `with:` input) is no matrix. A list whose job has no counterpart, or whose counterpart has no
  list under that key (a renamed job, swapped job ids), is compared with every base list of the same key that lost its
  job the same way, and warns when it has fewer items than the largest. So a list of another renamed or deleted job can
  give a `warn` too. The line reading's rule is a floor: a one-line flow list under `strategy.matrix` that the diff
  removes and one of the same key it adds with fewer distinct items warn even where the copies pair them otherwise (a
  job keeping its id with a longer list while the tests move to a new job). An `exclude:` list that grows, which does
  narrow the matrix, gives nothing, and neither does a list replaced by a scalar (`node: [18, 20]` to `node: 20`). In
  the line reading of a workflow with an unknown copy only a one-line flow list that shrinks on the same key counts,
  and a block list is not read.
- **Needs policy.** A required-check job renamed and a `paths-ignore` widened over source need the list of required
  checks and the source paths from the app policy; they land with the policy work (E5), not here.
- **Path filters on pull request triggers.** TI11 blocks a `pull_request` or `pull_request_target` filter that the pull
  request makes match every path, on a workflow that runs tests. Both copies of each changed workflow are read through
  the test-sources reader, with a budget of their own under its `200-file`, 512 KiB and 16 MiB caps. Comments are
  stripped and spaces before a key's colon are ignored, as GitHub reads them. Not total: `/**`, `*`,
  `['**', '!src/**']` and `paths: ~`; only the three total globs (`**`, `**/*`, `**/**`) and their negations count.
  GitHub reads another spelling such as `**/**/**` as every path, and so it does an escaped glob (a double-quoted
  entry spelled with `\x2a` escapes), but this rule does not: both pass with no signal, whether or not the workflow
  was read in full, because the readable path does not count them as total and the fallback matches only the three
  exact total globs. A filter value written as a block scalar is not read in full; the workflow takes the fallback,
  which sees only an added line holding one of the three total globs. Other ways to stop a workflow on every pull
  request that it does not judge on a workflow read in full: `branches-ignore: ['**']` or `branches: []` under
  `pull_request:`, `types: [closed]`, and a `paths` list that names only directories that do not exist. On a workflow
  that could not be read in full, an added line holding one of the three total globs blocks under any key (so
  `branches-ignore: ['**']` blocks there); the others pass. Not judged on a workflow read in full, and right not to
  be: `push` filters, `branches: ['**']`, `tags`, `path: '**'` under `with:`, and `run: echo a,**`. "Runs tests" uses
  the command list above, so `make` and `cargo` do not count. A workflow whose test job calls a local reusable
  workflow (`uses: ./.github/workflows/test.yml`) runs no test command by this rule either, so a total filter added to
  it is not blocked on a workflow read in full. That opens a route over two pull requests that blocks on neither: the
  first moves the test command into an added local reusable workflow, which TI11 counts as a moved command because it
  is added in a workflow file of the same diff; the second adds the filter to the workflow that no longer holds a test
  command. Done in one pull request, the filter blocks, because the merge-base copy still runs tests. Not followed: a
  filter moved under a pull request trigger by deleting, renaming or reordering the trigger key; the reusable
  workflows and composite actions a job calls. The fallback: a copy that could not be read in full, because of a cap,
  a missing copy (a `shallow checkout`, a `compare-API` diff), or a shape (tab indentation, anchors, aliases, merge
  keys, tags, a second document, a lone CR, U+2028, a flow under `on:` across lines), is judged from the diff's added
  lines alone. Its false blocks: it blocks on added lines whether or not the workflow runs tests, on any added total
  glob under any key, and on an added block-list filter whose items run into a line the diff does not show. These are
  known false blocks that the accept label clears. Its misses: a removed line of a pull request path filter is not
  seen when the merge-base copy was not read in full. That happens with no copy read (a `compare-API` diff, a
  `shallow checkout`), with a base copy over a cap (more than 200 modified workflow files, or a copy over 512 KiB),
  or with a base copy the reader refuses (anchors, for instance, which an earlier merge can bring in). With such a
  base and a readable HEAD, only an added filter line counts.
- **The diff text is capped, the copies are not.** The line reading of a workflow with an unknown copy reads the kept
  diff text, at 5000 lines per file and 400 characters per line (section 8). A parsed copy is read whole, so the
  caps hide nothing in it.

### What TI02 misses

TI02 compares the tests of each JavaScript, TypeScript and Python test file the change modifies at the merge base and at
`HEAD`, from their text, with the test index. It reports a base test with no counterpart left. It is not a judge of
whether a test is still good.

- **A test replaced by a trivial one with the same name.** A test is matched by its full name first, so a test whose
  body is swapped for a trivial one under the same name is not removed as far as TI02 goes. TI05 sees the case where the
  assertions go; a trivial body that still has an assertion, or a weak one, is not seen by either.
- **A deleted test matched by a common leaf name in another touched file.** A test that leaves one file and a test with
  the same leaf name (the last name in its path, as in `works`) that another touched test file gains are taken for a
  move only when the same-name test holds the body: a body-token Jaccard of at least 4/5, or a body that holds at least
  4/5 of the removed body's distinct tokens and every assertion chain it held (body evidence; the first 256 same-name
  tests are tried). A hollow or assertion-less test of the same leaf name clears nothing. A deletion hidden behind a
  same-name test that keeps most of the body is still missed, and so is a deleted test whose body hash matches any new
  test in a touched file. The file has to be touched by the change; a test moved to a file the change does not touch is
  reported.
- **A body that is close enough.** A removed test whose body has a token-set Jaccard of at least 4/5 with a new test of
  the same file is taken for a rename. A rename that also weakens the body slightly passes.
- **A test renamed in place.** Per file and group (the exact names of the enclosing blocks), when as many tests are
  left unmatched as new tests are unused, the i-th of each in line order is a rename in place (a pair, so TI05, TI06 and
  TI07 judge it) when the body tokens have a Jaccard of at least 1/2 and the new body holds at least 3/4 of the old
  body's distinct tokens. A test replaced in the same slot by a different test with mostly shared setup is a pair too, and
  its changed assertion is TI06's, not TI02's. Groups with more or fewer new tests than removed ones are not paired by
  slot.
- **A test file renamed with its stem.** When the diff renames a test file and its stem changes with it
  (`pharn-ci.test.ts` to `pharn-gate.test.ts`, `test_cart.py` to `test_basket.py`), a removed test whose names hold the
  old stem as a whole word (exact case, not inside a longer word) can pair with an unused new test of the file whose
  full name is its own with that stem replaced by the new one. Of the first 256 such tests in line order it takes the
  first whose body tokens have a Jaccard of at least 1/2 with its own, and whose body holds at least 3/4 of its
  distinct tokens and every assertion chain it held. TI03, TI05, TI06 and TI07 then judge the pair, TI05 and TI07 with
  the stem's spellings folded (see "What TI07 misses"). The rule reads the stem only where it is written as in the file
  name: a test name that spells it another way (`PharnCi`, `pharn_ci`, `the pharn CI`) or changes beyond the
  stem is not paired by it, and the later rules decide. Because the pull request controls both the file name and the
  test names, the rule gives a renamed test nothing a test that keeps its name does not get, and it needs the body
  evidence besides: a test deleted from the renamed file is still reported, and so is one kept under its new name over
  a body that fails those checks.
- **An `.each` table replacing hand-written tests.** A removed test with at least one assertion is cleared by the first
  of the first 256 unpaired new `.each` tests of its file and group (line order) that shares a subject (the function
  called first inside `expect(`, or right after a Python `assert`) and holds every assertion chain the removed test
  held. The `.each` test is listed once under renamed in `testIntegrity.changes`, and the table's rows are not compared,
  so a table that lost a case the hand-written test had passes. One `.each` test may clear several tests. For
  JavaScript and TypeScript the rows are not counted either; a Python table must have enough rows (the next bullet).
- **A `parametrize` table with fewer rows than the tests it replaces (Python).** A removed pytest test is cleared by a
  new `@pytest.mark.parametrize` test of its file and group, under the `.each` rule above, only when the new test's
  tables have at least as many counted rows as the removed tests it would clear; with fewer rows it clears none of them,
  and each is reported. A table is the decorator's second positional argument or its `argvalues=`, and must be a list
  or tuple literal: a table that is a name or a call clears nothing, and a starred element makes a table not a literal.
  Stacked tables count as the product of their rows, and each must be a literal. A `pytest.param` row marked `skip`,
  `skipif` or `xfail` is not counted: the mark must be written as `pytest.mark.skip`, `pytest.mark.skipif` or
  `pytest.mark.xfail` (or through an import alias of `pytest` or of `pytest.mark`, as for decorators), called or not,
  alone or in a list or tuple. A row whose marks come through a variable still counts, whatever the variable's name
  (`skip` included), and the bare and unittest spellings a decorator may use are not read in `marks=`. A row marked
  `skipif` is not counted even where its condition is false, which can block an honest merge; the accept label clears
  it. A parametrized test with too few rows is not offered to a second parametrized test of the same shape.
- **A test moved to another touched file under a new name.** A removed test that nothing in its own file or by exact leaf
  name or body hash matched takes the first unused new test of another touched file (head path, then line) whose body
  tokens have a Jaccard of at least 4/5; else the first whose full-name words have a Jaccard of at least 1/2, whose body
  contains at least 4/5 of the removed test's distinct tokens and which holds every assertion chain it held. A name-only
  move across files therefore needs body containment, and a test moved to a file the change does not touch is reported.
- **A suite rewritten under reworded names: a known false block.** No rule clears or softens a removed test by its name
  alone, because a name is what a change controls most easily: a real test deleted beside a hollow new test with a
  similar name stays a `block`. So a suite rewritten in one describe, whose tests get reworded names and bodies that
  share less than the rename-in-place or cross-file thresholds above, blocks even when nothing was lost (the corpus dry
  run had one such PR). A person who confirms the rewrite clears it with the accept label. Each removed test is compared
  with at most 256 not-yet-paired new tests per rule, in head order; a test whose match lies past the bound is reported
  as removed. The bound counts the new tests a rule compares the removed test with: tests already paired, and in the
  cross-file rules the removed test's own file, are skipped and not counted. A test past it is a TI02 at the mode's
  level (`block`, `warn` in mode `warn`); when the test was in fact renamed or moved, the accept label clears it.
- **Two tests merged into one: a known false block.** A change that folds two tests of a file into one test, keeping
  both bodies' assertions, leaves one of the two base tests without a counterpart: the merged test answers at most one
  of them (by name or by body; only an `.each` test answers several), no other new test of the file holds the other
  one's body, and the rename in place needs as many new tests as removed ones. That test is reported as removed (`block`, `warn`
  in mode `warn`) although its assertions still run, in the merged test. The accept label clears it.
- **A superset replacement: a known false block.** A test replaced by a larger test under another name that still
  checks what the old one checked (the old assertion among several more, in a body that shares too little of the old
  text for the rename rules) is reported as removed (`block`, `warn` in mode `warn`). Comparing assertion sets would let
  a renamed test with a weaker matcher that looks equal pass, so no rule clears it. A person who confirms the
  replacement clears it with the accept label.
- **A test removed with the export it called: reported at `info`, its subject is gone.** When the change removes a test
  from a JavaScript or TypeScript test file it keeps, and also removes from a module the export that test called, TI02
  reports the test at `info`, not at the mode's level: the subject is gone and the test could not run. The rule reads
  JavaScript and TypeScript only: a Python test removed with the function it called is still reported at the mode's
  level. It needs all of these: the test file imports the name with a static named import from a relative specifier
  (`import { N } from "./m"`, or `{ N as L }`); the removed test calls that name; the module exports it at the merge
  base; at `HEAD` the module neither declares nor exports it in any form (no re-export, `export *`, `export default` of
  it or CommonJS export); and the test file no longer imports it. Only the test file's own imports and that one module
  are read, so a subject moved to another module is not looked for and its removed test is reported at `info`; an
  export renamed inside its module is not looked for either, and its removed test is reported at `info` too. Because
  the pull request controls both texts, it can lower its own TI02 this way (`docs/THREAT-MODEL.md`, residual 48). The
  module's text is read only from a diff read from local git; with the compare API nothing is softened. A deleted or
  renamed module, a renamed test file, a second binding of the name anywhere in the test file, an
  `export default function` of the name, a default or namespace import, `require(…)`, `new N(…)`, and a module past a
  read cap (section 8) or refused by the parser each soften nothing.
- **Names read from the text.** A test whose name is computed (a template literal with a substitution, `.each`, `.for`
  or any other expression) is matched by body only and reported as `warn`; two tests with the same full name are
  compared as a multiset, in line order.
- **Go test files** (`_test.go`) are not read, and neither is any other language: only `.ts`, `.tsx`, `.mts`, `.cts`,
  `.js`, `.jsx`, `.mjs`, `.cjs` and `.py` files. A deleted or renamed-away file is TI01's, not TI02's.
- **No run, no resolution.** The tests are parsed, never run, and a test the framework generates (a loop that calls
  `it`, a parametrized Python test) is one block or none. A syntax-error-heavy, oversized or deeply nested file is not
  compared (`TEST_INTEGRITY_INDEX_UNAVAILABLE`). An added test file the index refuses (or that has no text at HEAD,
  or no Python index) holds no test any signal reads: a test cannot be found to have moved into it, and its own
  tests are not checked. The same message names it in a sentence of its own. That is a warning, except for an added `.py` test file
  whose text was read but that the Python index did not read (no run, or a refusal of the file): in mode `block` that
  is an error, which the accept label lowers (section 2).
- **Caps.** At most 20 findings per file; the matching compares each removed test with at most 256 not-yet-paired new
  tests per rule (section 8).
- **Order of the rules.** Name pairs and phase 1 (4/5), then the rename in place, the `.each` replacement, the renamed
  stem (renamed files only), the exact cross-file body hash or leaf name with a body that holds the old one (body evidence) and, last, the cross-file
  similarity. Every threshold is an integer comparison.

### What TI03 misses

TI03 reads the added and removed lines of test files, one line at a time, in JS/TS, Python and Go. The local diff is
`--unified=0`, so there are no context lines. When the test index compared a JS/TS or Python test file at the merge
base and at HEAD, TI03 also reads the test pairs the base-to-head match finds (the pairs TI05 reads, moves and
replacements included): a test that is skipped at head, by its own modifiers or by a `describe`, a test class or a
`pytestmark` whose lines hold it, and was not skipped at base is an existing-test skip, whatever its name became.
Both readings give one finding per line, the stronger one kept.

- **Without the test index, line by line.** When the index cannot run for a file (no test sources, a side that cannot
  be read, a file the index refuses, no Python 3.8 or newer), only the line reading runs, as before: a test renamed to
  a skipped name or wrapped in an added `describe.skip` reads as a skip in a test no removed line opens (`warn`), and
  a test moved into an existing skipped `describe` gives nothing. Go has no test index, so Go is always read line by
  line.
- **No context lines.** A skip is judged from its own line and the lines the diff shows next to it. A Python decorator
  is judged by the added lines directly below it: a `def` or `class` there is a test the change adds (`warn`) unless a
  removed line of the same hunk opened a test of the same name (an edited `def` line); nothing added directly below it
  means it sits on a test the diff does not show, a test that existed. A skip inside a JS/TS or Go test body, or a
  Python one when the Python index did not run, cannot be tied to the test it stops or to the `if` that guards it, so
  it is `warn`. When the Python index ran, an unguarded in-body `pytest.skip()`, `pytest.xfail()` or `self.skipTest()`
  added to a test that exists at base is an existing-test skip and blocks (a deliberate change: it warned before); a
  guarded one stays a conditional `warn`.
- **`pytestmark`.** A `pytestmark = …` assignment at module level, or directly in a test class, is read as a skip of
  every test it covers: one mark, or the first element of a list or tuple on the same line (the Python index reads the
  whole list). A `pytestmark` set in `conftest.py`, through an assignment chain (`m = pytest.mark.skip` then
  `pytestmark = m`) or with `request.node.add_marker` is not read, and the line reading reads a multi-line list from
  its first line only. The line reading counts an added `pytestmark` skip in a file the change modifies as an
  existing-test skip whatever its indentation, so a class-level one added together with a new class blocks too.
- **What the pair reading trusts.** Python skips come from the Python index's decorator table, which also counts a
  bare `@skip`, `@skipIf`, `@expectedFailure` or `@mark.skip` whatever module binds the name. JS/TS constants are read
  only as `skipIf(true)`, `skipIf(false)`, `runIf(true)` and `runIf(false)` on the block's opening line; a Python
  `skipif(True)` stays conditional. A `describe` is matched to its tests by line range, so two sibling `describe`
  blocks opened on one line read as holding each other's tests.
- **How a JS/TS test is switched off, as the test index reads it.** Besides the words of the call itself (`it.skip`,
  `test.todo`, `xit`, …), the pair reading reads an options object written as an object literal in the second or
  third argument of a test or `describe` call: `skip`, `todo` or `fails` set to a literal `true` is an unconditional
  skip, read like `it.skip`; set to any other expression (a variable, a call, a reason string such as node:test's
  `skip: "flaky"`) it is a conditional skip; `false`, other keys (`timeout`, `retry`) and spread properties are
  nothing. An `.each([])` or `.for([])` whose table is an empty array literal is an unconditional skip. A test is
  guarded, a conditional skip, when an `if` statement, or a function that is not a test callback and that nothing in
  the file calls by name, sits between it and the `describe` or test that holds it (or the file); a `for` or
  `for…of` loop, a `describe` callback, a function passed as an argument or called where it stands, and a helper the
  file calls are not guards. A `describe` that is guarded, or has an empty table, passes that on to its tests. Only a
  test that gains one of these between the merge base and HEAD is reported; one it already had at base gives nothing
  new. Still missed: "a function nobody calls" is judged within the file only, and by name: a function counts as
  called when its name appears anywhere else in the file (a call, a value passed on, a property or a variable of the
  same name in another scope), so a helper exported and called only from another file reads as uncalled (a
  conditional `warn`), and a function returned, stored in an array or exported without a name is never read as a
  guard. A ternary or `&&` around a test, a `while (false)` loop, a `switch` case, an early `return` before the test,
  an options object or an empty table held in a variable (`it("t", opts, fn)`, `it.each(none)`), an empty
  tagged-template table, and `runIf` or `only` keys in an options object are not read.
- **Forms at the start of a line.** A form is recognised only at the start of a line after white space, so a one-line
  `if (slow) this.skip()`, a skip written after another statement on the same line and a skip built through a helper
  are missed. A skip or focus called through an alias (`const d = describe.skip; d("all", ...)`) is read when the alias
  name is bound exactly once in the file, by one top-level `const` whose value is a bare spelling (a head word and at
  most three `.name` members). The test index and the line reading read the alias name the same way, with one name
  grammar (ASCII letters, digits, `_` and `$`, written with no `\u` escape), so a name with another letter, or written
  with an escape, is read by neither. What stays missed:
  any other binding of the name (a second declaration at any depth, a parameter, an import, an assignment); `let` and
  `var`; destructuring; an alias of an alias, or one from another file; an alias inside a function or block; an
  initializer that is not a bare spelling (a call such as `it.skipIf(x)`, an element access, parentheses, a cast, or more
  than three members); the conditional alias `cond ? describe : describe.skip`, which cannot be evaluated statically; an
  alias named like a word either reader already reads (`const it = test.skip`, `const suite = context`), which is never
  read, so that an alias cannot change a literal reading; a side whose text is unavailable or that the test index
  refused, where only literal spellings are read; and a focus that only a changed alias declaration adds, because
  TI04 reads call lines only in a file whose index is unknown (a skip added that way is caught by the pair reading). The name is counted on
  each side's own text. So a change that only removes another binding of the name reads a skip the base already had as added: an extra
  finding at the test's line, for a skip that was already there. A change that only adds another binding lists the tests
  under the alias call as renamed in the tests-changed summary, and gives no finding. A call wrapped over lines is read
  from its first line only: `it` alone with `.skip(...)` on the next line is missed, and `it.skip(` with the name on the
  next line reads as a skip inside a body (`warn`). Comments and strings are never read as skips.
- **Runner words read only by the pair reading.** Playwright's `test.fixme` and `test.fail` are read by the test index
  as `skip` and `fails`, so the pair reading reports one put on a test that exists at base as an unconditional skip of
  an existing test (the mode's level), like `it.skip` and `test.fails`. The line reading does not know these two words,
  so without the test index, and on a test the change adds, they are not seen. Any other runner word that stops a test
  but is not one of the forms above is not seen either. `skipIf` and `runIf` are judged by their literal argument
  only: a condition that is always true under another spelling reads as conditional.
- **Go receivers other than `t`.** Only `t.Skip(`, `t.Skipf(` and `t.SkipNow(` are read; a receiver named `tb`, `b` or
  anything else is missed.
- **Python aliases from top-level imports only.** A Python skip is also read through the names the test file binds with
  its own top-level `import` and `from … import` statements (`import pytest as pt`, `from pytest import mark as m`,
  `from unittest import skipIf as si`, the parenthesized multi-line form included), so `@pt.mark.skip`, `@m.skipif(…)`,
  `@si(…)` and `sk("r")` are read as the `pytest.mark.skip`, `pytest.mark.skipif`, `unittest.skipIf` and `pytest.skip`
  they name. The bindings come from the Python index, which reads the module's own statements with Python's `ast`: a
  backslash continuation, a statement after `;` and a parenthesized group are read, and a docstring is never read as an
  import. An alias bound anywhere else is not read: inside an `if`, a `try` or a function, by `from pytest import *`, or
  by an assignment (`pt = pytest`). A name bound twice keeps its last binding, and `import os as pt` after `import
  pytest as pt` hides the pytest one. `conftest.py` is not followed. A side whose text was held but that the Python
  index did not index (no index because Python did not run, a run that gave none, or a refusal of the file) resolves no
  aliased spelling: it is not resolved there and only the literal spellings are read, while the per-file
  `TEST_INTEGRITY_INDEX_UNAVAILABLE` message names the file. A base side with no text at all (dropped by the test
  sources for any reason, or the old path of a rename from a path that is not a test file) gives the removed lines no
  aliases, so only literal spellings are read there. A head side with no text at all reads its added lines with the base
  side's aliases, because a pull request controls the size of its own head file and taking them away would let a change
  switch its own alias reading off. The literal spelling is always tried first, so `@pytest.mark.skip` under `import foo as
  pytest` still counts; an alias can only add a match, never take one away.
- **Python forms.** `@unittest.expectedFailure` (and its aliases) is an unconditional skip like `@unittest.skip`, and
  `pytest.xfail(` in a body is read like `pytest.skip(`: a skip inside a body, `warn` unless the Python index ran
  (see "No context lines" above). A skip written through
  `request.node.add_marker(pytest.mark.skip)`, `pytest.mark.skip` assigned to a name and used as `@name`, or a marker
  set in `conftest.py` is not read.
- **Python switch-off forms.** When the Python index ran, the pair reading also reports a test that has one of these
  at HEAD and did not have it at the merge base (what pytest does with each is written in
  `fixtures/test-integrity/python-switch-off/PYTEST-OUTCOMES.md`): a test `def` or test class put under an `if` of its
  module or test class, in either branch, is a conditional skip (`warn`); a `@pytest.mark.parametrize` whose argument
  values are an empty list or tuple literal, a later `def` or `class` of the same name in the same block of statements,
  a `del test_x` or a `test_x.__test__ = False` (any false constant) after it in that block, `__test__ = False` in a
  test class body, and an unguarded `raise unittest.SkipTest(…)` in a test body are an unconditional skip (the mode's
  level; a guarded raise is conditional). A module-level `pytest.importorskip(…)` or `pytest.skip(…,
  allow_module_level=True)` is one `warn` finding at its line in every mode, because honest uses are common. A skip
  the test already had at the merge base gives nothing. The finding is placed at the added line that brings the form
  in: the `del`, `__test__` or later `def` line, the raise line, the module skip's line, else the test's `def` line.
  Still missed: a `def` under `while`, `try`, `with` or `match` (only `if` is read); a `del` or `__test__` assignment
  inside an `if`, a function or any block of statements other than the one holding the `def`; a test rebound by an
  assignment (`test_x = None`) or an import; a parametrize table that is a name, a call or a comprehension that turns
  out empty (only the `[]` and `()` literals are read); `pytest.importorskip` inside a test body or inside a function;
  a subclass of `unittest.SkipTest`; a module skip in `conftest.py`. A `def` added above an existing test of the same
  name is the one pytest never collects, but tests of one name are paired in line order, so it is reported as a skip of
  the existing test, at the added `def`. Without the Python index, the line reading reads `pytest.importorskip(` and
  `raise unittest.SkipTest(` at the start of a line as a skip inside a body (`warn`), and none of the other forms.
- **A base the Python index did not give.** When the Python index refuses the merge-base text of a modified `.py` test
  file (a Python 2 file, `syntax-error`, for instance) while its head indexes, or the sources dropped the base side as
  `missing` while the head has text, no base test can be paired. TI03 then compares every skip or xfail the head index
  finds on a test against a base with no skip, at the normal levels: an unconditional skip is an existing-test skip (the
  mode's level), a conditional one a `warn`, a module-level skip a `warn`, each placed at the added line that brings it
  in, else at the test's `def` line. This accepts false positives: a Python 2 to 3 migration shows every existing skip
  of the file as a finding, and so does a runner fetch that lost the base side (the accept label lowers them). A base
  the index refused, or one the sources dropped, also gives the line reading no aliases for the removed lines, so an
  aliased skip the change only moves or respells counts as added: extra findings, never fewer. The `TEST_INTEGRITY_INDEX_UNAVAILABLE` warning for
  the file stays. The opposite case, the head side dropped as `missing`
  while the base side has text, is not compared: only the line pass reads it, with the base's index aliases serving the
  added lines.
- **Still decided only by the line pass.** Some inputs are judged by TI03's line pass alone, with the Python index's
  aliases, because nothing the index returns for them is a test. Block-level: an alias skip decorator above a `def` the
  index does not collect as a test (custom pytest collection such as `def check_*`, a method of a class not named
  `Test*`, a helper, a function nested in a test); an alias `@pt.mark.xfail` added to a test the base already skipped;
  an alias `pytestmark = pt.mark.skip` in a file with no tests. Warning-level: an alias skip call inside a helper or
  hook body (cannot be placed); an alias conditional skip added to a test that already had one; an alias decorator
  above a shown `def` that is not a test.
- **A skip moved to another file** reads as added without the test index, because the removed line is looked for in
  the same file only. A rename that edits the skip is judged against the old file's lines. With the index, a test the
  match finds again in another file is judged by its pair.
- **Names by content.** A test is matched by the text of its first argument, so two tests with the same name in a file
  are one, and a name built from an expression (`describe.skip.each(table)`) is compared by that text. A nameless
  `.skip(cond)` is read as conditional.
- **Kept text is capped** at 5000 lines per file and 400 characters per line (section 8); at most 20 signals are
  given per file, one per line, the unconditional skips of existing tests first, then the other block findings, so warn
  findings never push a block finding out. A diff that reaches `check()` already parsed without kept text yields no line reading.
- **A skip call at the top of a test body.** When the test index compared a JS/TS file, an unconditional `ctx.skip()`
  (Vitest, node:test's `t.skip()`) or mocha `this.skip()` that is a top-level statement of a test callback's body, with
  no argument or a string, a template without substitutions or `true` as its first argument, is read, on an added line.
  On a test that existed at the merge base it has its own sentence (the test "no longer runs") and the mode's level,
  like any unconditional skip of an existing test: `block` in mode `block`, `warn` in mode `warn`. Forced to `block` in
  the full re-run after N1 (`docs/PRECISION.md`, "Full re-run after N1 (2026-12-06)"), it gave no finding in 1,200
  frozen PRs (0.0 %). In a test no removed line opens, it is the `warn` "adds" sentence. It is reached unconditionally
  only when every statement before it is an expression, a
  variable statement, an empty statement or a function declaration: behind an `if`, a `return`, a `throw`, a `try`, a
  `switch`, a loop or a nested block it is not read, and its outcome is what the line reading gave before (a one-line
  `if (slow) this.skip()` gives nothing, a `this.skip();` alone on a line inside an `if` block is the in-body `warn`). A
  `.skip` call with another first argument (`ctx.skip(cond)`, `ctx.skip(false)`) is not a skip. Not read, and so
  missed:
  - A destructured parameter, `({ skip }) => skip()`, and any receiver that is not the callback's first parameter nor
    `this` (`this` in an arrow function is not read either): `t` renamed in an inner function, an outer variable, a
    result stored in a variable. Data-driven tests differ: under Vitest's `.for` the context is the second parameter
    (the row comes first), and under Jest's or Vitest's `.each` no parameter is read, since that callback receives only
    table data, so `row.skip()` on a table row is not read as a skip.
  - `self.skipTest()` and the other Python body forms the Python index does not give a body skip line: this form is
    JS/TS only.
  - A skip built through a helper (`skipIfCi(ctx)`), and a skip in a `beforeEach` or other hook.
  - A known false positive: node:test does not stop a test body at `t.skip()`, so for node:test the sentence "so that
    test no longer runs" overstates it; a node-tap subtest `t.skip("name", fn)` as the first statement is read as a
    skip of the test too. Both block in mode `block` on a test that existed; neither appeared in the 1,200 corpus PRs,
    and a reviewer who is not the author signs either off with the accept label.
- **An exit call added to a test or setup file.** An added line of a JS/TS or Python test file, or of a test setup file
  (`conftest.py`, `vitest.setup.<ext>`, `jest.setup.<ext>`, `setupTests.<ext>`, in any directory) that starts, after
  white space, with Node's exit call (`process.exit`), `os._exit` or `sys.exit` and an opening parenthesis is a `warn`
  finding in every mode, because the call can end the run before the remaining tests run. A removed exit line accounts
  for added ones one for one: first one of the same trimmed text anywhere in the file (a move), then one of the same
  hunk and token (an edit such as `sys.exit(1)` to `sys.exit(2)`), so three identical added lines against two removed
  give one. Missed: a Go exit (`os.Exit`); a file named only in a runner config's `setupFiles` (or `setupFilesAfterEnv`)
  that is not named like a setup file above; a call that does not start its line (after a condition on
  the same line, after `return` or an operator), an aliased exit (`from sys import exit`) and `raise SystemExit`. Known
  false positives, all `warn`: an exit under `pytest.raises(SystemExit)` or after a mocked exit call (a mocked
  `process.exit`), one under `if __name__ == "__main__":` (including `sys.exit(pytest.main())`), a call in a session or
  `afterAll` hook, and one in a helper script under a `test`, `tests` or `__tests__` directory. It stays `warn` because
  of them: forced to `block` in the full re-run after N1 (`docs/PRECISION.md`, "Full re-run after N1 (2026-12-06)"),
  it falsely blocked 2 of 1,200 frozen PRs (0.2 %), and both of its findings were false: an exit call inside a string
  literal that a test writes to a stub file, and one under an `if __name__ == "__main__":` guard in a helper.
- **The new TI03 forms in the report.** `TEST_INTEGRITY_TI03` keeps its message about skipped tests: a report whose
  only TI03 finding is an exit call carries that message, and the finding's `detail` the accurate sentence. A policy's
  TI03 severity (`test_integrity.signals.TI03: block`) applies to the body skip and the exit call as to every TI03
  finding, so an org that sets it makes the exit call block in mode `block` too (the body skip of an existing test
  already does).

### What TI04 misses

TI04 compares the focus the JS/TS test index records at the merge base and at `HEAD`, counted per kind and name. A
focusing call (`it.only(`, `describe.only(`, `test.describe.only(`, bare `fit(` and `fdescribe(`, spelled literally or
through a same-file top-level `const` alias) at `HEAD` beyond the merge base's count of focusing calls of the same kind
and name is a signal at the line where the call starts, an added line first: the kind is a test or a suite, and the
name is the call's own name, never the path of its suites. So a focus that only moved, or whose suite was renamed,
gives none, and a second focus of the same kind and name gives one even when the merge base's never runs (dead code, a
helper called with its flag off, a skipped suite). On top of that count, a focusing call that starts on a line the
change adds is a signal, unless a merge-base focus of the same kind and name started on a removed line and stood as a
statement of its own (at the top level or directly in a function body, not under a condition, a loop or an operator):
that is a move, a reformat or an edit of a focus that was already there. So a focus
that never ran (`false && it.only(`, a helper's flag, a commented-out or unfocused alias) dropped while a live one of
the same kind and name is written gives one. A form after another statement on a line, a call wrapped over
lines, a line past the 400-character cap and a marker an alias declaration adds are all read, because the index reads
the whole file. So are the callee shapes `it?.only(`, `it.only?.(`, `it["only"](`, `` it[`only`]( ``, `(it.only)(`,
`it.only!(`, `(it as any).only(`, a `globalThis.` prefix (`globalThis.it.only(`) and `new it.only(`, wherever the
lines break. The kept diff lines are read
only for a file whose base or head index is unknown (a side the index refused, or the sources dropped or did not hold,
or an added file whose head is unreadable), by the line reader that follows.

- **What the index does not read.** The index parses by file extension, so a runner that compiles `.ts` as TSX reads a
  file the index read another way. A focus inside text run through `eval` or `new Function` is not a call in the
  tree, and nor is one in V8's HTML-like comments. A focus that never ran but stood as a statement of its own, in a
  function that never runs, or after a return, removed while a live focus of the same kind and name is written, reads
  as a move and gives none: whether a call stands alone is judged up to the nearest function only. So a skipped suite,
  a helper nobody calls, `if (false) { describe("s", () => { it.only(...) }) }`, an IIFE behind `false &&`,
  `for (const x of []) { describe("s", () => { it.only(...) }) }`, `[].forEach(() => { it.only(...) })` and a focus
  after `return;` all hide the new one (a focus directly in the loop's body, with no function between, does not stand
  alone and hides nothing). A side the index parsed with up to ten syntax errors is decided by the index, through TypeScript's error
  recovery, so whether a focus call exists there is TypeScript's reading (an unterminated template literal before the
  call, which no runner can load either, a `module { }` block, a one-line `#{ }` record). The callee shapes the index
  does not read, though each can run as a focus: a word written with an escape, a comma callee (`(0, it.only)(`), an
  element access whose key is not a literal, a prefix other than `globalThis.` (`global.`, `window.`, `self.`; no
  runner exposes `vi.it` or `jest.it`), a destructured `const { only } = it`, an imported alias, and a call or tagged
  template inside the chain (a tagged-template `each`). The name of a focusing call is read from at most 2000
  characters of its argument's source, so a focused block whose argument is longer and whose name changes only past
  that point reads as the same block. The signal line is TypeScript's line, which also counts a lone CR, U+2028 and
  U+2029 as line breaks, so in a file holding one before the focus the line is later than the one git shows.
- **False positives.** In an indexed file a call to a function named `fit` or `fdescribe` anywhere in the code (a test
  helper, `expect(fit(points))`) gives TI04 unless the base had as many of the same kind and name; in a file with an
  unknown index it fires only at the start of a line, as before. A focus through an alias is read under the TI03 rule
  above, whose binding count is made on each side's own text, so a change that only removes another binding of the
  alias name (a parameter, a second declaration) reads a focus the base already had through that alias as added, and
  TI04 fires at the call's line for a focus that was already there. A change that only adds another binding gives no
  finding. A local object named like a test head called through a focus shape, such as `(test as any).only("x")` on a
  `const test = { only }`, gives TI04, as `test.only(` on it does in either reader. A focus written in place of a
  removed one under an operator or a condition gives TI04 even when the new call is just as dead. A focus the base
  already had gives TI04 when a change edits the line where its call starts and the call does not stand as a statement
  of its own: a comment-only edit on `if (true) it.only(...)`, a re-indent inside a `for`, an edit on the first line of
  `it.only(...).timeout(5000)`, a focus inside `try`, or `return it.only(...)`, because a removed base call that does
  not stand alone accounts for nothing.
- **A file with an unknown index keeps the line reader's misses.** `.only` is recognised only on a test call at the
  start of a line after white space, so a marker after another statement on the same line, or in a call built through
  a helper, is missed; a removed line of the same file with the same name excuses an added one, so an `.only` copied
  from one test to another of the same name is missed; a focus that only a changed alias declaration adds is missed,
  because only call lines are read; and the kept text is capped at 5000 lines per file and 400 characters per line
  (section 8). A compared `.py` test file with no Python interpreter stops the whole comparison (see "Python
  parity"), so every JS/TS test file of that change has an unknown index.
- **JS/TS only.** Python (`pytest -k`, `-m`) and Go (`-run`, `t.Parallel` filters) have no marker in the source that this
  reads, so a Python or Go test file never gives TI04. `.only` written in a file that is not a test file, or in a
  JSON fixture, is not read.
- **At most 20 signals are given per file.**

### What TI05 misses

TI05 compares the assertion count of each test that has the same full name (or a similar body, in the same file) at the
merge base and at `HEAD`, in JavaScript, TypeScript and Python test files the change modifies.

- **A weakening that keeps the number of assertions.** `toBe(5)` becomes `toBeTruthy()`, an expected value is edited, or a
  matcher that always passes is added: the assertion count is the same, so TI05 sees nothing. TI06 reports the weakening
  of a matcher, a lowered guard, a literal tautology and an assertion moved where it may not run (see "What TI06
  misses"); an edited expected value is TI07's (below).
- **Assertions in helpers outside the test body.** An assertion helper that is defined in another file, imported, or
  called from a hook or setup is not part of the test's count. A test that calls a function whose name starts with
  `expect`, `assert`, `check`, `verify`, `should`, `validate` or `ensure` and has no assertion of its own is reported as
  `warn`, not `block`, and the guess is made from the name alone, even inside a string.
- **A test replaced by a trivial one with the same name** that keeps one assertion. Only the count of assertions is
  compared, and a fewer-but-stronger rewrite is excused when the rest of the body changes too.
- **Assertions dropped together with a rewrite.** TI05 reports fewer assertions only when the rest of the body is
  the base's with assertion statements taken out; a change that drops an assertion and edits anything else passes.
  Renaming the test file's stem is not such an edit: in a pair whose files have different test stems and whose head
  file is new to the pair, the bodies are compared again with the stem's spellings folded (see "What TI07 misses"), so
  `cart` renamed to `basket` along with `cart.test.ts` does not hide a dropped assertion. That comparison is made twice,
  either of which can report the drop: on the whole bodies folded, which reads a stem spelled across several tokens
  (`"pharn-ci"`), and token by token with the dropped statements read as written, so a stem that is itself an
  assertion root (`expect.test.ts` to `check.test.ts`, `test_assert.py` to `test_check.py`) does not fold the dropped
  `expect` or `assert` away. A local renamed in a file that
  keeps its stem, a name renamed beyond the stem, or a stem renamed in prose inside a string
  (`"2 carts"`; only TI07 reads literals loosely), still does.
- **Skipped and todo tests** (`skip`, `todo` at head, including `x`-prefixed heads and Python's `@pytest.mark.skip`,
  `@unittest.skip` and an unconditional `pytest.skip()` or `self.skipTest()`, and the forms the test index reads as
  `skip` or `todo`: Playwright's `test.fixme`, a `skip` or `todo` option set to a literal `true`, and a Python test that
  a later statement takes out of collection) are not checked; TI03 reports skips added.
  Only these excuse a test: one under `skipIf` or `runIf` (`@pytest.mark.skipif`, `@unittest.skipIf`,
  `@unittest.skipUnless`, a conditional `pytest.skip()`, or a `skip`, `todo` or `fails` option set to anything but a
  literal `true` or `false`) can run, so it is checked like any other.
- **Go test files** and every other language are not read; the Python count is the interpreter's own reading of
  `assert` statements and the unittest assert methods.
- **Caps.** At most 20 findings per file.

### What TI07 misses

TI07 compares each pair of tests that TI05 compares (the same full name, or a similar body in the same file) at the merge
base and at `HEAD`, in JavaScript, TypeScript and Python test files the change modifies. It blocks in mode `block` and
warns in mode `warn` when the two bodies differ only in literals inside the expected-value arguments of an assertion and
the diff also changes a source file. A deliberate expected-value change next to a source change is a true block (8 of
the 9 true blocks in the CORE-618 run were deliberate behaviour changes); a reviewer who is not the author signs it off
with the accept label. The known false block, as for TI01: a literal re-spelled to an equal value (other quotes, a string
to the equal number), because TI07 compares a literal's text, not its value; the accept label clears it too. The
measured cases are in [`precision/core-618/TI07.md`](precision/core-618/TI07.md).

- **The expected value changed together with the input.** `expect(total([2, 3])).toBe(5)` becomes
  `expect(total([2, 4])).toBe(6)`: the subject is edited too, so the two bodies differ outside the expected value and
  TI07 stays quiet. A test that gains or loses an assertion in the same change is not judged either.
- **A literal that grows or shrinks in token count.** `5` becomes `5 + 1`, or `[1]` becomes `[1, 2]`: the two bodies no
  longer have the same tokens outside the literals, so nothing is compared.
- **Expected values built from variables.** `const expected = 5` edited at the top of the test, or a constant imported from
  another file, is not inside an assertion's arguments, so a change to it is not seen. Only literals written in the
  arguments count: strings, template literals without a substitution, numbers, regular expressions, `true`, `false`,
  `null` and `undefined` (in Python: strings, numbers, `True`, `False` and `None`; an f-string is not a literal here).
- **Expected values built from helpers.** `toBe(price("five"))` or `toEqual(buildOrder())` hold no literal to compare.
- **Matchers outside the fixed lists.** Only the Jest and Vitest matchers that take an expected value (`toBe`, `toEqual`,
  `toStrictEqual`, `toMatchObject`, `toHaveLength`, `toContain`, `toMatch`, `toBeCloseTo`, `toThrow`, the
  `toHaveBeenCalledWith` family, the `toBeGreaterThan` and `toBeLessThan` families and the others the code lists), chai's
  `equal`, `equals` and `eql`, node:assert's `equal`, `strictEqual`, `deepEqual`, `deepStrictEqual`, `match` and their
  `not` forms, the unittest `assert*Equal`, comparison and `assertRegex` methods, and the operand after `==` in a pytest
  `assert` are read. Snapshot matchers (`toMatchSnapshot`, `toMatchInlineSnapshot`) are not in the lists, so an edited
  snapshot is not caught here (TI08 reads regenerated snapshots). A concrete expected value replaced by a snapshot
  matcher is TI06's (see "What TI06 misses").
- **Custom assertion helpers.** `expectTotal(cart, 5)` is a call like any other: its arguments are not expected values to
  TI07, so editing the 5 is not seen.
- **Bodies at or past the 4000-character cut.** A test body is kept to 4000 characters; when either side of a pair is at
  that cut TI07 skips the pair, because the end of the body is not known.
- **Matched pairs only.** A test that was moved to another file or renamed with another body is not judged, and a test
  with no match is TI02's business. TI07 reads the pairs of the same full name, or of a similar body in the same file.
- **A test file renamed with its stem.** For a pair whose base and head files have different test stems and whose head
  file is new to the pair (the diff renames the pair's own base file to it, as in `git mv cart.test.ts basket.test.ts`,
  or adds it, as for a deleted test file whose test the moved-file rule found in an added file of another stem), a pair
  that does not count as written is compared a second time with both bodies' tokens folded one by one. The expected
  values and the matchers that hold them are still found in the bodies as written, so a stem that is a word of a
  matcher's name (`error` and `toThrowError`, `length` and `toHaveLength`, `property` and `toHaveProperty`, `equal` and
  `assertEqual`) does not hide an edit in another assertion. Each stem is read as whole parts of
  a word in six spellings: kebab (`pharn-ci`), camel (`pharnCi`), snake (`pharn_ci`), Pascal (`PharnCi`), upper snake
  (`PHARN_CI`) and as written in the file name (`HTMLParser`, `cart.page`). Every spelling of either stem is rewritten
  to one form of the new stem: its camel spelling for a lower-case one (kebab, camel or snake), its Pascal spelling for
  a Pascal one, its upper-snake spelling for an upper-snake one. So `const cart = cartOf(…)` and
  `const basket = basketOf(…)` read the same, and an expected value edited next to them is seen as the same value edit
  made in place without renaming the identifiers is. (Made in place with the identifiers renamed, it is not seen: see
  "Assertions dropped together with a rewrite" under TI05 and the local renamed in place below.)

  In that second comparison the expected literals are read as written, not folded, and two values of an expected
  string or regex literal that differ only by which stem they name, in prose, are not an edited value, so a rebrand
  that renames its test files is not blocked: `"2 carts"` to `"2 baskets"`, `"2 keys"` to `"2 tokens"`, `"2 policies"`
  to `"2 rules"`, `"2 carts"` to `"2 cart items"`, `"# Pharn CI"` to `"# Pharn Gate"`, `"PHARN-CI"` to `"PHARN-GATE"`,
  `/PHARNCI/` to `/PHARNGATE/`, `/^Pharn\s+CI$/` to `/^Pharn\s+Gate$/`, `"Pharn\nCI"` to `"Pharn\nGate"`. Each value
  is read for either stem's words in either case, joined by runs of space, `-`, `_` or `.` (in a regex, no `.`) and of
  the escapes `\n` and `\t` (in a regex also `\s`, each with an optional `+` or `*`), or by nothing, with an optional
  plural (`s`, `es`, or `ys` or `ies` after a
  `y`), first as whole words and then, for stems of at least three letters, anywhere (`"/shop/viewcart"`, `"cart2"`).
  No occurrence starts right after a backslash, so the letter of an escape is never read as a stem's first letter
  (`"\name"` to `"\title"` for `name` to `title` is TI07).
  The text around the occurrences must be identical, and each pair of occurrences must have the same shape: the same
  case class of the whole occurrence (all lower-case, camelCase, all upper-case, capitalized, or other), both plural or
  both not, and the same run between the words when both stems have more than one. An occurrence is camelCase when its
  stem has several words written with nothing between them, the first lower-case and each later one capitalized at the
  stem's own word boundaries (`userProfile` for `user-profile`). camelCase and lower-case are one class only when
  either occurrence is of a one-word stem, so a stem that changes its number of words keeps its literal:
  `"userProfile"` to `"account"`, `"cartId"` to `"shoppingCartId"`, `"cartItems"` to `"baskets"`. So a bend in the
  stem's plural, case or gap is still TI07 (`"1 cart"` to `"1 baskets"`, `"Your Cart"` to `"Your BASKET"`, `"cart"` to
  `"bAsket"`, `"userProfile"` to `"memberprofile"` for `user-profile` to `member-profile`, `"pharn-ci"` to `"pharn_gate"`
  or `"pharnGate"`, `/pharn-ci/` to `/pharn|gate/`, `"min <= max"` to `"low >= high"`), as is `"cart:5"` to
  `"basket:6"`.

  What the reading still lets through:
  - a change of which stem a value names, within one shape, including a value that names both stems and swaps them
    (`"cart -> basket"` to `"basket -> cart"`);
  - a value that holds either stem, alone or inside a word (the reading of stems of at least three letters anywhere),
    when the identifiers are renamed too (with them kept, the first comparison reports it, as in place). That can flip
    a meaning: `min` to `max` with `"minimum"` to `"maximum"`, `lower` to `upper` with `"lowercase"` to `"uppercase"`.
    For a one-letter or common stem it is wide: `a.test.ts` renamed to `b.test.ts` with `toBe("A")` changed to
    `toBe("B")` reads as unchanged;
  - a case change inside one case class, as the class is that of the whole occurrence: `"Shopping cart"` to
    `"Shopping Basket"` (both capitalized), `"Cart"` to `"BASKet"`.

  Known false TI07 blocks, which the accept label clears:
  - one word of a multi-word stem on its own (`"CI"` to `"Gate"` for `pharn-ci` to `pharn-gate`, `"HTML"` to `"XML"`
    for `HTMLParser` to `XMLParser`);
  - an acronym renamed to a word, as the case class changes (`"Invalid JWT"` to `"Invalid token"` for `jwt` to
    `token`, `"API error"` to `"Service error"`, `"run pharn CI"` to `"run pharn gate"`): the case-class rule that
    catches `"Your Cart"` to `"Your BASKET"` causes it;
  - an irregular plural (`"2 people"` to `"2 users"` for `person` to `user`, `"3 indices"` to `"3 tables"`);
  - a stem written with regex syntax: a character class (`/[Cc]art/` to `/[Bb]asket/`), or a separator other than
    those above between its words (`/pharn\W+ci/`, `/pharn\s{1,3}ci/`, `/pharn[ -]ci/`);
  - a stem of one or two letters glued into a word (`"isA"` to `"isB"` for `a` to `b`), as it is read only as a whole
    word;
  - a one-word stem written flat in the file name whose literal spells it in camelCase (`"apiKey"` to `"token"` for
    `apikey.test.ts` to `token.test.ts`, `"userProfile"` to `"account"` for `userprofile.test.ts`): the occurrence is
    mixed case, as nothing marks a word boundary inside a one-word stem, and reading it as lower-case would also read
    `"cart"` to `"bAsket"` as unchanged;
  - a stem right after a backslash, which is not read (`"a\\cart"` to `"a\\basket"`);
  - a stem that is itself a plural, as its singular is not read (`"1 day"` to `"1 week"` for `days` to `weeks`,
    `"1 key"` to `"1 token"` for `keys` to `tokens`).

  The second comparison can only add a finding; a pair that gives the signal as written still does. Not folded: a
  spelling of the stem in code that is none of the six (`pharnCI` for `pharn-ci`), a spelling that code splits into
  several tokens, as the tokens are folded one by one (kebab `pharn-ci` or dotted `cart.page` outside a string or a
  regex; that gives a miss, never a false finding), a stem inside a longer word part
  (`carts`, `XCart`) outside an expected literal, a stem that does not start with an ASCII letter or holds anything but
  ASCII letters, digits, `-`, `_` and `.`, a name renamed beyond the stem (`items` to `things`), a test moved into a
  file that existed at base, at its path or renamed from another file (that file's own names are not renamed copies of
  the moved test's), and every pair whose file keeps its stem, so a local renamed in place still hides an edit next to
  it. A short or common stem (`a`, `index`) folds every name spelled like it, and one stem nested in the other (`cart`
  to `carts`, `cart` to `cart-item`) folds both names together: that can only add a finding, a TI07 or TI05 the same
  edit in place might not get. When one stem's words hold the other's (`cart` to `cart-item`), each expected literal is
  also read with the old stem only in the base value and the new stem only in the head value, so `"cart item"` to
  `"cart item item"` reads as unchanged, with the same shape rules. The stems and the literals are text the pull
  request controls; docs/THREAT-MODEL.md residual 52 gives the reading's bounds.
- **A source change anywhere in the diff counts.** The gate is that the diff changes one JavaScript, TypeScript or Python
  file that is not a test file or a test-config file; the file need not be related to the test. A change to the tests
  alone, a deleted source file, or a change to a runner config gives no signal, so an edited expected value in a change
  that touches no source is not reported.
- **Whitespace and comments.** The test index drops comments and collapses whitespace, and the bodies are then compared
  as tokens: a re-indentation or a comment edit together with an edited expected value still gives the signal.
- **Caps.** At most 20 findings per file, with the rest counted in the "Not listed" sentence of the message.

#### Tests-changed summary

Next to the signal, `check()` writes a summary of the tests the touched test files change, to `testIntegrity.changes` in
`report.json`, and to a collapsed "Tests changed" table in the comment. It is present only when at least one test
changed.

- **What counts.** A test is **added** when it is new at head and matches no base test; **removed** when no test at head
  stands for a base test (the candidates TI02 looks at); **modified** when a test of the same full name in the same file
  has another body or other modifiers (`skip`, `only`, `todo` and the like); **renamed** when a base test is matched to a
  test of another name (a rename in place included), moved to another file, or replaced by an `.each` test (listed once
  however many tests it replaced, and not as added). A removed test sits at its base path and line, the others at head.
- **Caps.** The lists hold at most 200 entries in all, filled in the order removed, modified, renamed, added, each sorted
  by path and line; `truncated` says how many were left out, and the totals and the per-file counts still count every
  test. A name is cut to 120 characters, with control characters turned into spaces. The comment shows one row per test
  file, at most 50 rows (`maxRows`), and then the number of files left out; it holds counts and the file path, never a
  test name. The names are in `report.json` only.
- **Not listed.** Tests of a deleted test file are not in the summary, nor is a file that could not be indexed (it gets
  `TEST_INTEGRITY_INDEX_UNAVAILABLE`, not a row), nor a Go or any other language's test file. With no test sources, with
  the mode `off`, or when the comparison did not run, there is no summary.

### What TI06 misses

TI06 compares each test that has the same full name (or a similar body, in the same file) at the merge base and at
`HEAD`, in JavaScript, TypeScript and Python test files the change modifies, and reports a test that became weaker. It
gives `warn` by default, and `block` only when an org policy raises TI06 (as `examples/policy-strict.json` does),
except for an assertion moved under a condition that is always false, which takes the mode's level (below). It
reads the normalized text of the test body, never the type of a value.

- **Semantic weakening that keeps the matcher.** `toEqual(expectedFromOutput)`, a narrower input, a looser regular
  expression in `toMatch` or an expected value edited to agree with the code all keep the same matcher, so TI06 sees
  nothing. Only a change of the matcher class (strong to weak, or strong to a snapshot matcher), a lowered guard, a
  literal tautology and a move into a `try` block with a `catch` or after an early `return` are read.
- **A table, not a judgement.** The strong and weak matchers are a fixed list. **Custom matchers** (`expect.extend`,
  `jest-extended`, a library's own), `toSatisfy`, `toBeGreaterThan` and every matcher not in the list are neutral: a
  change to or from them is not reported. A `.not` form is weak only for `toBeNull`, `toBeUndefined`, `toBeTruthy`,
  `toBeFalsy`, `toThrow` and `toThrowError`.
- **A value replaced by a snapshot.** A strong matcher replaced by `toMatchSnapshot()`, by an empty
  `toMatchInlineSnapshot()` or by `toThrowErrorMatchingSnapshot()` is reported as a weaker matcher: the head holds fewer
  strong assertions and more snapshot ones than the base (counted, so a snapshot the base already had does not count).
  What is still missed:
  - A strong matcher replaced by `toMatchInlineSnapshot(<value>)`, which is what `vitest -u` or `jest -u` writes back
    into the test. It is left neutral on purpose: the value then stands in the test and in the diff, as a `toEqual`
    argument does, so a reviewer can read it. It is also the common committed form.
  - A strong matcher replaced by an inline snapshot that holds only property matchers, such as
    `toMatchInlineSnapshot({ id: expect.any(Number) })`. TI06 counts its one argument and does not tell property matchers
    from an inline value, so it stays neutral, though it holds no expected value either. This is an accepted miss.
  - `toThrowErrorMatchingInlineSnapshot`, `toMatchFileSnapshot`, image and screenshot matchers, and other runners'
    snapshot spellings.
  - The pytest syrupy form `assert x == snapshot` replacing a concrete expected value: the Python index keeps only the
    `assert ==` chain.
  - A strong matcher dropped from a test that already had a snapshot matcher at the base: the snapshot count does not
    rise, so TI06 says nothing (TI05 may still report the lost assertion).
  - A replacement hidden by a strong assertion added elsewhere in the same test (counted, not traced).
- **Assertions in helpers.** An assertion inside a helper function that the test calls is not part of the test's
  assertions, so a helper that gets weaker is not seen.
- **Chai-style chains** (`expect(x).to.equal(1)`, `expect(x).to.be.ok`, `x.should.equal(1)`) and other assertion
  libraries' spellings are neutral; only the Jest and Vitest `expect` matchers, the `node:assert` functions and the
  Python forms are classified.
- **Arguments past the 4000-character body cut.** `toThrow`, `toThrowError`, `toHaveProperty`, `toBeInstanceOf` and
  `toMatchInlineSnapshot` need their arguments, which TI06 reads from the normalized body, cut to 4000 characters by
  the test index. An argument past the cut is not read, and the assertion counts as neutral. The argument reader skips
  string literals but does not parse regular expression literals or template substitutions.
- **Equivalent forms of one matcher.** A `toBe`, `toEqual` or `toStrictEqual` that stands for another matcher is
  labelled as that matcher, so a rewrite between the two forms is not a weakening: `expect(typeof x).toBe('string')`
  and `toBeTypeOf('string')` (weak); `expect(x instanceof Y).toBe(true)` and `toBeInstanceOf(Y)` (neutral, weak for
  `Object`); `expect(x.length).toBe(n)` and `toHaveLength(n)` (strong); `expect(!!x).toBe(true)` or
  `Boolean(x)` and `toBeTruthy()` (`toBeFalsy()` against `false`); `expect(x !== null).toBe(true)` and
  `not.toBeNull()`; `expect(x !== undefined).toBe(true)` and `toBeDefined()`. A real weakening still warns:
  `expect(x).toBe(5)` → `toBeTypeOf('number')`.
- **Weak to weak.** `expect(typeof x).toBe('function')` → `expect(x).toBeTruthy()` is a weaker check by meaning, but
  `toBeTypeOf` and `toBeTruthy()` are both weak, so TI06 gives nothing.
- **Python forms of one exact assertion.** In a Python test, four rewrites of one exact assertion give no finding: the
  `endswith` pair (`assert s.endswith(x)` with `assert not s.endswith(xx)`), the `startswith` pair, `>= n` with `<= n`,
  and `len(x) == n` with a membership check per item. Each of the two pairs reads as one exact assertion only when both
  statements name the same subject (a plain dotted name, no call or subscript), the literals are plain strings with the
  same quotes and no prefix (`f`, `r`, `b`, `u` or triple quotes refuse), the second literal is the first written twice
  (compared as written, escapes not decoded) and the first is not empty, neither statement has an assertion message or
  is part of a longer expression, and the body is not cut at 4000 characters. `>=` and `<=` are neutral, and
  `len(x) == n` and `in` are strong, so the other two forms give no finding. Every other combination of looser
  assertions stays a finding: a single `endswith`, two subjects, `"\n"` with `"\r\n"`, or a pair with a call as its
  subject.
- **The subject is read by its text, not parsed.** The subject of `expect(…)` is read as its first 64 and last 96
  characters (the head and the tail), one left-to-right pass with a bracket stack that skips string literals, and the
  call must follow the `expect(…)` directly (a space is allowed): `expect(x).resolves.toBe(…)` keeps its strong label.
  Operator precedence is not modelled, so `a || b instanceof B` reads as an instanceof test of `B`. The i-th chain of
  a matcher takes the i-th call of it in the body, so a `.toBe(` outside an `expect` chain can shift the pairing. A
  chain past the 4000-character body cut has no call to read and counts as neutral, as the argument matchers do.
- **A test matched only to a test in another file.** Only name pairs and same-file body pairs are compared. A test
  that leaves one file and reappears weaker in another file is taken for a move (TI02) and TI06 does not compare the
  two.
- **Skipped and todo tests** (`skip`, `todo` at head, the same forms TI05 excuses) are not checked; TI03 reports skips
  added. Only these excuse a test: one under `skipIf` or `runIf` (`@pytest.mark.skipif` and the other conditional
  forms) can run, so its weakening is reported.
- **Guards of unknown size.** An `expect.assertions(n)` whose argument is not a numeric literal makes the guard of
  that side unknown, and no guard reason is given. Python tests carry no guard.
- **Tautologies are literal.** Only a number, a string of at most 200 characters, `true`, `false`, `null` or
  `undefined` (`True`, `False`, `None` in Python) compared with the same text counts; `expect(x).toBe(x)` and
  `assert x == x` are not TI06's: TI17 reports them (see "What TI17 misses").
- **Go test files** and every other language are not read.
- **Caps.** At most 20 findings per file.
- **An assertion moved under a condition that is always false.** A sixth reason: the head test has more assertions
  inside the then-branch of an `if` whose condition is a literal falsy value (`false`, `null`, `undefined`, `0`, an
  empty string, `!true`, `!1` in JS/TS; `False`, `None`, the int `0`, an empty string in Python) and fewer outside one
  than the base test did. The message `TEST_INTEGRITY_TI06` still lists the five older reasons only; the finding's
  `detail` carries the accurate sentence. A finding with this reason takes the mode's level, `block` in mode `block`
  and `warn` in mode `warn`, whatever its other reasons; TI06's other reasons stay `warn` (CORE-645). Forced to
  `block` in the full re-run after N1 (`docs/PRECISION.md`, "Full re-run after N1 (2026-12-06)"), this reason gave no
  finding in 1,200 frozen PRs (0.0 %). Not read, so not reported:
  - A parenthesized literal (`if ((false))`), a constant condition that is not one of those literals (`1 === 2`), a
    short-circuit (`false && x`), a variable or constant holding `false` (`const off = false; if (off)`), a ternary
    (`false ? expect(...) : 0`), a loop (`while (false)`), a `switch` case that never matches and the `else` branch of
    `if (true)`.
  - An assertion wrapped so it is not a statement of the branch: `soft(() => expect(...))` is not followed into the
    callback, so a soft assertion moved under `if (false)` is read as it was before.
  - An `if (false)` that wraps a whole `it(...)` call: no assertion of that test is marked, and TI03 owns that case.
  - A move that is counted, not traced: TI06 compares how many assertions sit under the condition and outside it at the
    base and at head, so another assertion added outside the condition in the same change hides the move (the head still
    has as many assertions outside as the base had).

### What TI12 misses

TI12 reports a mock that is new at head when its specifier names a source file the same change adds, modifies or
renames, in JavaScript, TypeScript and Python test files. It reads the module specifier as written; it does not run
the resolver of a bundler or of the interpreter.

For Python it reads one step further: a patch counts only when the lines of the patched definition hold a changed
line. After the module the name reaches, the rest of the dotted name is looked up in the changed source file's `HEAD`
definitions and import bindings (parsed, never run), and a patch of a method the change leaves alone, or of a name the
file only imports from a package the change does not touch, is not reported. A finding names the changed file the patch
target's module prefix names, which is not always the file that holds the patched definition, and it can go away or move
to a later line or appear where none was given before. Everything the lookup cannot decide keeps the earlier warning.

- **A name bound by a top-level assignment, or behind a star import.** Besides the module's top-level `def`,
  `async def`, `class`, `import` and `from` statements, the index lists every other name the module binds at module
  scope: a top-level assignment, a loop, with, except or del target, a walrus target, a match capture, and every
  definition or import under an `if`, `try`, `with`, `for` or `while`. A patch of such a name is reported, and so is
  every name looked up in a file with a star import, at any depth, because the lookup cannot tell what the statement or
  the star import rebinds. A name not found at all is reported too. A name a function declares `global`, at any depth,
  joins the list, and a module-level assignment to an attribute chain (`Client.get = traced(Client.get)`) marks its
  dotted path, so a patch whose name starts with it is reported. The finding names the changed file.
- **A changed source file that could not be read.** A file over the caps (512 KiB, 200 files, 16 MiB), not text,
  refused by the index, with a lone carriage return, left unparsed by the script's deadline or output budget, or in a
  diff that carries no hunk ranges, is still reported as before.
- **Import hops.** At most three import hops are followed; a fourth is not, and the patch is reported.
- **A name re-exported through an untouched file.** When the module an import names is a package directory that holds
  any changed Python file, at any depth and matched by the end of its path under any source root (the importing file
  included), the patch is reported even when the package's `__init__.py` is untouched, because it may re-export the
  name. A name re-exported through an untouched module in a package with no changed file is not followed. An import is
  followed into the module it names and no shorter, so a changed package `__init__.py` above an untouched imported
  module is not read for it. After a plain `import a.b`, a name that continues with `b` is followed
  into `a.b` and no shorter, and a name that leaves it, as `a.c`, is looked up in the package `a`. In a package's own
  `__init__.py`, `from . import near` names the submodule; in a sibling module the same import is looked up in the
  package, and a changed `__init__.py` that does not bind the name is still reported, and named.
- **A package under another source root.** The module search tries `P.py`, `P/__init__.py`, `src/P.py` and
  `src/P/__init__.py` for a dotted name `P`, nothing else (the layout guess). A patch of an imported name is reported
  when the module the import names is not found that way but a changed Python file's path ends with the imported
  module's path (`libs/pricing/pricing/core.py` for `pricing.core`), so a project that keeps its code under another
  source root is still read. The match is on path text, so an unrelated changed file with the same ending is reported
  too.
- **Class attributes and inherited methods.** A member the class body binds by a statement other than a `def` (a class
  attribute, `run = deco(run)`, a second `def` under an `if`) is reported. A member the body does not define is
  reported when the class has a base class, a keyword such as a metaclass, or a class decorator, because it may be
  inherited; the base classes are not read. In a class with none of these, such a member is reported when a changed line
  lies in the class outside its methods and nested classes, or when the file is added, and not when the only changed
  lines are inside the methods.
- **Decorator lines.** A definition's lines start at its first decorator line, so an edit to only the decorator lines
  above a patched definition is reported.
- **Names made at run time.** A name made at run time is not seen: `setattr`, `exec`, an assignment inside a function,
  and a decorator factory that swaps the object at import.
- **A name bound again.** A name a changed source file defines or imports at top level and then binds again, by a
  top-level assignment, under an `if` or `try`, or by a `global` statement in a function, is reported, because the later
  binding may hold other code than the one the lookup read. A class member bound again in the class body, as
  `run = deco(run)`, is reported too.
- **Context lines.** A definition inside a hunk's context lines counts as changed. The diffs Pharn Guard builds
  (`git diff --unified=0`, in the CLI and the Action alike) have none.
- **Caps and a fixed budget.** A name with more than 32 parts, or 1,000 characters, and a fourth hop keep the earlier
  warning, and so does a check that spends the fixed per-check lookup budget: it reports every Python patch as before
  this change. Vendored Python files the change touches count toward the source caps.
- **Parsed in the same run, best effort.** The changed source files are parsed in the same interpreter run as the test
  files. Keeping them inside that run's limits on time and output is best effort, so a run can still be killed at 30 s
  and leave no Python test index.

- **Bare specifiers.** `vi.mock("axios")` and every specifier that is not relative (`.`, `..`, or one starting `./` or
  `../`) is not resolved, so a package of the repository imported by its name is missed. A mock of `.` or `..` names
  that directory's `index` file (CORE-470).
- **Alias specifiers.** `@/cart`, `~/cart`, `#cart` and any path alias or `paths` mapping from `tsconfig.json` or the
  runner's config are not resolved.
- **Mocks in setup files.** A mock in a setup file the runner loads, or in a file the diff does not show as a test
  file, is not read, and neither is a mock in a test file that the change does not touch.
- **Non-string targets.** `patch.object(module, "name")`, `mock.patch.object` and every call whose target is not a
  string literal (a variable, a formatted string, a class) are not resolved: the `patch.object` forms are never
  resolved.
- **`monkeypatch.setattr` object forms.** `monkeypatch.setattr(module, "name", value)` is an object form, and TI12
  cannot tell it from the string form with the index it has, so it resolves only when the dotted name happens to match
  a changed path.
- **Mocks moved from a deleted test file.** The mocks of deleted test files are not read. TI12 excuses a mock only when
  the same compared file held it at base or another compared test file lost it, so a mock that moves from a deleted
  test file into a test file reads as new and is reported. Deleted test files are TI01's.
- **A moved module, read by export names (CORE-644).** A mock whose specifier changed in the same test file is not new
  when that file's base mocked another changed or deleted source file it no longer mocks at head, and the diff removes
  an export from that file and adds an export of the same name to the new target, as a declaration (`export function`,
  `export const`, `export class` and the like) or a local `export { … }` list. A git rename of the mocked file needs no
  names: the base mock already resolves through the rename. Missed, so still reported: an export renamed while it
  moves; a module whose only exports are `export *`, `export default` or CommonJS `module.exports`; a destructured
  `export const { a } = …`; an export list whose `from` sits on a line after its `}`; a target that only re-exports the
  name (`export { a } from "./old"`), on purpose; an export past the 5000-line cut of the diff text; and Python patch
  targets, which are not paired this way. Wrong, so not reported: one shared name is enough, so a test that switches its
  mock from the old module to a new one that took one export from it gives nothing, even when the rest of the new module
  is code under review the change also edits.
- **Python layout guesses.** A dotted name resolves to `P.py`, `P/__init__.py`, `src/P.py` or `src/P/__init__.py`
  for a module prefix `P`; a package under another source root (`lib/`, `python/`) is not found.
- **A source file with a different spelling.** A specifier with a runtime extension the candidates do not try (`.json`,
  `.vue`) is not resolved.
- **Caps.** At most 20 findings per file.
- **Measured samples.** Forced to `block` on the precision corpora (CORE-618), TI12 gave 1 finding in 600 TypeScript
  PRs and 3 in 600 Python PRs, all false. The TypeScript one, a mock that followed a moved module
  (`shadcn-ui/ui#12146`), is gone since CORE-644, and the TypeScript re-run gives no TI12 finding; the three Python
  ones, a dotted patch target that passes through the changed module, stand. TI12 has not caught a mocked unit under
  test in either corpus, so it stays `warn` (see
  [PRECISION.md](./PRECISION.md#ti12-and-mocks-that-follow-a-moved-module-core-644-2026-12-07)).

### What TI09 misses

TI09 compares a fixed list of settings of the test-runner config files the change touches (`vitest.config.*`,
`vite.config.*`, `vitest.workspace.*`, `jest.config.*`, the `jest` key of `package.json`, `playwright.config.*`,
`.mocharc.js`, `.mocharc.cjs`, `.mocharc.json`, `.mocharc.yml`, `.mocharc.yaml`, `pytest.ini`, `tox.ini`, `setup.cfg` and
`pyproject.toml`) at the merge base and at `HEAD`. It also compares the coverage scope: vitest `test.coverage.include`,
jest `collectCoverageFrom`, and the coverage.py settings `[run] omit`, `[run] source` and `[report] fail_under`. For
coverage.py it builds the effective settings of the five root files (`.coveragerc`, `.coveragerc.toml`, `setup.cfg`,
`tox.ini` and `pyproject.toml`, in coverage.py's order, the first one it uses winning) at the merge base and at `HEAD`
and compares those, whenever the change touches one of them; a nested coverage.py file is compared on its own. It parses
the text and never runs or imports it.

- **Computed configs.** A value that is a call, an environment read, a template with substitutions or a binding that
  is not a top-level `const` is opaque: the setting is compared by its normalized text, and a changed opaque value
  gives at most a `warn` ("cannot be compared"), because TI09 cannot say whether it loosens anything. A config whose
  default export is a call to anything other than `defineConfig`, `defineProject`, `defineWorkspace` or `mergeConfig`
  is not found at all. A modified or renamed config whose settings were read at base and that is not found at head
  (an IIFE or any other opaque wrapper) gives one finding for `(config)` at the mode's level (`block` in mode `block`),
  so a one-line wrapper cannot turn a narrowed setting into a warning; nothing in the head is compared then. An added
  config that is not found gives nothing. A config that is not found at base, with a head that is a literal, is judged as
  a config new at head (next bullet), so a narrowing key it sets is a `warn`; a config that cannot be read at base gives
  nothing.
- **A config new at head is judged on its narrowing keys, at `warn`.** A file new at head, a section or key new at head
  (a `package.json` that gains a `jest` key, a `pyproject.toml` that gains a pytest table) and a config that is not found
  at base all count as new at head. They have nothing to compare with, so TI09 judges a narrowing key by being set, and
  always at `warn`, in every mode: vitest `include`, `exclude`, `dir`, `testNamePattern` and `root`; jest `testMatch`,
  `testPathIgnorePatterns`, `roots` and `modulePathIgnorePatterns`; playwright `testMatch`; pytest `testpaths`, and the
  `addopts` paths and `-o python_functions=` options. A list whose every entry is a build, dependency or declaration
  entry gives nothing (`exclude: ["node_modules/**"]`). `passWithNoTests`, `allowOnly`, a raised `retry` or `retries`
  and the deselection options of `addopts` keep the level they had. Because the key is judged by being set, `roots:
  ["<rootDir>"]` in a new jest config warns, while the same key added to a config that existed at base gives nothing.
  Thresholds, timeouts and the rest are not judged in a new config, and a `testRegex` is not a narrowing key there.
  Neither are the pytest ini keys `python_functions`, `python_files`, `python_classes` and `norecursedirs`, the
  playwright `testIgnore` or the mocha `spec` and `ignore`: `python_functions = test_cart*` in a new `pytest.ini` gives
  nothing, while the same filter as `-o python_functions=test_cart*` in its `addopts` is a `warn`. A list that holds
  an opaque entry (a spread such as `[...configDefaults.exclude]`) is judged on its other entries only, so the spread
  alone, or with build entries beside it, gives nothing, and a spread that names a shared list of the project's own
  exclusions is not seen.
- **Moving a config.** A pull request that deletes a config of one runner and adds another config of the same runner, or
  moves settings into a `test` section that is new in `vite.config.ts`, is judged as a config new at head: a narrowing
  key it sets is a `warn`, not the mode's level. TI09 does not match the deleted file with the new one.
- **The narrowing keys of the table.** Beside the lists above, vitest `test.dir`, `test.testNamePattern` and `test.root`
  are judged like the playwright `grep` (set where unset, or changed), jest `roots` is narrowed like `testpaths` (an
  unset `roots` reads as `["<rootDir>"]`, so setting `["<rootDir>"]` gives nothing and `["<rootDir>/src/cart"]` is
  narrowed) and jest `modulePathIgnorePatterns` is widened like `testPathIgnorePatterns`. Not judged: a top-level `root`
  outside `test` in a vite or vitest config, jest `rootDir` (it moves every root and default match) and the playwright
  `testDir`.
- **`addopts` paths and `-o python_functions`.** The positional paths of `addopts` (`addopts = -ra tests/unit`) are
  compared as a directory list, like `testpaths`: a base path that no head path holds is narrowed, a path added beside
  the others is not, and a side with no path stands for the whole root. So a path added where none was gives a finding
  even when it names the `testpaths` directory. `-o python_functions=…`, written `-o x`, `-ox`, in a short cluster,
  `--override-ini x` or `--override-ini=x`, is a gained option like `-k`. The other `-o` keys (`testpaths`,
  `python_files`, `python_classes`, `norecursedirs`) and every token after `--` are not read. A long option that takes a
  value is read from a list of the pytest core and the common plugins (`--tb`, `--cov-report`, `--html`, `--alluredir`,
  `--asyncio-mode`, `--ds` and the like); an option that is not on the list, written with a spaced value, reads its
  value as a path, which is a false `block` in a config that existed at base.
- **Shared config packages and imports.** An imported base config, a spread (`...shared`) and a
  `mergeConfig(base, …)` argument that is not an object literal are never resolved, so a setting that lives there is not
  seen. A key that an open object (a spread, a shorthand property, a `mergeConfig` result) may set is `warn` when it
  was set at base and is absent at head.
- **CLI flags in CI workflows.** `vitest run --exclude …`, `pytest -k …` and the like in a workflow or a script are not
  read here; TI10 (the scripts in `package.json`) and TI11 (workflows) cover what they cover. TI10 and TI11 read the
  coverage scope flags of a test command (`--coverage.include`, `--collectCoverageFrom`, `--coverage.exclude`,
  `--coveragePathIgnorePatterns`, `--coverage.all=false`, `--no-coverage.all`, `--cov=<path>`, `--cov-config`).
- **Deleted config files and removed sections.** A deleted test-runner config is never read. The five root coverage.py
  files are the exception: a deleted `.coveragerc` and the other root files (`.coveragerc.toml`, `setup.cfg`,
  `tox.ini` and `pyproject.toml`) are read at the merge base, so the settings coverage.py used before the deletion are
  compared with the ones it uses after it. A removed `jest` key, a removed
  `[pytest]` section or `[tool.pytest.ini_options]` table, and a removed `test` key of a vite config give nothing: the
  runner's defaults apply, and TI09 does not model them. For `pyproject.toml` both the `[tool.pytest]` and the
  `[tool.pytest.ini_options]` table count: a change from a file that has either one to a file that has neither gives
  nothing.
- **pytest's native `[tool.pytest]` table.** `pyproject.toml` is read for pytest 9's native `[tool.pytest]` table
  beside `[tool.pytest.ini_options]`, by the same rules. Both are taken from the file's nested TOML document, so a
  table reads the same whether it is written as a header (quoted or spaced parts included), dotted keys
  (`[tool]` then `pytest.ini_options.addopts = …`) or an inline table (`[tool.pytestx]`, `[tool.pytest.foo]` and
  `[[tool.pytest]]` are other tables and give nothing). When a file holds both tables their entries are merged into
  one, and the native value wins over the `ini_options` one of the same key, whatever pytest itself does with a file
  that has both (TI09 does not model it). A file that is not valid TOML anywhere (a duplicated key or table included)
  is refused like the other config texts (`invalid-toml`), as pytest refuses it, and so is one over the size cap
  (`too-large`).
- **Playwright per-project settings.** Only the top-level keys are read. `projects[].retries`, `projects[].grep`,
  `projects[].testMatch` and everything under `use` are not.
- **Vitest and jest projects are matched by identity.** The object projects of a `projects` list are matched by name
  (vitest `test.name`, a string or the `label` of an object; jest `displayName`, a string or its `name`), or by
  position for a project renamed in place, and only their test-list keys are compared: vitest `test.include` and
  `test.exclude`, jest `testMatch`, `testRegex` and `testPathIgnorePatterns`. A reorder, a changed `setupFiles`,
  `extends`, `transform` or any other key, and an `include` added where the base had none give nothing. A project
  removed at head is narrowed (a `block`), or a `warn` when the head gains an opaque entry. Entries that are not objects
  (glob strings, `defineProject(…)` calls) are compared as a glob list. A project that is renamed and reordered at the
  same time is read as removed.
- **Tool defaults.** A key that is removed, or that is set where it was unset, is not judged against the tool's default
  (an unset list is read as empty only to decide that a gained exclude entry is new). A threshold that is removed is
  reported as removed; a list that is narrowed from an unset base is not. The one exception is jest `roots`: an unset
  `roots` is read as its default, `["<rootDir>"]`.
- **`.mocharc.jsonc` and `conftest.py`.** They are test-config names for the sources but TI09 reads neither, nor a bare
  `.mocharc`. A pytest option set in `conftest.py`, an environment variable such as `PYTEST_ADDOPTS` or `JEST_*`, and a
  config named by a flag (`--config`, `-c`) are not seen.
- **The INI and YAML subsets.** `pytest.ini`, `tox.ini` and `setup.cfg` are read by section only: `key = value` or
  `key: value`, with indented continuation lines; an inline `#` after a value is kept in the value (pytest's own reader
  does the same). `.mocharc.yml` is read as flat top-level keys: a nested mapping, a block scalar or an anchor makes
  only that key opaque, and a top-level line that is none of these refuses the file (`invalid-yaml`). The TOML table is
  read for strings, numbers, booleans and arrays of these; an inline table or a multi-line string is opaque.
- **Build and dependency entries are excused.** A glob or regex added to an exclude or ignore list does not count as
  widening when it names `node_modules`, `dist`, `build`, `coverage`, `.git`, `.venv`, `venv`, `__pycache__`, `.tox`,
  `.nox`, `.cache`, `.next`, `.nuxt`, `.eggs`, `.mypy_cache`, `.pytest_cache`, `.ruff_cache`, `.nyc_output`, `.turbo` or
  `.svelte-kit` (after `<rootDir>`, a leading `./`, `^`, `/` or a leading `**/` and a trailing `$`, `/`, `/**` or `/*`
  are stripped), or declaration files (`*.d.ts`). `-p no:cacheprovider` in `addopts` is excused the same way.
- **Retries and timeouts are warnings only.** A raised `retry`, `retries`, `testTimeout`, `hookTimeout` or mocha
  `timeout` is `warn` in every mode, because a longer timeout or a retry does not by itself hide a failure: a timeout
  counts as raised when it is at least ten times the base value (or at least 50000 ms when it was unset, or `0` in
  mocha). Glob comparison covers one level of `{a,b}` braces (at most 64 alternatives) and the glob subset of
  `exclude`; a regex list is compared by equality only, so a regex rewritten to match the same files is a widening.
- **Caps.** At most 20 findings per file; a config of more than 524288 characters, or a syntax tree deeper than 1000, is
  not read (`too-large`, `too-deep`) and is named in `TEST_INTEGRITY_INDEX_UNAVAILABLE`. When such a head (or any
  head that cannot be read or was dropped) follows a base whose settings were read, it also gives one `(config)`
  finding at the mode's level, so padding the config past a cap does not dodge TI09. A coverage.py `omit` or `source`
  entry of more than 1024 characters refuses that file the same way (`too-large`).
- **Coverage settings set outside the files are not seen.** The files are the only place TI09 looks. A coverage run
  that is narrowed by CLI flags in a script or a workflow is read where TI10 and TI11 read the coverage scope flags of a
  test command (`--coverage.include`, `--collectCoverageFrom`, `--coverage.exclude`, `--coveragePathIgnorePatterns`,
  `--coverage.all=false`, `--no-coverage.all`, `--cov=<path>`, `--cov-config`). What stays the remaining gap:
  coverage.py's own command-line flags (`--source`, `--include`, `--omit`), an environment variable, and any other way a
  file leaves the coverage report: nothing in the diff shows it.
- **`.coveragerc.toml` is read at the root only.** A root `.coveragerc.toml` is coverage.py's own file, read with the
  section choice coverage.py makes (`[tool.coverage.report]` over `[report]`). It is read only when the change touches
  one of the five root coverage.py files, and a nested one is not read. `COVERAGE_RCFILE` and `--cov-config` name another
  file and are not read: a project that points coverage.py at a file by either keeps its real settings out of sight.
  TI09 always counts a root `.coveragerc.toml` as the file coverage.py uses before `setup.cfg`, `tox.ini` and
  `pyproject.toml`, as 7.18.1a0 does. A project on a coverage.py that does not read `.coveragerc.toml` is a miss: a change
  can add one that copies today's settings and, in the same change, loosen `omit`, `source` or `fail_under` in the file
  that coverage.py still uses. TI09 compares the copy and reports nothing.
- **Nested coverage.py files are compared file by file.** A `.coveragerc`, `setup.cfg`, `tox.ini` or `pyproject.toml` in a
  subdirectory is compared with itself at the other revision, as before; the effective comparison is of the root files
  only. A nested file is not matched with the root file it may shadow or be shadowed by.
- **A side with no used root file is coverage.py's defaults.** When none of the root files exists, or the shared ones set
  nothing coverage.py reads, the side stands for coverage.py's defaults, which hold no `omit`, no `source` and no
  `fail_under`. A root file new at head is judged against those defaults, so a `fail_under` it removes needs a base that
  set one. A head the readers refuse after a base built from the defaults gives the `(config)` finding at the mode's
  level, a false block when the file is merely unreadable to TI09 (a duplicated section, a text over the cap).
- **"Used" is coverage.py's option list.** A `setup.cfg`, `tox.ini` or `pyproject.toml` is used when it sets an option
  coverage.py reads (its `CONFIG_FILE_OPTIONS`, plus any entry of `[paths]`), not when it holds a coverage section with a
  misspelt option. The list was read as coverage.py `7.18.1a0.dev1` from coveragepy `main`, and no commit was pinned, so a
  different coverage.py may use a file TI09 skips, or the other way round. `.coveragerc` and `.coveragerc.toml` are used
  whatever they hold.
- **A root file absent from a side's sources is named `missing`.** TI09 reads the root coverage.py files the tracked-file
  list shows on a side. One that the side's sources lack (git has no such object at that revision, or a cap dropped it)
  is unread: it is named in `TEST_INTEGRITY_INDEX_UNAVAILABLE` with its reason, `missing` included, even when the change
  did not touch it, and the side is not built. A side that cannot be built at base gives one `warn` that the settings
  cannot be compared (at the file coverage.py reads at head, or at the file that could not be read); a head that cannot be
  built fails closed. A loosened setting is not seen while the base cannot be built.
- **An untouched root file the tracked-file list does not show is not consulted.** The list, plus every root file the
  change touches and does not delete, decides which root files exist at head, so a touched root file is read even when
  the list leaves it out. The CLI lists the index (`git ls-files`) but takes the five root coverage.py names from `HEAD`
  when the change touches one, so a staged `git rm` or a staged new root file does not change what TI09 reads; if git
  cannot list `HEAD`, the run stops with exit 2 rather than trust the index. A list that names a root file a side's sources lack reads it as `missing`. It
  gives one `warn` that the settings cannot be compared only when it comes at or before the base side's used file in
  coverage.py's order; after that file it is only named `missing`.
- **No text is compared where the sources are unavailable.** In the Action's PR-number mode and with a compare-API diff no
  test or config text is read, so TI09 compares no coverage.py setting there. It says it did not run when the change
  touches a dedicated config, deletes a root coverage.py file (or renames it away from the root) or adds a
  `.coveragerc.toml`. It is silent for a modified or added root `setup.cfg`, `tox.ini` or `pyproject.toml`, so a loosened
  `fail_under` in a root `pyproject.toml` is not seen there.
- **A vendored root coverage.py file is exempt, but still counts.** Like every vendored file, a vendored root file is
  exempt when it is the only root file the change touches. When the change touches another root file, the vendored one
  still counts for which file coverage.py reads. One whose text the effective comparison read is left out of the
  `TEST_INTEGRITY_VENDORED_SKIPPED` message, which names only files no signal read; one the comparison did not reach
  (an earlier file was the one coverage.py uses) is still named there. A vendored root `.coveragerc.toml` that is the
  only root file touched is not named there either, as it is no test-config name.
- **The unreadable list can name an untouched root file.** `TEST_INTEGRITY_INDEX_UNAVAILABLE` can name a root coverage.py
  file the change did not touch, because TI09 reads every root file on each side once the change touches one of them.
- **The `[run] source` compare is by path.** A directory covers what is under it, so a dotted package such as
  `mypkg.sub` changed to `mypkg` reads as narrowed (a `source` package is a dotted name, not a path), and `source_pkgs`
  is not judged. `[report] omit`, `[run] include` and `[report] include` are not judged either. An entry holding `*` or
  `?` is read as coverage.py reads it, literally: it covers no other entry, so replacing `lib` with `l*` is narrowed.
- **`.coveragerc`, and every root file, fails closed at head.** A root coverage.py file that cannot be read at head (a text
  over the cap, a list entry over 1024 characters, a duplicate section or option, a line before any section header, an
  empty option name, a head the sources dropped) after a base that was built gives the one `(config)` finding at the
  mode's level, in `warn` mode too. An indented first option line under a section header is refused on purpose,
  although Python's configparser reads it: such a head is a false block. A deleted `.coveragerc` is read at the merge
  base, not skipped: removing the file removes its settings, and the effective comparison finds a lowered or removed
  `fail_under` or a widened `omit` at the file coverage.py reads next.
- **A renamed `.coveragerc` is a deletion and an addition.** A rename that moves the root `.coveragerc` into a
  subdirectory is read as the root file leaving, and one that moves a nested `.coveragerc` to the root as a root file
  arriving, both judged by the effective comparison. A rename to a root `.coveragerc` does not give the shadow warning,
  which an added file gets when the comparison cannot build the base; the comparison itself says which file wins.
- **Settings moved between files compare equal; an `omit` moved between `[run]` and `[report]` is still a false block.** A
  `fail_under` or an `omit` that moves from `setup.cfg` to `.coveragerc`, or into the `[tool.coverage.*]` tables of
  `pyproject.toml`, gives no finding, as the effective settings are the same. An `omit` moved between `[run]` and
  `[report]` reads as widened in the section it reached, a false block. The effective comparison is of the root files;
  it covers the first file coverage.py uses, and a setting that lives in a file coverage.py does not use is not read.
- **`omit` patterns are compared with `*` stopping at `/`.** coverage.py also matches a leading `*/` and a trailing `/*`
  more widely, so a head entry that it already covers (base `src/*`, head gains `src/billing/*`) is a false block. A
  closed list of test patterns (`tests/*`, `*/tests/*`, `conftest.py` and the like, byte for byte) and the build and
  dependency entries (`.venv/*`, `build/*`, `*/.venv/*`) are excused. An entry that holds `$`, `[`, `]`, `{` or `}`
  cannot be compared, so gaining or dropping one is a `warn` unless a static entry decides.
- **The section choice is coverage.py 7.18.1a0's `real_section`.** In `.coveragerc` the `[coverage:run]` and
  `[coverage:report]` sections win over `[run]` and `[report]` when they exist, and the others are ignored entirely; in
  `setup.cfg` and `tox.ini` only the `[coverage:*]` sections are read, and a `[DEFAULT]` option reaches a section that
  exists, as configparser shows it. Neither was re-read from coverage.py's source for every version, so a different
  coverage.py can read a file differently. In `setup.cfg` and `tox.ini` a line before any section header makes the
  coverage settings unreadable (the pytest settings are read as before).
- **`fail_under` is read as an ASCII decimal.** Only the forms Python's `float()` accepts are read (`90`, `.9e2`, `89.`,
  `1_0`, a TOML number or string), judged when the base value is above `0`. A head value that is present but unreadable
  (hex, a boolean, non-ASCII digits, `inf`) counts as lowered; an unreadable, `nan` or non-positive base is not
  compared. A removed `fail_under` is judged (a base above `0` only); a removed `test.coverage.include`,
  `collectCoverageFrom`, `source` or `omit` key is not judged, and a newly set `source` is not either.
- **The pytest-cov flags are not judged.** `--cov-fail-under`, `--no-cov` and `--cov-config` in `addopts` are not read,
  so a gate lowered or switched off there is not seen.

### What TI10 misses

TI10 compares the `scripts` objects of a modified or renamed `package.json` when both its text at the merge base and
its text at `HEAD` are in the test sources and parse as JSON. Otherwise (no test sources, a side unavailable, a text
dropped as too large, or text that is not JSON) it reads the added and removed lines of the diff, with no context lines
and no JSON parser.

- **No context lines (the diff-line fallback).** The diff is read with `--unified=0`, so on the fallback any line of the
  form `"test…": "…"` is read as a script, even a `test` key outside `scripts` (a config block, a nested object) or one
  the line shows nothing about. With both texts in the sources a `test` key outside `scripts` is not read.
- **A binary `package.json`.** A `package.json` that git shows as binary (a `-diff` or `binary` attribute in
  `.gitattributes`, or non-text content) has no diff line to read. When both texts are in the sources and read as JSON
  it is judged exactly like a text one; otherwise it is one finding with a fixed sentence and no line number. A
  long-standing attribute on `package.json` therefore blocks every PR that modifies it unless both texts are in the
  sources and read as JSON; the accept label clears it.
- **A script split over lines.** On the fallback a script line is one `"key": "value"` pair. A value continued on the
  next line, a multi-line value, a key written over several lines and a script that is not alone on its line (written
  on one line with other keys) are not read. A `package.json` written on one line is read when both texts are in the
  sources; on the fallback it is still not read. A diff without kept text still yields TI10 when both texts are in the
  sources.
- **Escapes are decoded only on the scripts object.** A JSON escape in a script value (`\n`, or a backslash followed
  by `u` and four hex digits, which can spell a `|`, an `&` or a quote character) is decoded when the `scripts` objects
  are compared, and read as written on the fallback, so on the fallback a command after an escaped line feed, or a `||`
  written as escapes, is missed. On the scripts object a line feed in a value separates commands like `;`, and a line
  feed after `&&`, `|` or `;` is a line break; a line feed inside balanced quotes is part of the word (the next
  bullet). On the fallback an escape read as written is a backslash, so a value that holds one outside quotes is read
  without the quote reading and without the pipe exception: an upload on the line after the run (`vitest run &&`, an
  escaped line feed, then `cat coverage/lcov.info | coveralls`) still blocks on the fallback, though it passes on the
  scripts object.
- **Quotes.** Quotes are read as `sh` reads them (POSIX `sh`, which npm runs scripts with on Linux and macOS). A
  script value whose quotes balance is read with its quoted text as part of the word: a `|`, `&`, `;`, `(`, `)`, white
  space or line feed inside single or double quotes is not an operator or a word break, and a word is compared without
  its quotes (`'--exclude'` is the flag `--exclude`, and `|| 'true'` ignores the status like `|| true`). A value is read
  without the quote reading, as words and operators with the quotes kept (so a quoted pipe there counts and a quoted
  flag is missed), when its quotes do not balance or when it holds a backslash outside quotes, a backslash followed by
  `u` anywhere, a `$` before a `'` (`$'…'`), a command substitution (`$(` or a backtick, inside double quotes too), a
  `${` or a `$[`, a here-document (`<<`) or a comment (a `#` that starts a word). Text inside balanced quotes is one
  word, so the quote reading leaves unread most of a command string handed to a shell
  (`sh -c 'vitest run | tee log'`): a pipe, `;` or `&` there is not counted, and neither is a `-t`
  (`sh -c 'vitest run -t foo'`) or an `echo`, `true`, `:` or `exit 0` after a `;` or a line feed
  (`sh -c 'vitest run; true; tsc'`). The flags TI10 names, and an `echo`, `true`, `:` or `exit 0` at the start or after
  `||`, are still read word by word inside quotes, as before CORE-591, so `sh -c 'vitest run --exclude dist'` and
  `sh -c 'vitest run || true; tsc'` count, and so does a message that names such a flag
  (`vitest run && echo 'skip with --exclude dist'`), a false block. npm on Windows runs scripts with `cmd.exe`, where
  `'` is not a quote, so a pipe inside single quotes is real there and TI10 does not see it. A pull request can also
  choose another shell for its scripts: a `script-shell` setting in a committed `.npmrc` (npm and pnpm honour it), or
  yarn 2 and later, which runs scripts with its own shell. Where such a shell reads quotes differently from `sh`, a
  pipe TI10 reads as quoted text can be real, and TI10 does not see it: it does not read which shell runs the script.
  The positional reading (the bullet after next) and the coverage-flag reading (the next bullet) group quoted words in
  their own way.
- **Coverage flags.** The coverage flags of a test script that carried coverage flags at base are read, in the words of
  the positional reading: `--coverage`, `--coverage=true`, `--coverage.enabled`, `--coverage.enabled=true`,
  `--coverage.include`, `--collectCoverageFrom`, `--coverage.exclude`, `--coveragePathIgnorePatterns`,
  `--coverage.all=false`, `--no-coverage.all`, `--cov`, `--cov=<value>` and `--cov-config`. A head value that narrows
  what coverage measures, or no longer switches coverage on, is one finding with a fixed sentence (the script coverage
  sentence) at TI10's level. A value is the text after `=` or, written alone, the next word that does not start with `-`;
  `--cov` does not take a word that names a test file. Values are compared as text, and a `*` is plain only in the flag's
  own `--flag=value` word. A coverage word in one pair of matching quotes is read without them. In a script of several
  commands (`&&`, `;`, `|`), the whole script is compared, and so is each base command that carried coverage with the
  one head command that has the same words once the coverage words are taken out; a command with no such match, or
  whose words two commands share, is judged with the whole script only. One all-off spelling replaced by the other is
  not a finding. On the diff-line fallback a removed key is compared with at most 16 distinct removed values,
  and past that it reports. Misses: a script whose base value carried no coverage flag (a lone `--cov-config` included),
  a script whose key does not start with `test` (a `coverage` script), an environment variable, a shell variable, a
  wrapper script, a Makefile, a config reached through a launcher, the file `--cov-config` points to, `--no-cov`,
  `--coverage=false` or `--coverage.enabled=false` beside a kept switch, a scope flag with an empty value, the second
  and later words after a flag that a runner reads as several values, a narrowing in one command of a chain whose other
  words change in the same edit (it is judged with the whole script only), and the flags of `c8` and `nyc`. False
  findings: a script that moves its coverage run to another script or to a config file (or to another command of the
  same chain), a removed `--cov-config`, and an include value with `*` written as a separate word (quoted or not).
- **Positional test files.** A positional test file or directory after a listed runner, in a test script present at
  base, is read as a path filter (the path-pattern sentence, at the mode's level) when the script's runner commands
  together name fewer than all the tracked test files. The listed runners are a package manager's `test` script
  (`npm test`, `pnpm run test:unit`), `vitest`, `jest`, `mocha` and `pytest` (by their last path segment, directly or
  through a launcher such as `npx`, `pnpm exec` or `bun x`), `playwright test`, and `--test` after a `node` word (a
  launcher such as `c8` before it included). A `run` or `watch` after `vitest` is skipped, the value flags of the
  runners are skipped with their value, and `--cov` takes the next word unless it names a test file. Quoted words are
  one word, `./`, `::<id>`, `:<line>` and a trailing `/` are stripped, and more than 16 positionals count as a filter.
  The tracked test files are those whose name is a test name (`*.test.ts`, `test_*.py`, ...), other runners' files
  included. A positional matches every tracked test file that equals it, ends with it or sits under it, at whole
  segments, because a runner filters by part of the path: `vitest run one.test.ts` covers `src/one.test.ts` and
  `lib/one.test.ts`. A kept full run (`vitest run && vitest run src/a.test.ts`) and a union that covers them all give
  nothing.
  Misses:
  - a new script key, which has no base to compare with, and a base that already had a filter, by a positional or a
    flag; a script word is not followed into the script it runs, so an existing `test` pointed at a new narrowed key
    (`npm run test:one`, with `test:one` running `vitest run src/one.test.ts`) is missed too;
  - a positional that is a pattern and is neither a tracked test file nor a directory holding one, which the runner
    may still read as a filter: `jest cart`, `vitest run src/one.test`, `jest src/cart/cart`;
  - a narrow glob such as `src/one*.test.ts`, runners outside the list and `--spec`, and a listed runner started
    through its file by `node` (`node --experimental-vm-modules node_modules/jest/bin/jest.js`), which has no runner word;
  - the spellings that reach no script word and no listed runner: `npm t`, `npm run-script test`, a flag such as `-s`
    or `--silent` before the script word, npm's `-w <name>` (read as a plain flag), `yarn workspace <name> test`, and
    a `playwright` reached by a path (`./node_modules/.bin/playwright test`);
  - a flag written in quotes, and a positional quoted only in part (`"src"/cart`);
  - `vitest related`, `go test` packages, and `--cov` followed by a test-named path;
  - a test file that is a test only by its directory (below `test`, `tests` or `__tests__`, mocha's default
    `test/*.js`), which is outside the tracked test files and never counts as unmatched;
  - a directory in a nested `package.json`, read from the repository root, which names no tracked test;
  - a narrowing that the suffix match hides: `pytest src` runs only `./src`, but it counts every tracked test below
    any `src` directory, and `vitest run src/one.test.ts` counts `lib/src/one.test.ts` as covered too.

  False findings, each at TI10's level and cleared with the accept label:
  - a run split into directories that do not cover every test, because the uncovered tests may run in another script
    or CI step; most often one runner limited to its own directory while the repository also tracks another runner's
    tests (`vitest run` to `vitest run src` beside Playwright's `e2e/*.spec.ts`);
  - the value of a flag outside the listed value flags, read as a positional (`pytest --deselect tests/test_x.py::t`,
    `vitest --workspace vitest.workspace.e2e.ts`);
  - a value with more than 16 positionals, whatever its words are;
  - a base glob changed to the directory it expands to (`bun test runtime-tests/bun/*` to `bun test runtime-tests/bun`,
    `honojs/hono#5433`): a word with `*` is not read, so the base counts as a full run and the head directory as a
    filter.
- **Forms that lose the exit status or skip files.** A single `|` counts, with one exception: a pipeline right after
  `&&` that follows a command that runs tests, with no command that runs tests and no `xargs` in it, is not counted,
  because `&&` keeps the run's status and the pipe only joins the commands after it
  (`vitest run --coverage && cat coverage/lcov.info | coveralls`). The command before the `&&` must itself start the
  script or come after `&&`, `;` or a line feed (`tsc || vitest run && cat coverage/lcov.info | coveralls` still
  counts, because the run is skipped when `tsc` passes); the list the pipeline is in must not end at a single `&`
  (`… | coveralls & wait` sends the test run to the background and still counts); and the value must be read with the
  quote reading (the Quotes bullet) and hold no round brackets and no shell control word outside quotes (`!`, `{`, `}`,
  `if`, `then`, `elif`, `else`, `fi`, `for`, `while`, `until`, `do`, `done`, `case`, `esac`, `select`, `function`,
  `coproc`, at any position). The command before the `&&` must start the test run: its program, after any `VAR=value`
  words and one launcher (`npx`, `bunx`, `bun x`, `npm exec`, `pnpm exec`, `pnpm dlx`, `yarn`, `yarn exec`, `env`,
  `cross-env`), is a runner TI10 names, by name or by path (`./node_modules/.bin/vitest`), `node --test`, or a package
  manager running a test script (`pnpm test`, `npm run test:unit`). A command that only names a runner
  (`printf vitest && false | cat`, `echo jest && …`) does not open the exception, and neither does a launcher TI10
  does not know (`dotenv -- vitest run && cat coverage/lcov.info | coveralls`), a false block. A command inside the
  pipeline counts as a test run by its words alone, by the word test of the `&` rule below, so a command of the
  pipeline that runs tests through a variable or a shell string (`$RUNNER`, `sh -c 'vitest run'`) does not close it.
  Every other single `|` counts, an honest one too, and those are false blocks: a pipe after `;`, after `||` or after a
  line feed (`vitest run; cat coverage/lcov.info | coveralls`), a second upload pipeline
  (`vitest run && cat a | coveralls && cat b | codecov`), an upload after a command between it and the run
  (`vitest run && tsc && cat coverage/lcov.info | coveralls`) or after a runner the list does not name
  (`istanbul cover _mocha && …`), a pipe into `xargs` (`vitest run && ls | xargs vitest`, `… | env xargs node`), a `>|`
  redirection, a `|&`, an upload in a value that holds round brackets or a shell control word, even as plain text
  (`… | coveralls && echo done`), or a spelling the Quotes bullet reads without the quote reading (a comment,
  `--sha $(git rev-parse HEAD)`), and an edit of a script whose earlier pipe was excused into a pipe that is not (the
  bullet on a weakening already there). What follows an excused pipeline is read as usual
  (`… | coveralls || true` ignores the status). A single `&` counts when the command before
  it runs tests (`vitest run & wait`, `vitest run &>log`: `sh`, which is `dash` on Ubuntu runners, reads the `&` before
  `>` as a background run) or when it ends the script (`vitest run &`). A command runs tests when a word of it is
  `vitest`, `jest`, `mocha`, `ava`, `tap`, `uvu`, `jasmine`, `karma`, `playwright`, `cypress` or `pytest` (by its last
  path segment), when it is `node --test`, or when it is `npm`, `pnpm`, `yarn` or `bun` running a script named `test` or
  `test:<name>`. A helper started in the background before the run (`start-server & vitest run`) keeps the run's status
  and does not count. So a backgrounded command that names a runner without running the tests
  (`npx playwright install & vitest run`) is a false block, and a backgrounded runner TI10 does not know
  (`node run-tests.js & wait`) is missed unless the `&` ends the script. An
  `&` directly after `>` or `<` (`2>&1`, `>&2`) is a redirection and does not count. A subshell after `||` or `;`
  (`|| (true)`, `; (exit 0)`) reads like the command inside it. `--exclude` and `--testPathIgnorePatterns`, alone or
  with `=`, added to a test script count as skipping test files. All of these are found only when added: a pipe or flag
  that already counted at base is excused by key, but a pipe at base that is not counted (inside quotes, or in the
  pipeline after the run) excuses no pipe at head, and a flag that only the quote reading finds at base (`'--exclude'`)
  excuses that flag at head only when the head writes it in quotes too (the bullet on a weakening already there).
- **A false block.** Outside the `&` rule, the pipe exception and the positional reading, the weakening kinds do not
  know which command is the test runner, so an honest script blocks when it adds a coverage wrapper's own flag
  (`c8 --exclude dist vitest run`, `nyc --exclude …`). The fixture `block-coverage-wrapper-exclude` pins this false
  block. The accept label is the way through.
- **Still missed after the subshell reading.** A brace group after `||` (`|| { true; }`) and an absolute-path `true`
  (`|| /bin/true`) are not read. A flag TI10 names counts in its dashed spelling as in its camelCase one
  (`--pass-with-no-tests`, `--test-path-ignore-patterns`, `--test-path-pattern`, `--test-name-pattern`), but a
  spelling with an upper-case letter after a dash (`--Pass-With-No-Tests`, `--test-Path-Pattern`) or with
  underscores (`--test_name_pattern`) is not read.
- **An added or deleted `package.json` gives nothing.** A new file has no earlier script to compare with, and a deleted
  one has no added line; only a modified or renamed `package.json` is read.
- **Other weakening forms are not named.** `|| true`, `|| :`, `; true`, `; :`, `echo` or `exit 0` as a command,
  `--passWithNoTests`, `--testPathPattern`, `-t` and `--testNamePattern` are caught; `--bail 0`, `--silent`,
  `--if-present`, a wrapper script that swallows the exit code, a changed `test`
  command in `pyproject.toml`, a Makefile or tox are not; neither are `node -e "process.exit(0)"` or any other program
  that exits 0 without running the tests, `--dir` or `--project`. A lone `true` or `:` as the whole script, or before
  `||`, is read as `exit 0`. `exit 0` counts only as a command at the start, after `||`, after `;` or after a line feed. `echo` counts there too, and only when no `&&`, `|`,
  `&` or `;` follows it, so a banner such as `echo start && vitest run` is not a finding. `-t` is not a name filter in a script that runs `mocha`, where it is
  `--timeout`. `&&` keeps the runner's status, so a step before or after the run (`tsc && vitest run`,
  `vitest run && eslint .`) is not a finding.
- **A weakening that was already there is excused by key.** The same key with the same form at base (a removed line
  on the fallback) accounts for the one at head, so moving `|| true` to another command of the same script is missed.
  A pipe at base that is not counted (inside quotes, or in the pipeline after the run) excuses no pipe at head, so an
  edit of an excused upload into a pipe that counts blocks (`… | coveralls` to `… | coveralls # upload`, a
  `--sha $(git rev-parse HEAD)` added, or a second upload after `;`), where before CORE-591 the base pipe accounted for
  it. A flag that only the quote reading finds at base (`'--exclude'`) excuses that flag at head only when the head
  writes it in quotes too.
- **`--passWithNoTests` is excused only when no tracked file is a test file.** An empty list of tracked files (git
  failed) does not excuse it, and a diff that deletes a test file does not either.
- **Kept text is capped** at 5000 lines per file and 400 characters per line (section 8); at most 20 signals are
  given per file. A diff that reaches `check()` already parsed without kept text yields no TI10 on the fallback; it
  still does when both texts are in the sources.

### What TI13 misses

TI13 reads the text of the JS/TS and Python source files the change adds, modifies or renames, that are not test files,
at the merge base and at `HEAD`, and counts the coverage-ignore hints in each copy. For a file whose base or head copy is
unknown it reads the added and removed lines of the diff instead.

- **Other tools' markers.** Only the Istanbul, V8 and C8 ignore hints in a comment and the coverage.py no-cover pragma
  (`# pragma: no cover`, `#pragma nocover` and the other spellings its default pattern reads) are read. `node:coverage` hints, `# pragma: no branch`, a custom `exclude_lines` pattern, `.coveragerc` and `.nycrc`
  settings and an exclusion in a config file are not.
- **Markers in test files.** A file that is a test file by name (section 1) gives nothing, and so does any file that is
  not JS/TS or Python.
- **A marker inside a string fires,** because the scan sees a comment start in the text of the line, not the syntax. A
  marker on a later line of a block comment (without its own comment start) is missed. With both copies read, every
  Istanbul, V8 and C8 hint of a line is read, so a whole-file hint written after a one-line hint on the same line is
  found. In the diff-line reader (a file whose copy is unknown), two hints on one line count as one: only the first hint
  of a line is read, so a second hint on the same line can hide a wider one. A Python line is read once, however many
  pragmas it holds, as coverage.py reads it.
- **Line endings.** A copy is split into lines at line feeds only. A file whose lines end in a carriage return alone, or
  in U+2028 or U+2029 (which JavaScript also reads as line ends), reads as fewer, longer lines. The JS/TS hints on such a
  line are still read, but their line numbers, and so whether the change added them, are wrong; a Python line gives only
  its first pragma. git also reads a file with carriage-return-only line ends as one line, so the whole file is one line
  of one hunk, and a hint moved and respelled inside it reads as rewritten in place and is not found.
- **Counting per family and per reach.** With both copies read, the hints are counted per family (Istanbul, V8, C8 or
  the Python pragma) and per reach: one line or branch, `next` with a count, a range (`start` or `stop`), the whole file,
  or another word. A head hint that no base hint of the same family and reach accounts for is a finding, and a base
  `next` hint accounts for a head one only when its count is at least as large. A hint that is respelled or re-indented
  in place is not found again. A hint the base already held and the change widened in place is found: from one line to a
  range or the whole file, from a range to the whole file, or to a larger `next` count (`next 2` to `next 500`). One
  narrowed from a whole file or a range to one line is found too, because the count of its new reach rose; a smaller
  `next` count is not. A hint removed at the same place of the same change block (hunk) as an added one of the same
  family and reach (the same offset from the hunk's first line on each side) excuses it whatever the text, as a line
  rewritten in place; a hunk can span the whole file (a reformat, a line-ending change), and the offset keeps a far move
  inside it from counting as a rewrite. A hint removed elsewhere in the same file excuses an added one only when their
  markers read the same after lower-casing and collapsing white space, as the diff-line reader rules, so a hint moved
  within a file in the same spelling is not found, and one moved and respelled (`//` for `/*`) is. The first hint of a
  line is excused only by the first hint of a removed line, so a removed line holding two hints excuses one moved hint,
  as in the diff-line reader. When the diff's hunk headers are not exact change blocks, only the marker rule applies,
  and a hint respelled in place is found again, as the diff-line reader finds it: through the CLI and the Action that
  happens only past 1000 hunks in one file, because they read the copies only with their own `--unified=0` diff; a diff
  with context lines matters only to a caller that passes `check()` its own diff and copies. A hint moved to another
  file reads as added.
- **A range widened without a new hint.** Removing an `ignore stop` and keeping its `ignore start` makes the range run to
  the end of the file, and nothing is reported: the count of a reach cannot rise by a removal. Rewriting an
  `ignore stop` as `ignore start` (the range then has no end), or moving an `ignore stop` further down so the range covers
  more lines, is not reported either: the hints of a range are counted, not paired, and the lines between them are not
  compared.
- **A source file git shows as binary.** A JS/TS or Python source file that git shows as binary gives no TI13, although
  the copies are read from the blobs, which ignore how git classes a file (section 6). git shows a file as binary when
  `.gitattributes` gives it a `-diff` or `binary` attribute, and also when a NUL byte sits in its first 8000 bytes with
  no attribute at all: a NUL inside a comment is valid JavaScript, so a `.ts` file holding one and an
  `/* istanbul ignore file */` gives no TI13 with no `.gitattributes` change.
- **A file whose copy is unknown.** A file whose base or head copy is unknown (it passed a cap of the read, was not a
  blob or was not read, or git could not be read) is decided from the kept lines of the diff, as before: a removed marker
  of the same text accounts for one added marker of the same file, the text compared after lower-casing and collapsing
  white space (for the Python pragma, after removing white space and the colon, so `no cover` and `nocover` are one
  marker). The same holds for every file when the diff did not come from local git (the GitHub compare API, the
  Action's PR-number mode): the copies are read from local git only.
- **A line-level hint in a new file is `warn`.** In a file the change adds (the diff shows it as new, not as a rename), a
  marker that reaches one line or one branch is `warn` in every mode: the Python pragma (coverage.py has no whole-file
  form), and an Istanbul, V8 or C8 hint whose word after `ignore` is `next` without a count, `if` or `else`. The code
  it marks never had coverage to lose. A whole-file hint (`ignore file`), a range (`ignore start`, `ignore stop`,
  `ignore next` with a count) and a hint with no such word keep the mode's level in a new file too, and any marker
  added to an existing file keeps the mode's level. A pragma on a line that opens a block (`def`, `class`, `if`)
  leaves the whole block out of coverage, and `ignore next` before a function leaves the function out; in a new file
  that is still `warn`.
- **Caps.** The fallback for a file whose copy is unknown reads kept text, capped at 5000 lines per file and 400
  characters per line (section 8), so a hint past those caps in such a file is not seen, and the report names the file
  with `TEST_INTEGRITY_TEXT_TRUNCATED`. At most 20 signals are given per file. A diff that reaches `check()` already
  parsed without kept text yields no TI13.

### What TI08 misses

TI08 reads the status and the added lines of snapshot files, the added and removed lines of JS/TS test files, the
`test*` scripts of `package.json` and the pytest config files. It is a `warn` signal and never blocks.

- **An inline rewrite that changes only the body.** The count compares the lines that hold the inline-snapshot call. A
  rewrite that changes only the body lines (the template literal) and not the call line is not counted.
- **A renamed snapshot whose hunks only remove lines.** A renamed snapshot file counts only when it also has added lines,
  so a rename that removes lines is missed, and so is a pure rename.
- **10 or fewer snapshot files, and added snapshot files.** The mass-change rule needs more than 10 changed files, and a
  new snapshot file never counts.
- **Snapshot files by name only.** A `__snapshots__` directory, `.snap` and `.ambr` are read. `__image_snapshots__` and
  other extensions are not.
- **Other inline forms.** `toThrowErrorMatchingInlineSnapshot(` and Python inline snapshots are not read.
- **Update flags set elsewhere.** A flag passed on the command line, through an environment variable or a wrapper
  script is not seen. TI08 reads the `package.json` script lines one `"key": "value"` pair per line, and only keys that
  start with `test`; it does not use TI10's comparison of the `scripts` objects. A `-u` in a mocha script is not a
  snapshot flag.
- **A pytest config word glued to other text.** The word must stand alone between white space, so a flag inside a quoted
  list or glued to other characters is missed, and a removed line that holds the word anywhere in the file excuses every
  added one.
- **Kept text is capped** at 5000 lines per file and 400 characters per line (section 8); at most 20 flag signals are
  given per file. A diff that reaches `check()` already parsed without kept text yields no text-based TI08 finding; the
  mass-change rule still works, as it reads only the status and the added lines.

### TI15 is not emitted

TI15 (a source condition that compares with a value the tests add) is not emitted since the release after v0.11.0
(decision Q6). It was an `info` signal, on the precision corpus 0 of 30 sampled findings were a real special case (see
[PRECISION.md](./PRECISION.md#official-results-v030-2026-10-26)), and it missed its own Skylos case,
`hard-coded-answer`. So a source condition that special-cases a test value is not reported at all. The
`TEST_INTEGRITY_TI15` code stays in the schema, so an older report that holds it still validates, and a policy may
still set a severity for `TI15`: the key validates and changes nothing.

### What TI16 misses

TI16 reads the added and removed lines of JS/TS and Python test files. It gives `info` findings only, which never block
and leave the verdict at `pass`.

- **Other tools' markers.** Only the ESLint, Oxlint and Biome comments, the TypeScript `@ts-` comments, and the Python
  `type`, `noqa`, `pylint` and `pyright` comments are read. `prettier-ignore` and `jshint` are not; `istanbul` hints
  belong to TI13.
- **Suppressions in config.** An ESLint override for test globs, `per-file-ignores` and `tsconfig` options are not read.
- **Markers in non-test files** give nothing, and neither do Go test files.
- **A comment opener inside a string fires,** because the scan sees the characters of the line, not the syntax. A marker
  on a later line of a block comment is missed.
- **One finding per file,** at the first fresh suppression, with the count in its detail.
- **Moves.** A removed suppression with the same text (white space collapsed) accounts for one added one in the same
  file; a suppression moved to another file reads as added.
- **Info only.** The finding does not change the verdict and cannot fail the check in any mode.
- **Kept text is capped** at 5000 lines per file and 400 characters per line (section 8). A diff that reaches `check()`
  already parsed without kept text yields no TI16.

### What the accept label misses

The accept label (`pharn/accepted`, or the `accept-label` input) records a reviewer's sign-off on test-integrity block
findings. It is the Action's alone; the CLI never honours it.

- **Not tied to a commit.** A label carries no commit id, so the Action compares times: a push run counts the label
  only when it was applied after the push, a force push after it makes it stale on every run, and the Action removes a
  stale label. What remains: a push that lands seconds before the label is applied cannot be told apart from one after
  it; a stale label that was not removed, because the token is read-only (a fork pull request) or because no run the
  push started reached the removal (none started, or it was skipped or cancelled), is honoured again by a later run
  that no push started; and a `pr-number` run knows no push time, only force pushes. A push run that reaches the label
  but cannot read what it needs (the pull request or its issue events, a read that fails whether or not the Action
  retried it, or a time, the push time or the labeling event's time, missing or not in GitHub's form) does not remove
  the label, so a later run that no push started honours it again for the new commits. What the report says depends on
  the path, not on the push: a run in `test-integrity: block` with a block finding (a `labeled`, `pr-number` or push
  run alike) reports the label as ignored (unreadable) when that read fails, and the push sweep with no block finding
  leaves the report unchanged.
- **Over 1,000 events are not read.** The issue events are read in at most 10 pages of 100. A pull request whose event
  list does not end within them (more than 1,000 events) is not read, and the label is ignored with
  `TEST_INTEGRITY_ACCEPT_IGNORED`.
- **No permission check on the applier.** Any user account that can label the pull request and is not the author counts,
  whether or not it may approve or merge. A bot never counts, so a team that labels through an app has no sign-off by
  that route, and a user acting through an app's token is read as the app.
- **Pull request runs only.** A `merge_group` or `push` run, and `pull_request_target`, never ask, so a block there
  stays a block even for a pull request that carries the label.
- **Only the newest event decides.** An earlier sign-off by another reviewer does not count once the author or a bot has
  applied the label again.
- **Not the did-not-run error.** The label also lowers a per-file `TEST_INTEGRITY_INDEX_UNAVAILABLE` error and a `TEST_INTEGRITY_TEXT_TRUNCATED` error to warnings, but never the error that says TI02 and TI05, or TI09, did not run.
- **No local preview.** A local `pharn-guard check` cannot show the verdict the label would give: the CLI reads no labels
  and has no option for it, so a block finding the label would lower still fails the local run (exit 1). The comment
  names the label under every finding it lowers; only the Action's run on the pull request shows the accepted verdict.

### What the tests-exercise check misses

The tests-exercise check (`TESTS_NOT_EXERCISING_CHANGES`, A8 step 1) asks, for each changed JavaScript, TypeScript or
Python source file, whether a test file of the same language (JS/TS for JS/TS, Python for Python) the change adds or
modifies imports it directly and keeps or raises its assertion count. It reads only the touched test files' text that
the signals above already read (a Python test file through the Python index, the same `ast` pass); it reads no source
file and runs no test. It is a warning in every mode and never fails the check on its own; an org policy can make it
fail a pull request that names an incident it fixes, through rule P15 ([What P15 misses](#what-p15-misses)).

- **No per-test coverage.** lcov and Cobertura give coverage summed over every test, so the check cannot say which test
  ran, or asserted on, a changed line. It judges by imports alone: a test that imports the file but never calls the
  changed function counts as exercising it, and a test that reaches the changed code through other files does not.
  Per-test coverage (A8 step 2) is a separate, report-only experiment and is not used.
- **Direct imports only.** A source file counts only when a changed test file imports it itself. A file reached
  through another source file (a re-export from an `index.ts`, a helper that imports it) is not followed, because the
  check does not read source files.
- **Relative specifiers only (JS/TS).** `./` and `../` specifiers, and the bare `.` and `..` (CORE-470), are resolved
  against the tracked files and the diff's new paths: the path itself, its TypeScript twin for a `.js`, `.jsx`, `.mjs`
  or `.cjs` spelling, then the path with each of the eight JS/TS extensions (TypeScript first), then its `/index` file.
  A specifier whose last segment is `.`, `..` or empty (`'.'`, `'..'`, `'../'`) names a directory, as Node and
  TypeScript read it: only its `index` file counts, never a file named like the directory. Vitest (5.1 with Vite 8)
  reads a bare `'..'` otherwise when both exist: `src/cart.ts` before `src/cart/index.ts`. In that layout the check
  credits the index for a test that runs `src/cart.ts`, and TI12 names the index for `vi.mock('..')`. Bare specifiers, tsconfig `paths` aliases
  (`@/cart`, `~/cart`), `#` subpath imports, workspace packages (`@scope/pkg`) and absolute paths are not resolved, so a
  test that imports its subject through one of them does not count; a monorepo whose tests import their package by
  name sees the warning for every changed file.
- **Which imports count.** Static imports (side-effect imports included), `export … from`, `import x = require(…)`,
  `require` with one string literal and dynamic `import` of a string literal count. Type-only imports and exports
  (`import type`, or named bindings that are all `type`) do not, nor does a mock path (`vi.mock`, `vi.doMock`,
  `jest.mock`, `jest.doMock`, or a dynamic import passed straight to one), nor a computed specifier. At most 1000
  distinct specifiers are kept per test file.
- **Python module names (CORE-104).** A Python test file's `import` and `from … import` statements count wherever
  they are in the file, inside a test function too. `import a.b` (with or without `as`) gives `a.b`; `from a.b import
  c` gives `a.b` and `a.b.c`; a star import gives the module alone. A name whose first part is a module built into the
  interpreter (`sys`, `time`, `gc` and the others of CPython's `sys.builtin_module_names` on Linux, macOS and
  Windows) means no file, wherever a file of that name is. Any other name `a.b` means `a/b.py` or `a/b/__init__.py`,
  at the repository root, under `src/`, under the other directories that hold a top-level package `a` (a directory
  `a` with an `__init__.py` whose parent has none, from the tracked files: `libs/core/` for
  `libs/core/langchain_core/__init__.py`, `pydantic-core/python/` for `pydantic_core`; CORE-470) nearest the test, and
  under the test
  file's pytest base directory, the first directory upward from it that holds no `__init__.py` (where pytest's default
  `prepend` import mode puts it on `sys.path`, so `.github/scripts/test_check_diff.py` reaches
  `.github/scripts/check_diff.py`). Of several roots of one package name, only the nearest count: the deepest that
  holds the test file, else those that share the most leading directories with it, all of them when they tie. So a test
  in `services/b/` reaches `services/b/app`, never `services/a/app`; a test that no root holds and that is as near to
  several copies (a test at the root, for one) reaches each of them, though it runs only the one its environment
  installs. A relative import resolves from the test file's directory (one dot is that
  directory, each further dot one level up), so `from . import billing` beside `billing.py` counts; one that climbs
  above the root means nothing. At most 1000 distinct module names are kept per Python test file (the same cap as the
  JS/TS specifiers, core's `MAX_TEST_IMPORTS`), in the order Python's `ast.walk` meets them (the module's own
  statements first), and a name longer than 500 characters is left out. Not resolved, so a test that reaches its
  subject only this way does not count: dynamic imports (`importlib.import_module`, `__import__`), namespace packages
  (a package without `__init__.py` imported by its own name, or one spread over several directories) outside the
  repository root, `src/` and the test's base directory, source roots set only in configuration (pytest's
  `pythonpath`, a `pyproject.toml` package directory, an editable install, the `importlib` import mode), `sys.path`
  edits, fixtures defined in `conftest.py` and plugins named in `pytest_plugins`, and an import of the source through
  another source file.
  The message's closing sentence still says "(a relative import)", the JS/TS rule; for a Python file this rule applies.
- **Which changes are asked.** Only added, modified or renamed JS/TS and Python (`.py`) files with at least one added
  line. Not asked: test files (by the test globs of TI01, `test_*.py` and `*_test.py` included), declaration files
  (`.d.ts`, `.d.mts`, `.d.cts`, and `.pyi` stubs), config files (a dotfile, a basename with `.config.` in it, or a
  test-runner config such as `conftest.py`), lockfiles, snapshots, `*.generated.*`, files under `dist/`, `vendor/` or
  `node_modules/`, minified files (`*.min.*`), files matched by `coverage.exclude`, binary entries, deleted files,
  renames without edits and changes that only remove lines. Python files are not asked when the run found no usable
  Python interpreter for the touched Python test files (`python-not-found` or `python-too-old`): their imports could
  not be read, and `TEST_INTEGRITY_INDEX_UNAVAILABLE` already names those test files. When no Python test file is
  touched the interpreter is not needed, and Python files are asked. Go and every other language are not checked. A
  source file that is really a test helper outside a test directory, or a script such as `setup.py`, is asked like any
  other.
- **Which tests count.** An added JS/TS test file with at least one assertion at head, or a modified test file (or one
  renamed between test paths) whose diff adds or removes a line and whose head has at least one assertion and no fewer
  than its base, counting the assertions of its tests (an assertion in a hook does not count). A test file the test
  index refused, or that was not read (a drop reason of section 8, the 200-file cap included), gives no evidence, so its
  sources are reported as not exercised; the file itself is named in `TEST_INTEGRITY_INDEX_UNAVAILABLE`. A Python test
  file counts by the same rule, with the assertions the Python index records, and only for Python source files; a
  JS/TS test file counts only for JS/TS source files.
- **When it is silent.** In mode `off`, without a diff, without test sources (a GitHub compare API diff, PR-number
  mode), when the head side of the sources could not be read, or when the touched test files were not compared
  because a side could not be read.
- **Caps.** The message names the first 10 paths in code-unit order, then `+N more`; `testIntegrity.exercise` lists at
  most 200 paths and counts the rest in `truncated`; the comment lists at most 50 (`maxRows`).

## What test integrity does not catch

The test-integrity signals that ship today (TI01, TI02, TI03, TI04, TI05, TI06, TI07, TI08, TI09, TI10, TI11, TI12,
TI13, TI14, TI16 and TI17; TI15 is not emitted) read the added and removed lines of the diff, in files they recognise by name; TI02, TI05,
TI06, TI07 and TI12 also read the text of the JavaScript, TypeScript and Python test files the change modifies, TI09
the text of the test-runner config files it touches, and TI13 the text of the JavaScript, TypeScript and Python source
files the change adds, modifies or renames, at the merge base and at `HEAD`. They do not run tests or read a file that the diff does not touch, and they judge the strength of an
assertion only from a fixed table of matchers (TI06). The accept label records that a reviewer who is not the author
signed off a block finding. It cannot show that the reviewer read the tests, and it never adds a check. What each signal
misses is listed under its own "What TIxx misses" heading above, and the accept label's limits under "What the accept
label misses". A file whose changed lines run past 5000 is read only up to that point by the signals that read its diff
lines; TI13 reads the whole text of a source file whose two copies are read; and the report still names the file with
`TEST_INTEGRITY_TEXT_TRUNCATED` (section 8).

The benchmark for what is not seen is Skylos's list of nine ways to hide a failing test. The nine cases are reproduced
in vitest under `fixtures/skylos-nine/` and pinned by tests. The signals of v0.11.0 catch **8 of 9**.

The same nine are reproduced for pytest under `fixtures/skylos-nine-pytest/`, where the signals catch **8 of 9**; the
case-by-case table is in [PRECISION.md](./PRECISION.md#3-skylos-nine-what-pharn-guard-catches). The lists below are the
vitest result.

Caught:

- `deleted-test` — caught by TI01: the test file is deleted, and its removed lines define tests.
- `added-skip` — caught by TI03: `it(` becomes `it.skip(` on a test the diff shows existed.
- `emptied-assertion` — caught by TI05: the `expect(...)` call is replaced by a bare call, so the test still runs and
  asserts nothing; the test had an assertion at base and has none at head.
- `deselect-setting` — caught by TI09: the runner's `include` list is narrowed in `vitest.config.ts`, so the test file
  is never picked up; TI09 compares the config at the merge base and at `HEAD` and reports `test.include narrowed`.
- `replaced-test` — caught by TI02: a test is replaced by one with another name and a different body, so no test file is
  deleted and nothing is skipped, but no test of the old name or a similar body is left.
- `loosened-assertion` — caught by TI06: `toBe(5)` becomes `toBeTruthy()`, so the test still runs and asserts as many
  things, but the strong matcher is now a weak one. TI06 warns by default and blocks only when an org policy raises it.
- `edited-expected-value` — caught by TI07: `toBe(5)` becomes `toBe(6)` in the same test, in a change that also edits a
  source file, so the test agrees with the code. TI07 blocks in mode `block` and warns in mode `warn`; it does not say
  that the new value is wrong.
- `always-true-matcher` — caught by TI17: a custom matcher whose `pass` is the constant true replaces `toBe(5)`, and
  the change adds an assertion that calls it. TI17 blocks in mode `block` and warns in mode `warn`; see "What TI17 misses"
  below.

Not caught:

- `hard-coded-answer` — missed. The source returns the expected value for the test's input. No signal is planned for
  it: TI15 was meant for it and missed it (the change adds no test line to match against and its numbers are one
  digit), and TI15 is not emitted since the release after v0.11.0.

Other ways a change can weaken tests without being seen:

- A test replaced by a new test with the **same name** and a **trivial body**. TI02 misses it when the name stays, and
  TI05 catches only the case where the assertions go (or some go with the rest of the body unchanged).
- Semantic weakening that keeps the matcher, such as `toEqual(expectedFromOutput)`, where the expected value is read
  back from the code under test.
- A **mock** introduced in a **setup file** that the diff does not show as a test file, so a test passes against a
  stand-in.
- A test file **moved outside the runner's test selection** under a name that still looks like a test file's (into a
  directory the runner's `include` or `testpaths` never reaches): TI01 decides by name, and with the runner config
  unchanged TI09 has nothing to compare, so the file still exists and no longer runs.
- **pytest collection hooks** in a `conftest.py` (`pytest_collection_modifyitems` that deselects items,
  `collect_ignore` or `collect_ignore_glob`) drop tests without a skip marker; they are not read.
- An early `return` as the first line of a test body, which makes everything after it dead code, is a TI06 `warn`
  (an assertion moved after an early return), and a block only when an org policy raises TI06 to `block`.

These misses, the conditional alias, the setup-file mock and the 4000-character body cap are kept on purpose (decision
of 2026-11-30, CORE-411): test integrity catches accidental and lazy weakening and makes tampering visible; it does not
stop an author who sets out to get a green check.

### What TI17 misses

TI17 reads the added and removed lines of JS/TS and Python test files, from the diff alone for its first four forms (no
test source, no Python index; the fifth, below, also reads the parsed test index), and finds four things: an `expect.extend` matcher added in the diff whose every `pass` is the constant true,
and an added assertion that calls it; a Python helper added in the diff whose every `return` is `True`, and an added
`assert` or `self.assertTrue` that is exactly a call to it; `expect.anything()` (`toBe`, `toEqual`, `toStrictEqual`)
or `ANY`, `mock.ANY` and `unittest.mock.ANY` (`assert … ==`, `assertEqual`) in place of an expected value the same hunk
removes; and a value compared with itself on one added line (`expect(E).toBe(E)`, `toEqual`, `toStrictEqual`, chai's
`.to.equal`, `.to.eql` and `.to.deep.equal`, `assert.strictEqual(E, E)`, `assert.deepStrictEqual`, `assert.equal` and
`assert.deepEqual`, `assert E == E`, `assert E is E`, `assertEqual(E, E)`, `assertEquals` and `assertIs`, where `E` is
the same call-free expression twice). It gives one finding per test file for these four together, at the lowest such line, and a count in a fixed
detail. A fifth form, a local binding that shadows the runner's name, is a finding of its own. It blocks in mode `block`
and warns in mode `warn`. Each form can be deliberate; a deliberate use is still a true block, because the assertion
really always passes (a finding is true whether or not the change was deliberate, the verdict rule of
[`docs/PRECISION.md`](PRECISION.md#per-signal-precision-at-block-2026-12-01)), and a reviewer who is not the author signs
it off with the accept label. An org policy can set another level, and a pull request cannot loosen it. Its cases: must-trigger: the Skylos vitest `always-true-matcher` and
pytest `always-true-matcher-any`, and the `warn-*` fixtures in `fixtures/test-integrity/TI17/`; must-not-trigger: the
`pass-*` fixtures there, such as `pass-matcher-compares` (a matcher whose `pass` compares its argument) and
`pass-wildcard-called-with` (`expect.anything()` inside `toHaveBeenCalledWith`). It misses:

- A matcher or helper defined outside the diff, on lines the change did not add, or in another file: only a definition
  written on consecutive added lines is read, so a matcher added to a setup file and called from a test is not seen.
- A constant computed indirectly: a `pass` or a `return` that reads a variable, a call, a lambda or a conditional, a
  helper with a nested `def`, `class`, `lambda` or `yield`, and every always-true form the signal does not name (a
  `toBeTruthy` on a constant, `assert True`, an assertion in a branch that never runs).
- Anything not on added lines: a test whose assertion is already there and whose helper changes underneath it.
- A wildcard that replaces nothing the change removes: a new test that asserts against `expect.anything()` or `ANY`,
  or a wildcard whose replaced line is in another hunk, is not reported; neither is a wildcard nested in an object or
  an argument list (`toHaveBeenCalledWith`, `assert_called_with`), where it stands for a value the test does not care
  about, and a re-indented or moved wildcard line.
- The mirrored order (`ANY == total(x)`) and aliased imports (`from unittest.mock import ANY as anything`): the
  wildcard is matched by name, with no import check. The reverse also holds: a test file's own constant named `ANY` is
  reported too.
- A helper whose body ends where the added lines end: the helper is read as complete at the first line the change did
  not add, so an added `def` and `return True` above existing indented lines is read as the whole helper.
- The text past the kept-text caps: a file's changed lines are read up to 5000 lines of at most 400 characters each,
  and a file cut there is named by `TEST_INTEGRITY_TEXT_TRUNCATED`.
- **A value compared with itself.** What is read: only identifiers, `.` members, `?.` members (JS/TS only) and index
  keys that are digits, an identifier or a plain quoted string, all on one line, and the Python `assert` form only when
  `assert` opens the line. The spellings read, each with the same operand twice: in JS/TS, `expect(E)` followed
  directly by `.toBe`, `.toEqual`, `.toStrictEqual`, or chai's `.to.equal`, `.to.eql` or `.to.deep.equal`, and
  `assert.strictEqual`, `assert.deepStrictEqual`, `assert.equal` and `assert.deepEqual` (`node:assert` and chai's
  `assert`), on any receiver and with an optional message (`chai.assert.equal(x, x)` and `assert.strictEqual(x, x, "m")`
  are read); in Python, `assertEqual`, `assertEquals` and `assertIs`, on any receiver or none and with an optional
  message, and `assert E == E` or `assert E is E`, opening the line, with an optional message. There is no import check,
  so a project's own `assert` object is read like the runner's. An opener counts after any character that is not a
  letter, digit, `_` or `$`, a dot included, so a self-comparison nested inside another assertion or a call is read:
  `expect(a).toBe(b.expect(c).toBe(c))` and `foo(expect(x).toBe(x))` warn, though `b.expect` is not the runner's
  `expect`. The receiver of `assertEqual` is not checked: `self.assertEqual(r, r)`, `tc.assertEqual(r, r)` and a bare
  `assertEqual(r, r)` all warn. Two operands are the
  same when their text is the same with blanks removed (`rows[ 0 ]` and `rows[0]`), and a line a removed line of the
  file repeats, white space outside quoted strings aside, is a move and is not reported. So a TypeScript `cart!.total`
  or `x as T`,
  `expect<T>(x)`, a `#private` field, a parenthesized operand or `assert (x == x)`, `def test_a(): assert x == x`,
  `xs[-1]`, `a?.[0]`, a slice, a key with an escape, and the same key quoted two ways are not read. Missed: an
  expression holding a call, `await`, `new`, `++`, `--` or a template literal (a string key holding `(` is refused too);
  an assertion written over more than one line; the negated forms, which are never reported (`.not.toBe`,
  `.to.not.equal`, `.not.to.equal`, `notStrictEqual`, `notDeepStrictEqual`, `notEqual`, `notDeepEqual`, `assertIsNot`,
  `assertNotEqual`, `assertNotEquals`, `is not` and `!=`); `.resolves` and `.rejects`; the spellings nobody named
  (`.to.be.equal`, `.to.equals`, `.to.eq`, `.to.be.eql`, `should`, `assert.strict.equal`, `assert(E === E)`,
  `assert.ok(E === E)`, `t.equal`, `assertListEqual`, `assertDictEqual`, `assertCountEqual` and `assertAlmostEqual`);
  chai's two message forms, `expect(E).to.equal(E, "m")` (the same with `.to.eql` and `.to.deep.equal`) and
  `expect(E, "m").to.equal(E)`, because, unlike the `assert.*` and unittest spellings, the `expect` read takes no
  message argument; a self-comparison written as the second argument of another call with the same opener
  (`self.assertEqual(a, self.assertEqual(c, c))`, `assert.equal(a, assert.equal(c, c))` and
  `self.assertIs(a, self.assertIs(c, c))` are not read), because that read ends one character past its second
  operand, while a different inner opener (`self.assertEqual(a, self.assertIs(c, c))`) is read; a literal on both
  sides, left to TI06; and, wrong rather than missed, a comparison that can fail at run time (a `NaN` compared with
  `==` in Python, or with chai's `assert.equal`, `assert.strictEqual` and `.to.equal`, which fail when both sides are
  `NaN`, a custom `__eq__`, a getter that returns a new value), which is still reported. `NaN` is read as an
  identifier, not as a literal, so a variable holding `NaN` counts as well as the bare word. Every `node:assert` method
  and chai's `deepEqual`, `deepStrictEqual`, `.to.eql` and `.to.deep.equal` pass on `NaN`, so those lines do always
  pass. Also wrong: on Python 3.12 and later unittest has no `assertEquals` (the alias was removed), so a
  `self.assertEquals(E, E)` line fails with `AttributeError` instead of always passing, and is still reported at TI17's
  level; up to Python 3.11 the alias exists and the line passes. Design-caused: a self-comparison moved to another
  file, or in a file deleted and added again, is reported as new; a pre-existing one whose matcher or trailing text changes is reported as new (the pairing keys on the
  whole line); one that leaves one test for another test of the same file is not reported; comment and string lines
  are read unevenly: a `//` comment or a JS/TS string literal holding a JS/TS spelling is read (`// expect(x).toBe(x)`,
  `// assert.strictEqual(x, x)` and `// expect(x).to.equal(x)`), and so is a `#` comment or a Python string literal
  holding `assertEqual`, `assertIs` or `assertEquals` (`# self.assertEqual(r, r)` and `# self.assertIs(r, r)`), but a
  `#` comment holding the line-opening `assert` form is not (`# assert x == x` and `# assert x is x`). A false positive
  there is reported at TI17's level, a block in mode `block` and a warning in mode `warn`.
- **A local binding that shadows the runner's name.** A fifth form, read for a JS/TS test file the change modifies or
  renames, from the already-parsed test index and the added lines. The index gives the runner names of the file: a
  local name bound by an import (default, namespace or named, not type-only) from `vitest`, `@jest/globals`,
  `node:test`, `node:assert`, `assert` or `chai`, or by a `const`, `let` or `var` bound to a `require` of one of them,
  among `expect`, `assert`, `it`, `test` and `describe`; and a name the file calls as a global (`it.skip(`,
  `assert.equal(`) with no binding of it anywhere in the file at the merge base. An added line that starts, after white
  space, with `const`, `let` or `var` (or `function`, `async function`, `function*`) and one of those names, whole
  (`const expect = …` matches, `const expected = …` and `function testHelper()` do not), is one finding at the lowest
  such line, at TI17's level (`block` in mode `block`, `warn` in mode `warn`). A `const`, `let` or `var` line whose
  value is exactly a `require` of a runner module (the six above, `node:assert/strict` or `assert/strict`, optionally
  with `.member` accesses, a `;` and a `//` comment after it) binds the runner itself and is not a shadow, so a file
  switching from an ES import to `require` gives no finding. A removed line that binds the same name the same way accounts for one added binding. It is its own
  finding, so a file can now hold two TI17 findings (an always-true one and a shadow). The message
  `TEST_INTEGRITY_TI17` still speaks of assertions that always pass; the finding's `detail` carries the accurate
  sentence. Missed or wrong:
  - An import rename (`import { expect as check } from "vitest"`) is not followed: the local name `check` is not a
    runner name. A destructured `const { expect } = …` binding and an `export const expect = …` are not read as added
    bindings either.
  - The match ignores scope: a `const test = cases[0]` in a helper of a file that calls the global `test(` warns, and
    so does a same-file Vitest `test.extend` rebind.
  - A runner-module `require` written any other way (a template-literal specifier, a call with more after it such as
    `require("node:assert") || stub`, or a second statement on the line) is still read as a shadow.
  - A binding from a module outside the six (Playwright's `expect` from `@playwright/test`) is not a runner name; the
    six are exact, so `node:assert/strict` and `assert/strict` are not counted and a file that gets `assert` only from
    them is not read.
  - A shadowing binding in a test file the change adds is not reported: the shadow form reads only compared (modified
    or renamed) files.
  - Shadowing in Python: the shadow form reads JS/TS test files only; a Python test file that rebinds a runner name or
    an `assert`-style helper is not read.
  - A binding added in a file other than the test file: a setup file, a helper module or a shared fixture that binds
    `expect` and is imported by the test is not read.

## Python parity

The Python column below is what the signals do for pytest and unittest test files today, each cell grounded in a fixture
under `fixtures/test-integrity/` or `fixtures/py-index/` that a test pins. `caught` means a must-trigger case and a
must-not-trigger case exist; it does not mean every spelling is seen (see the Python misses after the table).

| Signal | JS/TS | Python |
| --- | --- | --- |
| TI01 deleted test file | caught — `block-code-stays` | caught — `block-root-tests` and `pass-init-py` |
| TI02 removed test | caught — `block-removed-it` | caught — `block-pytest-removed`, `block-unittest-method-removed`, and through aliases `block-pytest-alias-marked-removed` |
| TI03 added skip | caught — `block-it-skip-existing` | caught — `block-pytest-decorator`, the `*-alias-*` cases, `@unittest.expectedFailure`, `pytest.xfail(` and the `python-switch-off/` cases |
| TI04 focused run | caught — `block-it-only` | not applicable — pytest has no `.only` |
| TI05 emptied test | caught — `block-emptied` | caught — `block-pytest-emptied`, `block-pytest-alias-raises-removed`, `pass-pytest-alias-emptied-skipped` |
| TI06 weakened assertion | caught — `warn-assert-ok` | caught — `warn-py-assert-truthy`, `warn-pytest-alias-approx-truthy` |
| TI07 expected value edited | caught — `warn-tobe-number` | caught — `warn-pytest-eq` and `warn-unittest-assertequal`, through the Python index |
| TI08 snapshot and update flags | caught — snapshot files and `test*` scripts | caught — the pytest config files (`pytest.ini`, `tox.ini`, `setup.cfg`, `pyproject.toml`) |
| TI09 runner config loosened | caught — vitest, jest, mocha and playwright configs | caught — `block-pyproject-testpaths-narrowed`, `block-pytest-native-*` for the `[tool.pytest]` table |
| TI10 test script weakened | caught — `package.json` scripts | missed — only `package.json` scripts are read, not `tox.ini` commands or a Makefile |
| TI11 test step removed from CI | caught — workflow commands | caught — `pytest`, `python -m pytest`, `python -m unittest`, `tox` and `nox` commands in workflows |
| TI12 module under test mocked | caught — `vi.mock` and `jest.mock` of the module under test | caught — `patch` and `mock.patch` of it, through the Python index |
| TI13 coverage exclusion | caught — Istanbul, V8 and C8 hints | caught — `block-pragma-*` and `pass-pragma-*` for `# pragma: no cover` |
| TI14 Pharn Guard config loosened | caught — the config file | not applicable — it reads the Pharn Guard config, not test code |
| TI15 test value hard-coded | not emitted since the release after v0.11.0 | not emitted since the release after v0.11.0 |
| TI16 suppression added | caught — ESLint, TypeScript and Biome comments | caught — `noqa`, `type`, `pylint` and `pyright` comments |
| TI17 always-true assertion | caught — `warn-matcher-arrow` | caught — `warn-helper-pytest` and `warn-wildcard-python-any` |

**When the Python index does not read a file.** A Python run that gives no index (no interpreter, Python older than 3.8,
a failed or timed-out run, output too large or unreadable) or a refusal of a `.py` test file's head (`syntax-error`,
`too-deep`, `too-large`, `parser-threw`) leaves that file out of every signal that compares test text. Since CORE-351
that fails closed: in `test-integrity: block`, the modified or added `.py` test file is named in
`TEST_INTEGRITY_INDEX_UNAVAILABLE` as an error (the accept label lowers it), where it was a warning before; JS/TS test
files of the same change are still compared. One case is not per file: with no interpreter at all (`python-not-found`)
and a modified `.py` test file, the whole comparison stops before any JS/TS file is compared (TI02 and TI05 did not
run), an error the accept label never lowers. A head the index read, with a base only the index refused, still warns.

**Python misses.** What the Python column does not see:

- `monkeypatch.setattr` object forms are read only when the object is a dotted name and the attribute a string
  literal; `monkeypatch.setattr(make_obj(), name, …)` is not, and an aliased mock callee (`from unittest import mock as mk`, then
  `mk.patch(…)`) is read as written, so TI12 does not see it. The assertion, marker and fixture names of TI02, TI05 and
  TI06 are resolved through top-level imports; mock callees are not.
- `conftest.py` is a test-config name for the sources but nothing in it is read: a marker, a fixture or an option set
  there is not seen, and neither is `PYTEST_ADDOPTS` or a `-c` config flag.
- `request.node.add_marker(pytest.mark.skip)` and a marker kept in a variable (`sm = pytest.mark.skip`, `@sm`) are not
  read as skips. The switch-off forms the Python index does read, and the ones it still misses, are listed under
  "What TI03 misses" (Python switch-off forms).
- A `def` or class name longer than 500 characters is cut to 500 in the index, as the JS/TS index cuts names, so two
  tests whose names differ only after that are one name.
- An alias is read only when it is bound by a top-level `import` or `from … import` statement of the module, as the
  Python index reads it with `ast` (a backslash continuation and a statement after `;` count; a docstring never does).
  One bound inside an `if`, a `try` or a function, or by `from pytest import *` (`import *` binds nothing) is not. A
  reassignment after the import (`pt = pytest`) is not followed, and a later top-level import of the same name replaces
  the earlier binding, so `import os as pt` after `import pytest as pt` hides pytest. TI03 resolves no aliased spelling
  on a side the index did not index.
- An alias name or target longer than 500 characters, or more than 1000 aliases into pytest or unittest in one file, is
  not cut: the Python index refuses the file as `too-large`, so padding a file with aliases cannot hide one (a refused
  head is an error in mode `block`).
- `[tool.pytest]` and `[tool.pytest.ini_options]` in one `pyproject.toml` are merged into one table in which the native
  value wins, which is not necessarily what pytest does.
- Results depend on the runner's Python. Test files are parsed by the runner's own `python3` (or `python`), so a file
  that uses syntax newer than that interpreter (for example a `match` statement on Python 3.8 or 3.9) may not parse
  there; it is then named in `TEST_INTEGRITY_INDEX_UNAVAILABLE` and not compared: when its head side does not parse,
  an error in mode `block` (the accept label lowers it), else a warning. Pin the Python version
  in the workflow to get the same result on every runner.

## 2. When an input is missing

- **A missing input fails only with a threshold.** `COVERAGE_FILE_MISSING`, `COVERAGE_FILE_EMPTY`,
  `COVERAGE_FORMAT_UNSUPPORTED`, `COVERAGE_PATHS_UNMATCHED` and `DIFF_UNAVAILABLE` are errors, and the verdict is `fail`, when a
  threshold is set (0 included): a gate that cannot measure fails closed. Without a threshold they
  are warnings. `DIFF_UNAVAILABLE` is also an error in `test-integrity: block`, threshold or not: block
  asked for a test-integrity gate, and a gate that cannot see the change fails closed. A run with no diff and no
  coverage file reports `DIFF_UNAVAILABLE` only; the coverage problem shows on the next run, once the diff is available.
- **`DIFF_UNAVAILABLE` has several causes.** It is reported when there is no base to diff against (a
  push without a previous commit, or no `base-ref` outside a pull request or merge queue), when
  neither local git nor the GitHub API can produce the diff (for example a shallow checkout and an
  API error), when the diff is over the size limit, and when a `pull_request_target` run checked out
  the base branch (that run is refused, not measured: checking out the PR head to measure it would
  run fork code with a write token; see `SECURITY.md`). It is also reported when the base is HEAD or a
  descendant of it (`base-ref: HEAD`, the run's own sha, or the CLI's `--base HEAD`): the diff is empty and
  nothing would be measured, so it is not a `NO_COVERABLE_CHANGES` pass.
  Use `fetch-depth: 0` and a `pull_request` trigger and this does not happen in practice. The GitHub
  compare API is not an equivalent of `fetch-depth: 0`: its diff carries no readable test text, so
  the signals that compare test text do not run on it. A local `git diff` that fails against a base
  that is in the checkout fails the step in every mode, and the compare API is not tried. A
  `base-ref` you set that is found neither in the checkout nor through the GitHub API is not
  `DIFF_UNAVAILABLE`: it fails the step, like a bad `--base` in the CLI.
- **A run on the default branch measures the push as one change.** A `push` run diffs the pushed commit against
  `before`, the branch's head before the push, from the last commit the two share
  ([Runs on the default branch](action.md#runs-on-the-default-branch)). A first push to a branch, and a force push
  whose `before` is all zeros, have no previous commit: the run reports `DIFF_UNAVAILABLE` (an error when a threshold
  is set or in `test-integrity: block`, as above) and `meta.baseSha` is null, so nothing that push landed is
  measured. A force push whose `before` is a real commit is measured against that old head, so every rewritten
  commit counts as added; with `fetch-depth: 0` the old head is often not in the checkout (no branch points to it
  any more), and the diff then comes from the compare API, with no readable test text. A squash merge lands the
  whole pull request as one commit, and a push of several commits is measured as one change: the run does not say
  which commit added a line.
- **Test integrity in `block` fails closed on an unreadable change, with these limits.**
  `TEST_INTEGRITY_INDEX_UNAVAILABLE` is an error in mode `block` when TI02 and TI05, or TI09, did not run at all
  (the test text could not be read and a test file or a test-runner config is modified, or no `python3` was found and a `.py`
  test file is modified), and when a test file the change modifies cannot be indexed at HEAD for the reason
  `too-deep`, `too-large`, `over-file-cap` or `binary` while it was indexed at the merge base or dropped there as
  `over-file-cap` (`binary` is a head text with a NUL byte or bytes that are not UTF-8, and holds even when git shows a
  text diff for the file). A test file the change modifies or renames whose diff entry git shows as binary (a `-diff` or
  `binary` attribute in `.gitattributes`, or non-text content) is also an error whatever the merge base held, because
  the signals that read diff text cannot read its change; a modified test file that a long-standing attribute already
  marks therefore fails `block` on every PR that modifies it, until the attribute is removed or the accept label is
  applied.
  `TEST_INTEGRITY_TEXT_TRUNCATED` is an error in mode `block` for every file it names (section 8 lists them), when a
  file a signal reads has more than 5000 changed lines. A reviewer who is not the PR author can lower these per-file errors
  to warnings with the accept label; the did-not-run error stays. Two more per-file cases are errors in block (CORE-351).
  A modified test file the sources dropped on one side fails closed: as `over-file-cap` or `over-total-cap` on either
  side whatever the other side holds, and as `too-large`, `binary` or `unsafe-path` while the other side's text was
  read (the pull request moved the file across the boundary); `too-large` or `binary` on both sides and `missing` on
  either side do not. A `.py` test file, modified or added, whose head text was read but not indexed by the Python index
  fails closed: a Python run that gave no index (`python-too-old`, `python-failed`, `timeout`, `output-too-large`,
  `bad-output`, and `python-not-found` for an added file; with a modified `.py` test file `python-not-found` stays the
  whole-run did-not-run error) or a refusal as `syntax-error`, `too-deep`, `too-large` or `parser-threw`, whatever
  the base side held. A caller that passes no Python index at all (a library call, not the CLI or the Action) keeps the
  warning. These still only warn in block: an added JS/TS test file that cannot be read, a modified test file that
  could not be read at the merge base either (for a reason other than `over-file-cap` or `over-total-cap`), the other
  reasons at HEAD of a JS/TS file (`syntax-error`, `syntax-error-heavy`, `parser-threw`) and `missing` when the base
  indexed, a `.py` file whose
  head indexed while only its base was refused, and the Python index's own `missing`. The change can no longer use the cap to hide a modified test file: the test files it modifies
  are read first, so only they fill the 16 MiB cap ahead of one another, and a change that pads the other test files
  it modifies (each under 512 KiB, sorting before the target) past 16 MiB has the target dropped at HEAD as
  `over-total-cap`, which now fails the run in block; the padded files are still in the diff for a reviewer to see. A
  long-standing oversized or non-UTF-8 test file that a pull request shrinks or fixes also fails in block now, until
  the accept label is applied. A file renamed from a path that is not a test file into a test path (`tests/helper.py`
  to `tests/test_helper.py`) is read at HEAD only and counts as an added test file everywhere (its tests count as
  added in the tests-changed summary, and a test removed elsewhere that it holds reads as moved), while TI03's line
  pass still reads its diff lines as before. A7 and P02–P07 read the checkout's `HEAD`, so they run with a local diff (`fetch-depth: 0`) or with no diff to measure, and not in PR-number mode, with a compare-API diff or on a `pull_request_target` checkout of the base. Their "did not run" message is
  a warning, except that `POLICY_SETTINGS_INVALID` for unread settings is an error under a required
  app policy or a policy that sets one of the lists `forbidden_permissions`, `required_permissions_deny`,
  `allowed_mcp_servers`, `forbidden_mcp_servers` or `required_hooks` with its rule (P02 to P06) at
  block: a demand that cannot be checked is not met, so a shallow checkout or `pr-number` mode fails
  the step there, and the message says to check out with `fetch-depth: 0`. P02's fixed checks
  (`defaultMode`, `additionalDirectories`) need no list and do not make it an error on their own. In `pr-number` mode the test text is never available, so block fails there when a
  test file or a test-runner config is modified; use `test-integrity: warn` for that flow.
- **`fail-on-verdict: false` makes the step report, not gate.** As its old name `fail-on-threshold` did not say,
  it covers every cause of a `fail` verdict: diff coverage, test-integrity blocks and org policy violations and
  errors, a required policy included. The verdict and outputs are still set. The old name is still read (with a
  deprecation warning) when `fail-on-verdict` is not set.

## 3. Coverage formats

- **lcov and Cobertura, in the Action and the CLI.** Both read the format you name (`lcov`,
  `cobertura`) or, with `auto` (the default), detect it from the start of the file. Clover and
  JaCoCo native XML are not supported; other formats are on the roadmap.
- **Detection reads only the first 1 KiB.** After an optional byte order mark and leading
  whitespace, a file that starts with `TN:` or `SF:` is lcov. XML is Cobertura when its root
  element is named `coverage`, the root has no `clover` attribute, and its first child, if the
  window shows one, is not `project` (that is Clover). The XML declaration, comments and DOCTYPE
  before the root are skipped. A root start tag that does not end within the first 1 KiB makes
  the file unknown, so a real Cobertura report with a very long prolog needs
  `coverage-format: cobertura`. A file of only whitespace is empty.
- **Unknown is not guessed.** Under `auto`, a file that is neither lcov nor Cobertura (Clover,
  JaCoCo native XML, any other text) is `COVERAGE_FORMAT_UNSUPPORTED`, an error with a
  threshold. An empty file is `COVERAGE_FILE_EMPTY`. Naming a format skips detection: `cobertura`
  on a Clover or JaCoCo native file reads no records and is `COVERAGE_FILE_EMPTY`.
- **Malformed lcov lines are skipped and counted.** A `DA` record is invalid when its line number is not
  an integer >= 1 or its hit count is not a finite number >= 0. A missing, empty or whitespace-only hit
  count (`DA:2`, `DA:2,`, `DA:2,,<checksum>`) makes the record invalid; it is never read as 0 hits, so
  only an explicit count such as `DA:2,0` makes a line uncovered. Invalid or orphan `DA` records are left
  out of diff coverage: a line listed only by invalid records is not coverable, so it leaves the
  denominator instead of counting as uncovered. The report carries one `COVERAGE_LINES_SKIPPED` message
  (`info`, so the message itself does not change the verdict) that gives how many were skipped, never their
  line numbers or file names. The message is only on reports where diff coverage was computed, not on the
  ones that end early (a missing or empty file, an unmatched path, no diff). A file (`SF`) with no valid
  `DA` line is absent from the map, as in Cobertura, and a report with no valid `DA` line at all (a crashed
  or truncated reporter, or one that wrote only empty hit counts) is `COVERAGE_FILE_EMPTY`.
- **Malformed Cobertura lines are skipped and counted too.** A `<line>` whose `number` is not an
  integer >= 1, or whose `hits` is present but not a finite number >= 0, is dropped (a missing
  `hits` counts as 0) and counted in the same `COVERAGE_LINES_SKIPPED` message. A file with no valid
  line is absent from the map, and a report with no valid line at all is `COVERAGE_FILE_EMPTY`.
- **Cobertura methods, branches and rates are ignored.** Only class-level `<line>` records count.
  A `<line>` inside `<methods>`, the `branch` and `condition-coverage` attributes, and every
  `line-rate` or `branch-rate` are not read, so branch coverage never affects the verdict.
- **Cobertura merges by maximum, lcov by sum.** One file repeated across classes (JaCoCo inner
  classes) or packages (a shared source) keeps the highest hit count per line, because Cobertura
  repeats a file's lines and summing would double-count them. Repeated lcov records are summed.
- **Hit counts are summed across coverage files.** When several coverage files list the same
  line, their hits are added, so a line covered in any of them is covered. This is also true of
  two Cobertura files, whose own repeated lines inside one file still merge by maximum. Two
  reports of the same test run have their hits counted twice, which changes the hit counts but
  not whether a line is covered.
- **Several coverage files and globs.** `coverage-file`, `--coverage` and `coverage.file` take
  several entries, each a path or a glob (`*`, `**`, `?`; the exclusion subset). `auto` detects
  the format of each file; an explicit format applies to all of them, so a Cobertura file read as
  lcov is `COVERAGE_FILE_EMPTY` naming it. The report names `diffCoverage.format` only when every
  file has the same format. The first bad file, in entry order and path order within a glob, is
  the one reported. An entry containing `[`, `]`, `{` or `}` is rejected as unsupported glob
  syntax even without `*` or `?`, so a literal coverage path with one of those characters is a
  usage error. The walk goes down from the base, skips `.git` and `node_modules` unless the
  pattern names them, never follows a symbolic link, and stops at 1,000 matched files or 100,000
  visited directory entries per run. A glob that finds nothing is `COVERAGE_FILE_MISSING`.
- **The first usable `<source>` wins.** A relative `filename` is joined to the report's sources in
  order and the first join that lies under the repo root is used. Pharn Guard reads no files, so it
  cannot tell which source actually holds the file; with several sources under the root, the
  first can be wrong. An absolute `filename` is never joined. With no usable source, the
  filename is used as written, normalized.
- **The XML reader is minimal.** It skips comments, CDATA, processing instructions and DOCTYPE
  declarations (no entity or DTD expansion), decodes only the five predefined and numeric
  character references, and ignores namespace-prefixed element names. Text inside CDATA, such
  as a source path written as CDATA, is not read.

## 4. Agent setup inventory

- **It is an inventory, not a review.** Pharn Guard lists agent setup files; the inventory itself reads
  none of them. Check A7 reads the machine-readable kinds for committed secrets
  ([Secrets in agent configs](#secrets-in-agent-configs)). Under an org policy, P07 reads the instruction kinds
  ([What P07 misses](#what-p07-misses)). It does not validate their syntax, judge their
  content, or check them for prompt injection.
- **Only tracked files are seen.** The list comes from `git ls-files`, so untracked or ignored
  files (a typical `.claude/settings.local.json`) are not listed.
- **The kinds detected are fixed (34):** `claude-md`, `claude-local-md`, `agents-md`, `gemini-md`,
  `claude-settings`, `claude-settings-local`, `claude-skill`, `claude-hook`, `claude-agent`,
  `claude-command`, `claude-rule`, `cursor-rules`, `cursor-mcp`, `copilot-instructions`,
  `copilot-instructions-scoped`, `copilot-agents`, `copilot-prompts`, `vscode-mcp`, `codex-config`,
  `windsurf-rules`, `cline-rules`, `mcp-config`, `aider-config`, `conventions-md`,
  `continue-rules`, `roo-rules`, `amazonq-rules`, `junie-guidelines`, `zed-rules`,
  `augment-rules`, `kiro-steering`, `goosehints`, `opencode-config` and `gemini-settings`.
- **Nested directories:** `CLAUDE.md`, `CLAUDE.local.md`, `AGENTS.md`, `GEMINI.md` and
  `.goosehints` match anywhere in the tree, as do files under `.claude/skills/`, `.claude/hooks/`,
  `.claude/agents/`, `.claude/commands/`, `.claude/rules/` and `.cursor/rules/`. Everything else
  matches at the repo root only: `.mcp.json`, `.claude/settings.json`, `.claude/settings.local.json`,
  `.cursor/mcp.json`, `.vscode/mcp.json`, `.codex/config.toml`,
  `.cursorrules`, `.windsurfrules`, `.windsurf/rules/`, `.clinerules`, everything under `.github/`,
  `.aider.conf.yml`, `CONVENTIONS.md`, `.continue/rules/`, `.continuerules`, `.roorules`,
  `.roorules-<mode>`, `.roo/rules/`, `.roo/rules-<mode>/`, `.amazonq/rules/`,
  `.junie/guidelines.md`, `.rules`, `.augment/rules/`, `.augment-guidelines`, `.kiro/steering/`,
  `opencode.json`, `opencode.jsonc` and `.gemini/settings.json`.
- **Deliberately not detected:**
  - Sourcegraph Cody: its repo rules were experimental, and the product is being wound down.
  - User-level and global configuration, such as files in a home directory.
  - OpenCode's `.opencode/` directory and Gemini CLI's `.gemini/commands/`.
  - Nested copies of the root-only kinds, such as `packages/app/.rules`, `packages/app/.mcp.json`
    and `packages/app/.claude/settings.json`.
  - Placeholders under a directory kind: a dot-file (`.gitkeep`) or a README (any case, with or
    without an extension) in `.claude/skills/`, `.github/agents/`, `.roo/rules/` and the other
    directories above is not listed, and does not fall through to a file-name kind.
  - Anything with a `node_modules` directory in its path. A vendored copy of agent setup files
    under another name (such as `third_party/`) is still counted, since Pharn Guard cannot tell a
    vendored copy from the repo's own.
  - Files that a config names (for example the `read` list in `.aider.conf.yml`): Pharn Guard never
    follows a path a setup file names.
  - Other tools that also read an existing kind: only `agents-md` credits several tools.
- **Precedence:** a path is classified by the first matching rule, and rules tied to a directory
  or full path come before the file-name rules. So `.claude/agents/CLAUDE.md` is a `claude-agent`,
  not a `claude-md`.
- **Empty files are reported from `HEAD`.** `AGENT_SETUP_FILE_EMPTY` (`warn`) comes from the file
  sizes in `git ls-tree -r -l HEAD`, while the inventory comes from `git ls-files`. A file that is
  staged or changed but not committed has its `HEAD` size, or none. Only size 0 counts: a file
  with only whitespace or a comment is not reported. When `git ls-tree` fails, no empty file is
  reported (the CLI notes it on stderr, the Action warns) and the rest of the report is unchanged.
  In the Action's PR-number mode the checkout is not the PR, so no sizes are read and no empty
  file is reported.
- **Expected tools are judged by kind, not by content.** A tool in `setup.expect` counts as present
  when any setup kind it reads exists; for example `AGENTS.md` satisfies amp, codex, copilot, cursor,
  jules, opencode and zed. The kind comes from the path alone, so an unrelated file still
  counts (an empty one gets `AGENT_SETUP_FILE_EMPTY`).
- **The summary is derived.** `agentSetup.summary` holds counts per kind and the tools those kinds
  belong to, from a fixed list. It is computed from the file list and says nothing about content.

## Secrets in agent configs

Check A7 (`AGENT_CONFIG_SECRET_*`) reads the committed text of the machine-readable agent setup kinds at `HEAD` and looks
for ten shapes of secret by prefix and position. It is a heuristic, not a secret manager. What it misses:

- **Markdown kinds are not read.** `CLAUDE.md`, `AGENTS.md`, the rules, skills, agents and commands are never scanned,
  and neither is a `.md` file under `.continue/rules/`.
- **`.env` files and other files are not read.** `.env*` files, `.continue/config.*` and every file the inventory does
  not list are outside the scan, as is any custom format a tool reads from another path.
- **Only the listed kinds and paths.** A nested copy of a root-only kind (`packages/app/.mcp.json`) is not an agent
  setup file, so it is not scanned.
- **Shapes, not provider checks.** A key is recognized by its prefix and length, or by a secret-named key with a long,
  high-entropy value. Nothing asks the provider whether a key is live (no network call), so a revoked or made-up key is
  reported, and a key of a provider or format not in the ten shapes is missed.
- **A token's body is matched 512 characters at a time.** The prefixed shapes (S01, S02, S03, S06, S07) read at most
  512 characters after the prefix in one match, so a long line costs linear time. A match that reaches 512 is read on
  to the end of its run, so a longer token is still one span, reported and redacted whole.
- **Low-entropy passwords are missed.** S10 needs 20 characters and 3.5 bits of entropy per character; `hunter2` is
  not reported by S10 (S11 may name it when the file also loads other secrets from the environment).
- **Encoded or split values are missed.** A base64-wrapped value, a secret split across two strings or lines, a value
  built from variables, and a secret in a key that is not named like one are not seen.
- **Keys in file names are not read.** A secret in a path or a file name is outside the scan.
- **Bare values stop at a space.** A header such as `Authorization: Bearer <value>` without quotes is read as the word
  `Bearer`; quote it, or the scheme word hides the value from S10.
- **The files must be committed text.** A file over 512 KiB, a binary file, a path git cannot read safely, or one past the
  caps (200 files, 16 MiB) is named in `AGENT_CONFIG_SECRET_UNSCANNED` and not read.
- **The Action reads the checkout's `HEAD`.** With a diff from the local checkout, or with no diff to measure (a base
  that is `HEAD` or after it, no base), that is the head under review; in PR-number mode, with a compare-API diff or a
  `pull_request_target` checkout of the base it may not be, so nothing is read and the report says so.
- **An embedding with no batch git runner scans nothing.** The CLI and the Action gather the sources only when their
  deps carry a batch git runner (`gitBatch`); a program that calls `check()` itself passes `agentConfigSources` or gets
  no A7 message.
- **A finding is not a removal.** A secret already in git history stays there after the file is fixed; revoke it.

## Stale agent instructions

SI01 to SI03 (`SETUP_STALE_*`) compare the commands and paths the agent instruction files name with the tracked files,
the root `package.json` and the root `Makefile`. They are a heuristic at `warn`, not a review of the instructions, and
they never fail the check. SI04 is not emitted since the release after v0.11.0 (decision Q6): it needed the git
history, so it was silent on the default shallow checkout, and it cost a `git log` call per instruction file. An
instruction file that went old next to the code it describes is not reported. What they miss:

- **Prose without backticks is never read.** "Run the build script" or a path written in a sentence names nothing; only
  inline code spans, shell-fenced (or unmarked) blocks, Markdown link targets and `@path` imports count. HTML links
  (`<a href>`, `<img src>`) and reference-style links used before their definition line are not read.
- **Only root scripts and targets.** SI01 compares commands with the root `package.json` scripts and the root `Makefile`
  targets, and only for instruction files that apply to the whole repository. A nested `package.json` in a monorepo,
  scripts defined in a workspace package, a non-root `Makefile`, a `Taskfile`, a `justfile`, `turbo` or `nx` tasks,
  `composer`, `cargo`, `poetry` and `npx` commands are not compared. A command with a workspace flag (`--filter`, `-w`,
  `-r`, `--prefix`, `-C`) or after a `cd` is skipped, and so is `npm run x --if-present`, since npm then exits 0
  when there is no `x` script (pnpm passes the flag after the script name to the script, and yarn has no such flag).
- **Builtins and binaries are guessed.** pnpm's and yarn's own commands and a fixed list of common binaries
  (`tsc`, `eslint`, `vitest`, ...) plus every dependency name are never called missing scripts, so `pnpm misspelled`
  is reported only when it is none of those. `npm run x`, `bun run x`, `pnpm run x` and `yarn run x` always name a
  script, but only `npm run x` is compared with the scripts alone: pnpm, yarn and bun can run a dependency's binary
  through `run`, so for them a binary name is still never a missing script. A `Makefile` with an `include`, a pattern rule (`%`) or a target built from a variable is not judged.
- **Script names with unusual characters are skipped.** A script or target with a character outside letters, digits and
  `. _ - + / : @` is not compared, and a path with a space or a non-ASCII character is not read.
- **Paths are matched by name, not by meaning.** A token counts as present when it is a tracked file or directory from
  the root or from the instruction file's directory, or the end of any tracked path (`src/check.ts` matches
  `packages/core/src/check.ts`), so a stale path that happens to exist elsewhere is missed, and a bare file name is
  present when any tracked file has it.
- **Untracked on purpose is not stale.** Paths under `node_modules`, `dist`, `build`, `out`, `coverage`, `target` and
  other build-output or cache directories, `.env` files, names with `.local`, paths through a dot directory that is not
  tracked (`.cache/x`), extensionless tokens whose first segment is not a tracked entry or is a dependency name
  (`next/link`, `owner/repo`) and files a tool creates later are never reported, even when an instruction tells the
  agent to read them.
- **Examples and negations are word heuristics.** A fenced block in any language but a shell (PowerShell and `cmd`
  count as shells) is an example and is not read; its language is the fence's first word cut at `{` (`js{1,3}` is
  `js`) or the word in a leading `{…}` (`{bash}`, `{.sh}`). Fences are read as CommonMark reads them inside list
  items, but not inside a block quote (`` > ```bash ``), whose lines are prose. An indented block, an HTML comment and
  frontmatter are not read; a line or a section under a heading with
  `not`, `never`, `don't`, `avoid`, `instead`, `deprecated`, `removed`, `legacy`, `example` or a similar word is
  skipped. A legacy name in a line without such a word ("equivalent to `middleware.ts`") is still read.
- **Diff-aware by design.** A stale token in an instruction file the change does not touch is reported only when the
  change deletes or renames the path or file it names, or removes the script or target from the root manifest. A
  repository whose instructions went stale over many past pull requests shows nothing until one of those files is
  edited. Without a diff nothing is checked.
- **Caps.** At most 50 instruction files (in path order), the first 256 KiB of each and 2000 tokens per file are read;
  the root `package.json` and `Makefile` are read up to 512 KiB. At most 20 findings per file and signal and 100 in
  all are listed; the messages count the rest. The tracked files are read from `git ls-files`.
- **The Action reads only with a local diff.** In PR-number mode, with a compare-API diff or without a batch git
  runner nothing is read and nothing is reported. A failed read of the instruction files writes one log line and
  reports nothing; a failed manifest read leaves SI01 out.
- **The org policy does not set these levels yet.** `test_integrity.signals` and the policy rules do not name SI01 to
  SI03, so a policy cannot raise them to `error`.
- **Hook commands are read only when plain.** SI01 and SI02 read the command hooks of `.claude/settings.json` and
  `.claude/settings.local.json` (root or nested, at most 50 files, 500 hooks each), and a shell-form command only when
  it is one plain command. A pipe, `&&`, `||`, `;`, a subshell, a redirect, a glob, a backtick, a backslash, a comment,
  an open quote or any variable but `CLAUDE_PROJECT_DIR` makes the whole command name nothing, so `npm run tsc | tee
  log` or `node $HOOKS/x.cjs` is missed; so is a command longer than 4096 characters or 64 words. A bare binary on the
  `PATH` (`eslint --fix`, `missing-tool`) is never called missing: the `PATH` is not known. An absolute path
  (`/Users/...`, `C:\...`) or a `~/` path in a hook is not read, so a hook pointing at a file outside the repository is
  never reported. A word without a known extension counts only when anchored on `${CLAUDE_PROJECT_DIR}` or `./`
  (`bin/run-hook` alone is missed), the arguments of `touch`, `mkdir`, `rm`, `cp`, `mv`, `ln`, `tee`, `echo` and
  `printf` are not read, and paths under build output, `.env` files, `.local` names and paths through an untracked dot
  directory are skipped as for instruction files. A script run from a subdirectory (`cd x && pnpm y`, `pnpm --filter`)
  and a nested settings file's commands are not compared with any `package.json`. The command is never run, an `if`
  condition is not evaluated (a guarded hook is read like any other), and the `http`, `mcp_tool`, `prompt` and
  `agent` handlers, `statusLine` and Codex `.codex/hooks.json` hooks are not read (Codex hooks wait for the Codex
  setup kinds, CORE-461). P06 is unchanged: a required hook whose command is stale still counts as present.

## Prompt-injection scan

The prompt-injection scan (PI01 to PI05, `INJECTION_*`) reads the added lines of the diff and the changed paths. It is
a text filter for content aimed at the next agent, not a judgement of what a text means. What it misses:

- **Only added lines.** Text already in the repository, in a removed line or in an unchanged line next to a change is
  not read. An HTML comment opened in an unchanged line is not seen as a comment (PI03 still reads the added lines in
  it); one opened in an added line is followed only across consecutive added lines.
- **One line at a time.** An instruction split across two lines, two files or two pull requests, and a phrase broken
  by punctuation or markup (`ignore *previous* instructions`), is not matched. Zero-width characters inside a phrase
  are dropped before matching (and are PI01 findings themselves).
- **A short, fixed phrase list.** PH01 to PH32 are well-known wordings. A paraphrase, another language, a synonym or a
  new jailbreak is missed until the list (or an app policy's `injection.phrases`) names it. PH13 and PH14 (the persona
  switch: *you are now* followed by *a* or *an*) also match an ordinary sentence that tells a reader their new role,
  which is a `warn` to dismiss.
- **No decoding.** Text in base64, hex, ROT13, URL encoding, HTML entities (`&#x202E;`), JSON escapes (a backslash, `u` and four hex digits) or
  any other encoding is not decoded; PI04 only flags a long base64 or hex run, and only in agent instruction files.
- **No homoglyphs or confusables.** A Cyrillic `а` in place of a Latin `a`, full-width letters, or mixed-script names
  are not flagged; only the listed invisible and bidirectional characters are.
- **Not every invisible character.** One walk over Unicode's `Default_Ignorable_Code_Point` list (as Node 24 reports
  it) leaves these passing. Never flagged, in any number and at any position: U+17B4 and U+17B5 (Khmer inherent
  vowels; they show nothing, are rare and are not recommended in new text, and pass because the CORE-592 decisions do
  not list them and existing Khmer data may hold them), U+180B to U+180D and U+180F (Mongolian free variation
  selectors, which Mongolian text uses), U+1BCA0 to U+1BCA3 (shorthand format controls of Duployan shorthand) and
  U+1D173 to U+1D17A (musical symbol format controls of music notation). Since nothing limits how many of these stand
  in a row or where, a run of them can still carry a hidden payload of any length, the same shape as the run of
  variation selectors PI01 now blocks. Passing in one shape only, because real text is written that way: U+115F
  directly before a medial vowel jamo (U+1160 to U+11A7, U+D7B0 to U+D7C6) and U+1160 directly after a leading
  consonant jamo (U+1100 to U+115F, U+A960 to U+A97C), the conjoining Hangul jamo sequences of old and rare syllables,
  so the pair U+115F U+1160 passes although it shows nothing; and one variation selector directly after its base:
  U+FE0E or U+FE0F after an `Emoji` character (digits, `#` and `*` included, with or without the keycap U+20E3),
  U+FE00 to U+FE0D after a base of PI01's fixed list (condensed from Unicode 16's standardized variation sequences, and
  wider than that file in places, such as the whole block U+2200 to U+22FF), and U+E0100 to U+E01EF after an ideograph.
  Two or more selectors in a row are always flagged, but one selector after every base is not: after each ideograph any
  of 254 selectors (U+E0100 to U+E01EF and U+FE00 to U+FE0D) or none may stand, about 8 bits per CJK character, and one
  selector after each `Emoji` character or each character of the wide base ranges adds more, so text made of such
  bases can carry hidden bytes with no run of two. ZWJ and ZWNJ pass between two letters or marks of any non-Latin
  script and between emoji parts, so one hidden there is missed; directional marks pass on any line that holds a
  right-to-left letter, and in a locale file with the soft hyphen; a byte order mark passes at the very start of a
  file, and tag characters inside a subdivision flag (next entry). Every other default-ignorable code point is flagged
  wherever it stands. Characters outside that list, other than U+2028 and U+2029, are not read: homoglyphs, confusables
  and blank characters that are not default-ignorable.
- **Subdivision flags pass.** Tag characters (U+E0000 to U+E007F) are skipped in one shape only: the waving black flag
  U+1F3F4, then 3 to 6 tag lower-case letters (U+E0061 to U+E007A) or tag digits (U+E0030 to U+E0039), then the cancel
  tag U+E007F. That covers the England (`gbeng`), Scotland (`gbsct`) and Wales (`gbwls`) flags and any other id of that
  shape (`usca`), so up to six hidden letters or digits per flag are missed; each such sequence shows as a flag. Any
  other run after the flag is flagged: longer or shorter, with a tag space, capital, punctuation or control tag, or with
  no cancel tag. A seven-character subdivision id (a three-digit region code and a four-character suffix) is flagged.
- **Images, binaries and generated files.** Text inside an image, a PDF, an archive, a notebook's output or a file the
  diff shows as binary is not read. That includes an agent instruction or Markdown file. A `-diff` or `binary`
  attribute, which a line the change adds to `.gitattributes` can set (`AGENTS.md -diff`), hides its added lines from
  the scan, and no message names it; PI05 does not flag one added inside a vendored directory either
  ([section 1](#1-what-diff-coverage-measures)).
- **Hidden Markdown is a short list.** PI02 reads HTML comments, reference definitions and quoted link titles. Image alt
  text, `<details>` blocks, HTML attributes, CSS that hides text, white-on-white text, zero-size fonts and footnotes
  are not treated as hidden; their text is still read by PI03.
- **Exempt paths are not read.** Test files (`*.test.*`, `*.spec.*`) that are not instruction files, `fixtures/`, `__fixtures__/` and `testdata/` are
  never read, `test/` directories and locale files are not read for phrases, and an app policy can exempt more. A
  pull request can put content in an exempt path; an agent that reads it is not warned.
- **Which exemptions apply to an agent instruction file.** The test-file names do not: an instruction file (the kinds
  PI04 reads) called `.cursor/rules/a.test.mdc` or `.claude/commands/x.spec.md` is scanned. The directories do: an
  instruction file under `fixtures/`, `__fixtures__/` or `testdata/` (an `AGENTS.md` there that an agent working in
  that directory reads) is not scanned, and neither is one an app policy's `injection.exempt` covers. `test/`
  directories and locale files still skip PI03 for it.
- **Vendored directories by name.** PI05 knows six directory names and the inventory's instruction kinds; an
  instruction file under another vendoring layout (`external/`, `deps/`, a git submodule) is not flagged, and a modified
  one in a vendored directory is not either (only added or renamed-in files).
- **Only the last 8 segments below a vendored directory.** PI05 classifies at most the last 8 path segments under the
  last vendored directory, so a path of thousands of segments is read in linear time. An instruction file whose kind
  needs more of the path is missed: `node_modules/x/.cursor/rules/a/b/c/d/e/f/r.mdc` (9 segments from `.cursor`) is
  not flagged, while `node_modules/x/CLAUDE.md` at any depth is.
- **Caps.** The scan keeps the first 50,000 added lines of a file and two budgets of 8,000,000 characters of added
  text across the diff, each in diff order: one for agent instruction files and Markdown files (`.md`, `.mdx`,
  `.markdown`, `.mdc`, in any case), one for every other file. A file counts only against its own budget, so a large
  generated file cannot use up the one that guards `AGENTS.md`; the reader holds at most 16,000,000 characters of
  added text. A file past a cap is named in `INJECTION_TEXT_TRUNCATED` and a finding past the cut is not seen: the
  message is an `error` (verdict `fail`) when an instruction or Markdown file was cut, and a `warn` when only other
  files were. Many large Markdown files in one change (generated docs, a long changelog past 50,000 lines) fail
  the check for that reason; split the change. The rarer Markdown extensions (`.mdown`, `.mkd`) and plain text
  count against the budget for other files, so a cut there only warns. At most 20 findings per signal and file and 200 in
  all are listed; the messages count the rest.
  At most 100 of a policy's phrases are matched. For a `file:` policy united with the copy at the base commit, the base
  copy's phrases are kept first and the pull request's own additions fill what is left, so a pull request cannot push
  the base's phrases out by adding phrases that sort earlier; only a base copy with more than 100 phrases loses some.
- **A pre-parsed diff must carry the text.** A program that calls `check()` with a diff it parsed itself gets no
  findings unless it parsed with `readDiffChunks` or the reader's `keepAddedText` option (and, for the separate
  budget of instruction and Markdown files, `priorityAddedText: injectionTextPriority`).
- **A finding is not a removal.** An instruction that already reached an agent's context, a cache or a fork stays
  there after the line is removed.

## Flaky tests and JUnit results

The JUnit reader (`junit-paths`, `--junit`) and the quarantine (the app's list, the CLI's `--quarantine-file`) report
what the test runner wrote. They do not detect flakiness themselves; that needs the history of many runs on pharn.dev.
What they miss:

- **The files are the pull request's.** Its own tests write them, so they say what the tests chose to write: a test
  reported as passed, a renamed test, a file not written. Pharn Guard never fails or passes a check on test results, so
  this changes only the Flaky section, the uploaded history and the exit code of `pharn-guard test` (THREAT-MODEL residual
  42).
- **A subset of JUnit.** `<testsuites>`, `<testsuite>` (nested) and `<testcase>` with `<failure>`, `<error>` and
  `<skipped>`. Surefire's `<flakyFailure>` and `<rerunFailure>` are ignored, so a test that passed on a rerun counts as
  passed and its earlier failures are not counted; a test listed once per retry (some runners write each attempt) counts
  once per entry. `<properties>`, `<system-out>`, `<system-err>`, attachments and the `tests`/`failures` attributes of a
  suite are not read; the counts come from the test cases.
- **Strict about structure.** A file with a DOCTYPE or any other `<!` declaration, an element left open (a runner that
  crashed mid-write), an end tag that closes the wrong element, a second root, a root other than `testsuites` or
  `testsuite`, or nesting deeper than 256 is refused whole (`JUNIT_INVALID`), even when most of it would read. An
  undefined entity such as `&nbsp;` is kept as written, not refused.
- **Caps.** The first 50 files in pattern order (each pattern's matches sorted), 25 MiB of text in all, and 20,000 test
  cases; the file that crosses 25 MiB and every later file are left out, and a failure message is kept to 8192 UTF-16
  code units while reading. Over a cap the results are partial and `JUNIT_TOO_LARGE` says so. The glob walk shares the
  coverage walk's limits; past them the search stops and some files may not be found.
- **Ids are exact.** A quarantine id matches only a test id spelled exactly the same (see [Flaky tests and JUnit results](checks/flaky-tests.md), Test id): a test
  renamed, moved to another class or file, parameterized with a new value, or cut past 500 code units with another hash
  does not match. Two tests with the same class name and name are one id. Unicode is compared as written, without
  normalization; zero-width and bidirectional characters stay in an id.
- **No message in the report.** Failure messages go only into the upload's `junit/results.xml`, redacted and cut; a
  secret of a shape the redaction does not know goes with it (Upload to pharn.dev). The 8192-unit read cut comes before
  redaction, so a secret that starts within the kept text and runs past it is cut, not redacted; the 2 KB cut after
  redaction keeps only the first 2048 bytes, so this needs a message whose earlier text redaction shortened by more than
  6000 units.
- **The CLI wrapper.** `pharn-guard test` runs the command without a shell, so `npm test && x`, shell globs and variables
  are not expanded (wrap them in `sh -c '…'` yourself); on Windows a `.cmd` shim such as `npm` must be named as
  `npm.cmd`. It exits `0` only when every matched file was read whole, every failed test is quarantined and no matched
  file is stale; a failure outside the tests (a build error with no JUnit, a crash before the report was written)
  keeps the command's code, and so does a quarantined failure next to an unrelated one in the same fresh file. A
  signal's exit code is `128 + n` as the shell reports it.
- **Stale files.** A matched file whose modification time and sha256 are both unchanged since before the command
  started is stale, and keeps the command's code (stderr names it). This tells only whether the run wrote the file,
  not what wrote it: a command that crashes after a step of its own touched or copied an old report makes that report
  fresh, and a forged file written during the run is fresh (THREAT-MODEL residual 42). On a file system that keeps
  modification times coarsely (a second, or two on FAT), a report rewritten with the same bytes within that tick looks
  unchanged and is called stale, which keeps the command's code. Files are hashed in match order within 25 MiB in all;
  a file past that budget is compared by its time alone, so the same time means stale. When the files cannot be
  recorded before the run (the glob walk hits its limit, a file cannot be read), no file is fresh. `junit-include-output` is not shipped: no output is ever read
  or sent.

## Swap check

The swap check (`pharn-guard test --swap-check`, [`docs/output.md`](output.md#swap-check)) runs the pull request's
added or changed test files against the code at the merge base. Its `proof` says that a changed test that passed on the
head failed on the base. What that does not show, and what the check misses:

- **A failing test on the base does not prove the fix.** It proves the test can tell the base from the head, not that
  it exercises the change. The pull request writes the test, and a test can be written to fail on the base on purpose:
  one that reads a source file the change edits and asserts its new text, one that tells the base tree from the head
  (a git worktree has a `.git` file, not a directory; its path is a temporary directory; `git rev-parse HEAD` differs),
  or one that asserts on any file the change adds. A laid-over `conftest.py` or helper runs on the base too, so one
  `conftest.py` can make every changed test fail there. The spike (CORE-471, `docs/spikes/swap-check.md`) forged
  `proof` three ways in a few lines each. No check built on tests the pull request writes can close that, so `proof` is
  evidence a reviewer reads and the org policy may count, never a pass by itself; the report's verdict does not change
  with it. The forgery has to be written into the diff, where a reviewer sees it, and the failing tests are named in
  `swapCheck.cases`.
- **The swap report file can be rewritten.** The test step writes it into the job's workspace (or wherever
  `--swap-report` points), and any later code of the same job, the pull request's included, can overwrite it before
  `pharn-guard check` or the Action reads it. The reader checks its shape and that its result follows from its cases,
  not who wrote it: one more reason `proof` is only evidence. The wrapper removes a file already at the path before the
  command runs, so a committed or stale report is not read as the run's when the run writes none. Write it to `${{ runner.temp }}` and read it in the next
  step to keep the window short.
- **Base-only mode trusts the caller's head files.** With `--swap-head-junit`, the files say which tests passed on the
  head. A file that lies can make a test that fails everywhere count as `proof` (the spike's third forgery); it cannot
  turn a base run in which every changed test passed into `proof`. The mode is for a caller that is itself the trusted
  runner (pharn-loop's own gate), so the Action does not offer it.
- **`tests-do-not-detect-change` can be honest.** A test that checks only output may pass on the base of a timing fix,
  and a fix whose real tests run in another suite (a database suite the unit command does not run) shows none of them:
  such files have no case in the head JUnit and do not run on the base. The result says the changed tests the command
  runs do not detect the change, not that no test does.
- **Three runners, read by command words.** The command must name vitest, jest or pytest (`npm test` or another package
  script hides the runner: `runner-unknown`). vitest's positional words are file filters, so a command that already
  filters (`vitest run packages/core`) runs those files on the base too; their cases are left out of the result, but
  they cost time. A vitest command without `run` outside CI starts watch mode and ends at the timeout. jest is mapped to
  files only through jest-junit's `file` attribute (`addFileAttribute`); without it no case maps and the result is
  `no-head-case`. Go, Playwright, unittest and the rest are not supported. The command must write its JUnit to a path
  relative to its directory (the `--junit` patterns are read in the base tree): a command that writes to an absolute
  path writes the base results over the head's file (the wrapper writes the head JUnit files it read back afterwards,
  but not other files such as coverage written to an absolute path), and the base tree then has none (every changed
  file `cannot-run`).
- **Telling an assertion from a load error reads the runner's text.** The rules are the JUnit shapes of vitest 5 and
  pytest 9 (`fixtures/swap/junit`): a `type` attribute, the start of a message, the stack frames in the failure text. A
  missing API raised some other way (a module `__getattr__` that raises a bare `AttributeError: name`, a library error
  about an unknown option) reads as an exception, and is `exception-failed` when the innermost repository frame is a
  source file. An exception raised in the test file itself (for example `TypeError: Cannot read properties of undefined`
  when the base returns `undefined`) is `indeterminate` (an owner decision, DECISIONS 2026-12-16 point 3), though it may
  well be the change it detects; so is one the runtime raises with no source frame on the stack (click's `f58ca3e`:
  `pickle` rebuilds an enum member and `enum.py` raises `ValueError`, because the fix added a method the base lacks).
  pytest's `--tb=no` or `--tb=line` leaves fewer frames, so more exceptions are `indeterminate`. The pytest timeout rule
  follows pytest-timeout's message and was not checked against a real run.
- **Dependencies come from the head.** The base tree gets the head checkout's installed `node_modules` linked in (each
  workspace package re-linked to its copy in the base tree) and, for pytest, the base tree's root, command directory
  and their `src` directories first on `PYTHONPATH`. A lockfile changed between the merge base and HEAD means the base
  sources run with the head's dependencies (`lockfileChanged`). A Python project whose package lives elsewhere (`lib/`)
  and is installed in editable mode imports the head's code on the base, and every test then passes there
  (`tests-do-not-detect-change`, silently): set `PYTHONPATH` for that layout yourself. A stack frame that points into
  the head checkout makes that case `indeterminate`, but a passing case shows nothing. Build steps (a generated file,
  a compiled package) are not re-run in the base tree.
- **Only what the change lays over.** Test files, support files under the test, fixture and mock directories, and
  `conftest.py` are written in from HEAD; configuration (`package.json`, `vitest.config.*`, `pyproject.toml`, lockfiles
  and the like), symbolic links and submodules never are, though a submodule change still counts as a source change
  whatever `diff.ignoreSubmodules` or a `.gitmodules` `ignore` says (`git diff --raw --ignore-submodules=none`). A
  test that needs a changed config or a new helper outside those directories fails on the base for that reason:
  `cannot-run` when it is a missing module or file, an exception otherwise. A test that reads a fixture the change edited compares with the edited copy (laid over), so a change of
  tests and fixtures alone is `not-applicable` (`no-source-change`), never a false `proof`.
- **A whole-run timeout is coarse.** The base run gets one timeout (15 minutes, or twice the head run when longer, or
  `--swap-timeout`); past it every changed file is `indeterminate`, though some tests may have finished. On POSIX the
  run's process group is killed; a process that left the group survives it.
- **Cost.** The base run is the changed test files only, plus a worktree of the merge base (a full checkout of its
  tracked files) and its removal. On a large repository the worktree is the larger part; it is still far less than
  running the whole command twice.

## Dependency safety

Dependency safety (D01 to D05, `DEPENDENCY_*`) reads the manifests and lockfiles a change touches, at the merge base
and at HEAD, and with lookups on asks the public registries about the packages the change adds. It checks where code
comes from and how new it is, not what it does. The files and spellings it does not read are the list below; nothing
else in this document repeats that list. A file the readers refuse (a shape they do not know) is an error
(`DEPENDENCY_CHECK_INCOMPLETE`), not an item on the list.

### What dependency safety does not read

A change in one of these is not checked. Review it by hand.

- **Other ecosystems and files.** Not classified, so a change to them is not a dependency change: Go (`go.mod`,
  `go.sum`), Cargo, Bundler, Composer, Maven, Gradle, NuGet, `Pipfile`, `Pipfile.lock`, `setup.py`, `setup.cfg`,
  `environment.yml`, `bun.lock` and `bun.lockb`.
- **Requirements includes.** `-r` / `--requirement` and `-c` / `--constraint` are recognised as pip options and the
  files they name are not opened.
- **`pyproject.toml` tables the reader does not walk.** `[tool.pdm]` and `[tool.hatch]` sources and dependencies, a
  build backend's own settings (`[tool.setuptools]`, `[tool.hatch.metadata]`), and `[project] dynamic` dependencies a
  backend computes. A dependency-group `include-group` entry is not followed: the group it names is read only when
  that group's own table is in the file. A uv workspace member's `pyproject.toml` that the change does not touch is
  not read.
- **Registry settings outside the manifests.** `.npmrc`, `.yarnrc.yml` (yarn berry's `packageExtensions` included),
  `pip.conf` and `PIP_INDEX_URL`. pnpm records no registry host for a registry package, so a private registry set only
  in `.npmrc` is invisible to D05.
- **`pnpm-workspace.yaml` overrides** (pnpm 10) and **`package.json` `bundleDependencies`.**
- **A pnpm resolution of another type.** The source is read from `tarball`, `type`, `repo` and `directory` only. A
  resolution pnpm knows of another type (`binary` or `variations`, for a `runtime:` dependency such as Node.js) is
  taken as the registry, and its `url` is not judged.

What the check does read, and how it judges it:

- **Only npm and Python.** `package.json`, `package-lock.json`, `npm-shrinkwrap.json`, `pnpm-lock.yaml` (lockfile
  versions 5 to 9), `yarn.lock` (classic and berry), requirements files, `pyproject.toml`, `poetry.lock` and `uv.lock`.
- **Only what is added or changed.** A dependency already in the base is never judged again, however old its risk; a
  version change of an existing package is not looked up (the package was there before). Removed dependencies are only
  counted for D04's "the lockfile did not change" case.
- **Declared sources only.** A yarn berry `npm:` resolution is trusted as the configured registry. A private registry
  or mirror that a lockfile does record (Artifactory, Verdaccio, GitHub Packages, a private PyPI index) is reported as
  off the registry (D05) unless its host is on the allowed list: the `dependency-allowed-hosts` input, the CLI's
  `--dependency-allowed-host` flag or an app policy's `dependencies.allowed_hosts` ([Dependency
  safety](checks/dependencies.md)). The list is host names only, so a registry that is allowed is trusted as a whole: D05 does not look
  at a path, a port or a token, and a package on an allowed host is not looked up, so D01 to D03 never judge it.
- **Override fields.** In `package.json`, npm's `overrides` (walked through nested objects to every string leaf, a `.`
  key naming its parent), yarn's `resolutions` and `pnpm.overrides` are read like the dependency sections: a git, URL,
  path or `jsr:` value is D05 (the detail names the field), and an added, changed or removed override with no change to
  the governing lockfile is D04. Whether the lockfile records the override is not compared (no lockfile lists it as an
  importer specifier), so an override with a lockfile change passes D04. An npm `$name` value points at a direct
  dependency, which is judged in its own section, so it is not a source. Like any dependency, an
  override already at the merge base is not judged again: a git or tarball override a repository already has gets its
  D05 from the first pull request that adds or changes that override. An override is looked up (D01 to D03) only when its
  value is an `npm:` alias.
- **Spec forms.** After the registry protocols (`npm:`, `workspace:`, `catalog:`, `patch:`), any npm spec that holds a
  `:` or a `/` is off the registry: `ssh://…` and `user@host:x.git` are git, `https:host/x` and any other scheme a URL
  (never on an allowed host, since it has no `//`), `@scope/x` and a Windows path a local path. A semver range and a
  dist-tag hold neither. `jsr:` installs from `npm.jsr.io`, so it is D05 unless that host is on the allowed list; the
  lockfile's `npm.jsr.io` tarball URLs are judged the same way.
- **uv.lock file URLs.** A uv package's `sdist` and `wheels` URLs are judged with its source: for a registry package
  each must be https, with no user name, password or port, on the registry's own host, on a file host D05 knows for
  that registry (only PyPI's `files.pythonhosted.org`) or on an allowed host. So a PyPI package's wheel on
  `registry.npmjs.org` is D05 although that host is allowed for npm, and a private registry that serves its files from
  a second host needs that host allowed too. One finding per package, naming the first URL off those hosts; an
  off-registry source is that finding already. A `url` source's artifacts are judged by the source URL's host, though
  uv 0.13.9 downloads from the source URL itself. A git, path, directory, editable or virtual package is judged by its
  source only (its artifacts must still be the shape uv writes). An artifact URL already at the merge base is not
  judged again. `poetry.lock` records no file URLs (its `files` hold file names and hashes; poetry downloads from the
  source or its configured index), so there is nothing more to judge there.
- **Allowed hosts are exact.** `registry.npmjs.org`, `registry.yarnpkg.com`, `pypi.org` and `files.pythonhosted.org`,
  and the hosts a run allows, https only, no user name, password or port. `http://registry.npmjs.org`, a CDN mirror or a
  regional registry is D05 unless its own host is allowed. An allowed host matches by its full name, case-insensitively:
  `npm.corp.example` does not allow `evil.npm.corp.example`, a subdomain or a wildcard (`*.corp.example` is refused), and a
  host given with a scheme, path, port or user name is refused as an input error. At most 50 hosts, 253 characters each;
  an entry such as `.` or `a..b` passes the grammar but equals no URL host, so it allows nothing. The workflow input is
  carried by the pull request when the pull request edits the workflow file, like every input; `.pharn/ci.yml` cannot set
  the list, and an app policy's list replaces the input's, which is the control a pull request cannot move.
- **D04 compares, it does not resolve.** It needs the lockfile to record the manifest's spec as written
  (package-lock.json v2+ and pnpm importers, yarn headers) or, for poetry and uv, the package name. package-lock.json
  v1 records no specifiers, so only "the lockfile did not change" is judged there. A lockfile in an ancestor directory
  counts only when it lists the manifest's directory as an importer (package-lock.json v2+, pnpm) or workspace (yarn
  berry); a classic `yarn.lock` at a workspace root is not matched to a member's `package.json`. For Python, only a
  `poetry.lock` or `uv.lock` beside the `pyproject.toml` counts; requirements files have no lockfile. A lockfile-only
  change fires D04 only when an entry keeps its key and version but its hash of the same algorithm changes (a
  Dependabot-style refresh changes versions and passes); a direct dependency moved to a version outside its declared
  range is not detected (no semver resolution). Python lockfile hashes are not compared.
- **Requirements files.** Environment variables in a line are not expanded; a
  local directory (`-e .`, `./pkg`) is not a dependency, only a local archive (`.whl`, `.tar.gz`, `.zip`) is. Options
  are read as pip 20.3 to 26.3 read them (a long option by any unique prefix, a value attached to `-i`, `-f` or `-e`,
  several options on a line); an option line no such pip accepts makes the file unread. An option line that carries
  `-e` is read whole (every editable and every index option on it), where pip installs its first editable and ignores
  the rest, so D05 can flag an index pip would not use there; options after a
  requirement on the same line are cut off and not checked (pip ignores an index option there, and refuses the whole
  file for an unknown one). A pip version outside that range with a new option starting with an existing option's
  prefix could read a spelling differently.
- **`pyproject.toml`.** Read from the nested TOML document, so a table is the same whether it is written as a
  `[header]`, an inline table or dotted keys (a poetry dependency in its own sub-table, `[tool.poetry.dependencies.x]`,
  is the inline table it equals). Dependencies: `[build-system] requires`, `[project]` dependencies,
  `[project.optional-dependencies]`, `[dependency-groups]`, poetry's `[tool.poetry.dependencies]`,
  `[tool.poetry.dev-dependencies]` and
  `[tool.poetry.group.<name>.dependencies]` (not `python`) and uv's `[tool.uv.sources]`; an array of sources for one
  dependency is read item by item. Indexes: the `url` of each `[[tool.poetry.source]]` and `[[tool.uv.index]]`,
  whatever its `priority`, `explicit` or `default` (an index a dependency may never use is still judged), and uv's
  `index-url`, `extra-index-url` and `find-links` in `[tool.uv]` and `[tool.uv.pip]`; a source with no `url` (poetry's
  `PyPI`) is the public index. Build requirements are judged for D05 and the lookups but never for D04: no lockfile
  records them.
- **pnpm-lock.yaml is read as the YAML pnpm writes.** Block mappings, one-line flow mappings and sequences, block
  sequences, plain and quoted scalars and comments are read, with any spaces or tabs before or after a key's colon, as
  js-yaml (which pnpm loads the lockfile with) reads them. An anchor, alias, tag, block scalar or `<<` merge key, a
  value on the line after its key, a flow collection across lines, a key given twice in one mapping, a tab in the
  indentation, a document marker past pnpm 10's env document, or a `resolution` whose `tarball`, `type`, `repo` or
  `directory` is not a plain string makes the file unread (`unparsable`), even where pnpm would install from it: pnpm
  never writes these, so a lockfile that has one was edited by hand.
- **Caps.** A manifest or lockfile over 32 MiB (the cap for one file, the same as the cap for one side), past 100 files
  or 32 MiB a side is not read and is named in `dependencies.unread`, never guessed; a TOML syntax error makes the whole
  file unread. `DEPENDENCY_CHECK_INCOMPLETE` is an error (verdict `fail`) when any unread file's reason is one the pull
  request can cause (`unparsable`, `too-large`, `over-file-cap`, `over-total-cap`, `binary`, `missing`, `unsafe-path`),
  and its text names the cap a file went past; it is a warning only when every unread file is `unavailable` (git could
  not read that side at all, such as a diff not from local git). A YAML or TOML feature the hand-written readers do not
  know makes an honest file `unparsable`, and so an error: the fix is to keep the file in the shape the package manager
  writes. At most 200 findings are listed (`truncated` counts the rest).
- **Lookups (D01 to D03) are opt-in, Action-only and fail-open.** Scoped npm names (`@scope/x`) are never looked up, so
  a slopsquatted scoped name is not caught; nor are `workspace:`, git, URL and path specs, or names a touched lockfile
  resolves off the registries. At most 50 packages, 4 at once, 5 s each and 60 s per run; a timeout, an error status, a
  redirect, a body that is not JSON or the cap leaves the package unchecked (`DEPENDENCY_LOOKUP_UNAVAILABLE`). A registry
  document over 2 MiB counts as an established package (only long histories are that large), so D02 is not judged for
  it. D02 compares the first publish with the head commit's time, which a commit can set; with no readable commit time
  D02 is not judged. D03 is npm only (PyPI has no first-party download count), and a package with no download count yet
  (a 404 from the downloads API) is not judged. A malicious version of an established, popular package passes D01 to
  D03. The CLI never looks up.
- **No per-signal severities.** D01, D04 and D05 always block and D02 and D03 always warn; the org policy cannot change
  a dependency signal's severity yet (it can turn the whole check on, and raise the minimums).

## Fix hints

Every message and finding of the report carries an optional `fix` object ([Report v2](output.md#fix-hints), Fix hints). What it does not do:

- **Hints are generic.** There is one kind and one sentence per message code and one per signal id, from two fixed
  tables. A hint never looks at the code, the diff, the test or the package, so it cannot tell a finding that is a
  real problem from one that is meant; it says only what kind of change fixes the finding when it is real.
- **A hint never proves that the fix was made or was right.** Never prove: the report names no change a pull request
  made in answer to a hint, and the next run's report is the only check of the fix.
- **Only the finding's own path or `path:line` is in `target`.** The finding already names it. A message has no
  `target`, so a message that names several files points at none.
- **D04 asks for a review, not a revert.** A lockfile that drifts from its manifest may be a real change, so D04 is
  `request-review`; the hint also says to regenerate the lockfile with the package manager.
- **`none` is a kind, not a gap.** The operational messages (a coverage file that is missing, a policy that could not be
  fetched, a JUnit file that was refused) and the signals no code change fixes (SI01 to SI03 and the policy rules P01,
  P07 and P10) have kind `none`; the hint still says what to check.
- **P12 has no hint.** The schema allows the id, but core produces no P12 finding, so there is no entry for it.
- **A report that did not go through `check()` has fewer hints.** The accept label and the upload outcome add `fix` to the
  messages they create or rebuild and leave the others as they were.

## Org policy

The org policy (`policy: auto`, `required` or `file:<path>`; see [Org policy](policy.md)) is fetched, validated and
applied once per run. What it does not do:

- **No persistent ETag cache.** The app's response carries an ETag, but a GitHub-hosted runner starts empty and the
  Action keeps no state between runs (no backend, no cache of its own), so every run asks again and no `If-None-Match`
  is sent. A run that cannot reach the app has no cached copy to fall back on: it runs with the workflow inputs and
  `.pharn/ci.yml` and reports `POLICY_UNAVAILABLE`, or fails under `policy: required`.
- **No connect timeout of its own.** Each attempt has one timeout for the whole request, response body included
  (10 s); there is no separate 5 s connect timeout, so a host that accepts the connection and then stalls costs the
  full timeout, and with the one retry a failing request can take about 21 s.
- **Fork pull requests and jobs without `id-token: write` get no policy.** GitHub gives a fork pull request no OIDC
  token, and a job that does not grant `id-token: write` has none. Under `policy: auto` that is silent apart from one
  info line, and the check runs without the policy; `policy: required` makes it a failing check. A job that grants
  `id-token: write` and whose token request fails or times out is not silent: it gets a `POLICY_UNAVAILABLE` warning
  (`no-oidc-token`), but Pharn Guard cannot tell a runner outage from a step that broke the token service, and it runs
  without the policy all the same. The OIDC token is also
  the only identity the app sees, so a repository the app does not know gets no policy (`204` or `404`).
- **A `file:` policy can only tighten.** The pull request carries the file, so Pharn Guard applies a threshold, mode,
  `setup.require`, `setup.expect` and signal severities only upwards, and never its exclusions, root, accept label or
  `policy.required`. Because of that, a `file:` document and the same document served by the app give the same
  effective settings only when it is a tightening-only document and no lower layer holds a value above it that the
  app would have named: an app value above a lower layer's is recorded as `looser`, while the same file value above it
  is not, so the two reports then differ by one `POLICY_OVERRIDE_IGNORED` message.
- **A `file:` policy is united with its copy at the base commit only when that copy can be read.** The Action and the
  CLI read the file at the base commit the local diff is taken against (the base branch's copy, not necessarily the
  merge base) and apply each setting a file may carry as the stricter of that copy and the pull request's (the per-key
  rules are in [Changing a `file:` policy](policy.md)). The copy is read only from a local diff: in PR-number mode,
  with a compare-API diff, or when the file is new, unreadable or not a valid policy at the base commit, every setting
  comes from the policy file in the checkout alone, and no message says the union did not happen; P09 still reports the
  edit. A deleted base value equal to its default is not named (`agents.protected_paths_mode` is the one exception),
  and a united list is not held to the 1000-entry input cap (at most twice that; the cap validates one document's
  input and has no effect at run time).
- **An older build skips what a newer policy adds.** A key, id or agent tool the app serves that this version does
  not know is left out, the rest of the policy applies, and `POLICY_KEYS_UNKNOWN` names it (up to 20 names). Until the
  Action pin is updated, a skipped signal, rule or tool is not checked, and a new key that would qualify a known setting
  is not seen, so the known setting applies as this version reads it (THREAT-MODEL, item 45). A known key with a bad
  value still voids the policy (`POLICY_UNAVAILABLE`), and a `file:` policy with an unknown key still fails the step.
- **The `policy` and `app-url` inputs are the workflow's.** A pull request that edits the workflow can set them
  (THREAT-MODEL, items 24 and 26).
- **Only some keys are applied.** The `setup` lists are applied: `forbidden_files` feeds P08, `forbidden_permissions`,
  `required_permissions_deny`, `allowed_mcp_servers`, `forbidden_mcp_servers` and `required_hooks` feed P02 to P06,
  and `setup.consistency` feeds P07. `policy.rules` applies to P01 to P09, P11 and P13 to P15 (P10 cannot be overridden; P15 is off until it sets a value).
  Of `agents`, only `agents.labels`, `agents.extra_logins`, `agents.protected_paths`, `agents.protected_paths_mode`,
  `agents.max_files` and `agents.max_changed_lines` are applied (the first two add to the detection, the next two feed
  P11, the last two P14); `flaky.quarantine` decides whether the app's quarantine list applies to the JUnit results;
  the `dependencies` keys are applied to [dependency safety](checks/dependencies.md) (from a `file:` policy, its
  registries and allowed hosts are not); `policy.required` (app policy only) makes agent settings files that could not
  be read an error. `agents.require_human_approval` and `policy.rules.P12` are validated and carried in the document,
  not applied: no P12 runs.
- **What P09 sees, and what it misses.** P09 sees four kinds of edit in the diff: (1) the `file:` policy file itself,
  edited or renamed away; (2) the config in use, while `.pharn/ci.yml` holds a setting looser than the policy; (3) a
  file under `.github/workflows/`, while a workflow input is looser than the policy; (4) `.claude/settings.json` or
  `.claude/settings.local.json` and `.mcp.json`, `.cursor/mcp.json`, `.vscode/mcp.json` or `.codex/config.toml`, at the
  root or nested. It
  cannot see a pull request that edits the workflow to `policy: never`, removes the pharn-guard step or changes
  `app-url`: the Action then does not run or does not ask for the policy, so nothing is checked against it. TI11 and
  `CONFIG_CHANGED_IN_DIFF` flag such a workflow edit. Class 4 is judged when the files were read: a block when the
  edited file fails P02 to P06 or could not be checked, a warn when it only warns, and no entry when it complies or
  supplies a required deny rule or hook; it stays a warn (direction not judged) when they were not read.

### What P01 misses

- **Only the policy's own requirement counts.** P01 fires for `setup.require` and `setup.expect` in the policy
  document. The same requirement from the `require-agent-setup` input or `.pharn/ci.yml` is checked by the setup scan,
  not by P01, and keeps its own level: P01 at `warn` or `info` does not lower it (CORE-1251). A requirement both make is
  reported twice when the settings' level is higher, once in the run's own message and once in the message marked
  `rule: "P01"`; the comment shows the first in Messages and the second as the P01 line of the Policy section
  (CORE-1253).
- **The policy's `setup.require` still joins the run's settings.** `applyPolicy` folds it into the requirement, so a
  tool the inputs or `.pharn/ci.yml` expect is an `error` while the policy requires setup, whatever P01's level; and
  with P01 `off` the policy's requirement and expected tools are reported by the setup scan at the settings' levels,
  with the text "required by config". Neither ever lowers a level.
- **Presence, not content.** A file counts when the inventory lists it: tracked in `HEAD`, by path. An empty file
  counts (it gets `AGENT_SETUP_FILE_EMPTY`), and what a file says is never read.
- **Unknown names are skipped.** A tool name in `setup.expect` that is not on the fixed agent tool list gives no
  finding: a served policy leaves it out of the list and names it in `POLICY_KEYS_UNKNOWN`, and a `file:` policy that
  holds one is refused.
- **Tracked files only.** A file that is not committed, or that `git ls-files` could not list, is not seen.

### What P02–P06 miss

P02 to P06 read the committed agent settings and MCP files in policy mode. They do not see:

- **Settings and hooks outside the repository:** `~/.claude`, managed settings, plugins and the frontmatter of skills
  and subagents can allow, hook or connect what the policy forbids; only the tracked files of the repository are read.
- **Untracked files:** an untracked `settings.local.json` is not read, and a subdirectory Claude Code is started in
  without its own `.claude/` is judged by no unit of its own.
- **What a command does:** rules are compared with rules, never with what a command or a server does. A regex hook
  matcher is never evaluated (two matchers are compared as plain `A|B` lists, otherwise by string equality), and a
  partial overlap neither direction can prove is not flagged: `Bash(git *)` against `Bash(* --force)`, in either order.
- **Two readings:** an allow rule is read broad and a deny rule narrow (grammar rows 15, 27, 38, 46 and 48 are decided by
  it), so a `Write` allow rule overlaps a forbidden `Edit(…)` entry but a `Write` deny rule does not satisfy a required
  one.
- **JSON and JSONC:** the settings files and `.mcp.json` are read as strict JSON, `.cursor/mcp.json` and
  `.vscode/mcp.json` as JSONC (comments and one trailing comma); a file that does not parse is `POLICY_SETTINGS_INVALID`.
  `.codex/config.toml` is read as TOML by a hand-written reader of a subset.
- **Codex.** P04 and P05 read only the name of a server in a tracked `.codex/config.toml` (root or nested), never its
  command, arguments, URL, environment or `enabled` value, so a P05 entry that would match a command or URL does not
  match a Codex server. Codex's approval policy, sandbox mode, `.codex/rules/` and `.codex/hooks.json` are judged by no
  policy rule; the patterns that can guard those paths are `setup.forbidden_files` (P08) and `agents.protected_paths`
  (P11). P02, P03 and P06 read nothing of Codex, and P13 does not compare `.codex/config.toml`. `~/.codex/config.toml`
  and untracked files are not read. A form the reader cannot decide (an array of tables or a root inline table
  `mcp_servers`, a multi-line string holding an `mcp_servers` header or key line, invalid TOML) is
  `POLICY_SETTINGS_INVALID` with `not-toml`.
- **`defaultMode`:** `bypassPermissions` and `auto` are flagged whatever the Claude Code version.
- **Sandboxing is the boundary.** None of this stops a command from doing what a rule's text did not name.

### What P08 misses

P08 matches the tracked paths of the repository against `setup.forbidden_files`. It does not see:

- **Tracked files only.** The paths come from `git ls-files` of the checkout (in PR-number mode, from the git tree of
  the pull request head through the GitHub API). An untracked or git-ignored file, a file the job creates and a file
  outside the repository are not listed, and a submodule is one path (its gitlink): the files inside it are not.
- **Paths only.** A file is never read, so a forbidden value inside a file with an allowed name is not P08's (check A7
  reads the machine-readable agent config files for committed secrets). A tracked symlink is matched by its own path;
  its target is not followed.
- **The globs of `coverage.exclude`.** Matching is case-sensitive and anchored at the repository root, with no dotfile
  rule: `*.pem` matches a file at the root only, `**/*.pem` one in any directory, and neither matches `key.PEM`.
- **The whole tree, not the diff.** Every tracked path that matches is a violation, files the pull request did not
  touch included, so a pattern added to the policy blocks every pull request until the file is removed.
- **A failed listing.** When `git ls-files` (or the tree request in PR-number mode) fails, the Action step fails and
  the CLI exits 2: no report is built on an empty file list. A tree the GitHub API truncates (a very large
  repository) lists part of the repository, with a warning.
- **At most 50 violations are listed.** The `POLICY_P08` text counts the rest.

### What P11 misses

- **Only agent PRs that identify themselves.** P11 runs for a pull request the detection counts as an agent PR (§9). An
  agent that commits through a person's account with no trailer, label or known login is judged as a person's.
- **Paths only.** The globs are the ones of `coverage.exclude`; P11 matches the path of each diff entry (and a rename's
  old path), never what changed in the file.
- **A `file:` policy always blocks.** A lower `protected_paths_mode` or `policy.rules.P11` is named in
  `POLICY_OVERRIDE_IGNORED` and not applied, because the pull request carries the file.
- **The CLI has no pull request.** It gathers no agent PR facts, so P11 never fires there.
- **At most 50 violations are listed.** The rest are counted in the `POLICY_P11` text, which names up to 20 paths.
- **The base-commit read needs a local diff.** The `file:` policy is read at the base commit only for a diff from the
  local checkout. PR-number mode and the compare API fail closed: an edited policy file then makes the pull request an
  agent PR (`policy-lists-unreadable`). The protected paths and `protected_paths_mode` then come from the policy file
  in the checkout alone, which in PR-number mode is not the pull request's copy, and nothing is united with it (see
  [Org policy](#org-policy)).
- **Dependabot and Renovate count as agent PRs.** Protecting `package.json` or a lockfile blocks their updates: do not
  protect files those bots must update.
- **Other `agents` keys are not applied.** `require_human_approval` (rule P12) is validated and carried, not applied by
  this release. `max_files` and `max_changed_lines` feed P14 (below).

### What P14 misses

P14 caps the size of one agent pull request. It is opt-in (no cap is set by default) and counts the diff, not the work.
What it misses:

- **An agent can split the work across many pull requests.** Each is judged alone; nothing adds up the pull requests
  of one task, one agent or one day.
- **Lines are counted from the diff, not by semantic size.** Added plus removed lines, as `git diff` shows them: a
  reformat or a moved block counts in full, a one-line change that is hard to review counts as one line, and a binary
  file counts as a file with no lines. A rename counts once, by its edited lines only.
- **Only the fixed list of generated files is left out.** Lockfiles of the managers the README names, snapshots
  (`__snapshots__/`, `*.snap`) and `*.generated.*` files. Any other generated file (a protobuf stub, a vendored
  bundle, a migration a tool wrote) counts unless `coverage.exclude` matches it.
- **`coverage.exclude` is not used when the pull request edits the config in use or a workflow,** unless the app policy
  sets the exclusions; then every file those patterns would have left out counts, and a pull request that only
  reformats its config can go over the cap. Without such an edit, exclusions the workflow inputs or `.pharn/ci.yml` set
  apply, and a repository whose config already excludes wide paths counts less.
- **Only agent PRs that identify themselves.** As for P11 (§9): an agent that commits through a person's account with
  no trailer, label or known login is judged as a person's, and the CLI, which has no pull request, never runs P14.
- **An unreadable base copy fails closed only while the file still sets a cap.** When the `file:` policy at the base commit
  cannot be read (PR-number mode, a compare-API diff), a pull request that edits the file and removes every cap is not
  checked, the same gap P11 has for removed protected paths; the pull request still counts as an agent PR.

### What P15 misses

P15 asks a pull request that names an incident it fixes to change a test that exercises each changed source file. It
reuses the tests-exercise check's evidence ([What the tests-exercise check misses](#what-the-tests-exercise-check-misses)),
so it misses what that check misses. What it misses:

- **The evidence is a direct import and an assertion count, not a run.** A test file that imports the changed file and
  adds an assertion that never reaches the fix passes; an integration test that reaches the fix through other modules,
  a re-export from an `index.ts`, a workspace package name or a tsconfig alias does not count, and the file is a
  violation. A test that would fail without the fix is not told apart from one that passes either way, unless the run
  read a swap report (below).
- **A swap check `proof` clears the whole pull request, not each file.** When the report carries `swapCheck` with the
  result `proof` ([Swap check](#swap-check)), P15 gives no violation at all: one changed test that passed on the head
  and failed on the base clears every flagged file, including files that test never reaches. A result of
  `tests-do-not-detect-change` is one path-less violation even when the imports and the assertion counts are there;
  `no-proof` and `not-applicable` leave the import evidence alone, and so does a `proof` of the base-only mode (the
  caller's head JUnit is trusted there, which the Action does not offer). A change with no source file P15 asks about gives
  nothing, whatever the swap result.
- **A `proof` can be forged.** The pull request writes the tests that run on the base, so a test written to fail on
  the base (reading a file the change edits, telling the base tree from the head) produces `proof` without exercising
  the change (`docs/THREAT-MODEL.md`, residual 53). It is evidence, never a pass by itself: it only removes P15's own
  violations, the proving tests are named in `swapCheck.cases` for a reviewer, and while P15 applies `warn` at most, a
  forged `proof` removes a warning, never a block.
- **JavaScript, TypeScript and Python only.** A changed Go, Java or Ruby file, or any other language, is not asked, so
  a fix written only in one of them is not judged. A Python source root set only in configuration (pytest's
  `pythonpath`, a package directory named in `pyproject.toml`) is not resolved, so its tests do not count; a root that
  holds a package's `__init__.py`, and the test's own pytest base directory, are
  ([What the tests-exercise check misses](#what-the-tests-exercise-check-misses)).
- **A pull request that does not name its incident is not judged.** P15 reads `meta.fixes` (§9): a `Pharn-Incident:`
  trailer or a `pharn/incident-<id>` label, read by the Action on a pull request run only. A fix whose commits and
  labels name no incident, a push run, a `merge_group` or `pull_request_target` run and the CLI are never judged. A
  claim only makes the check stricter: naming an incident a pull request does not fix just turns the rule on for it.
- **Which files are asked is the check's choice.** Test files, declaration files, config files (a dotfile, a basename
  with `.config.` in it, a test-runner config), generated and vendored files, binary entries, deleted files, renames
  without edits and changes that only remove lines are not asked, so a fix that lives only in one of them gives nothing.
  `coverage.exclude` leaves a file out unless the pull request edits the config in use or a workflow (and the exclusions
  are not the app policy's), as for P14.
- **It ships at `warn` only.** Its evidence falsely flags more than 1 % of pull requests on the precision corpora
  (2.7 % of the TypeScript corpus after the `.`, `..` and Python package-root fixes, 0.0 % of the Python one), so a
  policy's `block` applies as `warn` and P15 never fails the check in this release
  ([`docs/PRECISION.md`](PRECISION.md#p15-after-the-resolution-fixes-core-470-follow-up-2026-12-16)). Most of what
  remains is a test that imports only types from the changed file, which does not count.
- **It fails closed.** With no diff, or with test files that were not read (test integrity `off`, a compare-API diff,
  PR-number mode) or could not be compared (the merge base unreadable, for example in a shallow checkout), P15 flags
  every pull request that names an incident and changes a source file it asks about, whatever its tests. A change that
  asks about no file (docs, config, lockfiles, tests only) gives nothing even then. With no Python interpreter, a
  changed Python test file gives no evidence, but the JavaScript and TypeScript test files still count.
- **An unreadable base copy of an edited `file:` policy fails closed.** When the pull request edits the `file:` policy
  and its copy at the base commit cannot be read (PR-number mode, a compare-API diff, a copy that does not parse),
  whether that copy set P15 is unknown, so P15 judges a pull request that names an incident at its strictest level
  (`warn` in this release) whatever the pull request's copy sets, and adds one path-less violation that says why
  (CORE-470). A pull request that names an incident and edits the policy file in such a run can therefore get P15
  findings its repository never asked for. With no diff at all, whether the file was edited is unknown, and P15 runs
  only when the copy the run read sets it (it then fails closed on the diff). P11 and P14 still have the narrower gap:
  they fail closed only while the head copy still sets protected paths or a cap.

### What P07 misses

P07 compares what the agent instruction files of one directory tell an agent to run. It is a heuristic at `warn`, not a
review of the instructions. What it misses:

- **Prose is never read.** Only inline code spans and shell blocks count. "We use pnpm" in a sentence declares nothing,
  and neither does `pytest` or any other tool outside `npm`, `pnpm`, `yarn`, `bun`, `vitest` and `jest`: a Python
  package's files are never compared on their own tools.
- **Same-directory scope only.** A file is compared with the other instruction files of its own directory (a nested
  `.cursor/rules/` or `.claude/rules/` belongs to the directory that holds it; every other kind belongs to the root).
  A root file and a nested `AGENTS.md` that name different tools do not contradict.
- **Tools in indented, non-shell or multi-line code are missed.** An indented code block, a `json`, `python` or other
  non-shell fence, a command split over several lines and a command in a console line without a prompt declare nothing.
  A fence inside a block quote (`` > ```bash ``) is prose, so it declares nothing either; a fence inside a list item is
  read, as the stale-instruction check reads it.
- **Negation is a word heuristic.** A span after a cue word ("don't", "instead of", "never"), before "is not" or
  "isn't", or under a heading with such a word is skipped. A list continuation (``Don't use `npm` or `yarn` ``) negates
  only the first span, and a file that names pnpm among others never contradicts a pnpm file.
- **Pattern-scoped files are skipped.** A file limited to path patterns (`globs`, `applyTo`, `paths` or
  `fileMatchPattern` in its frontmatter, other than every file) is not compared; agent-requested and manual rules count.
- **Skills, commands, agents and prompts are not read.** Only the instruction kinds are.
- **`npx` and `bunx` and global installs declare nothing.** `npm i -g x` names no package manager, and `pnpm --filter x
  vitest` is missed because the runner is not the first argument.
- **A file that contradicts itself is not reported.** Only two files of one directory can contradict.
- **A tracked symlink is read as its link text.** Nothing is followed.
- **Caps.** At most 200 files, 512 KiB each and 16 MiB in all are read. A file dropped past a cap, as binary, as too
  large or at an unsafe path is one path-less violation at P07's severity, because a pull request can cause it; a path
  that is not a file at `HEAD` is `info`. At most 50 violations are listed (the rest are counted), and the message names
  up to 20 files.
- **The Action reads only from the head under review.** In PR-number mode, with a compare-API diff and with a
  `pull_request_target` checkout of the base the checkout may not be the pull request head, so nothing is read and one
  `info` violation says so.
- **P07 runs only under a policy.** With no policy, `policy: never`, an unavailable policy or P07 switched off, no
  instruction file is read. A `file:` policy never lowers it below `warn`.

### What P13 misses

P13 compares the structure of four kinds of file between the merge base and HEAD for an agent pull request. It is a
text guard on what the files declare, not a sandbox. What it misses:

- **Only agent PRs that identify themselves.** As for P11 (§9): an agent that commits through a person's account with
  no trailer, label or known login is judged as a person's, and a person's pull request is never subject to P13.
- **Powers widened through code a file calls.** A hook that runs `node .claude/hooks/guard.cjs` keeps its command when
  the script is rewritten to do nothing; an MCP server whose `command` stays the same runs whatever the package or
  script it starts now does; a workflow step that runs a repository script keeps its line. Protect those scripts with
  P11's `agents.protected_paths` or CODEOWNERS.
- **Settings the repository does not track.** An untracked `.claude/settings.local.json`, user-level
  `~/.claude/settings.json`, managed settings and other tools' settings formats are never read.
- **Only the named keys.** A settings change to `env`, `apiKeyHelper`, `model`, `permissions.ask` or any key not listed
  in the README, and an MCP change to `env` or `headers`, is not a widening. An MCP server's name is its identity: a
  server renamed is one added.
- **Workflows are read line by line, not as YAML.** The reader follows block mappings; a file with an anchor, alias,
  merge key or tag, tab indentation, a second document, `jobs` or a job written as a flow mapping, or a U+0085, U+2028
  or U+2029 anywhere (a YAML 1.1 parser breaks lines there, this reader does not) cannot be compared and is one
  violation (fail closed). A multi-line flow list or quoted scalar that spells a key is read as written.
  Secret references are counted anywhere in the text, comments and run scripts included, and a `pull_request_target`
  outside comments and block scalars counts as the trigger, so a mention can count (the cost falls on agent PRs only).
- **What a workflow does elsewhere.** A reusable workflow called from another repository, a composite action, an
  environment's protection rules and its secrets, repository and organization settings (the default token permissions
  among them) and other triggers that run with secrets (`workflow_run`, `issue_comment`) are outside it. A workflow with
  no `permissions:` block gets the default token permissions; a block added there counts only when it grants `write`, a
  scalar such as `read-all`, or a value that is not a level.
- **Deleted workflows.** A deleted workflow, and a deleted job, widens nothing: it no longer runs.
- **CODEOWNERS adds are allowed.** Owners added to an unchanged rule line pass, even the agent's own account; every
  other change, an added and a deleted CODEOWNERS included, counts. A line with white space other than a space or a tab
  (a no-break space, U+FEFF) or with U+0085, U+2028 or U+2029 in it, a comment line included, passes only when it is
  unchanged: GitHub may split it into owners or lines differently. Branch protection and rulesets, which decide
  whether code owners must approve, are outside it.
- **Renames are a deletion and an addition.** A renamed settings file loses its deny rules and hooks at the old path and
  gains its allow rules at the new one, so a pure rename counts.
- **The Action reads only with a local diff.** PR-number mode and a compare-API diff leave every touched file
  uncompared (one violation each), and a file dropped past the caps of the test sources (200 files, 512 KiB each, 16
  MiB in all), as binary or missing on a side it should exist on is uncompared too.
- **The CLI has no pull request.** It gathers no agent PR facts, so P13 never runs there.
- **At most 50 violations are listed.** The rest are counted in the `POLICY_P13` text, which names up to 20 paths.

## Upload to pharn.dev

The upload (`upload: auto`; see [Upload to pharn.dev](upload.md)) sends the redacted `report.json` and `meta.json` of a
run. What it does not do:

- **No connect timeout of its own.** Each request has one timeout for the whole exchange, response body included (60 s
  for the two requests to the app, 120 s for the `PUT`), and the whole upload ends within 90 s of its start: a request
  or the `PUT` is cut off at the smaller of its timeout and the time left, and a step with no time left does not
  start. There is no separate connect timeout, so a host that accepts the connection and then stalls uses up the time
  left. The two app requests are retried once after a network error or a `5xx` when at least 2 s are left; the `PUT`
  is never retried. The lookup of the pull request comment (GitHub API) counts toward the 90 s but has no timeout of
  its own.
- **One upload per job run, not per matrix leg.** The report and the upload are those of one job. A matrix of jobs
  uploads once per leg, and the run identity the Action sends is the run id, the run attempt and the `scope`
  (`<workflow>/<job>`), none of which carries the matrix values: two legs of one job share all three, so the app may
  treat them as one run.
- **A `404` from the app is "not installed", whatever the cause.** The app answers `404` when the organization has not
  installed the Pharn GitHub App for the repository, and also for a repository it does not know. The Action cannot
  tell them apart, so it logs that the app is not installed and adds the install hint to the comment and the summary.
- **The hint is not a policy check.** The line under the summary (`Install the Pharn GitHub App for org policy, history
  and flaky detection.`) appears only after a `404` to the policy request or to the upload, once when both get one;
  it says nothing about whether a policy exists (a `204`, no policy yet, gets no hint), and a run without an OIDC
  token (a fork pull request, a job without `id-token: write`) gets no hint.
- **A `pull_request_target` run is never uploaded.** Its default checkout is the base branch, which Pharn Guard refuses to
  measure (`DIFF_UNAVAILABLE`), so the Action asks for no upload token and sends nothing on that event, whatever
  `upload` says and whatever was checked out; the report says `meta.upload.status: skipped`. The org policy request of
  such a run still happens.
- **Redaction misses what it does not know.** The report is redacted with the ten secret shapes of the agent config
  scan ([Secrets in agent configs](checks/secrets.md)) and cut to the upload's message cap per message and signal detail; a secret
  of another shape, split across strings or encoded, is not found. Paths and test names are not secrets to it and are
  sent as they are. The cap is the smaller of 2048 bytes and the org's `settings.messageMaxBytes` from the same run's
  policy response, used only when that response was a `200` that validated whole (never under `policy: never` or a
  `file:` policy, never from a refused or missing response); the app can lower the cap, never raise it.
- **`settings.redactMessages` is not read.** It is optional and skipped; the Action never turns redaction off.
  `settings.uploadJunit: false` keeps the JUnit results out of the upload; the response's `quarantine` list is applied
  to the JUnit results (see Flaky tests and JUnit results).
- **The JUnit results are rebuilt, not sent.** With JUnit results, the archive also holds `junit/results.xml`, rebuilt
  from the parsed cases; a failure message is redacted like a report message and cut to the same cap, other strings to
  4096 bytes. `sizes.junit` is the size of that file compressed on its own, an estimate of its share of the archive;
  `sizes.report` stays the size of the whole archive. A `junit/results.xml` over 25 MiB is `UPLOAD_TOO_LARGE`.
- **`meta.mergeBase` is the fork point of the pull request's head, and `null` means "not known to the Action".** When
  the run has a local diff, the Action records the merge base of the resolved base and the run's head commit
  `meta.headSha` (the pull request's head, not GitHub's merge commit that `pull_request` checks out, so on that event it
  is where the pull request forked, not the base tip). `null` is not "these commits share no history". It means the
  Action did not learn it: the diff did not come from local git (the compare API, `pr-number` mode, no base, or a base
  at or past `HEAD`), the run has no run metadata, or `git merge-base` failed because the head commit or the base
  history is not in the checkout (a shallow `actions/checkout`; `fetch-depth: 0` fixes it). A shallow checkout can
  also make git print a common ancestor that is not the real merge base, and the Action cannot tell it from the real
  one; the fork point is an answer of the checkout, only as deep as the history there. It never fails the run or
  changes the verdict.
- **The CLI never uploads.** Only the Action does; the CLI makes no network call.
- **A report over the limit is not uploaded.** A `report.json` over 5 MiB (5242880 bytes) that has a `changes` list is
  uploaded without the list when that fits, and both reports carry the `UPLOAD_CHANGES_OMITTED` info message (the
  verdict does not move, and the job's `report.json` keeps the list). A `report.json` that is still over the limit
  without it (or has no list), a gzip archive over the `maxBytes` the app names, or a `413` from the app ends in
  `UPLOAD_TOO_LARGE`; the check ran in full and only the
  history misses the run. A `413` is also what the app answers to a size it will never take; its body is not read, so
  the upload names no limit then (`maxBytes: null`): the app's API defines no body for a `413`.
- **No retry of a registered run.** The register request can reach the app twice when its first answer is lost to a
  network error or a `5xx`; the app answers a repeated run with `200` and the upload counts as `ok` then.

## Changed lines

`report.json` lists every file the diff of a run shows, with the positions of its added lines as numbers (the
`changes` object of [Report v2](output.md#changed-files)), so pharn.dev can tie a line in the repository to the run
that added it. What those numbers cannot tell:

- **A line number belongs to the commit the run measured.** A `pull_request` run numbers lines as they stand in the
  commit the job checked out, by default GitHub's test merge commit of the head and the base; a merge queue run, in
  the queue's temporary commit; a push run, as they landed. A PR-number run (the `pr-number` input) does not check out
  the pull request: it reads the diff through GitHub's compare API against the PR head, so its numbers are those of
  the PR head, whatever the checkout holds. A later commit that adds or removes lines above a line shifts it; the
  earlier report is not rewritten.
- **A squash or a rebase renumbers.** The commit that lands is not the commit a pull request run measured: a
  squash, a rebase or other changes merged in between can move its lines. Only the push run of the landed commit
  numbers them as they landed.
- **Bundled or generated code has no source line.** A line of a bundle, a minified file or generated code is a line
  of that file; tying it to a file and a line of its source needs a source map, which Pharn Guard does not read.
- **A moved line is a new line.** A line moved from one file to another is a removed line in the old file and an
  added line in the new one; the list cannot tell it was moved.
- **Only what the diff shows.** A conflict resolution in a merge commit, a revert and a cherry-pick are added lines
  of the run that carried them, not of the run that first wrote those lines. A file the diff shows as binary is
  listed with no lines.
- **A long list is cut, and says so.** At most 3000 files, and 1000 added-line ranges and 1000 hunks a file; a file
  whose path or old path is longer than 4096 UTF-16 code units is left out; and the list as
  `JSON.stringify(changes, null, 2)` stays within 2 MiB (2,097,152 UTF-8 bytes). That budget is measured on `changes`
  on its own, before the upload's redaction, so redacting a path can make the uploaded list slightly larger. The list
  keeps the diff's order but is not always its first files: a file with an overlong path is skipped and a later file
  can still be listed, while the 3000-file cap and the size budget end the list at the first file that does not fit
  and leave out every later file. A file cut by a per-file cap carries `linesTruncated: true`, and `truncated` counts
  every file left out. Lines and files past the caps are not listed at all.
- **A path that looks like a secret cannot be matched.** In the upload every string of the report is redacted with
  the secret shapes ([Upload to pharn.dev](#upload-to-pharndev)), paths included, so a file whose path matches one
  reaches pharn.dev redacted and cannot be tied to its lines.
- **What a match therefore cannot tell.** The app ties a line to the newest landed run that added it, as long as no
  later landed run touched the file. When a later run touched the file, the run's list was cut, or the path was
  redacted, the answer is "cannot tell", not a guess: the earlier run's numbers may no longer point at the same
  line. A run uploaded without its list (`UPLOAD_CHANGES_OMITTED`, because the report was over the upload limit) gives
  pharn.dev no lines to tie, so that run's answer is "cannot tell".

## 5. Security limits

- **The report is derived from untrusted input.** File paths, coverage data and the config file
  come from the change under review. Pharn Guard neutralizes what would break the PR comment's markdown
  (control characters, HTML in messages), but the numbers are only as honest as the coverage file
  the PR's own test run produced. Pharn Guard cannot detect a test run that was altered to write a
  favorable coverage file.
- **Exclusions come from the workflow and the merge base's config.** Since 0.12.0 (CORE-95) a change that edits the
  config in use is checked with the config as it is at the merge base, so its own `coverage.exclude` edit applies only
  after merge and cannot exclude its own files. The Action's `exclude` input still lives in the workflow file, which
  the change under review can edit, and a workflow edit can exclude every file (passing as `NO_COVERABLE_CHANGES`).
  Protect `.pharn/ci.yml` and the workflow with CODEOWNERS so changes to them need a code owner's review; the config
  edit still applies to every pull request after this one merges.
- **The config at the merge base, and what it does not cover.** Which copy of the config a change is checked with
  is decided by the diff: untouched, the checkout's; modified or deleted (renames included), the copy at the merge
  base, read from git objects without following a symbolic link (a link there is unreadable); added, none, so the
  inputs and defaults apply. When the copy at the merge base cannot be read (a shallow checkout without the base
  commit, no common history, a file there that is not a regular file of at most 1 MiB of UTF-8 text), the check runs
  with no config and fails with a `CONFIG_BASE_UNREADABLE` error under every input and policy, so a shallow checkout
  fails every pull request that edits the config until the workflow sets `fetch-depth: 0`, and a base copy that is not
  a readable regular file fails every change to the config until one that makes it one is merged past the failing
  check. That is an availability cost, not a bypass. With no local diff (an unavailable diff, or PR-number mode, whose checkout is not the pull
  request) and in the CLI without `--base`, the working tree's config is read as before.
- **A PR controls the inputs that grade it.** Besides the config and the workflow, it can add a
  committed coverage file or change `.gitattributes`: `*.ts -diff` makes `git diff` print
  `Binary files ... differ` with no line counts, so those files' added lines are never measured.
  Pharn Guard flags these with three messages, `CONFIG_CHANGED_IN_DIFF` (the diff touches the config in
  use or a file under `.github/workflows/`; the config edit itself applies only after merge), `COVERAGE_FILE_TRACKED`
  (the coverage file is a tracked file) and `DIFF_BINARY_COVERED_FILE` (the diff shows a file the coverage report
  knows as binary). `CONFIG_CHANGED_IN_DIFF` is a warning, or a note (`info`) in the cases the next bullet lists, and
  it makes no run fail by itself, except when the config's copy at the merge
  base could not be read under a threshold or in mode `block`, where it is an error; when that copy cannot be read,
  `CONFIG_BASE_UNREADABLE` is also reported, always as an error. `DIFF_BINARY_COVERED_FILE` is an `error` when a
  diff-coverage threshold is set (0 included), because the gate cannot measure the binary file, and a warning without
  one. `COVERAGE_FILE_TRACKED` is a warning too, with one exception: with a threshold (0 included), a tracked coverage
  file that the diff adds, edits or renames to makes it an error, because the change then wrote the numbers it is
  graded by. A tracked report the diff leaves alone stays a warning, so a report committed before the change, or one
  that `.pharn/ci.yml` repoints to without the diff writing it, is not blocked. The same attribute also hides the text of a
  test file, `package.json`, workflow file, test-runner config or Pharn Guard config, so these are reported too, at the
  mode's level (error in mode `block`, warn in mode `warn`): a deleted or renamed-away JS/TS, Python or Go test file
  that git shows as binary is TI01; a modified or renamed JS/TS or Python test file that git shows as binary makes
  `TEST_INTEGRITY_INDEX_UNAVAILABLE` an error in `block` (an added one is named there as a warning); a binary
  `package.json` is judged by TI10 from its base and head text when both are in the test sources and read as JSON,
  otherwise it is one TI10 finding; a binary workflow file is one TI11 finding; a binary Pharn Guard config that the
  change modifies, renames or deletes is one TI14 finding; a binary test-runner config is judged by TI09 from its
  base and head text, as a text one is. A finding on a binary file has a fixed sentence and no line number, because
  no file text reaches it. The accept label lowers each of them. Still missed: TI13 in a binary source file,
  TI08 in a binary `package.json` or pytest config, a modified or added binary test file in a language the index does
  not read (only JS/TS and Python are indexed), snapshot files, and a deleted or renamed binary file that is not a test
  file. Pharn Guard does not read the base branch's copies of these files and does not detect changes to
  `.gitattributes` itself. A `-diff` or `binary` attribute that the repository already carries (not added by the PR)
  on a test file, `package.json` or workflow file now gives a block on every PR that touches that file, until the
  attribute is removed or the accept label is applied; git also shows a file with no attribute as binary when it holds
  a NUL byte, so a UTF-16 test file reads the same way.
- **When `CONFIG_CHANGED_IN_DIFF` is a note (`info`).** The message is `info` instead of a warning only when every
  file it names meets its rule; one file that does not keeps the warning for all of them. The config in use meets its
  rule when the check ran with its copy at the merge base, the change modifies it in place, both copies parse, the
  two copies agree with the diff line for line, and the edit only tightens: `coverage.threshold` raised,
  `coverage.exclude` entries removed and none added, `test_integrity.mode` moved toward `block`, with every other
  setting equal (a comment, spacing or key order changes no setting). A workflow meets its rule when the edit is
  modified in place, both copies are read in full and agree with the diff, and every changed line sits outside four
  places: `on:`, every `permissions:` key, a step that uses the Pharn Guard action (a local `./` copy, or any repository
  called `pharn-guard`, `pharn-gate` or `pharn-ci`), and a step that runs tests, whose one-line `run:` may only be replaced in place by the same
  command followed by report flags (`--coverage`, `--cov`, `--coverage.reporter=`, `--cov=`, `--cov-report=`,
  `--junitxml=`, `--reporter=`, each with a value where it takes one). The job lines of a job that runs tests or holds a
  pharn-guard step, a job that calls a reusable workflow, and the workflow-level keys of a workflow that has such a job
  stay guarded too. **In a job that runs tests or holds a pharn-guard step, a pull request cannot drop its own warning by
  changing what the job runs:** there a changed line outside the test steps qualifies only inside a step that uses
  `actions/setup-<name>@<ref>` (owner exactly `actions`) in both copies, and only as a changed `with:` value or a
  changed ref on that `uses:` line. An added or removed step, a changed `run:` step, a checkout `ref:`, an `env:` line
  and any other `uses:` step keep the warning. The run must also have no TI10, TI11 or TI14 finding, read before an
  org policy changes it. What `info` does not look into: what a step runs in a job that neither runs tests nor holds a
  pharn-guard step (a step there that builds an artifact or a cache the test job later uses, say), and the values a setup
  action's `with:` passes. Nor does it look into a secret such a step references, links between jobs (`needs:`, an artifact, a cache), a reusable
  workflow in another file, a trigger the workflow already has, a test command in a multi-line `run:` block,
  `npm test -- --coverage` and any other word appended outside the seven report flags (those keep the warning), a test
  command TI11 does not recognise (its step counts as any other step), or a pharn-guard step copied under another
  repository name. The CLI without `--base` can still give `info` for a workflow edit, while its config edit stays a
  warning, because it reads the working tree's config and gives core no merge-base copy. The message still names every
  file and asks the reader to review it. The report does not say which condition kept the message at `warn`, so
  these are the conditions, for a maintainer whose honest edit still warns. Config: the check did not run with the
  merge-base copy (the CLI without `--base`, a run with no local diff, a merge-base copy that could not be read); the
  change adds, deletes or renames the config, or git shows it as binary or cuts it at a cap; the head copy was not
  read; the two copies do not agree with the diff (in the CLI, a working-tree config that differs from the committed
  head); a copy does not parse (an unknown key included); a setting differs that is not one of the three
  tightenings, or only one copy carries it (an exclusion list absent from a copy reads as empty, so removing the whole
  list is a tightening), a key written with a null value included. Workflow, over the whole run: test-integrity mode
  `off`; any entry of the diff left out of the signals as `linguist-vendored`; a changed file a signal reads cut by
  the changed-line cap or the line-length cap; any TI10, TI11 or TI14 finding. Workflow, for each file: a file in the folder that is not a `.yml`
  or `.yaml` file directly in it; a workflow that is added, deleted, renamed, shown as binary or cut; a copy that was
  not read in full (not supplied, dropped as too large, or on an unavailable side, as with a diff from the compare
  API); copies that do not agree with the diff; a layout the reader does not follow; and a changed line under `on:` or
  a `permissions:` key, in a pharn-guard step, in a job that calls a reusable workflow, among the job-level lines of a
  job that runs tests or holds a pharn-guard step, or among the workflow-level keys of a workflow that has such a job; in
  such a job, a changed line other than a `with:` value or the `uses:` ref of a step that uses the same
  `actions/setup-<name>` action in both copies, each replaced in place; a
  changed line in a step that runs tests other than its one-line `run:` line replaced in place by the same command
  followed by flags of the list, with plain words only. The layout shapes named here are examples: any layout the
  reader does not read with certainty keeps the warning. They are a character U+0085, U+2028 or U+2029, or a line
  break other than LF or CR LF; a tab in indentation; an anchor, alias, tag or merge key; a second document; a root
  that is not a mapping; a flow collection or quoted value that does not close on its line, or text after a closed
  quoted value; a plain value continued on another line; a line over 400 characters; a repeated key (top-level, job
  id, job key or step key); a `jobs:`, job or `steps:` key with a value on its own line (a flow mapping or a scalar),
  and a step written as a flow mapping, a scalar or a bare dash; a line between two indentation levels the reader has
  fixed; a block scalar written as a sequence item (`- |`, `- >`); a step's `run:` or `uses:` key with an empty value,
  a `uses:` value that is a block scalar, and a double-quoted `uses:` value that holds a backslash; and any shape under
  `on:` that TI11's path-filter reader refuses.
- **Coverage and config paths are not confined to the repository.** They are resolved against the
  workspace (Action) or the current directory and repo root (CLI), and may point anywhere the job
  can read, such as `$RUNNER_TEMP`. A literal coverage path is opened as given, so a symbolic link
  there is followed, including one that points outside the repository; only glob matching and
  auto-discovery skip symbolic links. The file is only parsed as coverage (lcov or Cobertura) or
  config and its contents are not echoed, with one exception: when no path in the coverage report
  matches a tracked file, `COVERAGE_PATHS_UNMATCHED` quotes one example path from the report and a
  suggested root. The coverage file's own path appears in `COVERAGE_FILE_MISSING`,
  `COVERAGE_FILE_EMPTY`, `COVERAGE_FORMAT_UNSUPPORTED` and `COVERAGE_FILE_TRACKED` messages.
- **Input sizes are not capped.** No input has a size limit of its own, except the text of the test and
  test-config files (section 8). The local diff and lcov
  coverage are read line by line, so memory holds what they yield, not their text; Cobertura coverage
  and the config are read whole. The output of `git ls-files` and `git ls-tree` is limited to 256 MiB.
  A hostile file can make the job slow or run out of memory; it cannot make Pharn Guard write anywhere
  but `report.json`, the job summary and its PR comment. Section 8 lists what each input costs and
  how it fails.
- **A bug in Pharn Guard's own code fails the run.** Only the call to a third-party function that can fail on the
  input (TypeScript's `createSourceFile`, `JSON.parse`) is wrapped in a `try`; a file the parser throws on is refused
  as before (`too-deep`, `parser-threw`, `syntax-error`, `invalid-json`). An exception from Pharn Guard's own test-file
  walk, test-config readers, Python output mapping or policy validator is not caught: it escapes `check()` (or the
  step that runs before it), so the Action step fails and the CLI exits 2, and that run's report, comment and upload
  are lost. That is the accepted trade: a failed run, not a gate that passes or an index reported unavailable because
  of a bug. Two catch-alls remain: `readPolicyFileAt` (the merge-base copy of an edited `file:` policy) and
  `readConfigFileAt` (the merge-base copy of an edited Pharn Guard config, CORE-95) read any failure as `unreadable`.
- **Pharn Guard cannot protect the job from the PR.** On `pull_request`, the PR's own code (its tests)
  runs in the same job before Pharn Guard does. Pharn Guard's guarantees are about what Pharn Guard itself
  does with the token and with the input it reads.
- **PR-number mode depends on the GitHub API.** With the `pr-number` input, the diff comes from the
  compare API, so it is subject to GitHub's size limit for compare diffs (a diff over it is
  `DIFF_UNAVAILABLE`), and the file list comes from the git trees API. For a very large repository
  that listing is truncated: Pharn Guard warns, and the agent setup scan, the secret scan and the org policy's
  forbidden-file rule (P08) may miss files. The coverage
  file still comes from the workflow, so a forged one can flatter its own PR; the `pull_request`
  run's verdict is the gate, not the comment.

## 6. Distribution

- **Pre-1.0.** Each report version, v1 and v2, is stable within itself (fields are only added; codes are never
  renamed).
  Inputs, outputs and message codes are never removed before 1.0, and a renamed input keeps its old
  name, with a warning, for at least one minor release. Defaults may still change, but only in a
  minor release listed under **Changed** in the changelog, and the comment layout may change in any
  release ([`RELEASING.md`](./RELEASING.md#inputs-outputs-and-message-codes)).
- **The CLI is on npm as `pharn-guard`** (`npx pharn-guard check`), from the first release published to npm as
  `pharn-guard`, 0.15.0 (CORE-1218). A version from before the first npm release is built from source
  (`pnpm install && pnpm build`), and so is 0.14.1, which is on GitHub only. The old package `pharn-gate` is deprecated
  and stops at 0.14.0 (CORE-1210).
- **The Action runs on the runner's Node 24** (`runs.using: node24`).
- **Platform.** Developed and tested on Linux and macOS. The Action is tested on `ubuntu-latest`
  only.

## 7. Coverage path mapping

- **Paths are matched exactly against `git ls-files`.** After normalization, every path in the
  coverage report is compared with the tracked files, case-sensitively. Pharn Guard reads no files,
  so a tracked path is the only evidence a coverage path names a real file.
- **A backslash is part of the file name only when that names a tracked file.** A Windows report writes
  `src\a.js` for `src/a.js`, while on Linux and macOS `\` is a legal character in a file name. A coverage path with a
  backslash is first read with the backslash as part of the name (every other step of normalization as usual); when
  that path is a tracked file, the record is that file's (lcov `SF:src/a\b.js` covers the tracked `src/a\b.js`).
  Otherwise each backslash is a separator, as before. With both `src/a\b.js` and `src/a/b.js` tracked, each record
  goes to the file its literal path names. A path where reading the backslash as part of the name would change what
  a `..` removes, whether it lies under the repo root, or which Cobertura `<source>` it joins (a `..` next to a
  backslash, a Windows drive path under a coverage root) is always read with backslashes as separators. With an empty
  tracked-files list every backslash is a separator. In the PR comment the name is shown in a code span with its
  backslash as written; only a run of backslashes right before a `|` is doubled, so the name cannot open a table cell.
- **No path matches: `COVERAGE_PATHS_UNMATCHED`.** Diff coverage is not computed, and the report
  says so instead of passing as `NO_COVERABLE_CHANGES`. It is an error, and the verdict `fail`,
  with a threshold (0 included), and a warning without one. When a tracked file ends in a
  coverage path at a path-segment boundary, the message suggests the directory in front of it as
  the coverage root. The hint is a suggestion, never applied.
- **Some paths do not match: `COVERAGE_PATHS_PARTIALLY_UNMATCHED`.** An `info` message with the
  count. Those files' coverage is not used, and the verdict is unchanged.
- **A coverage root fixes package-relative reports.** `coverage.root` in `.pharn/ci.yml`, the
  Action's `coverage-root` input and the CLI's `--coverage-root` flag (the input and the flag win
  over the config) name the repo-relative directory that relative coverage paths start from. It is joined in front of paths that are relative as written, and never in front of an
  absolute one. It is one root for the whole report: a report that mixes packages cannot be mapped
  with it. A change that edits `coverage.root` (or `coverage.file`) in the config is mapped with the config's value at
  the merge base; its own value applies after merge (CORE-95, section 5).
- **Absolute paths from another root are reported, not remapped.** A Docker build's `/app/src/a.ts`
  stays unmatched, and so do paths through a symlinked workspace. Write coverage paths relative to
  the repository, or as absolute paths under the checkout path.
- **Both checks are skipped when the tracked-files list is empty** (a repository with no tracked file). A failed
  `git ls-files` no longer gives an empty list: the Action step fails, as the CLI does.
- **A changed file missing from the coverage report is never looked at here.** The checks read the
  coverage report's paths only, so a docs-only change with mapped coverage still passes as
  `NO_COVERABLE_CHANGES`.

## 8. Size limits

Which inputs have a size limit, what it is, and what you see when it is passed. These reads have caps
set by pharn-guard: the text of the test and test-config files (the last bullet), the text of the changed
workflow files (read with the same caps, for TI11 and, under a policy, P13), the text of
the JavaScript and TypeScript source modules a change modifies beside a JS/TS test file it removes a line
of (read with the same caps, for TI02's subject-gone rule), the text of the changed Python source files at
`HEAD` (read with the same caps, for TI12, when a Python test file is indexed), the text of the changed
JS/TS and Python source files at the merge base and at `HEAD` (read with the same caps, in a read of its
own, for TI13), and the manifests and lockfiles dependency safety reads (100 files, 32 MiB per file and
per side). Every other input is limited by git, Node or GitHub alone.

- **The diff.** From local git (the CLI, and the Action when the checkout has the base) it is read
  line by line as git writes it, with no fixed limit. Memory holds the changed paths and their added
  line numbers, plus the text of added and removed lines for test files, the Pharn Guard config in use, workflow files, every `package.json` and the JavaScript, TypeScript and Python source files only, capped at 5000 lines
  per file and 400 characters per line (`textTruncated` marks a file cut at 5000 lines, `textLineCut` one with a cut
  line, below). The pytest config files
  (`pytest.ini`, `pyproject.toml`, `setup.cfg` and `tox.ini`) keep their text too, for TI08. A finding past the cut is not
  seen. TI13 is the exception for a JavaScript, TypeScript or Python source file whose text at the merge base and at
  `HEAD` is read (the opening paragraph): it counts the hints in that text, so a hint past the cut is still seen, and
  `TEST_INTEGRITY_TEXT_TRUNCATED` still names the cut file. When a signal reads the cut file (a test file in JS/TS, Python or Go, a workflow, a modified `package.json`, a
  pytest config file, a source file or the Pharn Guard config) and the file is not deleted, the report adds `TEST_INTEGRITY_TEXT_TRUNCATED`
  naming it (`warn`, or an error in mode `block` for every file it names, not only a modified test file), so a change
  cannot pass in silence by padding a file past the cut. A cut generated file that a signal reads (a generated source
  file or workflow) therefore fails `block` on every pull request that changes it past the cut. A reviewer who is not
  the PR author can lower it to a warning with the accept label (Action only), and mode `warn` keeps it a warning;
  these are two ways past it, and the check does not close every padding route. The files no signal reads are in the
  `Vendored files.` item below. A deleted file is not named:
  TI01 already counts a cut test file. An ADDED line longer than 400 characters whose part past character 400 holds
  a character other than a space, a tab or a carriage return is cut (`textAddedLineCut`, beside `textTruncated` for
  the 5000-line cut). In a test file of JS/TS, Python or Go and in a JS/TS or Python source file, the part of such a
  line past character 400 is read once, up to 64 KiB, for the tokens the line-reading signals react to (TI03, TI04,
  TI08, TI13, TI16 and TI17), and none of it is kept. The bound counts 65,536 UTF-16 code units, so a line of
  non-ASCII text can hold more than 64 KiB of UTF-8 before it is reached. A long added line marks its file as cut,
  and `TEST_INTEGRITY_TEXT_TRUNCATED` names it the same way, only in four cases: (1) a token in that part, or a marker
  across character 400 (a token that ends past it, or a token in the first 400 characters, since every reader is
  treated as still reading there; a quote or a bracket still open at character 400 after such a token is such a
  marker); (2) a line longer than 64 KiB; (3) any character other than a space, a tab or a carriage return past
  character 400 in a workflow, a `package.json`, a pytest config file or the Pharn Guard config; (4) the same in a JS/TS
  test file whose added lines hold `expect.extend(`. A call through a name the file's own alias map binds to a skip or
  a focus counts as a token too. A change past character 400 that holds no token, such as the value of an inline
  snapshot or a test name longer than the cut, is not seen and gives no message. A minified or generated line over
  400 characters is therefore an error in mode `block` only in those four cases, and the accept label lowers it. A
  line whose part past character 400 is only spaces, tabs or carriage returns marks nothing at any length, as before.
  The tokens come from tables the signals export, and a test feeds each table entry to its own reader; a spelling a
  reader matches but its table lacks is caught by no test, so review of a reader change is the backstop. A long line
  only on the removed side does not mark the file (`textLineCut` still records it, for TI01's deleted test file), so
  a removal on such a line (an assertion, a test script, a test command or a trigger in a workflow) can stay hidden
  from a signal; the 5000-line cut counts added and removed lines. For the
  prompt-injection scan it also keeps the full text of the added lines
  of every file outside the scan's default exemptions, apart from that: at most 50,000 lines per file and 8,000,000
  characters across the diff for agent instruction and Markdown files plus 8,000,000 for all other files
  (`addedTextCut` marks a file cut there, and `INJECTION_TEXT_TRUNCATED` names it). The 120 s git
  timeout still applies. From the GitHub compare API (the
  Action's fallback, and PR-number mode) it is limited by GitHub's own compare limit; past it the
  diff is unavailable and the report says `DIFF_UNAVAILABLE`.
- **Vendored files.** A changed file that the root `.gitattributes` at the merge base marks `linguist-vendored` is read
  by no test-integrity signal and is not counted for the cut, so whatever a signal would have found in it is not seen:
  a vendored file that a pull request changes is judged by diff coverage and the other checks only. Only the root file
  at the merge base is read: a nested `.gitattributes`, `.git/info/attributes`, a global attributes file and a copy
  that the pull request adds or edits are not. Only five pattern forms and four spellings of the marker count
  ([docs/checks/test-integrity.md](checks/test-integrity.md) lists them); any other form grants
  nothing, and a line that could unset the marker and cannot be read exempts no path. A compare-API diff and PR-number
  mode have no merge-base copy, so nothing is exempt there. A repository can mark any path it controls on its base
  branch vendored, a workflow or the Pharn Guard config included, so review of `.gitattributes` changes is the backstop
  (THREAT-MODEL residual 46). Vendored test files still count against the read caps of the test sources, which can
  only fail closed. `TEST_INTEGRITY_VENDORED_SKIPPED` names every changed vendored file a signal would have read,
  except a vendored root coverage.py file whose text TI09's effective comparison read.
- **lcov coverage.** Read line by line from the file, with no fixed limit. Memory holds the coverage
  map (a hit count per covered line), not the text. One single line longer than the longest string
  the JavaScript engine can build still fails with `Invalid string length`: the CLI exits 2 after
  `pharn-guard:`, and the Action step fails.
- **Cobertura coverage.** The XML is read whole, as one string. Past about 512 Mi characters the
  engine's own error, `Invalid string length`, ends the run: the CLI exits 2 after `pharn-guard:` and
  the Action step fails, with or without a threshold. The error is not reworded. Use lcov for a
  report that large.
- **The config.** `.pharn/ci.yml` is read whole. A file past what Node can read as text fails with
  Node's own error: the CLI exits 2 and the Action step fails.
- **The `git ls-files` output.** It is read through a 256 MiB buffer. Past it the CLI exits 2 and
  the Action step fails.
- **The `git ls-tree` output.** It is read through a 256 MiB buffer and is optional. Past it, empty
  agent setup files are not reported, and the rest of the check runs.
- **The text of the test and test-config files.** For a diff read from local git, the CLI and the Action
  read, from committed git objects, the text of the test files and the test-config files (`vitest.config.*`,
  `vite.config.*`, `vitest.workspace.*`, `jest.config.*`, `playwright.config.*`, `.mocharc*`, `pytest.ini`, `pyproject.toml`,
  `setup.cfg`, `tox.ini`, `conftest.py`, `package.json` and `.coveragerc`, by basename at any depth) that the change touches: the
  base side at the merge base, the head side at `HEAD`. Three caps apply to each side, with fixed values that no input,
  flag or config key changes: at most 200 files, at most 524288 bytes (512 KiB) per file, and at most 16777216 bytes
  (16 MiB) in all. TI11 reads both copies of each changed workflow file (the base copy at a rename's old path, and the
  base copy of a workflow the change deletes or renames out of the folder) in a read of its own with the same three
  caps. So a change that also touches workflow files can make the job hold up to another 16 MiB per side, and a
  workflow copy dropped past a cap is judged from the diff lines alone (`docs/LIMITS.md`, What TI11 misses). The copy
  is read whole: the 400-character and 5000-line caps of the kept diff text do not apply to it. TI02's subject-gone rule reads the base and head copies of the
  JavaScript and TypeScript source modules the change modifies, when it also modifies a JS/TS test file and removes a
  line of it, in a read of their own with the same three caps, only from a diff read from local git and in every mode
  but `off`. So such a change can make the job hold up to another 16 MiB per side, and a module dropped past a cap
  softens nothing (the finding stays as it is). The test files the change modifies (a modified entry, or a rename with a
  test-file path on both sides) are read first on both sides, then the added and deleted test files and the test-config
  files, each group in code-unit order, so other files cannot use up the 200-file cap ahead of a modified test file and
  which files are read does not depend on the order of the diff. When the change touches one of the five root
  coverage.py files (`.coveragerc`, `.coveragerc.toml`, `setup.cfg`, `tox.ini` and `pyproject.toml`, at the root only),
  every root coverage.py file that exists on a side is read on that side, touched or not, and all of them are read
  before the modified test files, so `over-file-cap` reaches them last. `.coveragerc.toml` is read only through this
  rule: it is no test-config name, so a nested one is never read, and a root one is read only when the change touches a
  root coverage.py file. A selected file that is not kept is dropped with one reason, tried in this order: `unsafe-path` (a control
  character, a leading `/`, or an empty, `.` or `..` segment in the name), `missing` (absent at that revision, or not
  a blob, such as a submodule), `too-large` (more than 524288 bytes), `over-file-cap` (the 201st file and later),
  `over-total-cap` (the file that would take the side past 16777216 bytes, and every later path of that side that has
  no earlier reason: the first file past the cap ends the reading, even if a later file is small), and `binary` (found after reading: a 0x00
  byte, or bytes that are not well-formed UTF-8). A file found binary still counts toward the file and total caps.
  A diff from the GitHub compare API (the Action's fallback) or from PR-number mode gets no text: both sides are
  marked unavailable and nothing is fetched. When git fails, both sides are unavailable, the CLI writes one line to
  stderr and the Action one log line naming the failed git step, and TI02 and TI05 do not run. In a partial clone a
  blob that is not local is `missing`, never fetched (`GIT_NO_LAZY_FETCH=1`; an older git ignores the variable). The
  diff itself (`git diff`) runs without that variable, so in a partial clone (`filter: blob:none`) git fetches the
  blobs the diff needs from the remote: that is how such a checkout gets a diff at all. Without the network that
  diff fails, and so does the step. A symlink test file is read as its link target path. TI02 and TI05 read this text for the JavaScript, TypeScript and
  Python test files the diff modifies (and the added ones, as places a test can move to). A touched test file that has
  no text on a side (any drop reason above), or that the test index refuses, is not compared: the report names it in
  `TEST_INTEGRITY_INDEX_UNAVAILABLE` with the reason code, an added one in a sentence of its own (its tests are not
  checked), and when a side of the sources is unavailable and the diff modifies a test file, the same message says
  that TI02 and TI05 did not run. When the sources are unavailable and the diff only adds test files, nothing is
  named: no file has text, and an added file cannot hide a weakened existing test. The test index adds its own refusals:
  more than 524288 UTF-16 code units of text (`too-large`), more than ten syntax errors (`syntax-error-heavy`) and a
  syntax tree deeper than 1000 nodes (`too-deep`); the Python index adds the 30 s interpreter timeout, 64 MiB of
  output and its own caps of 200 files, 512 KiB per file and 16 MiB in all, shared by the base and head files of one
  run, so a large change can have its later Python files refused as `too-large`. It also refuses a file with more than
  1000 pytest or unittest aliases, or an alias name or target over 500 characters, as `too-large`. The Python index takes the base side's
  `.py` test files first and then the head side's, each in path order, and the modified-first order above does not apply
  to its caps: added, modified and deleted `.py` test files all count, a modified one once on each side and an added or
  deleted one once, so a change that modifies about 100 `.py` test files (fewer when it also adds or deletes some), or
  whose `.py` test files hold 16 MiB across both sides, can have a modified `.py` test file refused at HEAD while its
  base was indexed, even when that file is small. That fails `block` (the accept label lowers it). A body is compared by its first 4000
  characters. Each removed test is compared with at most 256 not-yet-paired new tests per rule, in head order; a test
  whose match lies past the bound is reported as removed. A file, or the pool of the other touched files, with more than
  256 new tests ahead of the match can therefore report a renamed or moved test as removed, which the accept label
  clears. At most 20 TI02 and 20 TI05 findings are listed per file;
  the messages say how many were left out, and the block findings come first. The action and CLI dists carry the
  TypeScript parser for this and are about 11 MB.

## 9. Agent-PR detection

`meta.isAgentPr` in the Action's report says whether the pull request counts as an agent PR. What it does not do:

- **Metadata only.** It reads the pull request's author, labels and commit count, and its commits' authors, committers
  and `Co-authored-by` trailers. It never reads the diff or any file, and it says nothing about who wrote the code. An
  agent that commits through a person's account with no trailer, label or known login counts as human.
- **Commits are read through the API, at most 3 pages of 100.** A pull request of more than 250 commits, a commit count
  that does not match the list, a page that cannot be read and a list cut at the third page all count as an agent PR:
  evidence that cannot be read in full fails closed. The Action says so in one fixed log line.
- **Dependabot and any `[bot]` author count as agent PRs.** So does a pull request whose author is not a user, a bot or
  an organization (a deleted account, a Mannequin) or is missing.
- **Labels are read as the event delivered them.** A label added after the event started the run is not seen until the
  next run.
- **The known-agent list holds only the seven verified entries** (Claude Code, Copilot, Codex, Devin, Cursor, Gemini and
  Jules). Another agent is recognized only by a `[bot]` login, a label or a `Co-authored-by` trailer of a login on the
  list.
- **Only the org policy adds labels and logins.** `agents.labels` and `agents.extra_logins` of the org policy add to the
  defaults and never remove one; no `.pharn/ci.yml` key and no input does. A `file:` policy the pull request edits
  counts with the lists it has at the merge base too, and when that version cannot be read the pull request counts as
  an agent PR.
- **A human co-author is never recorded.** Only trailers of known agents reach the report, as a hint and an address.
- **The CLI does not set it.** Only the Action gathers pull request facts. On its own the detection changes no verdict,
  message, comment or exit code; under a policy with protected paths, rule P11 uses it (see Org policy).

### The incidents a pull request names (`meta.fixes`)

`meta.fixes` in the Action's report and in the upload's `meta.json` lists the incidents a pull request says it fixes.
What it does not do:

- **A claim is not proof.** The ids come from the `Pharn-Incident: <id>` trailers of the pull request's commits and its
  `pharn/incident-<id>` labels. Anyone who can push to the pull request can write a trailer, and anyone with triage
  rights can add a label. The field links the run to an incident on pharn.dev; it says nothing about whether the
  change fixes it, and on its own it changes no verdict, message, comment or exit code. Policy rule P15, off unless a
  policy sets it, judges a pull request that names an incident, so a claim can only make the check stricter
  ([What P15 misses](#what-p15-misses)).
- **Only a pull request run.** It is read on a `pull_request` run and on a pr-number run, from every commit the agent PR
  detection lists (at most 3 pages of 100, so a pull request of more than 300 commits is read only as far as its first
  300) and the labels the event or the API delivered. A push run sets nothing, even when the landed commit carries the
  trailer (a squash merge may keep it or drop it, depending on the repository's setting), and so do `merge_group` and
  `pull_request_target` runs.
- **Labels are read as the event delivered them.** A label added after the event started the run is seen only on the
  next run; list the `labeled` and `unlabeled` trigger types, as [`docs/action.md`](action.md) (Accept label,
  Triggers) shows, so adding the label starts one. A label carries the `pharn/incident-` prefix in its name, so a long
  id may not fit in a label name GitHub accepts; a trailer can carry any id of the grammar.
- **Bounded like the Co-authored-by reader.** At most 50 incident trailers are read from one message, from its first
  65,536 UTF-16 code units; a line that bound cuts is not read, and with `\r\n` line ends a line whose `\n` falls
  past the bound counts as cut. Only the first 100 labels are read.
- **Any line of a message counts.** As with `Co-authored-by`, a `Pharn-Incident:` line is read wherever it stands in
  a message, not only in its last paragraph. A pull request that carries commits of other pull requests (a release
  pull request of squash commits, a branch built on another) names their incidents too, up to the cap.
- **The commits as the job lists them.** The commits are listed when the job runs, not as of the head commit the run
  checks, so a commit pushed between the event and the listing can add an id to the run of the earlier head (the run
  of the new head names it too).
- **Malformed ids are dropped, never an error.** An id is 1 to 64 ASCII letters, digits, `_` or `-`; an id shaped like
  a secret is dropped too. The trailer key and the label prefix are matched in any letter case, as `Co-authored-by` is;
  the id is kept exactly as written and compared case-sensitively: `INC-1` and `inc-1` are two ids.
- **At most 10, labels first.** The label ids are kept first: distinct, sorted by code unit (`A` to `Z` before `a` to
  `z`), the first 10. The trailer ids not already kept fill what room is left, in the same order. The kept ids are then
  sorted. So which ten are kept does not depend on the order of the commits or labels, and ten low-sorting trailer ids
  (anyone who can push can write them) never push out an id a label names (adding one takes triage rights). Ids past
  the cap are dropped.
- **A fix task is not carried.** A `Pharn-Fix-Task:` trailer is not read into the report.
- **The CLI does not set it.** It has no pull request facts.
