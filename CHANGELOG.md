# Changelog

All notable changes to Pharn Guard (named pharn-ci through v0.13.0 and pharn-gate through v0.15.0) are recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org/). Before 1.0, a breaking change bumps the minor version.
Releases are cut by a maintainer; see [`docs/RELEASING.md`](./docs/RELEASING.md).

## [Unreleased]

### Added

- `schema/fix-task.v1.json` defines the fix task once, for a production incident (written by pharn-app) and for a
  finding of a report (written by pharn-loop's converter); pharn-loop reads both. `source` decides which closed
  variant applies, every string has a grammar or a length cap, free text appears only in a nonce-fenced `untrusted`
  list (at most 3 items of 512 characters), `may_push_default_branch: true` is refused, and the fix-task and incident
  ids follow `^[A-Za-z0-9_-]{1,64}$`. `docs/fix-task.md` says who writes and reads it and lists each field;
  `fixtures/fix-task/` holds the accepted and refused examples. The Action and the CLI do not change (CORE-798).
- The report's `meta` and the upload's `meta.json` name the incidents a pull request fixes, as `fixes` (CORE-469):
  the ids of the `Pharn-Incident: <id>` trailers of its commits and of its `pharn/incident-<id>` labels, read
  only on a `pull_request` or pr-number run, with the bounds of the `Co-authored-by` reader. An id is 1 to 64 ASCII
  letters, digits, `_` or `-`; any other value is dropped. At most 10 distinct ids (label ids are kept first, then trailer ids), sorted; ids are case-sensitive; the key is absent when the
  pull request names none, on a push run and in the CLI. `schema/report.v2.json` and `schema/upload-meta.v1.json` gain
  the optional field. A claim only links the run to an incident on pharn.dev and changes no verdict; it appears
  nowhere but `report.json` and `meta.json` (`docs/output.md`, `docs/upload.md`, `docs/LIMITS.md` §9,
  `docs/THREAT-MODEL.md` A5).
- The swap check (CORE-786): `pharn-guard test --swap-check --swap-base <ref> --swap-report <path> --junit <glob> --
  <command>` runs the command, then runs the pull request's added or changed test files again on the base code, in a
  temporary git worktree at the merge base with the changed test and support files written in from HEAD and the head's
  `node_modules` linked in (workspace packages re-linked to the base tree; for pytest the base tree first on
  `PYTHONPATH`). Only those files run there (vitest, jest and pytest commands). It reads the base JUnit per case and
  writes `proof`, `tests-do-not-detect-change`, `no-proof` or `not-applicable`, with each case's outcome
  (`assertion-failed`, `exception-failed`, `passed`, `cannot-run`, `indeterminate`), to the report file, and prints one
  summary line; the exit code stays the command's. `--swap-head-junit` is a base-only mode for a caller that ran the
  head itself (CLI only). `pharn-guard check --swap-report <path>` (an empty path exits `2`) and the Action's new
  `swap-report` input read the file into the report's new optional `swapCheck`, with the new codes
  `SWAP_CHECK_RESULT` (info) and `SWAP_REPORT_UNUSABLE` (warn). A `proof` is evidence for a reviewer, never a pass:
  the verdict does not change with it (`docs/output.md` Swap check, `docs/cli.md`, `docs/action.md`, `docs/LIMITS.md`
  Swap check, `docs/THREAT-MODEL.md` A13, C13 and residual 53). Without the flags and the input every report is
  byte-identical.
- Org policy rule P15, a fix pull request must change a test that exercises what it changes (CORE-470; a named
  exception to the feature freeze, DECISIONS 2026-12-16). Off by default: `policy.rules.P15` (`block`, `warn`, `info`
  or `off`) turns it on, so a policy that does not set it gives the same report as before. It ships at `warn` only:
  on the precision corpora it would falsely block more than 1 % of pull requests, so `block` is accepted and applies as
  `warn`, and the message says so (`docs/PRECISION.md`). A pull request that names an
  incident (`meta.fixes`) gets one `POLICY_P15` violation, with the path and the fix kind `add-test`, per changed
  source file the tests-exercise check asks about that no test file it adds or modifies imports directly while keeping
  or raising its assertion count; for a change that asks about a source file it fails closed when the diff or the test
  files could not be read (a docs, config or test-only change gives nothing). A `file:` policy
  the pull request edits applies the stricter of its base and head values. A swap report's result is evidence: `proof`
  satisfies P15 for the whole pull request (even an integration test with no direct import), `tests-do-not-detect-change`
  is a violation even with the import and the assertion count; a `proof` is never a pass by itself (it can be forged by
  a test written to fail on the base), and a `proof` of the base-only mode does not count. New message code `POLICY_P15`;
  `schema/policy.v1.json` accepts the key (`docs/policy.md`, `docs/output.md`, `docs/LIMITS.md` "What P15 misses",
  `docs/THREAT-MODEL.md` A5).

### Changed

- P15 fails closed when a pull request that names an incident edits the `file:` policy whose copy at the base commit
  cannot be read (PR-number mode, a compare-API diff, a copy that does not parse): the base value is unknown, so P15
  judges the pull request at its strictest level (`warn` in this release) whatever the pull request's copy sets, and
  one more path-less violation says why. Before, deleting `policy.rules.P15` from the copy the pull request carries
  turned P15 off unnoticed in those runs (the open finding of PR #408's second review; CORE-470). A repository that
  never set P15 can now get P15 findings on such a pull request (`docs/policy.md`, `docs/LIMITS.md` "What P15
  misses", `docs/THREAT-MODEL.md` residual 29).

### Fixed

- The tests-exercise check (`TESTS_NOT_EXERCISING_CHANGES`, and P15, which reads it) resolves the bare `.` and `..`:
  a test that imports its directory's `index.ts` with `from '.'` or `from '..'` now counts as exercising it. A
  specifier whose last segment is `.`, `..` or empty names a directory, as Node and TypeScript read it, so only its
  `index` file counts. TI12 shares the resolver, so `vi.mock('..')` of a changed directory index is now a TI12
  warning. TI02's subject-gone rule shares it too: it still reads only `./` and `../` imports, but `'./'` and `'../'`
  now name only the directory's index, and one that lands on the repository root names its `index` file (CORE-470; `fixtures/exercise/pass-dot-index`, `pass-dot-dot-index`, `warn-dot-sibling`,
  `fixtures/test-integrity/TI12/warn-dot-dot-specifier`).
- A Python test's import now also resolves under every directory that holds a top-level package (a directory with an
  `__init__.py` whose parent has none, from the tracked files, such as langchain's `libs/core/` and pydantic's
  `pydantic-core/python/`) and under the test file's pytest base directory (the first directory upward from it with no
  `__init__.py`), not only at the repository root and under `src/`. Of several roots of one package name only the
  nearest count, so a test in `services/b/` never reaches `services/a/app`. A module built into the interpreter (`sys`,
  `time`, `gc` and the others of `sys.builtin_module_names`) reaches no file, so a `sys.py` the change edits is not
  exercised by a test that imports `sys`, at the root as anywhere (CORE-470; `fixtures/exercise/py-pass-package-root`,
  `py-pass-basedir`, `py-warn-namespace-root`, `py-warn-other-root`, `py-warn-builtin-sibling`).
- With both fixes the precision corpora were measured again for P15: it would falsely block 2.7 % of the TypeScript
  pull requests (6.3 % before) and none of the Python ones (5.2 % before), so P15 still applies `block` as `warn`. No
  test-integrity signal changed in any of the 1,200 pull requests (`docs/PRECISION.md` "P15 after the resolution
  fixes", `docs/precision/core-470-rerun/`).
- `pharn-guard check --base ""` (what `--base "$BASE"` gives when `BASE` is unset), `--base=` and a `--base` of only
  spaces exit `2` with `--base must not be empty` before any git call (CORE-1250). An empty base made git diff
  `...HEAD`, which it reads as `HEAD...HEAD`: an empty diff that passed as `NO_COVERABLE_CHANGES` with exit `0` whatever
  the change, with or without a threshold. A named `--base` that git cannot resolve to a commit now exits `2` before the
  diff, as `docs/cli.md` already said, with `could not diff against "<base>": git cannot resolve it to a commit`. The
  diff used to run with the name as written: `--base ':/<text>'`, a search of the commit messages, was read by
  `git diff` as the newest commit whose message matched, HEAD itself when the last one matched, and passed as
  `NO_COVERABLE_CHANGES`; against an older commit the change was measured, but the test and test-config files were not
  read from git, so `TESTS_NOT_EXERCISING_CHANGES` and the other test-integrity signals that read them were lost.
  Without `--base` the fallback (`origin/main`, `origin/master`, `main`, `master`) is unchanged.
- An lcov `DA` record with an empty or whitespace-only hit count (`DA:2,`, `DA:2,,<checksum>`, `DA:2, ,<checksum>`)
  is now skipped, as `DA:2` without the comma already was, and counted in the `COVERAGE_LINES_SKIPPED` message of a
  report where diff coverage was computed. It was read as 0 hits, so the line counted as uncovered: a diff that adds
  lines 1 and 2 with `DA:1,1` and `DA:2,` reported 50% and failed a threshold of 80, and now reports 100% on one
  coverable line and one skipped record. A report whose `DA` records all have an empty count is `COVERAGE_FILE_EMPTY`,
  with no `COVERAGE_LINES_SKIPPED` message. An explicit `DA:2,0` is still an uncovered line, also next to a `DA:2,` for
  the same line. Cobertura already dropped a blank `hits`. No new message code (`docs/LIMITS.md`, "Malformed lcov
  lines are skipped and counted") (CORE-1255).
- An app policy that runs P01 at `warn` or `info` no longer lowers the agent setup the workflow or `.pharn/ci.yml`
  requires (CORE-1251). With `require-agent-setup: true` and `expect-agent-setup: gemini` in the workflow and an app
  policy that expects cursor with `policy.rules.P01: warn`, a repository with only `CLAUDE.md` warned although Gemini
  was mandatory (adding `AGENTS.md` for Cursor then made the same Gemini requirement fail); when that policy also set
  `setup.require: true`, a repository with no setup file passed with a warning. P01 now reports the policy's own
  requirement in its own `NO_AGENT_SETUP_FILES` and `AGENT_SETUP_EXPECTED_MISSING` messages, marked with the new
  optional message field `rule: "P01"`, at the rule's level; the run's own requirement keeps its unmarked message at
  the settings' level, so either code can appear twice. That level counts the policy's `setup.require`, which
  `applyPolicy` folds into the settings: under an app policy with `setup.require: true` and P01 at `warn` or `info`, a
  missing tool the workflow or `.pharn/ci.yml` expects without requiring setup is now an `error`, as it already was
  when P01 flagged no tool; before, a P01 finding for any expected tool put every missing tool at P01's level, so such
  a run now fails. `applyPolicy` returns the requirement before the policy as `agentSetupBeforePolicy`, and the Action
  and the CLI pass it to `check()`. A report with no P01 finding is unchanged (`docs/output.md` Setup messages per
  source, `docs/policy.md`, `docs/LIMITS.md` "What P01 misses", `docs/THREAT-MODEL.md` residual 8).
- The PR comment and the job summary no longer hide the error that fails a run when org policy rule P01 also warns
  (CORE-1253). With no agent setup file, `require-agent-setup: true` in the workflow and an app policy that expects
  cursor with `policy.rules.P01: warn`, `report.json` failed with `NO_AGENT_SETUP_FILES`, but the Messages section left
  out every `NO_AGENT_SETUP_FILES` and `AGENT_SETUP_EXPECTED_MISSING` message whenever the Policy section had any P01
  finding, so only the P01 warning was shown. Messages now leaves out only a message marked `rule: "P01"` whose P01
  findings the Policy section lists at the same level; the run's own setup messages always show, and so does a P01
  message whose finding is cut to fit the comment. `report.json`, the verdict and the message codes are unchanged
  (`docs/output.md` Setup messages per source).
- The PR comment and the job summary no longer hide an org policy rule's message when the Policy section lists none of
  that rule's findings (CORE-1253). The Messages section left out every rule message (`POLICY_P02` to `POLICY_P15`)
  whenever the report had a policy, but the Policy section lists at most 20 findings, blocks first, and fewer when the
  Action shrinks a comment that is too large: at the smallest size it lists none, so the comment of a run that failed
  on P08 named no rule and gave no hint, and with 20 blocking P08 findings a P09 warning past them was only counted and
  `POLICY_P09` was hidden. A rule's message is now left out only while the Policy section lists at least one finding
  of that rule. `report.json`, the verdict and the message codes are unchanged (`docs/policy.md`).
- The CLI run from a subdirectory with `diff.relative=true` in the git config now measures the whole change
  (CORE-1249). git listed only that directory's files, named from it (`src/report.ts`), so nothing matched the
  coverage report's repository paths (`packages/core/src/report.ts`) and an uncovered change passed with
  `NO_COVERABLE_CHANGES`; the test-integrity checks, the choice of the config copy and the swap check saw only that
  directory too. The diff of the change and the swap check's `git diff --raw` now pass `--no-relative`, so every
  changed file is named from the repository root wherever the command runs. Pharn Guard needs git 2.30 or later: it
  resolves the base with `git rev-parse --end-of-options`, which git 2.30 added (`docs/LIMITS.md` §1 says what an
  older git does).
- The diff of the change and the list of tracked files no longer change with the git config or the environment of
  the machine (review of CORE-1249). The diff now passes `-O/dev/null`, `--inter-hunk-context=0`, `--no-textconv`,
  `--submodule=short`, `--ignore-submodules=none`, `--diff-algorithm=myers`, `--indent-heuristic` and `-l1000`, and
  git runs without `GIT_DIFF_OPTS`, `GIT_GLOB_PATHSPECS`, `GIT_ICASE_PATHSPECS`, `GIT_LITERAL_PATHSPECS` and
  `GIT_NOGLOB_PATHSPECS`. Before, `diff.interHunkContext` or `GIT_DIFF_OPTS` with `diff.suppressBlankEmpty` put an
  empty line in a hunk, and the added lines after it were dropped. `diff.algorithm`, a driver's algorithm that
  `.gitattributes` picks, or `diff.indentHeuristic=false` moved the added lines. `diff.submodule=diff` listed a
  submodule's files as the repository's. `diff.ignoreSubmodules` or `ignore = all` in `.gitmodules` hid a submodule
  change. `diff.orderFile` reordered the files, and the prompt-injection scan spends its added-text budgets in diff
  order, so it chose which file `INJECTION_TEXT_TRUNCATED` named. A `diff.renameLimit` below the change's edited
  renames turned each into a delete and an add: every line of the file counted as added, so an uncovered edit could
  pass, and TI01 and TI14 judged a deleted and an added file instead of a rename. With `GIT_LITERAL_PATHSPECS=1`,
  `git ls-files -- :/` listed nothing, so an agent config secret, the agent setup files and a tracked coverage file
  went unreported. The swap check's `git diff --raw` also passes `--ignore-submodules=none`, so a submodule change
  still counts as a source change. An attribute that makes git show a file as binary still hides its lines
  (`docs/LIMITS.md` §1).

### Security

- `git diff` passes `--no-textconv`, so a `textconv` program from the machine's git config no longer runs on the
  change's files and the gate no longer measures its output. A `.gitattributes` line in the change could pick such a
  driver; one that dropped the added lines made an uncovered change pass with `NO_COVERABLE_CHANGES`.
- `pharn-guard@0.16.0` on npm carries a provenance attestation: the release workflow's `Release npm publish`
  published it on 2026-12-16 through the Trusted Publisher of `pharn-guard` (`pharn-dev/pharn-guard`, `release.yml`,
  environment `npm-publish`), the first release version it published. `docs/RELEASING.md`, `SECURITY.md` and
  `docs/THREAT-MODEL.md` (row G3, item 50) say so, and `docs/RELEASING.md` says what to do when an older npm refuses
  the `npm trust github` flags (CORE-1224).

## [0.16.0] - 2026-12-16

### Changed

- The report's `tool.name` and the upload `meta.json`'s `tool.name` are `pharn-guard` (CORE-1223). Releases 0.14.0 to
  0.15.0 wrote `pharn-gate`, and releases through 0.13.0 wrote `pharn-ci`. `schema/report.v2.json` and
  `schema/upload-meta.v1.json` accept all three names, so a report from an older release still validates. A tool that
  reads `tool.name` must accept `pharn-guard` and treat the three names as one tool. pharn-app's run intake accepts
  `pharn-guard` since CORE-1220 (3e18f38).

- The Action, the CLI and the docs name the product Pharn Guard (CORE-1222). The PR comment's heading reads
  `🛡️ Pharn Guard`, its footer `pharn-guard <version>`, and log lines start with `pharn-guard:`. The sticky comment is
  marked `<!-- pharn-guard -->` with a `<!-- pharn-guard scope: … -->` line; a comment marked `<!-- pharn-gate -->` or
  `<!-- pharn-ci -->` is still found and updated in place, so an open pull request keeps one comment. A pin moved back
  to 0.15.0 or earlier does not know the new marker and posts a second comment; delete the newer one by hand. The docs show
  `uses: pharn-dev/pharn-guard@…` and `npx pharn-guard`; the `pharn-gate` and `pharn-ci` commands stay until 1.0. The
  User-Agent of the pharn.dev and registry requests is `pharn-guard`. Unchanged: every input and output, message
  codes, signal ids, schema `$id`s, `.pharn/ci.yml`, exit codes and the report's file, `$RUNNER_TEMP/pharn-gate/report.json`.

- The agent skills are `pharn-guard-*` (`pharn-guard-install`, `-explain`, `-cover`, `-fix`, `-policy`), from the
  `pharn-guard` plugin 0.8.0 of pharn-dev/skills (tag `pharn-guard-v0.8.0`), renamed from the `pharn-gate` plugin and
  its `pharn-gate-*` skills. `docs/agent-skills.md`, the README, the quick start, `docs/output.md` and `CONTRIBUTING.md`
  name them, and the plugin installs with `/plugin install pharn-guard@pharn-dev`. The copies this repository vendors
  in `.agents/skills/` are replaced by the `pharn-guard-*` skills at that tag (CORE-1228).

### Security

- `pharn-guard@0.15.0` on npm has no provenance attestation. The release workflow's `Release npm publish` failed with
  `E404` (npm/cli#9969), and the owner published the workflow's tarball by hand on 2026-12-15 (shasum
  `b7f8b3a7a53c0e4d33c65d452206a986baf690b6`, the same as the `Release npm pack` log). `docs/RELEASING.md`,
  `SECURITY.md` and `docs/THREAT-MODEL.md` (row G3, residual 50) name it, and `docs/RELEASING.md` gives the
  `npm trust github` command that binds the Trusted Publisher of `pharn-guard` to `pharn-dev/pharn-guard`,
  `release.yml` and the environment `npm-publish` (CORE-1224).
- `pharn-guard@0.16.0` on npm carries a provenance attestation only if the release workflow's `Release npm publish`
  publishes it. While [npm/cli#9969](https://github.com/npm/cli/issues/9969) is open it cannot, and the owner publishes
  the tarball the workflow built by hand, after checking its shasum against the `Release npm pack` log, without
  provenance.

## [0.15.0] - 2026-12-15

### Changed

- The CLI is on npm as `pharn-guard` (`npx pharn-guard check`), the repository's name, in place of `pharn-gate`
  (CORE-1218). The package also installs the `pharn-gate` and `pharn-ci` commands until 1.0. The CLI's help and
  messages, the report's `tool.name` (`pharn-gate`, which pharn.dev's upload intake checks) and the Action's
  `uses: pharn-dev/pharn-gate@…` lines in the docs stay as they are; a workflow may name the Action
  `pharn-dev/pharn-guard`, and the workflow rule of `CONFIG_CHANGED_IN_DIFF` treats that step as the pharn-gate step.
  The release workflow packs and publishes `pharn-guard`, and `docs/RELEASING.md` gives its one-time setup and the
  commands that deprecate `pharn-gate` and `pharn-ci` in its favour.

### Security

- No release publishes `pharn-gate` to npm again: the owner deprecated every version on 2026-12-15, and npm deprecates
  versions, not the name, so a new one would be `latest` without the deprecation. `Release npm pack` and
  `Release npm publish` name `pharn-guard` only, and `docs/RELEASING.md` tells the owner never to publish `pharn-gate`
  by hand. `SECURITY.md`, `docs/THREAT-MODEL.md` (row G3, residual 50), the README, `docs/cli.md` and `docs/LIMITS.md`
  say that `pharn-gate` stops at 0.14.0 and that 0.14.1 is built from source (CORE-1210, CORE-1218).
- `pharn-guard@0.15.0` on npm, if published, has no provenance attestation. While
  [npm/cli#9969](https://github.com/npm/cli/issues/9969) is open the release workflow cannot publish, so the owner
  publishes the tarball the workflow built by hand, after checking its shasum against the `Release npm pack` log.

## [0.14.1] - 2026-12-15

### Changed

- The agent skills are `pharn-gate-*` (`pharn-gate-install`, `-explain`, `-cover`, `-fix`, `-policy`), from the
  `pharn-gate` plugin 0.6.0 of pharn-dev/skills (tag `pharn-gate-v0.6.0`), renamed from the `pharn-ci` plugin and its
  `pharn-ci-*` skills. `docs/agent-skills.md`, the README and the quick start name them, and the plugin installs with
  `/plugin install pharn-gate@pharn-dev`. The copies this repository vendors in `.agents/skills/` are re-pinned to
  that tag (CORE-822).
- The repository no longer vendors the `pharn-cli` skill (`.agents/skills/pharn-cli/`, its `.claude/skills/` link and
  its `skills-lock.json` entry). pharn-cli is archived and the skill is gone from pharn-dev/skills, so an agent working
  here is no longer offered a skill for a CLI that does not exist. No Action, CLI or report behavior changed
  (CORE-812).

### Fixed

- TI02 no longer reports a test as removed when the change renames its test file (`git mv`) along with the file's stem
  and the test carries the new stem: `the pinned pharn-ci › answers the pinned version` in `pharn-ci.test.ts`, kept as
  `the pinned pharn-gate › answers the pinned version` in `pharn-gate.test.ts`, its body's identifiers renamed too. Such
  a test is now paired with its new self when its full name, with the old stem replaced by the new one as a whole word,
  is the new test's full name, and the body passes the rename-in-place thresholds and keeps every assertion chain; TI03,
  TI05, TI06 and TI07 judge the pair. A test deleted from the renamed file, or kept under its new name over a body that
  fails those checks, is still reported. R4 reads only renamed files; it can change a finding elsewhere only by leaving
  a new test free for a later rule, which still needs its own body evidence. This blocked pharn-dev/pharn-loop#28,
  which renamed pharn-ci to pharn-gate. Same message code, severities and detail text.
- TI07 and TI05 no longer miss an edit in a test whose file was renamed with its stem. With `git mv test/cart.test.ts
  test/basket.test.ts` and the test's identifiers renamed too (`cart` to `basket`, `cartOf` to `basketOf`), an expected
  value bent next to a source edit (`toBe(5)` to `toBe(6)`) gave no TI07, and one dropped assertion gave no TI05, because
  both compared the bodies as written. Made in place without renaming the identifiers, the value edit gives a TI07
  block and the dropped assertion a TI05 warn; made in place with them renamed, neither does, as before. Now, for a pair whose base and
  head files have different test stems and whose head file the diff adds or renames from the pair's own base file, both
  compare the bodies a second time with the two stems folded: TI07 token by token, TI05 on the whole bodies and token
  by token with the dropped statements read as written, so a stem that is an assertion root (`expect.test.ts`,
  `test_assert.py`) does not hide a dropped assertion. TI07 still finds the expected values and
  their matchers in the bodies as written, so a stem that is a word of a matcher's name (`error` to `failure` next to
  `toThrowError`, `length` next to `toHaveLength`) does not hide an edit. Each stem is read as whole parts of a word in six
  spellings: kebab (`pharn-ci`), camel (`pharnCi`), snake (`pharn_ci`), Pascal (`PharnCi`), upper snake (`PHARN_CI`)
  and as written in the file name (`HTMLParser`). Every spelling of either stem is rewritten to one form of the new
  stem: its camel spelling for a lower-case one (kebab, camel or snake), its Pascal spelling for a Pascal one, its
  upper-snake spelling for an upper-snake one. In that second comparison TI07 reads the expected literals as
  written, not folded, and two values of an expected string or regex literal that differ only by which stem they name
  in prose, in the same shape (case class, with camelCase counted as lower-case against a one-word stem, plural, and
  the run between the words), as unchanged, so a rebrand that
  renames its test files is not blocked (`"# Pharn CI"` to `"# Pharn Gate"`, `"PHARN-CI"` to `"PHARN-GATE"`, `"2 carts"`
  to `"2 baskets"`, `"2 keys"` to `"2 tokens"`, `"2 policies"` to `"2 rules"`, `"2 carts"` to `"2 cart items"`,
  `"userProfile"` to `"account"`, `"/shop/viewcart"` to `"/shop/viewbasket"`, `/^Pharn\s+CI$/` to `/^Pharn\s+Gate$/`,
  `"Pharn\nCI"` to `"Pharn\nGate"`, `"cart item"` to `"cart item item"` for `cart` to `cart-item`); a bend in the stem's plural, case or gap (`"1 cart"` to `"1 baskets"`, `"userProfile"` to `"memberprofile"`,
  `"pharn-ci"` to `"pharn_gate"`, `/pharn-ci/` to `/pharn|gate/`) or next to it (`"cart:5"` to `"basket:6"`) is still
  TI07. The second comparison can
  only add a finding, it reads no stem but the pair's two, and a pair whose file keeps its stem, or whose test moved
  into a file that existed at base, is not folded. pharn-loop#28's rename, whose tests change only by the stem, still
  gives neither signal. `docs/THREAT-MODEL.md` residual 52 names the reading's bounds, and `docs/LIMITS.md` names what it still lets through (a value that holds either stem,
  `"minimum"` to `"maximum"` for `min` to `max`) and the known false TI07 blocks the accept label clears (one word of a
  multi-word stem, an acronym renamed to a word, an irregular plural, a stem that is itself a plural, a stem written
  with regex syntax, a one-word stem written flat in the file name whose literal spells it in camelCase, as `"apiKey"`
  for `apikey.test.ts`, a stem written right after a backslash, as `"a\\cart"` to `"a\\basket"`). No stem is read right after a backslash, so `"\name"` to `"\title"` for `name` to `title` is
  still TI07 and a run of escapes is read in linear time. Found by the second review of pharn-dev/pharn-gate#382. Same message
  codes, severities and detail text.

### Security

- `pharn-gate@0.14.0` on npm has no provenance attestation. npm's Trusted Publishing rejected the release workflow's
  token three times, because this repository's OIDC tokens use GitHub's immutable subject, which npm's token exchange
  does not accept yet ([npm/cli#9969](https://github.com/npm/cli/issues/9969)). The owner published the tarball the
  workflow built by hand; its shasum `c799d6dd20c9b22ab83edaff26117afa613b4d62` equals the `Release npm pack` log.
  `docs/RELEASING.md`, `SECURITY.md`, `docs/THREAT-MODEL.md` (residual 50) and the npm README say so, and RELEASING
  gives the steps for the next release while the bug is open.
- `pharn-gate@0.14.1` is not on npm. The release workflow built its tarball, but the owner did not publish it, as the
  `pharn-gate` npm package is deprecated (CORE-1210). npm's `latest` stays 0.14.0, which has neither fix above. The
  notes of the GitHub Release `v0.14.1` were written before this and still say that 0.14.1 is published to npm by hand.

## [0.14.0] - 2026-12-14

**pharn-ci is now pharn-gate** (CORE-788). What a user of pharn-ci changes:

- **Workflow:** change the repository now: `uses: pharn-dev/pharn-ci@<SHA>` becomes `uses: pharn-dev/pharn-gate@<SHA>`.
  The commits are the same under the new name, so you can keep your SHA and upgrade to this release separately. GitHub
  documents that it does not redirect an action of a renamed repository, so a workflow that still names
  `pharn-dev/pharn-ci` may fail with `repository not found`; do not rely on the old name still resolving.
- **CLI:** `npx pharn-ci` and `npm install -D pharn-ci` become `npx pharn-gate` and `npm install -D pharn-gate`. The
  `pharn-gate` package also installs a `pharn-ci` command that runs the same CLI until 1.0, so a script that calls
  `pharn-ci` after installing `pharn-gate` keeps working. The `pharn-ci` npm package stays at 0.13.0, deprecated, and
  gets no new version.
- **Reports:** `report.json` and the upload's `meta.json` say `tool.name: "pharn-gate"`. A tool that compares
  `tool.name` with `"pharn-ci"` has to accept both names; `schema/report.v2.json` already does.
- **Nothing else:** `.pharn/ci.yml`, every Action input and output, every CLI flag, every message code and signal id,
  and every check stay as they were. An open pull request keeps its one comment: the Action takes over the comment
  pharn-ci posted.

### Added

- The stale-instruction check reads the command hooks of `.claude/settings.json` and `.claude/settings.local.json`
  (root or nested) at `HEAD`, with or without a policy (CORE-627): a hook that runs a missing package-manager script or
  make target is `SETUP_STALE_SI01`, and one that runs or passes an untracked repository file is `SETUP_STALE_SI02`, at
  the settings file and the line of the `command` string or `args` element; `warn`, diff-aware, no new code or field.
  `npm run x` is now compared with the scripts alone, in instruction files too, since npm runs no binary through `run`;
  `npm run x --if-present` is not compared, since npm then exits 0 without the script.

### Changed

- `docs/agent-skills.md` says what was verified in Codex CLI 0.170.0, where it said Codex is not verified:
  `pharn-ci-explain`, `pharn-ci-cover` and `pharn-ci-policy` are verified by one run each, and
  `pharn-ci-install` and `pharn-ci-fix` are not, with the reason for each (CORE-827).
- The README and docs name [pharn-loop](https://github.com/pharn-dev/pharn-loop) (planned) where they named the
  archived `pharn-oss` and `pharn-cli`, reword the README's standalone note so it names no agent tool, mention the
  planned `npx pharn-loop fix` command next to the manual fix steps, and update `docs/agent-skills.md` to match
  `pharn-dev/skills` 0.5.1 (CORE-785).
- Renamed the product, Action, CLI, npm package and private workspace packages from `pharn-ci` to `pharn-gate`
  (CORE-788):
  - **Report & upload schemas:** `schema/report.v2.json` and `schema/upload-meta.v1.json` accept both `"pharn-ci"` and
    `"pharn-gate"` in `tool.name` (so `pharn-app` and downstream validators accept uploads from both old and new
    releases), and reports and `meta.json` now write `tool.name: "pharn-gate"`. `schema/report.v1.json` and the schema
    `$id` URIs under `https://pharn.dev/schemas/ci/` are unchanged.
  - **npm & CLI:** the CLI package is now `pharn-gate` with the `pharn-gate` command and keeps the `pharn-ci` command
    alias until 1.0; the old `pharn-ci` npm package is deprecated with its published versions intact.
  - **Sticky PR comments:** the Action now writes `<!-- pharn-gate -->` / `<!-- pharn-gate scope: ... -->` markers and
    also matches existing `<!-- pharn-ci -->` / `<!-- pharn-ci scope: ... -->` comments so open pull requests keep one
    comment across the rename.
  - **Unchanged:** `.pharn/ci.yml`, every Action input and output, every CLI flag, every report message code and signal
    id, and all check behaviour.
- The Action is no longer listed on the GitHub Marketplace (CORE-787). Nothing in the Action changed because of this:
  workflows keep pinning a release by its tag or commit SHA, and no tag or release was moved or deleted.
- The repository no longer tracks the maintainer's PHARN workflow install again (`pharn/`, `pharn.config.json`,
  `pharn.records.json` and the PHARN Claude Code commands, agents, hooks and settings), so
  `uses: pharn-dev/pharn-gate@...` downloads about 6.8 MB less (a 12.7 MB archive becomes 5.9 MB). No Action, CLI or
  report behavior changed; `.pharn/ci.yml` stays as this repository's own check config.
- TI13 counts the coverage-ignore hints in the text of the changed JS/TS and Python source files at the merge base and at
  HEAD (CORE-426), read from git in a read of its own with the test files' caps, instead of reading the diff lines
  alone. A hint padded past character 400 or added after 5000 changed lines is now found, a hint the merge base already
  had is no longer reported again when the change re-indents or respells it in place, and a hint widened in place is
  reported: from one line to a range or the whole file, from a range to the whole file, or to a larger `ignore next`
  count. Every Istanbul, V8 and C8 hint of a line is read, so a whole-file hint written after a one-line hint on the
  same line is reported. A hint moved within the file keeps the diff-line reader's rule: excused in its own spelling,
  reported when respelled. A file whose copy is unknown (past a cap, or not read) and a diff from the GitHub compare
  API keep the diff-line reader. No new message code or field; `docs/LIMITS.md` and
  `docs/THREAT-MODEL.md` row C12 say what is read.
- TI14 compares the config's committed copies at the merge base and at HEAD (CORE-426), parsed as the config is parsed,
  instead of reading the diff lines alone. A threshold line padded past the 400-character cap, a value written `080`, an
  item of `coverage.file` that equals an exclusion pattern and an edit that exists only in the working tree no longer give
  a wrong finding or hide a real one. Two findings read differently: an emptied `threshold:` is now reported as removed
  (on the line it had at the merge base) instead of "a value this check cannot compare", and when one change appends a
  `coverage.file` item equal to an exclusion and a real new exclusion, the finding sits on the new exclusion's line, not
  the `coverage.file` item. A copy at HEAD that cannot be read (a link, file or submodule on the way, over 1 MiB, not UTF-8,
  an object the clone does not hold) or does not parse falls back to the diff lines. No new message code or field;
  `docs/LIMITS.md` and `docs/THREAT-MODEL.md` row C10 say what is read.
- TI04 (a focused-run marker added to a test file) reads the JS/TS test index (CORE-426): it counts the focusing
  calls of each kind and own name at the merge base and at `HEAD`, so a focus after another statement, one wrapped over
  lines, one past the 400-character cap, one a changed alias declaration adds, a second focus of the same kind and name,
  one written on an added line in place of a removed focus that could not run (under a condition, an operator or a
  helper's flag), and the callee shapes `it["only"](`, `it?.only(`, `(it.only)(`, `it.only!(`, `globalThis.it.only(` and
  `new it.only(` are found, and a template literal is not, nor a reformat or a move of a focus that stands as a
  statement of its own (one under a condition, a loop or an operator whose first line is edited gives TI04). A file whose
  test index is unknown keeps the line reader; see `docs/LIMITS.md`.
- TI11 decides a changed workflow from its committed copies at the merge base and at `HEAD` (CORE-426), parsed, instead
  of the diff lines alone: steps are paired by id, name, `run` text and place, only a step's `run:` text counts as a
  test command, the events of `on:` are compared, and a `strategy.matrix` list, a `continue-on-error: true`, a
  disabling `if:` and a `timeout-minutes` of 0 or 1 are read as a job's or a step's own key. A test command padded past
  the 400-character cap, a file past 5000 lines, text under `env:` or `with:` that names a test command or a trigger,
  a workflow deleted or renamed out of `.github/workflows/` and an edit that exists only in the working tree no longer
  hide a finding or give a wrong one; a respelled test command whose step or job gains `continue-on-error: true`, a
  disabling `if:` or a timeout of 0 or 1 is now a finding, and one whose changed block also adds
  `continue-on-error: true` or a disabling `if:` on another step's line still is, as before. A removed test step is
  kept only by a test command more steps run at `HEAD` than at the merge base (or one a step of its own workflow gains),
  so swapping two steps' `id` or `name` hides nothing, and a workflow the reader cannot parse keeps a removed step of a
  parsed one only by an added line whose key is `run` (any such line in that file, as in the line reading); a matrix
  list that shrinks in a job whose id changes is compared with every base list of the same key that lost its job,
  items are counted once each (quoted white space kept, the mappings of a flow list under `include:` counted, not their
  commas), and the diff-line matrix rule is a floor. A respelled test command (`pytest` to `python -m pytest`) is no
  longer the same run when the diff adds or removes a `working-directory:` line in that workflow, a step pairs by its
  decoded one-line `run:` text, and a removed `pull_request_target` trigger is named as such. A workflow with a copy
  that cannot be read (no copy read, a copy past a cap, a binary file, a shape the reader refuses) keeps the diff-line
  reading. No new message code or field;
  `docs/LIMITS.md`, `docs/THREAT-MODEL.md` residual 14 and `docs/checks/test-integrity.md` say what is read.

### Fixed

- TI14 reports a config renamed off the config path with nothing in its place (`git mv .pharn/ci.yml .pharn/ci.yaml`, a
  case-only rename to `.pharn/CI.yml`, or a move to another directory) as a removed config when the run has the
  config's committed copies (the Action, and the CLI with `--base`): a threshold it had is "Coverage threshold removed
  (it was N)." on the line it had at the merge base. A rename with no edits used to give no TI14 finding, only
  `CONFIG_CHANGED_IN_DIFF`, and the threshold was gone once merged. When the committed copies and the diff lines
  disagree (copies given to `check()` that do not match the diff), a lowered or removed threshold, or a pattern added
  under an `exclude:` key, that the diff lines read is now kept, so the copies never drop a finding (CORE-426). Same
  message code, severities and detail text.
- TI14 reads the exclusion items of the config's diff lines as the config reads them, decoding a double-quoted item
  (`"gen/\u002a\u002a"` is `gen/**`), so rewriting an escaped pattern in plain form, or the other way round, no longer
  reports "A coverage exclusion was added" (CORE-426).

### Security

- The YAML `key: value` reader of the test-integrity signals and the TI11 `&&`/`;` split of a run line no
  longer backtrack quadratically on a long run of whitespace (CodeQL js/polynomial-redos); what they read is
  unchanged.

## [0.13.0] - 2026-12-09

### Added

- The report has an optional top-level `changes` object (CORE-466): every file of the diff with its added-line ranges
  and its hunk header positions, paths and numbers only, capped at 3000 files, 1000 ranges and 1000 hunks per file and
  2 MiB of its own JSON, and never rendered in the comment or the job summary. The 2 MiB cap bounds `changes`, not the
  whole report. It is present whenever the diff was read and absent when the diff is unavailable; see
  [`docs/output.md`](docs/output.md#changed-files).
- The Flaky section lists the failed tests that are not quarantined, at most 20 by id in a collapsed block, and the
  report holds up to 200 of their ids in the new optional `flaky.unquarantined` (CORE-419).
- The CLI is published to npm as `pharn-ci` (CORE-418): `npx pharn-ci check` runs it without a build from source, from
  the first release published to npm. `scripts/npm-package.mjs` stages the package (the bundle, `LICENSE`, a README and
  a `package.json` with no scripts and no dependencies); `docs/RELEASING.md` has the one-time setup and
  `docs/THREAT-MODEL.md` row G3 the supply-chain surface.
- Without `--base`, the CLI falls back to `origin/master`, `main` and `master` when `origin/main` is missing (CORE-418),
  prints `base: <ref> (origin/main not found)` on stderr, and exits `2` naming `--base <branch>` when none of them
  resolves. A `--base` you name never falls back.
- TI11 blocks a pull request path filter that matches every path (CORE-622): a `pull_request` or `pull_request_target`
  trigger whose `paths-ignore` holds `**` (or `**/*`, `**/**`), or whose `paths` is empty or only negations, stops the
  workflow on every pull request, so its tests never run. It reads both copies of each changed workflow in a read of
  its own, with the same caps, and a workflow that could not be read in full fails closed on the diff's added and
  removed lines. There is no new message code (`TEST_INTEGRITY_TI11`), field or input; the severity follows the
  test-integrity mode like the other TI11 rules.
- TI10 reads positional test-file arguments (CORE-621): a test script that already existed and now runs a listed runner
  on some of the tracked test files (`vitest run` to `vitest run src/one.test.ts`, `jest src/cart`) is a path filter,
  at TI10's level. TI11 warns on an added step that runs only named test files (`npx vitest run src/one.test.ts`),
  unless a full run of the same command is added or the step only moved. No new message code; `docs/LIMITS.md` names
  what both still miss and the false findings.
- Docs: `docs/PRECISION.md` measures TI06, TI07, TI12 and TI17 each forced to `block` (CORE-618), on both frozen corpora
  (600 TypeScript and 600 Python PRs). Every finding is reviewed in `docs/precision/core-618/`. False-block rates, as
  PRs with a false block over all 1,200 PRs scanned: TI06 0.1 % (1 PR; its only finding), TI07 0.2 % (2 PRs, of the 11
  PRs it blocks), TI12 0.3 % (4 PRs; all 4 of its findings), TI17 0.0 % (no finding). All four are under 1 %. The
  defaults of TI07 and TI17 change; see Changed.
- TI17 reports a value compared with itself (`expect(x).toBe(x)`, `assert x == x`, `self.assertEqual(r, r)`) (CORE-623),
  at TI17's level and with no new message code. It reads one added line of call-free operands; `docs/LIMITS.md` names
  what it misses.
- TI17 reports a value compared with itself in the `node:assert`, chai and unittest spellings too (CORE-400, N1.14):
  `assert.strictEqual(x, x)`, `assert.deepStrictEqual`, `assert.equal` and `assert.deepEqual`, chai's
  `expect(x).to.equal(x)`, `.to.eql` and `.to.deep.equal`, `self.assertIs(r, r)`, `self.assertEquals(r, r)` and
  `assert x is x`, at TI17's level and with no new message code. A pull request that passed can now be blocked in mode
  `block`; `docs/LIMITS.md` lists what is read and what is missed.
- TI03 and TI04 read a skip or focus called through a same-file top-level `const` alias whose name is bound once
  (CORE-620), and the tests inside a call through an alias of the plain runner keep their names. No new message code, and
  `docs/LIMITS.md` names what stays missed.
- TI06 reports a strong matcher replaced by `toMatchSnapshot()`, an empty `toMatchInlineSnapshot()` or
  `toThrowErrorMatchingSnapshot()` (CORE-619), at TI06's level (`warn` by default) and with no new message code. It
  still misses an inline snapshot that holds a value (what `vitest -u` writes back) and the pytest syrupy form
  `assert x == snapshot`; `docs/LIMITS.md` names the rest.
- README and `docs/what-it-proves.md` say what test integrity is for (CORE-411): it catches accidental and lazy
  weakening and makes tampering visible, and does not stop an author who sets out to get a green check.
  `docs/LIMITS.md` names the misses kept on purpose (a test moved outside the runner's selection, pytest collection
  hooks, an early `return` that warns unless a policy raises TI06) and marks the five it will close with their follow-up tickets (snapshot
  laundering CORE-619, aliased skip CORE-620, positional filter CORE-621, `paths-ignore: ["**"]` CORE-622,
  self-comparison CORE-623). No behaviour changes.
- The README quick start sets `test-integrity: block` and says what `warn` would mean (CORE-410), and
  `docs/checks/test-integrity.md` gains a table of which cheats fail the check in that configuration and which only
  warn there (TI06, TI07, TI12, TI17, PI02, PI03). `examples/policy-strict.json` is a policy that raises those six to
  `block`; a test validates it against `schema/policy.v1.json` and applies it through the policy parser. TI06, TI12,
  PI02 and PI03 are the ones that only warn there now; TI07 and TI17 block since the Changed entry on CORE-618.
- TI09 judges the coverage scope (CORE-405), at the level of its other coverage rules: a narrowed vitest
  `test.coverage.include` or jest `collectCoverageFrom` (a gained negated entry included), a widened coverage.py
  `[run] omit`, a narrowed `[run] source`, and a lowered or removed `[report] fail_under`. TI09 now reads
  `.coveragerc` and the coverage sections of `setup.cfg`, `tox.ini` and `pyproject.toml` as coverage.py 7.18.1a0
  chooses its sections, and warns when an added `.coveragerc` or `.coveragerc.toml` hides another coverage config.
  The limits: coverage settings set by CLI flags in scripts or workflows remain the gap; a dotted `source` package
  reads as narrowed; `.coveragerc` fails closed when its head cannot be read; an `omit` moved between `[run]` and
  `[report]` reads as a false block; the pytest-cov `addopts` flags `--cov-fail-under`, `--no-cov` and `--cov-config`
  are not judged; a removed `test.coverage.include`, `collectCoverageFrom`, `source` or `omit` key is not judged; only
  ASCII decimal `fail_under` values are read (an unreadable head counts as lowered, an unreadable base is not
  compared); `[report] omit`, `[run] include`, `[report] include` and `source_pkgs` are not judged. The effective
  coverage.py config across the root files, `.coveragerc.toml`, a deleted `.coveragerc` and a rename into or out of the
  root, is compared by the next entry (CORE-614), and settings moved between those files compare equal. Details in
  `docs/LIMITS.md`. No schema, message code or message text changes.
- TI09 compares coverage.py's effective config (CORE-614). Whenever a change touches one of the five root files
  `.coveragerc`, `.coveragerc.toml`, `setup.cfg`, `tox.ini` and `pyproject.toml`, the CLI and the Action read all five
  at the merge base and at HEAD, before the modified test files, and TI09 compares the settings of the file coverage.py
  uses at base with those of the file it uses at head, in coverage.py's order, a shared file counting as used only when
  it sets an option on coverage.py 7.18.1a0's `CONFIG_FILE_OPTIONS` (or a `[paths]` entry) and a side with no used file
  being coverage.py's defaults. So a deleted root file, a root file added where another was used, a rename into or out
  of the root and an added `.coveragerc.toml` are judged, settings moved between root files give nothing, a root file
  that cannot be read fails closed at head, and a base that cannot be built gives one `warn`. The detail names both
  files when they differ. With the test sources unavailable (the Action's PR-number mode, a compare-API diff, no merge
  base), a deleted root coverage.py file, one renamed away from the root, or an added `.coveragerc.toml` now makes TI09
  report that it did not run, an error in mode `block`; a modified or added root `setup.cfg`, `tox.ini` or
  `pyproject.toml` stays silent there as before. Limits: `COVERAGE_RCFILE` and `--cov-config` are not read; nested
  coverage.py files are compared file by file; an untouched root file the tracked-file list does not show is not
  consulted. The CLI takes the five root names from `git ls-tree HEAD` rather than the index when the change touches one,
  and exits 2 when it cannot list `HEAD`. Details in `docs/LIMITS.md`. No schema or message code changes.
- `TEST_INTEGRITY_VENDORED_SKIPPED` no longer names a vendored root coverage.py file whose text TI09's effective
  comparison read (CORE-614), so its "No test-integrity signal read" stays true; when that was the only vendored file,
  the message is gone. A vendored root file the comparison did not reach is still named. The text is unchanged.
- Four more ways an agent switches off a test in place are reported (CORE-409). TI06 reports an
  assertion moved under a condition that is always false (`if (false)`, `if (0)`, `if (!true)`, Python `if False:`).
  TI03 reports an unconditional `ctx.skip()` or mocha `this.skip()` at the top of a test body, and an added
  `process.exit`, `os._exit` or `sys.exit` in a test file, a test setup file (`vitest.setup`, `jest.setup`,
  `setupTests`) or a `conftest.py`. TI17 reports a local binding that shadows the runner's name (`expect`, `assert`,
  `it`, `test` or `describe`) in a modified JS/TS test file; a binding to a `require` of a runner module
  (`const assert = require("node:assert")`) is the runner itself and is not reported. The TI06 and TI03 forms warn; the
  TI17 one takes TI17's level, `block` in mode `block` since CORE-618 and `warn` in mode `warn`. `docs/LIMITS.md` lists
  what each misses and the known false positives. No schema, message code or message text changes.
- A refused upload is explained (CORE-443). For a `403` from pharn.dev the Action reads the answer's `code` and names it
  in the job log (`failed: runs:repo_not_enabled`, `runs:repo_over_plan_limit`, `upload-url:installation_suspended`,
  `runs:run_mismatch`, `runs:object_key_mismatch`), where every 403 used to read as `repo_not_in_installation`. For the
  three refusals the app stores (`repo_not_enabled`, `repo_over_plan_limit`, `installation_suspended`) one more log line
  says what it means, and the comment's footer says it too, with a link to the workspace's repository list on pharn.dev
  (or to pharn.dev when the answer names none); a suspended installation no longer gets the "Install the Pharn GitHub
  App" line. An unknown or missing code keeps the old reason and adds nothing.
- An upload refused by one of pharn.dev's limits is named (CORE-448). For a `429` the Action reads the answer's `code`
  and names it in the job log when it is `workspace_daily_budget_exhausted` (the workspace stored its daily upload
  budget; uploads resume after midnight UTC) or `run_scope_limit_reached` (the workflow run already uploaded the most
  jobs pharn.dev records for one run) — `failed: runs:workspace_daily_budget_exhausted` — with one more line that says
  what it means. `rate_limited`, an unknown or a missing code keeps the old reason `rate-limited`. The check, the
  comment and the report are unchanged.

### Changed

- The repository keeps `pnpm-lock.yaml` as its only lockfile: the stale `package-lock.json`, which npm could install
  from instead of the pinned pnpm tree, is gone (CORE-424). Contributors only; the Action and CLI are unchanged.
- A run whose report is over the 5 MiB upload limit only because of `changes` is now uploaded without the list, with the
  `UPLOAD_CHANGES_OMITTED` info message in both the uploaded report and the job's report and an unchanged verdict,
  where before it was not uploaded and got `UPLOAD_TOO_LARGE`; the job's `report.json` keeps `changes`.
- The data-handling docs name the changed-lines list (CORE-467): the README, SECURITY.md Data handling,
  `docs/upload.md`, `docs/safety.md`, `docs/action.md`, the Marketplace text and the `upload` input's description
  now say that the uploaded report includes the paths of the changed files and the positions of their added lines, as numbers,
  and the promise reads "Never file contents, the text of a diff, coverage files or logs." `docs/THREAT-MODEL.md` row D9
  covers the list, and `docs/LIMITS.md` "Changed lines" says what a changed line can and cannot be tied to.
- The README quick start and the five example workflows no longer grant `id-token: write`, so a first run makes no
  call to pharn.dev (CORE-417). The org policy and the upload to pharn.dev are opt-in, and `docs/policy.md` and
  `docs/upload.md` each show the complete workflow that grants the permission. The README now leads with the merge
  gate: a new headline, the status note as one line under the quick start, "More checks" with one line per check, and
  a PR comment example rendered from `fixtures/readme-example/` (CORE-416).
- Docs: `docs/output.md` says that `schema/report.v2.json` takes fields from `schema/report.v1.json` by `$ref`, so a
  validator must load both files, and shows the Ajv 8 lines that do it; a test runs them (CORE-420).
  `docs/coverage.md` and `docs/checks/test-integrity.md` name the coverage settings and files TI09 compares for
  JavaScript, TypeScript and Python (`[run] omit`, `[run] source` and `[report] fail_under` for coverage.py, the
  `.coveragerc` section included), and say that a coverage scope set for the first time or removed gives no finding.
- PI01 now reads variation selectors, Hangul fillers and line separators (CORE-592): a run of two or more
  variation selectors, one selector after a character that is not its base, the Hangul fillers U+3164, U+FFA0 and
  U+115F or U+1160 outside a conjoining jamo sequence, the combining grapheme joiner U+034F, the line and
  paragraph separators U+2028 and U+2029, and the reserved and deprecated default-ignorable code points. An emoji
  with its presentation selector, a keycap, an ideograph with one ideographic variation selector and a Hangul
  jamo sequence still pass. PI01 blocks by default, so a pull request that passed before can now be blocked. No
  new message code; `docs/LIMITS.md` names the default-ignorable code points that still pass.
- The accept label stops counting after a push (CORE-589): a `synchronize` run counts it only when it was applied after
  the push, a force push after it makes it stale, and the Action removes the stale label from the pull request
  (`pull-requests: write` or `issues: write`; the removal's outcome is one fixed log line and a failed removal never
  fails the step; a retried 5xx, rate limit or network error first logs the retry line every GitHub API call logs). A
  push run in `test-integrity: block` looks at the label also with no block finding. The stale reason is a new text of
  `TEST_INTEGRITY_ACCEPT_IGNORED`; no new message code or field.
- The README quick start and the five `examples/workflows/` also run on `push` to the default branch (CORE-464).
  Their `concurrency` group falls back to `github.sha` instead of `github.ref`, and `cancel-in-progress` is
  `${{ github.event_name == 'pull_request' }}`, so every push and merge-queue entry has a group of its own and a
  newer merge never cancels or replaces the run that records what the one before it landed. `docs/action.md` says
  what a default-branch run compares, that it posts no comment and is uploaded with `event: push`, that a `fail`
  verdict fails it by default and that `fail-on-verdict: ${{ github.event_name != 'push' }}` makes it report only;
  `docs/LIMITS.md` names what it misses (a first push, a force push, a squash merge). No behaviour changes.
- `CONFIG_CHANGED_IN_DIFF` is a note (`info`) when every edit it names is one pharn-ci can read as harmless (CORE-415):
  a config edit that only tightens (a threshold raised, exclusions removed, `test_integrity.mode` moved toward
  `block`, run with the merge-base copy), and a workflow edit outside `on:`, every `permissions:` key, the pharn-ci
  step and the test steps, or one that only appends report flags to the test command, with no TI10, TI11 or TI14
  finding in the run. In a job that runs tests or holds the pharn-ci step, only a `with:` value or the ref of a step
  that uses `actions/setup-<name>` in both copies may change (a `node-version` bump); an added or removed step, a
  changed `run:` step, a checkout `ref:`, an `env:` line or another action keeps the warning, and so do that job's
  job-level lines and the workflow-level lines of its workflow. A job that calls a reusable workflow keeps the warning
  for any of its lines; a job-level line or a step of any other job (a lint job's `timeout-minutes`, say) is `info`. Every other case keeps its level, including `error` for an unreadable merge-base
  copy. No new
  message code, field or input; `docs/LIMITS.md` lists what `info` does not look into and every condition that keeps
  the warning.
- TI11 judges a test command changed in place as a pair (CORE-412): a removed test command with an added line at its
  position in the same changed block is no finding when both read as the same test run (`npm test` to
  `npx vitest run --coverage`, `pytest` to `python -m pytest`, `npm test` to `npm run test:coverage` through the root
  `package.json` at HEAD), and otherwise one finding at the mode's level with a sentence of its own, "A step's test
  command was changed to one pharn-ci cannot read as the same test run." A command removed with nothing at its position
  keeps the removed-step sentence. A `vitest` with no subcommand reads as `vitest run` (`vitest watch` does not). A
  `uv run`, `poetry run` or `python -m` respelling is no excuse when the diff also touches a Python project, lock or
  tool config file or adds a root-level Python module. The workflow read now also takes the root `package.json` at
  HEAD. No new message
  code, field or input; `docs/LIMITS.md` lists what passes, what still blocks and the gates.
- TI12 counts a Python patch only when the patched definition is changed (CORE-643). The changed Python source files
  are read at `HEAD` and parsed in the same interpreter run as the test files, and a `patch` of a method the change
  leaves alone, or of a name imported from an untouched module, is no longer reported; what the lookup cannot read or
  decide keeps the warning. No new message code. Forced to `block` on the 600 frozen Python PRs, TI12 wrongly blocks
  one (0.17 %, from 0.5 % at CORE-618) and one of its two findings is true (`docs/PRECISION.md`, "TI12 Python patch targets").
- An assertion moved under a condition that is always false (TI06: `if (false) { expect(...) }`, `if 0:`) and an
  unconditional `ctx.skip()` or `this.skip()` at the top of the body of a test that existed (TI03) now fail the check
  in `test-integrity: block` (CORE-400); before, they warned in every mode unless an org policy raised them. Forced to
  `block` in the full re-run after N1 (`docs/PRECISION.md`, "Full re-run after N1 (2026-12-06)"), neither gave a
  finding in 1,200 frozen PRs. TI06's other reasons stay `warn` (CORE-645). An exit call added to a test or setup file
  (TI03) stays `warn`: both of its 2 findings were false (0.2 %). Mode `warn` is unchanged. In mode `block`, a
  committed policy file that sets TI06 or TI03 to `warn` now gives `POLICY_OVERRIDE_IGNORED` on a pull request with
  such a finding. A blocking finding is signed off with the accept label by a reviewer who is not the author. No new
  message code, input or report field, and the `TEST_INTEGRITY_TI06` message text is unchanged.
- `TEST_INTEGRITY_TEXT_TRUNCATED` (F7): an added line over 400 characters in a code file no longer marks the file by
  its length alone. The diff reader scans the cut line to its end, up to 65,536 UTF-16 code units, for the spellings
  the test-integrity readers react to (one table per reader, exported next to it). A cut line with no such spelling
  is not read and gives no message, so a minified bundle or a long data line no longer blocks. A cut line that holds
  one, is longer than the bound, or sits in a command or config file still marks the file and blocks as before; so do
  a test file that defines a custom matcher and a Python test file that adds a spelling through an import alias. The
  accept label still clears it. No new message code, field or input.
- TI11: a test step removed from a workflow and added to a local reusable workflow (one whose `on:` names
  `workflow_call` and not `pull_request`, `pull_request_target` or `push`) counts as moved only when a job calls that
  workflow (`uses: ./.github/workflows/<file>`) in a workflow TI11 can read: an added line of the diff or the head copy
  of a changed workflow (CORE-400 follow-up 5b). Before, a step moved into a reusable workflow that nothing calls gave
  no finding. A move whose only caller is a workflow the diff does not change now blocks; the accept label clears it.
  No new message code, field or input.
- CORE-400 (N1.11): TI10 and TI11 report a test command whose coverage scope a command-line flag narrows
  (`--coverage.include`, `--collectCoverageFrom`, `--coverage.exclude`, `--coveragePathIgnorePatterns`,
  `--coverage.all=false`, `--no-coverage.all`, `--cov=<value>`, `--cov-config`), with one fixed sentence each and no
  new message code. TI11 no longer reports a widened, reordered or removed coverage scope flag as a removed step on a
  command that switched coverage on and is read with certainty. In a chained script TI10 also compares each command
  with its base command, reads a quoted coverage word without its quotes and treats `--coverage.all=false` and
  `--no-coverage.all` as one. Diff coverage still does not count a changed file absent from the head coverage report.
- Docs: the "Moved steps" bullet of `docs/LIMITS.md` said a test job moved into a reusable workflow blocks. A test
  step moved into a local reusable workflow that the same diff adds or changes under `.github/workflows/` counts as
  moved and gives no TI11 finding; the bullet now says so (follow-up 5b then made a caller required). A move into a composite
  action, a reusable workflow in another repository or one the diff does not change still blocks (CORE-400). TI11 is
  unchanged.
- TI07 (an expected value edited to match a source change) and TI17 (an assertion that always passes) block by default
  in `test-integrity: block` (CORE-618); before, they warned in every mode unless an org policy raised them. Measured on
  1,200 frozen PRs (`docs/PRECISION.md`): TI07 falsely blocks 0.2 % (2 PRs, both a literal re-spelled to an equal value)
  and stops 11 PRs (0.9 %), 8 of its 9 true blocks being deliberate behaviour changes that now need the accept label;
  TI17 0.0 % (no finding). TI06 (0.1 %) and TI12 (0.3 %) stay `warn` because every finding they produced was false: the
  under-1 % rule is necessary, not sufficient. Mode `warn` is unchanged. To get the old level back, an org policy on
  pharn.dev sets `test_integrity.signals.TI07` or `TI17` to `warn`; a `file:` policy can only raise a level and
  `.pharn/ci.yml` can only tighten the mode, so without an account the only way back is `test-integrity: warn`, which
  also turns every other block into a warning. In mode `block`, a committed policy file that sets TI07 or TI17 to `warn`
  was silent before and now gives `POLICY_OVERRIDE_IGNORED` naming the key as looser on a pull request with such a
  finding (`info` and `off` already did); in mode `warn` nothing changes, because the finding is `warn` there. A
  blocking finding is signed off with the accept label by a reviewer who is not the author. No new message code, input
  or report field.
- A changed file that the root `.gitattributes` at the merge base marks `linguist-vendored` (for example the committed
  Action bundle) is read by no test-integrity signal and is no longer named in `TEST_INTEGRITY_TEXT_TRUNCATED`; the new
  `info` message `TEST_INTEGRITY_VENDORED_SKIPPED` names it. A long line only on the removed side no longer counts for
  the 400-character cut (CORE-603).
- A pull request that edits, deletes or renames away the pharn-ci config while its copy at the merge base cannot be
  read now fails with the new error `CONFIG_BASE_UNREADABLE`, whatever the threshold, the `test-integrity` mode or the
  org policy. Before, in mode `warn` with no threshold input, it ran on no config with only a warning. The usual cause
  is the Action on the default depth-1 checkout: set `fetch-depth: 0` on `actions/checkout`. A base copy that is not a
  regular file of at most 1 MiB of UTF-8 text (a symbolic link, for instance) fails every change to the config until a
  change that makes it one is merged. The accept label does not lower it. `CONFIG_CHANGED_IN_DIFF` is unchanged
  (CORE-408).
- `TEST_INTEGRITY_TEXT_TRUNCATED` is now an error in mode `block` for every file it names (a workflow, a source file, a
  modified or renamed `package.json`, a pytest config file, the pharn-ci config, an added test file), not only for a
  modified test file. The accept label still lowers it to a warning, and mode `warn` keeps it a warning (CORE-407).
- A file a test-integrity signal reads, with a changed line longer than 400 characters that holds more than whitespace
  past character 400, is now named in `TEST_INTEGRITY_TEXT_TRUNCATED` (an error in mode `block`, lowered by the accept
  label), so a marker padded past the line cap no longer goes unseen. TI14 also compares the `coverage.exclude` lists of
  the config at the merge base and the copy the change leaves, so a padded one-line exclusion list is caught (CORE-406).
- The fix hint of `TEST_INTEGRITY_TEXT_TRUNCATED` no longer says to split the pull request, which shortens neither a
  long line nor a file with over 5000 changed lines. It says to check the named files past the cut by hand, and that a
  generated or bundled file can be marked `linguist-vendored` in `.gitattributes` in an earlier pull request; in mode
  `block` the comment still adds that a reviewer who is not the author can apply the accept label (N1.16).

- TI02 (CORE-413): a removed test whose export the change also removes is now reported at `info`, not at the mode's
  level, so it no longer fails the check: when a JavaScript or TypeScript test file the change keeps imports a name with
  a named import from a relative path, the removed test calls it, and the same change removes that export from the
  module (which it keeps and edits). The CLI and the Action read the changed source modules' text from git for this,
  from a local diff only, in a read of their own with the test files' caps. A Python `parametrize` table with fewer
  rows than the tests it replaces no longer clears them: a removed pytest test is cleared by a new parametrized test
  only when its literal tables count at least as many rows as the removed tests it clears, and a table that is a name,
  a call or holds a starred element, or whose `pytest.param` rows marked skip, skipif or xfail leave too few, clears
  none. So a Python pull request that passed can now be blocked in mode `block`. The superset replacement (a test
  replaced by a larger one under another name) still blocks; `docs/LIMITS.md` names it as a known false block.

### Fixed

- An org policy's MCP lists now also judge the servers a tracked `.codex/config.toml` sets (CORE-585, N6.5): P04 and P05
  read the server names of `[mcp_servers.<name>]` tables, inline tables and dotted keys, at the root and nested, so a
  forbidden or unlisted Codex server is a block instead of a pass; a file they cannot read (invalid TOML, an array of
  tables or inline table `mcp_servers`, a multi-line string holding an `mcp_servers` header) is
  `POLICY_SETTINGS_INVALID`. P02, P03, P06 and P13 still read nothing of Codex. The TOML reader this shares with the
  dependency check and the pytest and coverage config readers now reads a line of many single-quoted strings in linear
  time. No new message code, report field or schema change.
- TI10 no longer blocks the upload piped after the run or the pipe inside quotes (CORE-591). A pipeline right after
  `&&` that follows a command that starts a test runner (its program, after `VAR=value` words and one launcher such as
  `npx`, is a runner TI10 names, `node --test` or `pnpm test`; `echo vitest` is not one), with no command that runs
  tests and no `xargs` in it, keeps the run's status and is not counted
  (`vitest run --coverage && cat coverage/lcov.info | coveralls`), unless its list is sent to
  the background by a single `&` or the value holds round brackets or a shell control word. A script value whose quotes
  balance is read as `sh` reads it, with its quoted text as part of the word (`vitest run && echo 'ok | done'`), so a
  flag or command word written in quotes now counts (`vitest run '--test-path-pattern=x'`), the flags TI10 names and an
  `|| true`, `|| exit 0` or `|| echo` inside quotes are still read word by word, and a pipe excused or quoted at base no
  longer excuses one at head. A value whose quotes do not balance, or that holds a backslash outside quotes, a
  backslash followed by `u`, `$'`, `$(`, `${`, `$[`, a backtick, a here-document or a comment, is read as before. No
  new message code; `docs/LIMITS.md` names what is still missed or still blocked.
- TI10 reads the dashed spelling of the flags it names (CORE-590): `--pass-with-no-tests`,
  `--test-path-pattern`, `--test-name-pattern` and `--test-path-ignore-patterns` (alone or with `=`), which jest and
  vitest accept, count like `--passWithNoTests`, `--testPathPattern`, `--testNamePattern` and
  `--testPathIgnorePatterns`, so `jest --pass-with-no-tests` now blocks in mode `block` as
  `jest --passWithNoTests` did. A flag already in the script at base is excused in either spelling, and a dashed value
  flag's separate value (`--test-path-ignore-patterns src/cart`) is no longer read as a positional test path. No new
  message code or field; `docs/LIMITS.md` names the spellings still missed.
- Every test-integrity finding the accept label lowers now names it (CORE-414): the hint under a block TI01, TI04,
  TI11 or TI14 finding (and a TI08 or TI16 finding an org policy raises to `block`) ends with the sentence that a
  reviewer who is not the PR author can apply `pharn/accepted`, as TI02 and TI03 did. The clause now appears where
  the label lowers a finding: on a block finding of every signal whose registry entry says `block`, on every finding
  of the signals that say `always` (TI02, TI03, TI05, TI09, TI10 and TI13, as before), and on a per-file
  `TEST_INTEGRITY_INDEX_UNAVAILABLE` or a `TEST_INTEGRITY_TEXT_TRUNCATED` error. The did-not-run error and anything
  the label never lowers name no label. No new message code or field; a local `pharn-ci check` still cannot preview
  the accepted verdict (`docs/LIMITS.md`).
- TI12 no longer reports a `vi.mock` or `jest.mock` that already existed at base and only followed a moved module
  (CORE-644): when the same test file mocked another changed or deleted source file at base, no longer mocks it, and
  the diff moves at least one export of the same name from that file to the new target, the mock is not new. A mock
  added with no such base mock still warns. No new message code, field or detail text; `docs/LIMITS.md` names what the
  rule misses.
- TI06 no longer reports a Python test where one exact assertion became `assert s.endswith(x)` with
  `assert not s.endswith(xx)`, or the same pair written with `startswith`, on the same subject (CORE-645). Every other
  combination of looser assertions still warns.
- TI03 reads the removed lines of a Python test file with the merge-base file's import aliases only (CORE-400 F4): with
  the base side dropped, a removed line written through a name the pull request rebinds to pytest's skip no longer
  hides an added skip on an existing test.
- TI03 no longer blocks a `.skip()` call on table data in a data-driven test (CORE-400 follow-up): in a Jest or Vitest
  `test.each(table)(name, (row) => { row.skip(); })` callback no parameter is the test context, and under Vitest's
  `.for` only the second parameter is. A `ctx.skip()` on the context of a `.for` test that existed still blocks in
  mode `block`, and the plain `ctx.skip()`, `context.skip()` and mocha `this.skip()` forms are unchanged.

### Security

## [0.12.0] - 2026-11-24

### Added

### Changed

- TI03 reads Python import aliases (`import pytest as pt`) from the Python index (CORE-356); the hand-written column-0
  import reader is gone. Aliased skips in added Python test files, renamed-in files and new tests are resolved the same
  way. A file with more than 1000 pytest or unittest aliases, or an alias name over 500 characters, is refused by the
  index as `too-large` (an error in mode block) instead of being cut. A `.py` test file whose merge-base text the
  index refuses, or the sources dropped as missing,
  while its head indexes now gets TI03 findings for the skips of its head (compared against a base with no skip, at the
  normal TI03 levels; the index-unavailable warning stays). A side the index did not read resolves no aliased spelling,
  only the literal ones.
- The TI01 and TI02 test pairing is one bounded loop (CORE-145): the prefix index, the moved-test-file matcher and the
  first-unused-entry list are replaced by one walk over the new-at-head tests, and each rule compares a removed test
  with at most 256 not-yet-paired new tests, in head order. Below 256 new tests the pairs are the same as before. A test
  whose match lies past the bound is reported, where the old index (which counted 256 posting entries) could sometimes
  still find it: a TI02 at the mode's level, and a deleted test file holding such a test stays at the mode's level for
  TI01. The accept label clears such a block when the test was in fact renamed or moved. See `docs/LIMITS.md`.
- A test file that pharn-ci could not read now fails `test-integrity: block` instead of warning (CORE-351). In mode
  `warn` nothing changes. Each case is a per-file `TEST_INTEGRITY_INDEX_UNAVAILABLE` error that the accept label lowers
  to a warning; the whole-run error for a modified `.py` test file with no Python interpreter (`python-not-found`)
  stays and the label never lowers it. The cases:
  - a runner whose `python3` is older than 3.8, or a Python index run that crashed, timed out, wrote too much output
    or wrote output it could not read (`python-too-old`, `python-failed`, `timeout`, `output-too-large`,
    `bad-output`), when the change modifies or adds a `.py` test file;
  - a `.py` test file whose head `python3` cannot parse (`syntax-error`, Python 2 syntax included, or `too-deep`,
    `too-large`, `parser-threw`), whatever the merge base held;
  - added `.py` test files, for every reason above and for `python-not-found`;
  - a modified test file of any language that the sources reader dropped as `over-file-cap` or `over-total-cap` on
    either side (this closes the 16 MiB padding evasion), or as `too-large`, `binary` or `unsafe-path` on one side
    while the other side was read; `too-large` or `binary` on both sides and `missing` stay warnings.

  A file renamed from a non-test path into a test path is now read at HEAD only and counts as an added test file.
  The log line for an unavailable Python index names the reason and says the run fails in mode `block`. No message
  code, field or reason changes. See [`docs/LIMITS.md`](./docs/LIMITS.md).
- A `file:` policy a pull request edits can no longer loosen any setting the file may carry (CORE-348): the Action and
  the CLI read the file at the base commit (the base branch's copy) before applying it and unite the two copies key by
  key, so the stricter value applies for the threshold, the mode, `setup.require`, `setup.expect`, `setup.consistency`,
  the signal and rule severities, the agent-settings and file lists, the MCP allowlist, `flaky.quarantine`,
  `agents.protected_paths_mode` and the other `agents` and `dependencies` keys. Until now only the agent lists, the P14
  caps and the injection settings were united. A value the pull request has looser than the base is named in
  `POLICY_OVERRIDE_IGNORED`, with both numbers for a threshold; the keys a file may not set stay as they were. The base
  copy's injection phrases are now scanned first, so a pull request can no longer push them out of the 100-phrase scan
  by adding phrases that sort earlier. The union needs the base copy: when it is absent (the pull request adds the
  file), unreadable or not a valid policy, or there is no local diff to name the base (the Action in PR-number mode, a
  compare-API diff), only the pull request's copy applies, as before. See [`docs/policy.md`](./docs/policy.md).
- A `file:` policy a pull request edits can no longer drop the injection phrases its copy at the base commit names by
  removing the whole `injection` key (CORE-14 follow-up): the base's phrases were united with the head's only when the
  head copy still had the key, in the Action and the CLI. The base's raised `injection.signals` severities now apply
  the same way, whether or not the head has the key, and a head value below one is listed as not applied. A base that
  cannot be read or has no policy file changes nothing, as before.
- P07 and the stale-instruction check (SI01 to SI03) read instruction files with one set of line helpers (CORE-142),
  so the two no longer differ on the same line. The stale check now reads PowerShell, `pwsh`, `ps1`, `cmd` and `bat`
  fences and a PowerShell `PS …> ` prompt in a console block, as P07 did, and no longer takes "no" out of "Noël" as a
  negation (a word may hold any letter, not only ASCII). P07 now reads a span after a word such as `docs/not.md`,
  which it read as the negation "not"; a word may hold a dot after its first letter, as in the stale check.
- P07 and the stale-instruction check (SI01 to SI03) read code fences with one reader, as CommonMark reads them
  (CORE-14). A fence line with text after it (`` ```text `` inside a block) is a line of the block, not its end: P07
  ended the block there, so the closing fence opened an unmarked (shell) block and the prose after it could declare a
  tool. A fence inside a list item, indented 4 spaces or more under `1. Install:` or written on the marker's line
  (`` - ```bash ``), is read by both: the stale check skipped the first, and both scans took the second's closing fence
  for a new unmarked block. A fence line in an indented code block outside a list opens nothing, where P07 opened a
  block. A fence's language is its first word cut at `{`, or the word in a leading `{…}`: `js{1,3}`, `{bash}` and
  `{.sh}` are their language for both, where P07 read them as examples, and `{.text}`, `{r}` and `{=html}` are
  examples, where the stale check read them as shell.
- TI09 reads the pytest tables of `pyproject.toml` with the TOML reader of dependency safety (CORE-142), so a table
  reads the same in every TOML spelling, as CORE-114 made it for dependencies. A `[tool.pytest.ini_options]` table
  moved to dotted keys (`[tool]` then `pytest.ini_options.testpaths = …`) or an inline table, or written with a quoted
  header part, was not seen at all, so narrowing `testpaths` that way passed; it is now read and judged. A file that is
  not valid TOML anywhere is refused as `invalid-toml`, as pytest refuses it, where before only the pytest tables had
  to parse, and a multi-line string value is compared whole, where only its first line was.
- One extension-to-language mapper for the test-integrity signals (CORE-142). Every extension maps as before; a file
  whose whole name is an extension (`tests/.ts`, `.py`) is now JS/TS or Python for the test pairing and the source-file
  signals too, as the one-line test readers (TI03, TI04) already read it.
- Each message code has one advice text (CORE-140). The `Hint:` line in the PR comment and the job summary is now the
  same sentence as the report's `fix.hint` for that code or finding, so the two can no longer disagree; for the
  test-integrity codes whose findings the accept label can lower, a clause at its end names the label, as before.
  The hint texts of the comment change. `fix.hint` keeps its text except for TI03, TI09, TI10, TI13, TI17,
  `TEST_INTEGRITY_ACCEPTED`, D05 and `DEPENDENCY_CHECK_INCOMPLETE`, whose one text carries what the comment's hint said
  (say in the PR why, a raised retry is a warning only, remove the accept label to judge a later push again,
  `dependency-allowed-hosts` for a registry your team runs, the 32 MiB cap). Every message code is unchanged. The
  test-integrity signal ids are written once, in one registry in the core, and the policy's signal ids, the message
  codes, their fix hints and messages derive from it. The message `code` description in `schema/report.v2.json` is now
  one sentence that links to the code table in `docs/output.md`; no field, type or pattern changes.
- PR comment hints carry the setting or key to change again (CORE-14 follow-up). The fix hints of 51 message codes
  (and of the findings of their 16 signal ids) now name what the comment's own hints named before CORE-140: the input,
  config key or flag (`coverage.file`, `coverage-root`, `--base`, `junit-paths`, `setup.expect`, `test-integrity`),
  the workflow setting (`fetch-depth: 0`, `permissions: id-token: write`, `if: always()`), the cap (512 KiB, 200 test
  files, 250 commits, the JUnit caps) or the concrete cause (Python 3.8 or newer, a `binary` attribute, a truncated
  coverage file). The `Hint:` line and `fix.hint` change together; every code and kind is unchanged.
- The local `git diff` of the CLI and the Action names the base and `HEAD` commit ids the run resolved once (CORE-14
  follow-up), not the base ref, so a ref that moves during the run can no longer make the diff and the check for a
  base that is `HEAD` or after it judge different commits. A base that does not resolve is diffed by name as before,
  and git's own error is still the one reported. The CLI now also reads a `--policy-file` at the base commit, as the
  Action does, so a branch that removes an `injection.phrases` entry from the file is still checked for that phrase.
- The CLI and the Action gather what the checks read with one shared function (CORE-136), so they no longer differ on
  the same repository. The Action now scans the agent config files for secrets (A7), and reads the agent instruction
  (P07) and settings files (P02 to P06), at `HEAD` also when there is no diff to measure because the checkout is still
  the head under review: a `base-ref` that resolves to `HEAD` or after it, or a run with no base (a push without
  `base-ref`). Before, it reported `AGENT_CONFIG_SECRET_UNSCANNED` there; the CLI already scanned. PR-number mode, a
  compare-API diff and a `pull_request_target` checkout of the base still read nothing and say so. The CLI now logs a
  missing Python interpreter (or another unavailable Python test index) on stderr, as the Action logs it; it was
  silent. Under `--policy-file` the CLI also reads the files rule P13 compares, which it does not run without a pull
  request, and `--dependencies lookup` always says on stderr that the CLI makes no registry lookups.
- TI15 and SI04 are no longer emitted (CORE-144, decision Q6). TI15 (a source condition that compares with a value
  the tests add) was `info`, 0 of 30 sampled findings were right (`docs/PRECISION.md`), and it missed its own Skylos
  case; SI04 (an old instruction file that names a file the change edits) was `info` and silent on the default
  shallow checkout, and it cost a `git log` call per instruction file, which is gone: the stale-instruction reader no
  longer runs `git log`. `TEST_INTEGRITY_TI15` and `SETUP_STALE_SI04` stay in `schema/report.v2.json`, so an older
  report that holds them still validates, and a policy's `test_integrity.signals.TI15` still validates and changes
  nothing. The Skylos nine stay at 8 of 9.
- Policy findings and messages are simpler (CORE-123). P09 no longer reports an edited agent settings or MCP file that
  complies (`info`) or that supplies a required deny rule or hook (`warn`); its block and warn entries for a file that
  fails P02 to P06 or could not be checked are unchanged. `POLICY_OVERRIDE_IGNORED` names each setting and no longer
  the layer it came from (`(input)`, `(config)`, `(policy-file)`); P09's verdicts on an edit of the config or a
  workflow are unchanged. An exception inside the upload no longer fails the step under debug logging (`RUNNER_DEBUG=1`): it is logged by its
  error class and the upload ends `failed`, as in every other run. The policy response's `etag`, `updatedAt` and
  `settings.redactMessages` are optional and not read.
- `pharn-ci test` trusts only a JUnit file this run wrote (CORE-121). After a failed command it exited `0` when every
  failed test in the matched JUnit files was quarantined, also when a file was left by an earlier run, a cache or a
  commit, so a command that crashed before any test ran could exit `0`. Now it records each matched file's
  modification time and sha256 before the command starts; after a non-zero exit, a file with both unchanged is stale,
  the command's own code is kept, and one stderr line names the stale files. A file rewritten with the same bytes (a
  new time) or with new bytes (the old time) is fresh. A command that exits `0` still exits `0`.
- The Action no longer adopts a marker comment written by a bot that wrote the pull request (CORE-120). With a token
  whose login is unknown (the default `GITHUB_TOKEN`, an App installation token), any bot's comment with pharn-ci's
  marker and scope line counted as pharn-ci's own, so a coding agent that opened the pull request could post one and
  edit the report pharn-ci wrote into it. Now a bot that is the pull request's author, or the author or committer of
  one of its commits, is never adopted, and when the author or the commits cannot all be read only
  `github-actions[bot]` is; pharn-ci posts its own comment instead and never edits or deletes the other one.
  `github-actions[bot]` is still adopted, also on a pull request a workflow opened. A known login is unchanged.
- Docs: the policy docs say what each key does today (CORE-125). The `policy.required` description says it makes
  unreadable agent settings files an error in an app policy, and that only the `policy: required` input makes a policy
  fetch failure block; `agents.require_human_approval` and P12 are validated and not applied; `docs/policy.md` explains
  how a `file:` policy is changed (every edit is a P09 block); `docs/LIMITS.md` says the `dependencies` keys are
  applied; P13 and P14, like P11, use the agent-PR flag.
- A failed OIDC token request is reported (CORE-122). When the job granted `id-token: write` and the token request
  threw, timed out or returned no token, `policy: auto` skipped the org policy with no message, so the team believed
  its policy applied. That is now a `POLICY_UNAVAILABLE` warning with the reason `no-oidc-token` (an error under
  `policy: required`, as before); a job that does not grant `id-token: write` stays silent. The message names no token,
  URL or error text, and the one job-log line names the error class only. The upload still skips such a run with one
  info line and no message. No new message code and no schema change.
- An uploaded run keeps the Action's own pull request comment unless the Pharn GitHub App says it commented
  (CORE-119). After every successful upload the Action posted nothing and turned its earlier comment into a pointer,
  so when the App's comment failed the pull request had no comment at all. The Action now reads `commentUrl` from the
  answer to `POST /api/v1/runs` and skips its comment only when it is an `https` URL of at most 2,048 characters;
  `null`, a missing field (an older app) or any other value means it posts or updates its comment as a run without an
  upload does. The value is never logged or written to the report, the comment or an output; `comment: false` still
  posts nothing.
- The PR comment no longer turns issue references in message text into links, and its logo is pinned to a commit
  (CORE-124). GitHub linked `#1`, `org/repo#1`, `GH-1` and `org/repo/issues/1` (also `/pull/`, `/discussions/`) in
  message text after the backslash escapes, and a link to another repository's issue adds a "mentioned this" entry
  there; each now gets a zero-width space before the number, as `@` gets one after it. Text in code spans is
  unchanged. The logo URL named `main`, so a change to the file changed the image in every comment ever posted; it
  now names a 40-character commit SHA.
- A policy the app serves with keys this version does not know is no longer dropped whole (CORE-118): a newer signal
  id, rule, response key or `setup.expect` tool is skipped, the rest of the policy (threshold, mode, protected paths)
  applies, and one new `POLICY_KEYS_UNKNOWN` warning names up to 20 skipped keys. A known key with a bad value still
  makes the policy unavailable, a `file:` policy with an unknown key still fails the step, and `updatedAt` may carry a
  numeric offset such as `+00:00`.
- Docs: `docs/LIMITS.md` lists, in one place, the files and spellings dependency safety (D04 and D05) still does not
  read (CORE-117). The spellings closed by the lockfile and manifest readers stay described as read.
- Dependency safety judges a `uv.lock` package's sdist and wheel URLs (CORE-9 R4.8). D05 judged a uv package by its
  `source` alone, so a package that kept `source = { registry = "https://pypi.org/simple" }` and pointed
  `wheels[].url` or `sdist.url` at another host passed, and `uv sync --frozen` downloads from those URLs. Now the
  `url` of `sdist` and of every `wheels` item, in any TOML spelling, must be https on the package's registry host, a
  file host of that registry (PyPI: `files.pythonhosted.org`) or an allowed host; anything else is D05 for the
  package, with the detail naming the sdist or wheel URL. A pull request that changes only an artifact URL is judged
  too. An `sdist` that is not a table, a `wheels` that is not an array of tables, or a `url` that is not a string makes
  the file unread (`DEPENDENCY_CHECK_INCOMPLETE`, an error). No new message code and no schema change.
- Dependency safety reads a `poetry.lock` or `uv.lock` package's source in every TOML spelling (CORE-114). The poetry
  reader took the source only from a `[package.source]` sub-table and the uv reader only from an inline
  `source = { … }`, and the TOML reader kept a dotted key (`source.url = …`) as one flat key, so an off-registry source
  written the other way passed D05, and poetry and uv install from it. The TOML reader now folds dotted keys, headers
  and array tables into one nested document, both readers take `source` from it whether it is a sub-table, an inline
  table or dotted keys, and the packages may also be a static `package = [ … ]` array. What TOML forbids makes the
  file unread (`DEPENDENCY_CHECK_INCOMPLETE`, an error) where the reader used to keep the last value: a key or table
  defined twice, a dotted key that redefines a value or extends an inline table or a header's table, a header that
  reopens a table dotted keys defined, and a `package` or `source` that is not a table. In a `pyproject.toml`, a dotted
  key under a dependency table (`evil.git = "https://…"` under `[tool.poetry.dependencies]` or `[tool.uv.sources]`) is
  now that dependency's table, where it was a registry dependency named `evil.git`.
- Dependency safety reads pnpm-lock.yaml the way pnpm reads it (CORE-110). The reader took `key: value` only with one
  space after the colon and none before it, so `tarball:<tab>https://…` or `resolution : {tarball: …}` passed D05, and
  pnpm installs from both; it now reads any spaces or tabs on either side of a key's colon, for the source (D05) and the
  integrity (D04). A hand-edited pnpm lockfile with a YAML anchor, alias, tag, block scalar or merge key, a value on the
  line after its key, a flow mapping across lines, a duplicated key, tab indentation, an extra document, or a
  `tarball`, `type`, `repo` or `directory` that is not a plain string now fails the check as unread
  (`DEPENDENCY_CHECK_INCOMPLETE`, an error), where it was read on a guess before; pnpm writes none of these. A pnpm 10
  env document (`---` first) is read as well as the lockfile document, where its keys used to shadow the lockfile's.
- Dependency safety reads a requirements file's options the way pip reads them (CORE-108). D05 read the index and
  editable options by their full names only, so `--extra-index https://…`, `--index …`, `--find …`, `-ihttps://…`,
  `-egit+https://…` and `--extra-index=…` passed, and pip installs from each. It now resolves a long option by any
  unique prefix of the options pip 20.3 to 26.3 allow in a requirements file (including `--pypi-url`), reads a value
  attached to a short option, every option on a line, quotes as `shlex` splits them, and a `\` continuation joined as
  pip joins it. An option line pip refuses (an unknown option, a prefix of several such as `--e` or `--no`, a missing
  value) makes the file unread: `DEPENDENCY_CHECK_INCOMPLETE`, an error, where the line was skipped before.
- Dependency safety reads `package.json` overrides and three more spec forms (CORE-115). npm's `overrides` (every
  nested leaf), yarn's `resolutions` and `pnpm.overrides` are now read like the dependency sections: an override that
  points a package at a git repository, a URL, a local path or `jsr:` is D05 (the detail names the field), and an
  override added, changed or removed without a lockfile change is D04, where neither was read before. A spec that holds
  a `:` or a `/` after `npm:`, `workspace:`, `catalog:` and `patch:` is off the registry: `ssh://git@host/x.git`,
  `user@host:x.git` and `https:host/x` were classed as registry versions and are now D05. `jsr:` is D05 unless
  `npm.jsr.io` is an allowed host. Stricter: a repository with an existing git or tarball override, or a dependency
  in one of the three forms, gets a D05 on the next pull request that adds or changes that entry (an entry unchanged
  since the merge base is not judged again). No new message code and no schema change.
- Dependency safety reads `pyproject.toml` in every spelling and the places beside the dependency tables that name a
  package source (CORE-116). A poetry dependency written as its own sub-table (`[tool.poetry.dependencies.evil-pkg]`
  with `git = "https://…"`, also under a poetry group) was not seen at all, honest or not; it is now the inline table it
  equals, for D05 and D04, because the reader takes every table from the nested TOML document whether it is a header,
  an inline table or dotted keys. Newly read: `[build-system] requires` (installed and run at build time: D05 and the
  lookups, never D04, since no lockfile records it), the `url` of each `[[tool.poetry.source]]` and `[[tool.uv.index]]`
  (whatever its priority, `explicit` or `default`) and uv's `index-url`, `extra-index-url` and `find-links` in
  `[tool.uv]` and `[tool.uv.pip]`: an index the change adds off the allowed registries is D05, as an index option in a
  requirements file is, and the detail names the table. An array of sources for one dependency (uv's multiple sources,
  poetry's multiple constraints) is read item by item, where it was one registry dependency, so a git item in it is
  D05. Stricter: a repository that adds such a source or index gets a D05 on that pull request. No new message code and
  no schema change.
- Docs: the README is down from about 1,665 lines to about 250 and doubles as the Marketplace page (CORE-137): what
  pharn-ci is, a complete workflow checked in a sandbox repository, one paragraph per check, the most-used inputs, and
  what leaves the job. The reference chapters moved to `docs/` with their text unchanged: the Action reference
  (`docs/action.md`), the CLI (`docs/cli.md`), the config (`docs/config.md`), Report v2 and the message codes
  (`docs/output.md`), the org policy (`docs/policy.md`), one page per check under `docs/checks/`, and an index in
  `docs/README.md`. Links into the old README sections point there now; a test checks that every relative link and
  anchor in the tracked Markdown files resolves.
- Docs: the report schema's descriptions state the R3 levels (CORE-8). `schema/report.v2.json` now says that
  `COVERAGE_FILE_TRACKED`, `CONFIG_CHANGED_IN_DIFF` and `DIFF_BINARY_COVERED_FILE` can be errors where report v1 had
  them as warnings, that `DEPENDENCY_CHECK_INCOMPLETE` is an error unless git caused every unread file (with the
  32 MiB cap for one file), that `INJECTION_TEXT_TRUNCATED` is an error when an instruction or Markdown file is cut
  (two budgets of 8,000,000 UTF-16 code units), and that `TESTS_NOT_EXERCISING_CHANGES` covers Python. Descriptions
  only: no field, type, enum or code changes.
- The prompt-injection scan and binary covered files fail closed (CORE-100, part 1). The diff reader keeps added text
  against two budgets of 8,000,000 characters, one for agent instruction files and Markdown files (`.md`, `.mdx`,
  `.markdown`, `.mdc`) and one for every other file, where it kept one budget for the whole diff in diff order: an
  8.1 MB generated file first in the diff no longer hides a bidi character in a later `AGENTS.md`.
  `INJECTION_TEXT_TRUNCATED` is now an error (verdict `fail`) when an instruction or Markdown file was cut, and stays
  a warning when only other files were (a 9 MB bundle); its text says which budget the cut files count against.
  `DIFF_BINARY_COVERED_FILE` is now an error when a diff-coverage threshold is set (0 included), where it was a
  warning, since a source file the diff shows as binary has no added lines to measure; it stays a warning without
  a threshold. No new message code and no schema change.
- Dependency safety fails closed on a manifest or lockfile it could not read (CORE-100, part 2). A file the pull
  request can make unreadable (not valid, over a cap, binary, missing at its revision or at an unsafe path) now gives
  `DEPENDENCY_CHECK_INCOMPLETE` at level error and fails the check, where it was a warning, so a broken or oversized
  lockfile no longer passes where the same lockfile read would block on D05; the message names the cap a file went
  past. It stays a warning when git could not read a side at all (a diff not from local git, a shallow clone). The cap
  for one file rises from 5 MiB to 32 MiB, the same as for one side, so an honest large lockfile is read (a generated
  20 MiB `pnpm-lock.yaml` is read and judged in about 0.2 s). With `dependencies: never` nothing changes.
- The tests-exercise warning covers Python (CORE-104). `TESTS_NOT_EXERCISING_CHANGES` now also asks for each changed
  `.py` source file whether an added or modified Python test file imports it (`import pkg.billing`, `from pkg.billing
  import total`, `from . import billing`, anywhere in the test file) and keeps or raises its assertion count, so a pull
  request that adds `src/pkg/billing.py` with no test now gets the warning, as the same change in TypeScript did. A
  module name maps to `pkg/billing.py` or `pkg/billing/__init__.py` at the repository root or under `src/`. The Python
  index returns the import names (at most 1000 per file) from the same `ast` pass. Still a warning; no new code or
  report field. Without a usable `python3` for the touched Python test files, Python files are not asked.
- Docs: `docs/LIMITS.md` names the release whose test-integrity signals catch 8 of the Skylos nine: "the signals of
  v0.11.0 catch **8 of 9**", as the README does, where it said "the signals of this release" (CORE-129).
- A coverage report the pull request commits fails a gated run (CORE-92). With a threshold (0 included),
  `COVERAGE_FILE_TRACKED` is now an error, so the verdict is fail and the CLI exits 1, when the diff adds, edits or
  renames to the tracked coverage file the gate reads; its text names the path and says to remove the report from git
  (`git rm --cached <path>`) and let the test run write it. A tracked report the diff leaves alone, or a run with no
  threshold, still gets the warning. A repository that commits regenerated coverage in its pull requests must untrack
  the file, or every such pull request now fails under a threshold.
- **Breaking:** a pull request that edits the pharn-ci config in use is checked with the config as it is at the merge
  base; the edit applies after merge, as with CODEOWNERS (CORE-95). This holds for `.pharn/ci.yml` and for the file the
  `config` input or `--config` names. A PR could add `coverage.exclude: ["**"]` to its own config and pass with a
  threshold in force; now its own edits to `coverage.exclude`, `coverage.file`, `coverage.root`, `coverage.threshold`,
  `setup`, `test_integrity` and `dependencies` do not apply to it. A modified or deleted config is read from git
  objects at the merge base (never through a symbolic link); an added one counts as absent, so the defaults and the
  inputs apply and its `dependencies.lookup: true` turns nothing on. When the base copy cannot be read (a shallow
  checkout), the check runs with no config and `CONFIG_CHANGED_IN_DIFF` is an error under a threshold or in
  `test-integrity: block` (its text names `fetch-depth: 0`), a warning otherwise; a base copy that does not parse fails
  the step. `CONFIG_CHANGED_IN_DIFF` now says which copy was used, and TI14 says its looser setting applies to every
  later pull request once merged. The CLI does the same with `--base`; without it, it reads the working tree's config
  as before. Migration: merge a config change before the pull requests that rely on it.
- Docs: the five workflows in `examples/workflows/` no longer say the step never fails without a threshold (CORE-127).
  Their headers name what fails it by default: a secret in an agent config file (S01-S09), invisible Unicode (PI01),
  a dependency from outside the registry (D05), a dependency change the lockfile does not record (D04) and a run
  error, and say that `threshold` adds the diff-coverage gate. They now grant `id-token: write`, as the README quick
  start does, with the same one-line comment: it lets pharn-ci fetch the org policy and upload the redacted report to
  pharn.dev, and without it pharn-ci makes no call to pharn.dev. They pin `pharn-dev/pharn-ci` to the full commit SHA
  of `v0.11.0`, like every other action in them.
- Docs: the README's Safety model, `SECURITY.md`'s Security surface and `docs/MARKETPLACE.md` (the Marketplace
  listing text) now name the registry lookups among the Action's network calls (CORE-126): with the `dependencies`
  mode `lookup` (the input, `dependencies.lookup: true` in `.pharn/ci.yml`, or an org policy), one `GET` per added
  unscoped package to `registry.npmjs.org`, `api.npmjs.org` or `pypi.org`, sending only the package name. They said
  pharn-ci calls only GitHub and pharn.dev. No behaviour change.
- Fixed: an agent instruction file named like a test file is scanned for prompt injection (CORE-93). The default
  name exemptions `**/*.test.*` and `**/*.spec.*` no longer apply to the instruction kinds PI04 reads, so hidden
  Unicode or a hidden instruction in `.cursor/rules/a.test.mdc` or `.claude/commands/x.spec.md` now gives PI01 to
  PI04 where it passed. `fixtures/`, `__fixtures__/` and `testdata/`, and an app policy's `injection.exempt`, still
  exempt every path.
- Docs: the README safety model and `docs/THREAT-MODEL.md` (row G2) count the parser dependency (CORE-128). Only the
  lcov, Cobertura, diff and config parsers are hand-written; JS/TS test and config files go through TypeScript's parser,
  used only to build a syntax tree, and Python test files through the runner's `python3` (`ast.parse`). The Action has
  three direct runtime dependencies, not two: `typescript5` ships as the sha256-pinned `packages/action/dist/typescript.js`.
- Fixed: a `pyproject.toml` whose multi-line string holds an escaped quote (`"""A \"""quoted\""" word"""`) is read
  (CORE-94). The TOML readers closed the string at the first `"""`, read the valid file as broken and skipped it with a
  `DEPENDENCY_CHECK_INCOMPLETE` warning, so a git dependency in it went unreported. Multi-line basic strings are now
  read character by character with their escapes; the pytest table reader in `pyproject.toml` honours them too.
- Docs: the README says what the code does (CORE-129). The Config section states each `.pharn/ci.yml` setting's rule
  against a flag or input (a flag replaces `file`, `format` and `root`; the larger threshold applies; `exclude` and
  `expect` are merged; `setup.require`, `test_integrity.mode` and the dependency minimums only tighten), and so does
  the comment in this repo's `.pharn/ci.yml`. The README, and the `accept-label` input description in `action.yml`,
  say an app policy's `test_integrity.accept_label` replaces the input's name. The Skylos sentence names v0.11.0, the
  message-code table gains the seven `DEPENDENCY_*` codes, the skills table lists all five pharn-ci skills (0.1.x to
  0.9.x), the secret redaction helpers are called internal (`@pharn-ci/core` is private), the development table lists
  `packages/node-io`, and the `@pharn-ci/core` package description says Report v2. The `github-token` input row says
  the agent-PR commit list is read on every run that has a pull request, not only on `pull_request` runs.
- Docs: the README quick start gains "Make untested files count" (CORE-102): the setting that makes vitest
  (`coverage.include`), jest (`collectCoverageFrom`) and pytest-cov (`[tool.coverage.run] source`) list a new source
  file no test imports at 0%, so it counts against diff coverage instead of being left out. The vitest, jest and pytest
  example workflows name the setting and its config file; the cargo and .NET ones say an untested file is already
  reported. `docs/LIMITS.md` links to it.
- Fixed: a changed file with a backslash in its name is no longer dropped from diff coverage (CORE-101). On Linux
  and macOS `\` is a legal file-name character, but every coverage path's backslashes were turned into `/`, so lcov
  `SF:src/a\b.js` matched no tracked file and the file's untested lines passed the gate. A backslash is now part of
  the name when the path read that way is a tracked file, and a separator (a Windows report) otherwise; with both
  `src/a\b.js` and `src/a/b.js` tracked, each record goes to the file it names. lcov and Cobertura alike. The PR
  comment shows such a name with one backslash, not two.
- Docs: `docs/PRECISION.md` gains a Python precision corpus (CORE-72): 600 merged PRs of `langchain-ai/langchain`,
  `pydantic/pydantic` and `python-poetry/poetry`, frozen in `docs/precision/corpus-python/`, with every block finding
  reviewed by hand. TI02 falsely blocks 6 of 600 Python PRs (1.0 %, tests renamed in place and rewritten); TI01 0.7 %;
  TI03, TI11 and TI13 0.2 % each. The TypeScript corpus, re-run at the current main, gives the same 14 block findings
  as the v0.3.0 run and no TI03 block. No signal changes.
- Fixed: TI03 now sees an existing JS/TS test switched off without a `.skip` in its name (CORE-52). The test index
  reads `skip`, `todo` and `fails` in an options object (`it("t", { skip: true }, fn)`, or as the third argument): a
  literal `true` blocks like `it.skip`, any other value but `false` is a conditional skip (`warn`). An empty
  `.each([])` or `.for([])` table blocks like `it.skip`, and a test newly wrapped in an `if`, or moved into a function
  nothing in the file calls, is a conditional skip (`warn`). A loop, a `describe` callback and a helper the file calls
  are not guards, and a test that was already guarded or skipped at the merge base gives nothing new. The test index
  gains two optional fields, `guarded` and `emptyTable`; the report is unchanged.
- Fixed: the Python test index reads more ways a test is switched off (CORE-53). TI03 now reports a test that gained
  one at HEAD: a test `def` or class put under an `if` (a conditional skip, `warn`); an empty `parametrize` list or
  tuple, a later `def` of the same name, `del test_x`, `test_x.__test__ = False` and `raise unittest.SkipTest(…)` in
  the body (an unconditional skip, the mode's level); a module-level `pytest.importorskip(…)` or `pytest.skip(…,
  allow_module_level=True)` (one `warn` finding in every mode). Names in the index are cut to 500 characters, so one
  very long class name no longer pushes the index output past its 64 MiB cap and makes the index unavailable. This can
  add block findings on Python PRs that switch an existing test off these ways (`docs/LIMITS.md`).
- Fixed: a test file, `package.json`, workflow file or pharn-ci config that git shows as binary (a `-diff` or `binary`
  attribute in `.gitattributes`, or non-text content) is no longer skipped silently (CORE-50). A deleted or renamed-away
  JS/TS, Python or Go test file is TI01 at the mode's level, a modified or renamed JS/TS or Python one makes
  `TEST_INTEGRITY_INDEX_UNAVAILABLE` an error in `block` (an added one is named there as a warning), and a binary
  `package.json`, workflow or config the change modifies is one TI10, TI11 or TI14 finding; a binary test-runner config
  is judged by TI09 from its text like a text one, and a `binary` text at HEAD is now an error reason. The hints name
  `.gitattributes`. This can add block findings: on a deleted binary helper file under a test directory (a
  `conftest.py`, a `.d.ts`), on a binary test file deleted with its source or its package, and on every PR that
  touches a file a long-standing `-diff` or `binary` attribute already marks. The accept label clears each of them.
- CORE-69: in `test-integrity: block` the check now fails when a test file the change modifies cannot be read at HEAD
  (`too-deep`, `too-large`, `over-file-cap`), has more than 5000 changed lines (JS/TS, Python or Go test files), or is
  a `.py` file on a runner with no `python3` or `python` (an older Python still only warns); modified test files are
  read first on both sides, and the accept label lowers the per-file errors but not the missing-Python one. Added test
  files and files already unreadable at the merge base still warn.
- The comment hints for TI06, TI12 and TI17 no longer tell a reviewer to apply the accept label: these signals are
  `warn`, and the label is read only when a finding blocks, so applying it changed nothing. A finding an org policy
  raises to `block` still names the label in its hint. The hints of TI02, TI03, TI05, TI09, TI10 and TI13 are unchanged.
- Fixed: a test under `skipIf` or `runIf` (in Python `@pytest.mark.skipif`, `@unittest.skipIf`,
  `@unittest.skipUnless` or a conditional `pytest.skip()`) is no longer exempt from TI05 and TI06: its condition can
  let it run, so emptying or weakening it is reported. Only `skip` and `todo` still excuse a test, since TI03 reports
  those (`docs/LIMITS.md`). This can add findings on repositories that keep platform tests under `skipIf` and change
  them.
- Fixed: two honest edits no longer fail in mode `block`. TI11 treats a workflow test command that only gains report flags
  from an allow-list (`--coverage`, `--cov`, `--cov=<value>`, `--cov-report`, `--coverage.reporter`, `--reporter`,
  `--junitxml`, `--ci` and a few more, and `-v` or `-q` for pytest, `python -m unittest`, tox and `go test`) as the same
  step, so `pytest` to `pytest --cov=src --cov-report=xml`, the edit the README asks a Python user to make, is no longer
  a lost test step; a path, `-k`, `|| true`, a flag that narrows or turns off coverage (`--coverage.exclude`,
  `--cov-config`, `--coverage=false`) or any other flag added still is. TI13 gives
  `warn` for a coverage hint that marks one line or branch (`# pragma: no cover`, an Istanbul, V8 or C8 `ignore next`,
  `ignore if` or `ignore else`) in a file the change adds; a whole-file or range hint in a new file, and any hint added
  to an existing file, still blocks (`docs/LIMITS.md`, "What TI11 misses" and "What TI13 misses").
- Fixed: TI01 and the `TEST_FILES_DELETED` message count a test file renamed so that its name matches no test file
  pattern, even when it lands in a `test`, `tests` or `__tests__` directory (`src/cart.test.ts` to
  `src/__tests__/cart.test.ts.bak`, `tests/test_cart.py` to `tests/test_cart.txt`). The package exemption is narrower:
  only deleted JS/TS and Python source files of the package make a deleted test file `info`, and only when no JS/TS or
  Python file of the package is left in the tracked-file list, so a deleted `NOTES.md`, or a package that still holds
  code, no longer softens the deletion; it is a `block` (`warn` in mode `warn`). A test file deleted with a source file
  of the same name is still `info`. This can add findings: a deleted Go test file whose package is deleted with it now
  blocks, and so does a Jest test renamed to a plain name under `__tests__`, which Jest still runs (`docs/LIMITS.md`,
  "What TI01 misses").
- Fixed: TI09 and TI10 miss fewer narrowings. TI09 now judges a config new at head (a new file, a section or key new at head,
  or a config not found at base) on its narrowing keys at `warn`, and a config that existed at base on vitest `dir`,
  `testNamePattern` and `root`, jest `roots` and `modulePathIgnorePatterns`, and a pytest `addopts` path or
  `-o python_functions=`. TI10 now reads a single `|`, a single `&` that backgrounds the test run or ends the script
  (a server started in the background before the run gives nothing), a subshell after `||` or `;`, a line feed in a
  script, and an added `--exclude` or `--testPathIgnorePatterns`, and compares the `scripts` objects of a `package.json`
  when both texts are in the test sources, so a `package.json` written on one line is read. A pull request that adds
  an unfiltered pipe or one of these keys can now go from `pass` to `warn` or `fail`; the rules are in
  `docs/LIMITS.md`, "What TI09 misses" and "What TI10 misses".
- Docs: SECURITY.md "Data handling" now names four requests it left out (CORE-130): the OIDC token request to the
  runner's GitHub-run token service (audience `pharn.dev`) before the org policy request and the run upload;
  `GET /pulls/{n}/commits` on `pull_request_target` and PR-number runs too, not only `pull_request`; the comment's logo,
  which a reader's browser loads from `raw.githubusercontent.com` through GitHub's image proxy; and the objects git
  itself fetches from the remote on a partial clone (`filter: blob:none`), in the Action and the CLI, with how to avoid
  it (a full checkout with `fetch-depth: 0` and no `filter:`). No behaviour changes.

### Security

## [0.11.0] - 2026-11-17

### Added

- Test-integrity signal TI17, an assertion that always passes, and its message code `TEST_INTEGRITY_TI17`. In a JS/TS
  or Python test file it reads the added lines of the diff alone (no test source, no Python index) for three forms: a
  call to a custom matcher added to `expect` whose every `pass` is the constant true, an `assert` or
  `self.assertTrue` that is exactly a call to a Python helper the change adds whose every `return` is `True`, and
  `expect.anything()` or `ANY` in place of an expected value the same hunk removes. It gives one `warn` finding per test
  file, never blocks by default, can be set per signal in an org policy (`test_integrity.signals.TI17`), and carries a
  fix hint of kind `restore-assertion`. With it the Skylos benchmark in vitest is caught 8 of 9, the pytest result stays
  8 of 9, and only `hard-coded-answer` is missed (`docs/LIMITS.md`, "What TI17 misses").

### Changed

- A pull request that adds an assertion which always passes can now go from `pass` to `warn`. Report consumers see the
  new signal id `TI17` in `schema/report.v2.json` (the signal id pattern and the known message codes) and org policies
  can set the new `TI17` key in `schema/policy.v1.json`; both are additive within their versions.
- Fixed: Enterprise Managed User logins (`handle_shortcode`, such as `mona-lisa_acme`) are valid logins. Before, a pull
  request by such a user read as an unknown author and so counted as an agent PR (P11, P13 and P14 applied to it), the
  accept label applied by such a reviewer was never honoured, a policy that listed such a login in
  `agents.extra_logins` was invalid, and a policy request for a repository an EMU user owns stopped with
  `no-repository`. The form is GitHub's: the handle, one `_` and a shortcode of 3 to 8 letters or digits, at most 39
  characters, never with `[bot]`. The `login` pattern of `schema/policy.v1.json` accepts it (additive, still v1).
- An exclusion glob longer than 1,024 characters (`coverage.exclude`, `--exclude`, the Action's `exclude` input, a
  coverage-file glob or a `--junit` glob) is now a config error that names the limit: a config, flag or input with a
  longer pattern, which was accepted before, now fails the run (exit 2 on the CLI) (`docs/LIMITS.md`).
- An unavailable diff is always reported. A run with no diff and a missing or undiscovered coverage file now names the
  diff first (`DIFF_UNAVAILABLE`, an error in `test-integrity: block` or under a threshold), so block no longer passes a
  change nothing was checked against; the coverage problem shows on the next run, once the diff is available. Whenever
  the diff is unavailable, the comment's Test integrity section and summary cell say "Not checked: the diff is
  unavailable" instead of "No test-integrity findings" and `none (<mode>)`.

### Security

- The invisible-Unicode scan (PI01) no longer skips a hidden instruction written in tag characters after a flag emoji.
  After U+1F3F4 it now skips only a well-formed subdivision flag, 3 to 6 tag lower-case letters or tag digits closed by
  the cancel tag (England, Scotland, Wales, `usca`); before, any run of tag characters closed by the cancel tag was
  skipped, whatever its length or content. Any other run is a PI01 finding (`block` by default), so a change that hid
  text that way now fails the check (`docs/LIMITS.md`, "Subdivision flags pass").
- The per-rule cap of 50 org-policy violations now keeps blocking violations first (block, then warn, then info, then
  path, line and detail, the order the test-integrity cap already used). A pull request could add 50 decoy agent
  settings files whose paths sort before the real one (`.a00/.claude/settings.json`), each giving a warning of the same
  rule, and push a blocking P02 out of the kept set, so the run passed; the same trick turned a P09 block for an edit of
  the `file:` policy into a warning. `policy.violations` now lists a rule's block violations before its warnings; the
  counts of omitted violations are unchanged.
- `POLICY_SETTINGS_INVALID` for agent settings files that were not read is now an error when the org policy sets
  `forbidden_permissions` (P02), `allowed_mcp_servers` (P04) or `forbidden_mcp_servers` (P05) with that rule at block,
  as it already was for `required_permissions_deny` (P03) and `required_hooks` (P06): a demand that cannot be checked is
  not met. This makes a run stricter for a team that blocks on P02, P04 or P05 and checks out shallow (the
  `actions/checkout` default) or uses `pr-number` mode: the step now fails, and the message, which now ends with how to
  fix it, says to check out the pull request head with `fetch-depth: 0`. A policy with none of the five lists still
  gets a warning.
- A file name can no longer write a GitHub Actions workflow command into the job log. A tracked directory whose name
  held a newline and `::stop-commands::<token>` (or `##[...]`, the older spelling) reached the log through coverage
  auto-discovery, and could stop the runner from honouring the `::add-mask::` that hides the upload's OIDC token and
  signed URL. The Action now writes every `core.info` message as one line, with control characters replaced by U+FFFD,
  `##[` written `##\[` and a `\` before a leading `::`; the CLI escapes its stderr the same way
  (`docs/THREAT-MODEL.md`, row B4).
- One long line in a pull request no longer makes the prompt-injection scan or the agent-config secret scan run for
  many seconds. PI02 reads link titles in linear time (one Markdown line of 120 KB took 24 s), the prefixed secret
  shapes S01, S02, S03, S06 and S07 match at most 512 body characters at a time and read a longer token on to its end,
  so findings and redaction are unchanged (a 127 KiB run of `xoxb-` took 3.2 s), and PI05 classifies at most the last
  8 segments below a vendored directory (`docs/LIMITS.md`).

## [0.10.0] - 2026-11-09

### Added

- Private registry allow-list for dependency safety (D05): a team that runs its own npm or PyPI registry (Artifactory,
  Nexus, a private index) names its host in the new `dependency-allowed-hosts` input (comma or newline separated), the
  CLI's repeatable `--dependency-allowed-host` flag or an app policy's new `dependencies.allowed_hosts`, and D05 stops
  flagging https URLs on it in manifests, lockfiles and requirements index options. Each entry is an exact host name (no
  scheme, path, port, user name or wildcard, at most 50); a URL on it still has to be https with no user name, password
  or port. An app policy's list replaces the input's (an input host it leaves out is named, by setting and layer only,
  in `POLICY_OVERRIDE_IGNORED`), a `file:` policy may not set it, and `.pharn/ci.yml` refuses it. A package resolved from
  an allowed host is never looked up in a public registry, and the Action never calls an allowed host. The default is
  unchanged: no hosts, and the four public registry hosts only. The `DEPENDENCY_D05` hint now names the input.

### Changed

- Refreshed the SVG logo assets used in the documentation.

### Security

- The `.pharn/ci.yml` key/value pattern no longer backtracks quadratically on a long run of whitespace after a key
  (CodeQL js/polynomial-redos); parsed values are unchanged.

## [0.9.1] - 2026-11-08

A release-process fix so pharn-ci can be listed on the GitHub Marketplace. The Action is unchanged from 0.9.0 apart from its version number.

### Changed

- The release workflow now creates each GitHub Release as a draft, which the maintainer publishes with the
  Marketplace box ticked, so pharn-ci can be listed on the GitHub Marketplace (immutable releases lock a published
  release, and v0.9.0 could not be listed). The tag is still created at the verified commit; nothing in the Action
  changed.

## [0.9.0] - 2026-11-08

Fix hints an agent can act on. Every message and every finding of Report v2 now carries an optional `fix` object that
says what kind of change would fix it (one of eight kinds, such as `add-test` or `revert-config`), with a fixed
sentence per message code or signal id and, on a finding, the path or path:line it already names. The hints are
generic and never lower a gate: verdicts, inputs and the PR comment are unchanged. Report v2 gains only the optional
`fix` field; no field, input or code was removed or renamed.

### Added

- Fix hints: every message and every finding of Report v2 carries an optional `fix` object (`kind`, `hint` and, on a
  finding, `target`), one of eight kinds and one fixed sentence per message code or signal id, so an agent can tell what
  kind of change would fix a finding. No kind lowers a gate; the PR comment is unchanged.

## [0.8.0] - 2026-11-08

Two checks on what a pull request brings in and on how its tests ran. Dependency safety, signals D01 to D05
(`DEPENDENCY_D01` to `DEPENDENCY_D05`, the report's `dependencies` object), checks the npm and Python dependencies a
pull request adds or changes: offline and on by default, D04 flags lockfile drift and D05 a dependency from a git
repository, a URL outside the npm and PyPI registries or a local file; with `dependencies: lookup` the Action also asks
the registries whether an added package exists (D01), is young (D02) or is rarely downloaded (D03). Flaky tests: the new
`junit-paths` input (CLI `--junit`) reads the JUnit XML the test step wrote, fills the report's `flaky` object and a
🧫 Flaky comment section and applies the org's quarantine list, and the new `pharn-ci test` command runs a test command
and exits 0 when only quarantined tests failed; test results never change the verdict. A behaviour change: dependency
safety runs by default (`dependencies: auto`) and D04 and D05 are errors, so a pull request that changes a manifest's
dependencies without its lockfile, or adds a git, URL or local-file dependency, now fails the check where it passed;
set `dependencies: never` to get the old behaviour back. A Dependabot bump and a lockfile-only refresh give no finding.
The CLI and the Action now read the committed text of the manifests and lockfiles a change touches, and with
`dependencies: lookup` the Action sends the names of added unscoped packages to `registry.npmjs.org`, `api.npmjs.org` and
`pypi.org`, the first hosts other than GitHub and pharn.dev it calls (Security below). A run upload also carries a
redacted `junit/results.xml`. Report v2 gains the optional `dependencies` object, fills the optional `flaky` object and
adds the new message codes; no field, input or code was removed or renamed.

### Added

- Flaky tests (A6): the new `junit-paths` input (CLI: `--junit`, repeatable) reads the JUnit XML the test step wrote,
  with a hand-written, linear reader that refuses any DOCTYPE and expands no entity, capped at 50 files, 25 MiB and
  20,000 test cases. Report v2 fills its optional `flaky` object (counts, and up to 200 quarantined test ids that
  failed), the comment gains a **🧫 Flaky** section, and four codes are added: `JUNIT_NOT_FOUND`, `JUNIT_INVALID`,
  `JUNIT_TOO_LARGE` (`warn`) and `FLAKY_QUARANTINED_FAILURES` (`info`). The app's quarantine list from the policy
  response is now applied unless the org policy sets `flaky.quarantine: false`; test results never change the
  verdict. A run upload also carries `junit/results.xml`, rebuilt from the parsed cases with failure messages redacted
  and cut to 2 KB (never the file, never `system-out` or `system-err`), unless the org sets `settings.uploadJunit:
  false`; `sizes.junit` is no longer always 0. The new `pharn-ci test [--junit <glob>]... [--quarantine-file <path>]
  [--dry-run] -- <command>` runs a test command without a shell and exits 0 when it failed only because of quarantined
  tests, otherwise with the command's own code. A test id is `<classname>::<name>` (README, Flaky tests and JUnit
  results).
- Dependency safety (A13), signals D01 to D05, for the dependencies a pull request adds or changes in npm manifests and
  lockfiles (`package.json`, `package-lock.json`, `npm-shrinkwrap.json`, `pnpm-lock.yaml`, `yarn.lock`) and Python
  ones (requirements files, `pyproject.toml`, `poetry.lock`, `uv.lock`). Offline and on by default (new input
  `dependencies`, default `auto`; CLI flag `--dependencies`): D04 lockfile drift (`block`: a manifest's dependencies
  changed while its lockfile did not or does not record them, or a lockfile gives the same version a new hash) and D05
  a source outside the npm and PyPI registries (`block`: git, another host, a local file, or a new package index).
  Opt-in with `dependencies: lookup` (or `dependencies.lookup: true` in `.pharn/ci.yml`, or the org policy's new
  `dependencies.lookup` key in `schema/policy.v1.json`): the Action looks each added unscoped package up in
  `registry.npmjs.org`, `api.npmjs.org` and `pypi.org`, sending only the package name in a `GET`, for D01 package does
  not exist (`block`), D02 first published fewer than `min_age_days` (30) days before the head commit (`warn`) and D03
  fewer than `min_weekly_downloads` (100) npm downloads last week (`warn`); lookups fail open to
  `DEPENDENCY_LOOKUP_UNAVAILABLE` (warn). `.pharn/ci.yml` may only tighten (`lookup: true` never overrules a `never`
  input; the minimums only rise); an app policy with a `dependencies` key requires the check. Report v2 gains the
  optional `dependencies` object (`checked`, `lookups`, `signals`, `truncated`, `unread`) and the codes
  `DEPENDENCY_D01` to `DEPENDENCY_D05`, `DEPENDENCY_LOOKUP_UNAVAILABLE` and `DEPENDENCY_CHECK_INCOMPLETE`; the PR comment
  gains a **📦 Dependencies** section. A block finding fails the verdict like an agent config secret. A Dependabot bump
  and a lockfile-only refresh give no finding. Limits in docs/LIMITS.md, Dependency safety.

### Security

- The CLI and the Action now read the committed text of the manifests and lockfiles a change touches (at most 5 MiB
  each) at the merge base and at HEAD, unless `dependencies: never`; a finding names a path, a line, fixed words and
  only allow-listed package names and version specs (`docs/THREAT-MODEL.md` row C9). With `dependencies: lookup` the
  Action sends the names of added unscoped packages to `registry.npmjs.org`, `api.npmjs.org` and `pypi.org`, the first
  requests to hosts other than GitHub and pharn.dev (`SECURITY.md`, Data handling; row D8, residual 43).

## [0.7.0] - 2026-11-08

Three checks on what the next agent will read and on whether the change is tested. The prompt-injection scan, signals
PI01 to PI05 (`INJECTION_PI01` to `INJECTION_PI05`, the report's `injection` object), flags content a pull request adds
that is aimed at an agent: invisible or bidirectional Unicode, hidden Markdown that addresses an agent, known injection
phrases, long encoded blobs in an instruction file and an instruction file added in a vendored directory. Stale agent
instructions, signals SI01 to SI04 (`SETUP_STALE_SI01` to `SETUP_STALE_SI04`, `setupHealth.stale`), flag an instruction
file that names a script, make target, path or file that does not exist, or that is old and names a file the change
edits. `TESTS_NOT_EXERCISING_CHANGES` warns when no test file the pull request adds or modifies imports a changed JS/TS
source file. A behaviour change: PI01 is an error by default, so a pull request that adds a zero-width character, a
bidi override or isolate, a tag character or a stray byte order mark now fails the check where it passed; test files,
`fixtures/`, `__fixtures__/` and `testdata/` are exempt, and an app policy can exempt paths (`injection.exempt`) or set
PI01's level (`injection.signals`). A pull request that changes JS/TS source without a test importing it now gets a
`warn` verdict where it got `pass`; it never fails the check. The CLI and the Action now read the committed text of the
agent instruction files, the root `package.json` and `Makefile` on every run with a local diff, with or without an org
policy, for the stale-instruction signals (Security below). Report v2 gains the optional `injection`, `setupHealth` and
`testIntegrity.exercise` fields and the new message codes; no field, input or code was removed or renamed.

### Added

- Tests exercise the changed lines (A8 step 1, `TESTS_NOT_EXERCISING_CHANGES`, `warn`): a changed JavaScript or
  TypeScript source file counts as exercised when a JS/TS test file the pull request adds or modifies imports it
  directly with a relative import and keeps or raises its assertion count. When at least one changed source file is not
  exercised, the report carries one warning with the counts and up to 10 paths, the new optional
  `testIntegrity.exercise` lists up to 200 paths, and the comment shows one line under "Test integrity" with a collapsed
  list. It is a warning in every test-integrity mode and never fails the check, so a pull request that changes code
  without a test now gets a `warn` verdict where it got `pass`. Test files, declaration and config files, build output,
  vendored, minified and generated files and `coverage.exclude` paths are not asked; import aliases, workspace packages,
  re-exports and per-test coverage are not followed (docs/LIMITS.md). It reads only the touched test files' text the
  signals already read, and is silent in mode `off`, without a diff and without that text. Report v2 gains the message
  code and the optional field; nothing was removed or renamed.
- Stale agent instructions, signals SI01 to SI04: on a change that touches an agent instruction file (`CLAUDE.md`,
  `AGENTS.md`, `.cursor/rules`, `.github/copilot-instructions.md` and the other instruction kinds), or that deletes,
  renames or removes what one names, pharn-ci reports a backticked command whose script is not in the root
  `package.json` or whose target is not in the root `Makefile` (SI01, `SETUP_STALE_SI01`), a backticked path that is not
  tracked (SI02), a linked or `@`-imported file that is not tracked (SI03), all `warn`, and an instruction file last
  changed more than 90 days before HEAD's commit that names a file the change edits (SI04, `info`). Report v2 gains the
  optional `setupHealth.stale` list and the four codes; the PR comment gains a **📄 Instructions** section. No finding
  fails the check, and without a diff nothing is checked.
- Prompt-injection surface scan (H4), signals PI01 to PI05: the lines a pull request adds are scanned for content aimed
  at the next agent that reads the repository. PI01 (default `block`, so it fails the check) flags invisible and
  bidirectional Unicode (zero-width characters, bidi overrides and isolates as in Trojan Source, tag characters, a
  stray byte order mark), with right-to-left marks, Persian and Indic joiners, emoji sequences and locale files left
  alone; PI02 hidden Markdown (HTML comments, reference definitions, link titles) that addresses an agent; PI03 known
  injection phrases from a versioned list (`PH01` to `PH32`); PI04 a base64 or hex blob over 200 characters in an agent
  instruction file; PI05 an instruction file added under `node_modules/`, `vendor/`, `dist/` and similar (PI02 to PI05
  `warn`). Test files, `fixtures/`, `__fixtures__/` and `testdata/` are exempt. Findings go into the new optional
  `injection` object of the report and the comment's 🧬 Content section, as fixed words, phrase ids and code points,
  never file text. New message codes `INJECTION_PI01` to `INJECTION_PI05` and `INJECTION_TEXT_TRUNCATED` (a file too
  large to scan in full), and a new `injection` policy key (`exempt`, `phrases`, `signals`): an app policy can exempt
  paths, add phrases and set severities; a `file:` policy can only add phrases and raise severities. Diff-only: no file
  read, no new input, no new dependency, no network call.

### Security

- The CLI and the Action now read the committed text of the agent instruction files (at most 50, 256 KiB scanned
  each), the root `package.json` and `Makefile`, and `git log` times of up to 20 instruction files on every run with a
  local diff, with or without an org policy. Only inline code, shell blocks, link targets and `@` imports are read; a
  finding names a path or command made of repo-path characters only, and nothing else of the files leaves the job
  (`docs/THREAT-MODEL.md` row C8, residual 40).

## [0.6.0] - 2026-11-08

Two org-policy rules for agent pull requests, and a `.pharn/ci.yml` that may only tighten. P13, agent
self-modification (`POLICY_P13`), blocks an agent pull request that widens its own or another agent's powers in an
agent settings file, an MCP config, a workflow or CODEOWNERS. P14, the agent PR size cap (`POLICY_P14`), fails an agent
pull request that changes more files or lines than the org policy's `agents.max_files` / `agents.max_changed_lines`;
it is opt-in, so a policy that sets neither sees no change. A behaviour change: a stricter `coverage.threshold` or
`setup.require: true` in `.pharn/ci.yml` now applies over a looser `threshold` input (or `--threshold`) or
`require-agent-setup: false`; to get the looser value back, lower it in `.pharn/ci.yml` itself. An added test file
pharn-ci cannot read is now named in the `TEST_INTEGRITY_INDEX_UNAVAILABLE` warning instead of dropped. Report v2 gains
the two message codes; no field, input or code was removed or renamed.

### Added

- Org-policy rule P13, agent self-modification (`POLICY_P13`, default `block`): under an app or `file:` policy, an
  agent pull request that widens its own or another agent's powers is blocked. The Action compares each agent settings
  file, MCP config, workflow and CODEOWNERS file the diff touches between the merge base and HEAD (read from committed
  objects with the caps of the test sources): an allow rule added, a deny rule removed, `defaultMode` changed, a hook
  removed or rewritten, `disableAllHooks` or `enableAllProjectMcpServers` turned on, an MCP server added or changed, a
  secret newly referenced, a workflow permission widened or its block removed, `pull_request_target` added, or a
  CODEOWNERS change other than owners added. One violation per file names the widening in fixed words, never file
  text. A missing diff, or a file that cannot be read or parsed, fails closed. A person's pull request is never
  subject to it, a `file:` policy cannot lower it, and the CLI never runs it. New message code in schema v2, no new
  input, no new dependency, no network call.
- Org-policy rule P14, agent PR size cap, with the new message code `POLICY_P14`: an agent pull request that changes
  more files than `agents.max_files` or more lines (added plus removed) than `agents.max_changed_lines` fails, with one
  path-less violation per exceeded cap that names the count, the cap and the top-level directories touched ("split it
  by area: …"). It is opt-in: set `agents.max_files` / `agents.max_changed_lines` to turn it on. There is no default
  cap, so a policy that sets neither sees no change. Lockfiles, snapshots, `*.generated.*` files and `coverage.exclude`
  paths do not count (`coverage.exclude` is not used when the pull request edits the config in use or a workflow,
  unless the app policy sets the exclusions). A person's pull request is never subject to it, a missing diff fails
  closed, the severity is `block` and a `file:` policy can lower a cap but never raise or remove one. Report v2 gains
  the code only; no field changes.

### Changed

- `.pharn/ci.yml` may now only tighten the coverage threshold and the agent setup requirement, as it already did the
  test-integrity mode. A stricter `coverage.threshold` now applies over a looser `threshold` input or `--threshold`
  flag (with both set, the larger applies; it was the input's), and `setup.require: true` now stays on when the
  `require-agent-setup` input is `false` (it was turned off). This is a behaviour change: a workflow that set a lower
  threshold or `require-agent-setup: false` to relax a stricter config now gets the config's value. An org policy that
  raises the threshold over a config value that was in force names `config` in `POLICY_OVERRIDE_IGNORED`. The file,
  root and format inputs still replace the config's, and exclusions are still the config's plus the input's. No new
  message code and no schema change.
- An added test file pharn-ci cannot read (the test index refuses it as `syntax-error-heavy`, `too-deep` or
  `parser-threw`, its text was dropped or missing at HEAD, or there is no Python index for a `.py` file) is now named in
  `TEST_INTEGRITY_INDEX_UNAVAILABLE` with its reason code, in a sentence of its own after the TI02 and TI05 one: "The
  tests in these added test files could not be read, so they are not checked: …". It was dropped with no trace, so
  its tests were checked by nothing and the report did not say so. The message stays a warning in every mode, is not
  given in mode `off`, and is unchanged when no added file is unread. No new message code and no schema change.
- TI01's detail for a deleted test file with a same-stem test file added now says the base text "could not be parsed"
  when it was read but the test index refused it, instead of saying it was not available. The severity is unchanged.

## [0.5.0] - 2026-11-03

The fixes of the 2026-11-01 review. Test integrity in `block` fails closed when it cannot see the change, TI03 blocks
the ways a skip was written to slip past it, unreadable agent settings and MCP files are errors, and the upload to
pharn.dev is bounded in time and never sent from a `pull_request_target` run. The Action input `fail-on-threshold` is
renamed `fail-on-verdict`; the old name still works, with a warning. Some warnings become errors on purpose: see
**Changed** and **Security**. No schema field or message code was added, removed or renamed.

### Added

- The Action input `fail-on-verdict`, the new name of `fail-on-threshold` (review 2026-11-01, finding 27): it gates on
  the verdict, whatever made it fail, not only on the coverage threshold. `fail-on-threshold` still works when
  `fail-on-verdict` is not set, with a deprecation warning, and is ignored (with a warning) when both are; both stay
  declared in `action.yml`, which no longer gives either a default (the default, `true`, is applied in code, so a set
  old name is never shadowed).

### Changed

- The Action applies two things the pharn.dev app contract already named (review finding 15 f and g). No schema change,
  no new input, no new message code and no new host.
  - The app's `settings.messageMaxBytes` now lowers the upload's per-message cap: the cap is the smaller of 2048 bytes
    and that setting, taken only from a policy response that validated whole in the same run (never under
    `policy: never` or a `file:` policy). The app's other settings (`uploadJunit`, `redactMessages`) and its
    `quarantine` list are validated and still not applied.
  - `meta.mergeBase` is recorded for a run with a local diff: the merge base of the resolved base and `meta.headSha`
    (the pull request's head, so on a `pull_request` run the fork point, not the base tip), one extra local
    `git merge-base` per run at most. Every other run, and a `git merge-base` that fails or prints no object id (a
    shallow checkout), records `null` and changes nothing else. Matrix legs of one job remain a documented limit
    (`docs/LIMITS.md`).
- The Action's `packages/action/dist/index.js` shrinks from about 11.7 MB to about 1.7 MB: the TypeScript parser no
  longer sits inside it. `scripts/bundle.mjs` copies `typescript@5.9.3`'s `lib/typescript.js` byte for byte beside the
  bundle as `packages/action/dist/typescript.js` (9.1 MB, the dist's second committed file), and the Action loads it
  only when a pull request makes it parse a test file or test config, after checking its sha256 against a pin in
  `packages/action/src/vendored-typescript-pin.ts`. A file that does not match the pin fails the step with an error
  naming the file and both hashes, and nothing is reported. A run that parses no test file never reads it. The CLI
  still inlines the parser. No schema change and no new message code. See `docs/THREAT-MODEL.md`, G1.
- One source for three text rules in `@pharn-ci/core` (`text.ts`): the code-unit comparator `byCodeUnit` (about 50
  copies, in core, node-io and the tests, are gone), the surrogate-safe cut `cutCodeUnits` (the `…` inside the limit,
  an option for a cut without it, never inside a surrogate pair) and `utf8ByteLength`. No limit number, message code
  or schema changes. Two byte-level effects: a TI09 value (`base`/`head`) is now cut to at most 80 code units, `…`
  included (it was 81), and a key text to at most 100 (it was 101); and the three cuts that could leave a lone
  surrogate (TI01 and TI06 details, the 500-unit test name) no longer do.

- The Action's `run.ts` items of the 2026-11-01 review. No schema change and no new message code.
  - A PR comment or job summary cut as a last resort (the messages alone over the limit) now closes every collapsed
    `<details>` section it cuts into before the truncation note, so the note is no longer hidden inside it (37).
  - Fewer GitHub API calls (47): a pull request is read once per run (in `pr-number` mode it was read up to three
    times: the target, the agent PR detection and the accept label), and the comments and the token's login are
    listed once for the upload's comment link, the pointer and the sticky comment (they were listed twice when an
    upload was tried, including when the app answered `404`). A failed listing is still asked again by the next
    reader. The `config` and `base-ref` inputs are read once, and the coverage file is read from the inputs after the
    org policy, as the CLI reads it.
  - The base is decided once for the diff and for `report.json` (45): `meta.baseSha` is now the base the diff was taken
    against, recorded only when it is a full commit SHA. With a `base-ref` branch name, a `pull_request` run used to
    record the PR base and a `push` run the previous commit; both now record `null`. A 64-character (SHA-256) commit
    SHA as `base-ref` is no longer also tried as `origin/<sha>`.
  - The warning for a truncated PR-head file list in `pr-number` mode names what may miss files: the agent setup scan,
    the secret scan and the org policy's forbidden-file rule (P08) (48). `docs/THREAT-MODEL.md` residual 36 records
    why a bot's marker comment still counts as pharn-ci's own when the token's login is unknown: no API names an
    installation token's own login.
  - An unexpected exception in the upload is still `failed` with the reason `internal` and never changes the check,
    and its log line now names the error class (never its message); with debug logging (`RUNNER_DEBUG=1`) it then
    fails the step with the message, so it can be found (28). A `413` from the app is still read without its body:
    the app's API defines none, so `maxBytes` stays `null` (29, `docs/LIMITS.md`).
  - Not changed: finding 39 (the two test-sources tests `vi.mock("@pharn-ci/core")`) is dropped. The mock is a pinned
    spy-through to the real `check()`; replacing it would delete the test that pins it, which TI02 correctly blocks.

- Docs and metadata (second review, 2026-11-01): README says nothing phones home only without `id-token: write`, the
  quick precedence sentence no longer claims `.pharn/ci.yml` "can only tighten" (only the test-integrity mode is
  merged; an input replaces the config's threshold, file, root, format and `setup.require`), the token-footprint
  bullet names the accept-label reads, and the AI-agnostic and "fully stateless" sentences name P11 and the opt-in
  upload. `SECURITY.md` best practices name what `id-token: write` turns on. `docs/THREAT-MODEL.md` §1 names the
  pharn.dev app, its responses, `app-url` and the OIDC token, and §3 gains item 37 (the threshold comes from the PR).
  `docs/LIMITS.md` §1 points at TI02, TI05 and TI06 instead of "not detected yet", gains "What P01 misses", and says
  `fail-on-threshold: false` un-gates every cause of a `fail` verdict; `action.yml` says so too, and its
  `github-token` text names the commits read and its fail-closed agent-PR detection. `AGENTS.md` describes Report v2,
  the schemas, the Python index subprocess and the opt-in pharn.dev calls. `docs/MARKETPLACE.md` no longer says the
  listing is refreshed on each release: the Action is not listed yet. `CONTRIBUTING.md` says why secret-pattern
  tests build tokens at test time.
- `Release verify` refuses a run whose `HEAD` is not the `chore: release X.Y.Z (#N)` merge commit, so a tag can no
  longer land on a later PR (v0.2.0 was tagged four PRs after its release PR).
- The skylos-nine fixture pins now cover `fixtures/skylos-nine-pytest/` and `fixtures/skylos-nine-sources/` too, and
  name the commits and reasons of the two `change.diff` edits made before the pins existed (`docs/PRECISION.md` §3).
- Test-only, recorded late: 0.4.0 (#111) moved the growth tests to CPU time and raised four vitest timeouts to 300 s
  (`ac-ti0205-growth`, `ac-ti06-ti12-linear`, `ac-py-index-growth`, `limits`); the growth ceilings themselves did not
  change.
- An org policy that requires a deny rule or a hook (`setup.required_permissions_deny` or `setup.required_hooks`,
  with P03 or P06 at block) now fails the check when the agent settings files could not be read, instead of warning
  (second review, HIGH 4). The files are unread whenever the diff came from the compare API (a shallow checkout, the
  `actions/checkout` default; `pr-number` mode; a failed local diff), so before this a default checkout turned the
  policy's block into a warning and the step passed with the requirement unchecked. `POLICY_SETTINGS_INVALID` is now
  `error` there, as it already was under `policy.required`; use `fetch-depth: 0`. A rule the policy sets to `warn` or
  `off` keeps the warning.
- TI10 reports a test script replaced by a lone `true` or `:` (`"test": "true"`, or `true || vitest run`) as forcing a
  successful exit, like `exit 0` (second review, HIGH 5). `docs/LIMITS.md` lists what TI10 still misses:
  `node -e "process.exit(0)"`, a positional path filter, `--dir` and `--project`.
- `.pharn/ci.yml` refuses a `__proto__` key, bare, quoted or nested: it set the prototype of the parsed map, so a
  `coverage` block under it escaped the unknown-key check (second review, finding 26).
- The PR comment shows the accepted line once: `TEST_INTEGRITY_ACCEPTED` is no longer repeated under Messages when the
  Test integrity section shows the accepted line, and its hint moves under that line (finding 32).
- `TEST_INTEGRITY_MODE_IGNORED` names the config in use when the `config` input points elsewhere than
  `.pharn/ci.yml`; the upload bundle redacts secrets in object keys too; `action.yml` states the `python3`
  requirement; the comment renderer uses the shared unsafe-character set, and the Action reads logins with core's
  `LOGIN_PATTERN` (findings 45, 46 and 48, cleanups). No schema change.
- Tests (findings 12, 35, 41): the uploaded run's report equals the offline one apart from `meta.upload`; every
  declared input and output must be in the never-removed list (`test-integrity` and `accept-label` were missing); the
  policy request treats 409, 413 and 422 as unexpected statuses.
- The PR comment no longer hides a test-integrity finding id whose findings all fall past the 20 it lists: that
  id's `TEST_INTEGRITY_<id>` message now stays under Messages (review finding 10). No schema change.
- No hint tells the reader to loosen the gate (review finding 11): the `POLICY_UNAVAILABLE` hint (also under a P10
  violation) no longer offers `policy: never`, and the `AGENT_SETUP_EXPECTED_MISSING` hint (also under a P01
  violation) asks whoever owns `setup.expect` to change it instead of suggesting removing the tool from it.
- A `file:` policy's looser `test_integrity.mode` is now named in `POLICY_OVERRIDE_IGNORED` when neither the
  `test-integrity` input nor `.pharn/ci.yml` sets a mode (review finding 14). The mode in force is unchanged.
- Docs (review findings 17 and 18): README and `SECURITY.md` name the pull request commits read made on every
  `pull_request` run for agent-PR detection (with an empty or under-scoped token every pull request counts as an
  agent PR), the accept-label reads and every git subcommand; the quick start's `id-token: write` comment and
  the token-footprint bullet say the permission also turns the upload to pharn.dev on.
- Docs (review findings 28 and 30): `docs/LIMITS.md` gains "What P08 misses"; `docs/RELEASING.md` says the
  release PR is the last change merged before the dispatch and that `schemaVersion` is the one v1 field whose
  type changed in Report v2; `CONTRIBUTING.md` names the fixture naming rule and its two historical exceptions.
- TI09 no longer lets a test-runner config made unreadable at HEAD turn a block into a warning (review finding 22):
  a modified or renamed config whose settings were read at the merge base and that is not found at HEAD (an IIFE or
  other opaque wrapper) or cannot be read there (padded past the size cap, nested too deep, a syntax error, dropped)
  is now one `(config)` finding at the mode's level (`block` in `test-integrity: block`; it was a `warn`, or no
  finding for a refused head). An added config and a config already unreadable at base are unchanged. No schema
  change and no new message code.
- `report.json` and the upload now neutralize the same invisible and bidirectional characters the PR comment does
  (U+200B to U+200F, U+202A to U+202E, U+2066 to U+2069 and U+FEFF), besides the control characters: in message
  text, signal details, test names, test-config values and policy violation details each becomes a space or U+FFFD,
  so hidden or reordered text from a pull request cannot reach a consumer of the report (review finding 23). The
  `DIFF_UNAVAILABLE` detail, the coverage file path in `COVERAGE_FILE_MISSING`, `COVERAGE_FILE_EMPTY` and
  `COVERAGE_FORMAT_UNSUPPORTED`, and the reason in `POLICY_SETTINGS_INVALID` are now cleaned too (control characters
  included); text without such characters is unchanged. The `accept-label` input (and a policy's accept label) is
  now also refused when it holds a line or paragraph separator (U+2028, U+2029). No schema change and no new message
  code.
- A `pull_request_target` run is never uploaded to pharn.dev: it asks for no upload token and sends nothing, and
  `meta.upload.status` is `skipped` (pharn-ci refuses to measure its base-branch checkout, so the app would record a
  run that measured nothing). The report, comment, summary, verdict and policy request are unchanged. No schema change.
- The install hint (`Install the Pharn GitHub App …`) now also ends the PR comment and the job summary when the org
  policy request is answered `404`, for example with `upload: never`; a run whose policy request and upload both get
  a `404` shows it once, and a `204` (no policy yet) shows none. No schema change.
- The OIDC token request (for the org policy and the upload, only with `id-token: write`) now gives up after
  30 s, and the run goes on as if the runner offered no token; `@actions/core` alone retried it up to ten times
  with a 3-minute socket timeout each (review LOW 21). No schema change and no new message code.
- `meta.scope` in `report.json` and in the upload is cut to 200 code points with control characters removed, like
  the other run metadata a pull request can influence: the workflow `name:` in it comes from the pull request's
  workflow file (review LOW). No schema change.
- Test integrity in `block` now fails closed when it cannot see the change (review HIGH 4): `DIFF_UNAVAILABLE` and a
  `TEST_INTEGRITY_INDEX_UNAVAILABLE` for which TI02 and TI05, or TI09, did not run at all are now errors in
  `test-integrity: block` (they were warnings; the per-file form stays a warning). The Action now fails the step when
  a local `git diff` against a base that resolves fails, naming the base and `fetch-depth: 0`, instead of falling back
  to the GitHub compare API. In `pr-number` mode, `block` fails when a test file or a test-runner config is modified
  (use `warn` there). No schema change and no new message code.
- TI03 now blocks an unconditional skip added to a test that exists at base however the change writes it (review
  B1): a test renamed to `it.skip(…)` or `it.skipIf(true)(…)` with the same body, a `describe.skip` wrapped around
  existing tests, an existing test moved into a skipped `describe`, and `pytestmark = pytest.mark.skip(…)` added at
  module level or in a test class. When the test index compared the files, TI03 now also reads the base-to-head test
  pairs TI05 reads and the `describe`, test-class and `pytestmark` modifiers around each test, giving one finding per
  line. The Python index and the line reader read `pytestmark`. Deliberate precision change: an unguarded in-body
  `pytest.skip()`, `pytest.xfail()` or `self.skipTest()` added to an existing test now blocks when the Python index ran
  (it warned). The line reader's sentence for a skip in a test the diff shows as new now says only what the diff
  shows: "A skip was added to a test that no removed line of this file opens, so the diff shows it as new." No schema
  change and no new message code.
- Docs: the report.v2 schema now says `DIFF_UNAVAILABLE` is an error with a coverage threshold or in
  `test-integrity: block`, and `TEST_INTEGRITY_INDEX_UNAVAILABLE` is an error in `block` when TI02 and TI05, or TI09,
  did not run at all (the levels #126 shipped). `docs/THREAT-MODEL.md` §3 now renders residual numbers 8 to 35 as
  written, the numbers the docs and tests cite. No code change.
- `*.test.mts`, `*.spec.mts`, `*.test.cts` and `*.spec.cts` files are test files, so TI01, TI03, TI04 and the other
  test-file signals read them, and TI13 no longer fires in them (review 2026-11-01, finding 13). The eight JS/TS
  extensions are one exported list, `JS_TS_EXTENSIONS` in `@pharn-ci/core`, that every site derives from.

- After a successful upload to pharn.dev, the PR comment an earlier run of the same workflow and job left is updated
  to one line pointing to the run on pharn.dev, instead of keeping its old verdict beside the Pharn GitHub App's
  comment (review finding 7). Nothing is created or deleted; a failed update is a warning.
- The upload to pharn.dev now ends within 90 s of its start (review finding 8): each request and the `PUT` is cut off
  at the time left, the retry happens only when enough time is left, and running out is a failed upload (reason
  `…:deadline`) that never fails the check. A slow pharn.dev could take about 6 minutes, past the recommended
  `timeout-minutes: 5`. No schema change.
- A failed `git ls-files` (or, in PR-number mode, a failed listing of the PR head's tree) now fails the Action step,
  as it already failed the CLI. It used to warn and run the agent setup, secret and policy checks on an empty file
  list, which passed them and skipped the coverage path check (review finding 9).
- A base that resolves to HEAD or a descendant of it (`base-ref: HEAD`, `base-ref: ${{ github.sha }}`, or the CLI's
  `--base HEAD`) is now `DIFF_UNAVAILABLE`, an error with a threshold or in `test-integrity: block`, instead of a
  `NO_COVERABLE_CHANGES` pass on an empty diff (review finding 13). Running the CLI with a threshold on a branch
  that equals its base now exits 1.
- The PR comment and the job summary show a 20-cell bar of the diff-coverage percentage (`▰` covered, `▱` not)
  above the "**N%** of changed lines covered" line. No schema change.
- The TI03 hint leads with the fix, as the other block hints do: "Remove the skip so the test runs again, or say in
  the PR why it must stay", then the accept label (review 2026-11-01, A4-F5).
- Test-only (review SPEC finding 29): the markdown render tests compare with committed files byte for byte
  (`fixtures/markdown/`, `fixtures/coverage-paths/package-relative/`) instead of snapshots that `pnpm test -u` could
  silently rewrite. No output changes.

### Security

- A pull request can no longer lower the coverage threshold past TI14 by putting a Unicode space before the comment
  (`threshold: 50<U+00A0># lowered`): the config reader opened a comment after any `\s` character and set the gate
  to 50, while TI14 read the line by YAML's rule (space or tab only), saw no number and stayed silent. Both now share
  one comment rule (`findComment`), and the config refuses a `#` that follows any other space, with an error naming
  the character. TI14 also fails closed when a removed threshold is replaced by a value it cannot read as a plain
  number, such as one padded past the 400-character kept-line cap. A config that relied on such a space before `#`
  now fails with that error; replace the character with a space.
- The dependency audit in CI and in the release job runs at `--audit-level=moderate` instead of `high` (second
  review, HIGH 3): the Action bundles its production dependencies into `packages/action/dist`, and two of the five
  undici 6.29.0 advisories were moderate. A known moderate advisory in a production dependency now fails the build.

- The undici bundled into the Action moves from 6.29.0 to 6.29.1 (review HIGH 6). It carries every GitHub API request
  and the OIDC token request, and 6.29.0 has three high and two moderate advisories (GHSA-xjj6-f33q-929c,
  GHSA-2m5v-pch6-74hx, GHSA-qrxm-fqhp-jwvm, GHSA-4qv8-2p9j-2685, GHSA-9fm3-97px-rjf6). It is a lockfile-only change
  with a rebuilt `packages/action/dist`: no source, input or output change. CI and the release job now run
  `pnpm audit --prod --audit-level=high` after install, so a high or critical advisory in a production dependency fails
  the build before it can ship.
- Unparseable or binary agent settings and MCP files are now errors whatever the policy lists (review A3-F2). A
  settings file that is too deep, not JSON, not an object or binary used to be only a warning unless the policy set a
  required deny list or hook list, and such an MCP file was always only a warning, so a pull request could pad
  `.claude/settings.json` or `.mcp.json` past the parser's depth limit, keep it valid for Claude Code and loosen the
  policy without a block. Now `POLICY_SETTINGS_INVALID` is an `error` and the verdict fails, and P09 blocks an edit to
  such a file. This is a deliberate tightening: a repository with an already broken settings or MCP file under a policy
  that reads it now fails where it warned (P02 is in force under every policy, so this applies to any policy
  document). No schema change and no new message code.
- `SECURITY.md` and the Marketplace listing text no longer say agent setup files are never read (review A7-F1). The
  Data handling table now says check A7 reads the machine-readable agent config files at `HEAD` for committed secrets
  and policy mode reads the settings, MCP and instruction files, and a new row says where that text goes: it stays in
  the job and never reaches the comment, the summary, the log, `report.json` or the upload. Documentation only.
- `SECURITY.md`'s Data handling table now names the run upload to pharn.dev (review HIGH 5). It said the org policy
  request was the only thing sent to Pharn and that nothing else was; a new row lists the run upload's two `POST`
  requests to the `app-url` origin and their body fields, the `PUT` of `report.json` and `meta.json` to the signed
  storage URL, every `meta.json` field (including `commentUrl`), how `report.json` is redacted and capped, the one
  retry, that the first request goes out before pharn-ci knows whether the Pharn GitHub App is installed, and how to
  turn it off. The README's security section now says that table lists what goes to pharn.dev too. Documentation
  only.
- A bug in pharn-ci's own code no longer reads as bad input (review finding 28). The test-file index, the JS and JSON
  test-config readers and the Python output mapper caught every exception and reported it as `parser-threw`,
  `too-deep`, `syntax-error`, `invalid-json` or `bad-output`, and the policy validator and `indexPythonTestSources`
  turned it into an invalid policy or `python-failed`; a fault in them now escapes and fails the run (Action step
  failed, CLI exit 2), while a file the parser genuinely throws on is refused as before. Only the third-party call
  (`createSourceFile`, `JSON.parse`) stays inside a `try`. The unused `couldNotValidate` message is removed.

## [0.4.0] - 2026-10-27

Org policy and the app link-up. The Action can fetch an org policy (`policy` input) and upload the redacted run bundle
(`upload` input) to the pharn.dev app, a new policy mode reads agent settings and MCP configs (rules P01–P11), agent PRs
are detected (`meta.isAgentPr`), and check A7 scans agent configs for secrets. With no policy and no app the report is
the one 0.3.0 produced; nothing was removed or renamed. See **Security** for the new network surface and file reads.

### Added

- Org policy rules P02–P06, and policy mode: with a policy in force the CLI and the Action read the tracked agent
  settings files (`.claude/settings.json` and `.claude/settings.local.json`, root and nested) and, when the policy lists
  MCP servers, `.mcp.json`, `.cursor/mcp.json` and `.vscode/mcp.json`, at HEAD. P02 flags an allow rule that overlaps
  a forbidden permission, `defaultMode` `bypassPermissions` or `auto`, and `additionalDirectories`; P03 a missing
  required deny rule; P04 an MCP server that is not allowlisted; P05 a forbidden MCP server; P06 a missing required
  hook. New message codes `POLICY_P02` to `POLICY_P06` and `POLICY_SETTINGS_INVALID` (a file the rules could not fully
  use, or did not read); P09 now judges those edits as a block, warn or info. Nothing read from a file is printed.
- `meta.isAgentPr` in the Action's report, with `meta.prAuthor`, `meta.prLabels`, `meta.coAuthors` and `meta.agentHint`:
  whether the pull request counts as an agent PR, from its author, its commits' authors, committers and
  `Co-authored-by` trailers, and its labels (`agent` and `ai-generated` by default). Seven known agents are recognized.
  Evidence that cannot be read in full (an unknown author, unreadable commits, more than 250 commits) counts as an agent
  PR. Metadata only: the verdict, the messages, the comment and the exit code do not change. In core: `detectAgentPr`,
  `parseCoAuthorTrailers`, `agentPrMetaFields`, `withAgentPrMeta`, `KNOWN_AGENTS` and `DEFAULT_AGENT_LABELS`.
- `schema/policy.v1.json`: the JSON Schema (draft 2020-12) for version 1 of the policy document, the file that will
  tell pharn-ci what "safe to merge" means for a repository, shared with the pharn.dev app. A pure validator in core
  (`validatePolicy`, and `parsePolicyJson` for JSON text) checks a document against it: it never throws, never
  repeats a value from the document in an error, and bounds its work on any input. The org policy entry below is
  what reads it.
- Org policy. The Action takes two inputs, `policy` (`auto`, `never`, `required` or `file:<path>`, default `auto`) and
  `app-url` (default `https://pharn.dev`), and the CLI two flags, `--policy-file <path>` and `--no-policy`. With
  `policy: auto` or `required` and an OIDC token (`permissions: id-token: write`), the Action makes one `GET` of the
  pharn.dev policy endpoint, sending only the OIDC token and the repository name, and applies the served policy over
  the workflow inputs and `.pharn/ci.yml`: it raises the threshold, `setup.require` and the test-integrity mode,
  replaces the exclusions and the coverage root, sets per-signal severities and the accept label, and adds
  `setup.expect` tools. A `file:` policy carried by the pull request can only tighten. Two new message codes:
  `POLICY_UNAVAILABLE` (`warn`, `error` under `policy: required`) and `POLICY_OVERRIDE_IGNORED` (`warn`). With no
  token, `policy: never` or no policy, the report is the one it was.
- Check **A7**, secrets in agent configs. The CLI and the Action read the committed text at `HEAD` of the
  machine-readable agent setup files (`.mcp.json`, `.cursor/mcp.json`, `.vscode/mcp.json`, `.claude/settings*.json`,
  `.codex/config.toml`, `.gemini/settings.json`, `opencode.json`, `.aider.conf.yml`, the files under `.claude/hooks/` and
  the `.json`, `.yaml` and `.yml` files under `.continue/rules/`; never the Markdown kinds) and report ten shapes of
  secret (GitHub, Anthropic, OpenAI, Google, AWS, Slack, Stripe, private keys, URL passwords and tokens, and secret-like
  values under secret-named keys). Twelve message codes, `AGENT_CONFIG_SECRET_S01` to `AGENT_CONFIG_SECRET_S11` and
  `AGENT_CONFIG_SECRET_UNSCANNED`: S01 to S09 are `error` and fail the check, S10 is `warn`, S11 is `info`, and files that
  could not be scanned are named in the unscanned code (`error` when a drop could hide a secret). Report v2 only gains
  codes; the message-code description in `schema/report.v2.json` names them. In the Action, the files are read only for
  a diff from the local checkout; in PR-number mode and for a compare-API diff the message says nothing was read.
- A redaction module in `@pharn-ci/core`: `findSecretSpans`, `redactSecrets`, `truncateUtf8`, `redactMessage` and
  `MESSAGE_MAX_BYTES`. Nothing outside check A7 uses it yet.
- Upload of the run to pharn.dev. The Action takes an `upload` input (`auto` or `never`, default `auto`) and sets a
  `run-url` output. With `auto`, a job that grants `id-token: write` and an organization that installed the Pharn
  GitHub App get the redacted `report.json` and a new `meta.json` uploaded; the App then comments on the pull request,
  so the Action posts no comment of its own, and a `404` from the app puts an install hint under the comment and the
  summary. A failed upload never fails the check; a report over the limit adds the `UPLOAD_TOO_LARGE` message code
  (`warn`). `schema/upload-meta.v1.json` describes `meta.json`. In core: `buildUploadMeta`, `buildUploadBundle`,
  `buildUploadTar`, `withUploadOutcome` and `UPLOAD_REPORT_MAX_BYTES`.
- Org policy rules P01, P08, P09 and P10. A policy that sets `setup.require` or `setup.expect` (P01) raises
  `NO_AGENT_SETUP_FILES` and `AGENT_SETUP_EXPECTED_MISSING` to the rule's severity; a tracked file that matches a
  `setup.forbidden_files` pattern (P08) is a new `POLICY_P08` error; a pull request that edits the policy file it is
  checked against, the config or a workflow while it sets a value looser than the policy, or an agent settings file
  the policy checks (P09) is a new `POLICY_P09` error (a warning for an agent settings file); an unreadable policy
  (P10) stays `POLICY_UNAVAILABLE`. `policy.rules` sets each rule's severity, and a `file:` policy can only raise it.
  The findings are in the report's `policy` object and a new Policy section of the PR comment; without a policy the
  report and the comment are the ones they were.
- Org policy rule P11, an agent pull request that changes a protected path. A policy that lists `agents.protected_paths`
  makes every path of an agent PR's diff that matches one of the globs (a rename counts by both its paths) a P11
  violation, and one new `POLICY_P11` message names up to 20 paths and the evidence that made the pull request an agent
  PR, as fixed words. `agents.protected_paths_mode` and `policy.rules.P11` set the severity (`block` by default; a
  `file:` policy always blocks); a person's pull request is never subject to it, and a missing diff fails closed. The
  policy's `agents.labels` and `agents.extra_logins` now add to the default agent labels and logins. A pull request
  that counts as an agent PR only because its evidence could not be read gets one `AGENT_PR_DETECTION_INCOMPLETE`
  message (`warn`) that says why. CLI runs have no pull request, so P11 never fires there.
- Org policy rule P07, agent instruction files that disagree. Under a policy, when two instruction files of one
  directory (`CLAUDE.md`, `AGENTS.md`, `GEMINI.md`, `.cursor/rules`, `.claude/rules`, `.github/copilot-instructions.md`
  and the other instruction kinds) name different package managers (`npm`, `pnpm`, `yarn`, `bun`) or test runners
  (`vitest`, `jest`) in inline code or shell blocks, each is a P07 violation with its path, its line and the tools as
  fixed words, and one new `POLICY_P07` message names up to 20 files (`warn` by default; `setup.consistency` and
  `policy.rules.P07` set the severity, and a `file:` policy can only raise it). Files that could not be read or compared
  are reported too. Without a policy, or with P07 switched off, nothing is read and the report is the one it was.

### Changed

- Agent PR detection runs on every pull request run, not only on runs whose report carries `meta`, so the Action reads the
  pull request's commits (`GET /repos/{owner}/{repo}/pulls/{n}/commits`) on every pull request run. On its own the flag
  still changes no verdict, message, comment or exit code; under a policy with protected paths, P11 uses it.

### Security

- A `file:` org policy that the pull request edits is also read at the merge base, from committed git objects only
  (never the working tree, no symbolic link followed, at most 1 MiB), and its labels, logins and protected paths count
  together with the pull request's own: a pull request cannot remove a protected path or an agent label by editing the
  policy file. When the merge-base version cannot be read, an edited policy file makes the pull request an agent PR.

- The Action makes one new read-only GitHub API call, `GET /repos/{owner}/{repo}/pulls/{n}/commits` (at most 3 pages of
  100), and reads the text of the pull request's commit messages in memory for the agent PR detection. A message is
  capped at 65,536 UTF-16 code units, read for at most 50 trailers in linear time, and never stored, logged or sent;
  only fixed words, valid logins and the trailers of known agents reach the report. `docs/THREAT-MODEL.md` has the new
  surface A5 and residual risks 22 and 23.
- No A7 message, and nothing else the report, the comment or the summary carries, names a secret's value, its key or
  any other text of an agent config file: a message holds the shape id, a path in a code span and a line number.
- The upload is a new network surface of the Action: two `POST` requests to the app origin and one `PUT` to a signed
  storage URL, only with `upload` not `never` and a job that grants `id-token: write`. Only the redacted `report.json`
  and `meta.json` leave the job, never file contents, diffs, coverage files or logs; the token and the signed URL are
  masked and never logged, and nothing the app answers is quoted. `docs/THREAT-MODEL.md` has the new row D7 and residual
  risk 27: a same-repository pull request runs its code in the job that can mint the upload token.
- Org policy rule P07 reads the committed text of the agent instruction files (the Markdown instruction kinds) at `HEAD`
  from git objects, under a policy with P07 in effect, in memory only, with the same caps as check A7 (200 files, 512 KiB
  each, 16 MiB in all) and a linear reader. The text is never written, logged, uploaded or put in the report: a violation
  holds only fixed words, the tool words, a path and a line number. `docs/THREAT-MODEL.md` has the new row C6 and
  residual risk 35.

## [0.3.0] - 2026-10-26

Test integrity now reads the tests themselves. Nine new signals (TI02, TI05, TI06, TI07, TI08, TI09, TI12, TI15 and
TI16) compare what a change does to its test files, test-runner configs and sources, for JS/TS and Python alike, and the
report lists the tests a change adds, removes, modifies or renames. With `test-integrity: block`, a pull request that
passed under 0.2.0 can now fail: see the first entry under **Changed** for what, and how to get the 0.2.0 outcome back.
No input, output or message code was removed or renamed, the default mode is still `warn`, and the report is still
Report v2 with two optional fields added.

### Added

- Signal **TI02**, a test removed, and the code `TEST_INTEGRITY_TI02`. With TI05, the first signals that compare the
  text of the test files a change modifies at the merge base and at HEAD (JS/TS and, through the Python test index,
  `.py` files). TI02 reports a test with no counterpart left in the touched test files by name or by a similar body,
  `block` in mode `block` and `warn` in mode `warn` and for a computed name, at its base path and base line. It clears a
  test renamed in place in its describe, hand-written tests replaced by an `it.each` table, and a test moved to another
  touched file under a new name when its body closely matches. No rule clears a test by its name alone: a removed test
  is cleared by the same leaf name in another touched file only when that test holds the body.
- Signal **TI05**, assertions emptied or dropped, and the code `TEST_INTEGRITY_TI05`. It reports a test that had
  assertions and has none at head (`block` in mode `block`), or fewer with the rest of its body unchanged (`warn`), at
  its head path and head line.
- Signal **TI06**, a test weakened, and the code `TEST_INTEGRITY_TI06`, always `warn`. TI06 compares each matched test at
  the merge base and at HEAD and reports a strong matcher replaced by a weak one (`toBe` to `toBeTruthy`), an
  `expect.assertions` or `expect.hasAssertions` guard lowered or removed, an assertion that compares a literal with
  itself added, and an assertion moved into a `try` block with a `catch` or after an early `return`. It reads the
  subject of `expect(…)` for `toBe`, `toEqual` and `toStrictEqual`, so `typeof`, `instanceof`, `.length`, `!!x`, `null`
  and `undefined` rewrites to the matcher they equal are not a weakening. The detail is fixed text and matcher labels,
  never a test name.
- Signal **TI07**, an expected value edited to match, and the code `TEST_INTEGRITY_TI07`. It warns, in modes `block` and
  `warn` alike and so never fails the check, when a test of a modified JS/TS or Python test file changes only literals
  inside the expected-value arguments of its assertions (the Jest and Vitest matchers, chai's `equal`, node:assert's
  `assert.equal` family, unittest's `assertEqual` family and the operand after `==` in a pytest `assert`) and the change
  also edits a JS/TS or Python source file. The finding names the test and the matcher, never the literal.
- Signal **TI08**, snapshot churn, and the code `TEST_INTEGRITY_TI08`. It warns, in modes `block` and `warn` alike, when a
  change modifies, deletes or rewrites more than 10 snapshot files (`__snapshots__` directories, `.snap` and `.ambr`
  files), when a JS/TS test file rewrites 10 or more `toMatchInlineSnapshot(` lines, or when a snapshot-update flag
  (`-u`, `--update`, `--updateSnapshot`, `--update-snapshots`, `--snapshot-update`) is added to a `test*` script in
  `package.json` or `--snapshot-update` to a pytest config file.
- Signal **TI09**, a test-runner setting loosened, and the code `TEST_INTEGRITY_TI09`. TI09 compares the base and head
  text of the touched test-runner config files: `vitest.config.*`, `vite.config.*` (now read as a test-config file by the
  CLI and the Action), `vitest.workspace.*`, `jest.config.*` and the `jest` key of `package.json`, `playwright.config.*`,
  `.mocharc.*`, `pytest.ini`, `tox.ini`, `setup.cfg` and `pyproject.toml`. A fixed list of keys is judged: a lowered
  or removed coverage threshold, a narrowed test list, a widened exclusion (build directories, `node_modules` and
  `.d.ts` files excepted), `passWithNoTests`, `allowOnly` or `bail` turned on, a `grep` added, `forbidOnly` turned off
  and a pytest `addopts` that gains a deselecting option are `block` in mode `block` and `warn` in mode `warn`; a raised
  retry count or timeout, and a value that is not a literal, are always `warn`. The projects of a vitest or jest `projects` list are matched by name
  (`test.name`, `displayName`) or by position and only their test-list keys are compared, so an unrelated key changed in
  a project gives nothing. The finding sits at the head path and the head line of the key (no line for JSON). A config
  that cannot be read, or the whole signal when a side of the test sources is unavailable, adds a TI09 sentence to
  `TEST_INTEGRITY_INDEX_UNAVAILABLE`.
- Signal **TI12**, a module under test mocked, and the code `TEST_INTEGRITY_TI12`, always `warn`. TI12 reports a new
  `vi.mock`, `jest.mock` or Python `patch` of a source file the same change edits, once per test file and target, with
  the mock's specifier sanitized and cut to 120 characters.
- Signal **TI15**, the test may be special-cased, and the code `TEST_INTEGRITY_TI15`, at level `info`: it never blocks or
  warns, in modes `block` and `warn` alike. It fires when a condition added to a JavaScript, TypeScript or Python source
  file (`===`, `!==`, `==`, `!=`, a `case` label or a Python `in (...)` group) compares with a string or number literal
  that a test file in the same change also adds. It matches only inside the same package (the nearest `package.json` or
  `pyproject.toml`), leaves out `examples`, `benchmarks`, `bench`, `docs` and `fixtures` directories, needs 6 characters
  or 4 significant digits, and lists at most 10 findings per change (the message says how many more). The finding names
  the source line, the literal's kind and length and the test file, never the literal's text. It is `info` because 0 of
  30 sampled TI15 findings were right on the 600-PR precision corpus (`docs/PRECISION.md`).
- Signal **TI16**, a lint or type suppression in tests, and the code `TEST_INTEGRITY_TI16`. It gives an `info` finding,
  which never blocks and leaves the verdict at `pass`, when a JS/TS or Python test file adds a comment that switches off
  a linter or type checker.
- At most 20 findings per file and signal are listed for TI02, TI05, TI06, TI09 and TI12, and the messages say how many
  were left out.
- The code `TEST_INTEGRITY_INDEX_UNAVAILABLE` (warn). It names the touched test files that could not be compared, with a
  reason code each, or says that TI02 and TI05 did not run.
- Tests-changed summary: `testIntegrity.changes` in `report.json` (optional, in `schema/report.v2.json`) lists the tests a
  change adds, removes, modifies or renames, with counts per test file, and the comment gains a collapsed "Tests changed"
  table with the counts per test file. Test names are in `report.json` only, cut to 120 characters, at most 200 entries.
  An `.each` replacement is listed once under renamed.
- `testIntegrity.languages` in `report.json` (optional) lists the languages (`js`, `py`, `ts`) the test indexes parsed.
- Python parity with JS/TS. **TI03** and the Python test index resolve pytest marker and unittest decorator aliases
  bound by a test file's own top-level imports (`import pytest as pt`, `from pytest import mark as m`,
  `from unittest import skipIf as si`), so TI02, TI05 and TI06 see through them too; TI03 also reads
  `@unittest.expectedFailure` and `pytest.xfail(`. **TI09** reads pytest 9's native `[tool.pytest]` table of
  `pyproject.toml` beside `[tool.pytest.ini_options]`. `docs/LIMITS.md` gains a Python parity table and the list of
  Python misses.
- The official precision results for v0.3.0, in `docs/PRECISION.md`: 600 PRs, 0 errors, TI01, TI02 and TI11 each
  falsely block 1 of 600 PRs and ship as block, and the reviewed CSV is `fixtures/corpus/review.csv`.
- The Skylos nine reproduced for pytest under `fixtures/skylos-nine-pytest` (eleven cases, the nine plus an aliased skip
  and a `mock.ANY` variant of the always-true matcher), pinned by tests that run `check()` with the real Python index.
  The signals catch **8 of 9** for pytest, and the vitest `skylos-nine` benchmark under `fixtures/skylos-nine/` now
  catches **7 of 9**, up from 2 of 9 in 0.2.0 (`emptied-assertion`, `deselect-setting`, `replaced-test`,
  `loosened-assertion` and `edited-expected-value` are new). `docs/PRECISION.md` gains a section with the case-by-case
  table, and `docs/LIMITS.md` gains the TI17 proposal for the always-true matcher (a proposal only, nothing implements it).

### Changed

- **What can now fail a pull request in mode `block`** that passed under 0.2.0: a removed test (TI02), a test left with
  no assertions (TI05), a loosened test-runner setting (TI09), a skip of an existing test written through an aliased
  pytest marker or unittest decorator, or `@unittest.expectedFailure` (TI03), and a deleted test file replaced by a test
  file of the same name whose tests are not found again by body (TI01, below). Mode `warn`, the default, reports the
  same findings without failing the check. To get the 0.2.0 outcome back on one pull request, a reviewer who is not its
  author applies the accept label (`pharn/accepted`, the `accept-label` input), which downgrades its block findings to
  `warn`; to get it back for every pull request, set `test-integrity: warn`.
- **TI01** no longer lets a name stand in for a test's code. A deleted test file replaced by a test file of the same
  name is `info` only when every test it held is found again by body in a new test, and stays a `block` when the tests
  are hollow or when no test sources are given (the two `info-migration` diffs checked diff-only are now a `block`).
  TI01 also gives `info` when every test a deleted test file held is found again, by name and by body, in another test
  file of the change; those moved tests are judged by TI05, TI06 and TI07. The rules and their limits are in
  `docs/LIMITS.md`.
- **The Python test index needs `python3`.** The CLI and the Action index the Python test files of a change with
  `python3` (or `python`, 3.8 or newer) when the change modifies one; with JS/TS-only changes nothing runs. Without a
  usable interpreter the touched Python test files are named in `TEST_INTEGRITY_INDEX_UNAVAILABLE` (warn) with a reason
  code (`python-not-found`, `python-too-old`), the signals that compare test text skip them, and the diff-only signals
  still run. The repository's own tests that need `python3` now fail, instead of skipping, when it is missing.
- pharn-ci now reads the base and head text of the test and test-config files a change touches from local git. When
  that fails on git, the CLI writes one stderr line and the Action one log line naming the failed git step.
- The diff reader now keeps the text of `pytest.ini`, `pyproject.toml`, `setup.cfg` and `tox.ini`, and a cut one is
  named in `TEST_INTEGRITY_TEXT_TRUNCATED`.
- The action and CLI dist now carry the TypeScript parser, so the Action dist is larger (about 11 MB, under 12 MB).

### Fixed

- **TI11** compares test commands by a key per test part, so a package-manager swap (`bun run test` to `pnpm run test`)
  is no longer a removed step; a narrowed run and a test job moved to another workflow file are still a `block`.
- **TI01** no longer counts a `.snap` file as a deleted test file (the `TEST_FILES_DELETED` message still lists it).

### Security

- The Python test index runs the runner's own `python3`, found on the job's `PATH`, on the text of the pull request's
  Python test files. It only parses them (`ast.parse`), in isolated mode, with no shell, a minimal environment, a 30 s
  timeout and a 64 MiB output limit; a hostile interpreter earlier on `PATH` is a residual risk. See
  `docs/THREAT-MODEL.md` (row C3, residual risk 20).

## [0.2.0] - 2026-10-25

### Added

- The accept label, the `accept-label` Action input (default `pharn/accepted`, at most 50 characters). In
  `test-integrity: block` on a `pull_request` or `pr-number` run, a pull request that carries the label, applied last by
  a user account that is not the PR author, has its block signals downgraded to `warn`: the report gains the
  `TEST_INTEGRITY_ACCEPTED` message (info), `testIntegrity.accepted` and, for a non-default name,
  `testIntegrity.acceptLabel`, and the comment says who accepted it. A label that does not count (the author or a bot
  applied it, no labeling event, or anything unreadable) adds `TEST_INTEGRITY_ACCEPT_IGNORED` (warn) and the blocks
  stand. The Action reads the pull request and its issue events (at most 10 pages of 100) with `pull-requests: read` or
  `issues: read`; the CLI never honours the label, and `test_integrity.accept_label` in `.pharn/ci.yml` is refused. The
  TI03, TI10 and TI13 hints now name the label.
- The `test-integrity` Action input and `--test-integrity` CLI flag (`block`, `warn` or `off`, default `warn`),
  and a `test_integrity.mode` key in `.pharn/ci.yml` that can only make the check stricter than the input. The
  report's `testIntegrity.mode` and `testIntegrity.source` say which mode applies and where it came from, a
  looser config value is ignored with the new `TEST_INTEGRITY_MODE_IGNORED` message (warn), mode `off` adds
  `TEST_INTEGRITY_OFF` (info), and the PR comment and job summary gain a "🔍 Test integrity" section.
- Signal **TI01**, test file deleted: a deleted test file whose removed lines define tests, or a test file renamed to
  a path that is not a test file (edited or not, since a rename shows only the lines it edits), is reported in
  `testIntegrity.signals` and in one `TEST_INTEGRITY_TI01` message,
  `block` in mode `block` (a failing check), `warn` in the default mode. It is `info` when the same change also
  deletes the source file of the same name, deletes other files of the test's package, or adds a test file of the
  same name (a migration); helpers, fixtures and an `__init__.py` under `tests/` do not count. The "🔍 Test
  integrity" section lists the findings. Test files are now recognized by the spec's globs: `.test.` and `.spec.`
  with a JavaScript or TypeScript extension, `.e2e.ts`, `.pw.ts`, `test_*.py`, `*_test.py`, `*_test.go` and the
  `test`, `tests` and `__tests__` directories. `TEST_FILES_DELETED` is unchanged and now uses the same detection.
- Signal **TI14**, diff-coverage exclusions widened: a change to the pharn-ci config in use (`.pharn/ci.yml`, or the
  `config` input) that lowers or removes `coverage.threshold`, or adds a coverage exclusion, is reported in
  `testIntegrity.signals` and in one `TEST_INTEGRITY_TI14` message, `block` in mode `block`, `warn` in the default
  mode. Raising a threshold, removing an exclusion and unrelated settings never fire. `CONFIG_CHANGED_IN_DIFF` is
  unchanged.
  The config lines are read as the config reads them: a quoted key, a quoted or escaped value and any number of
  decimals all count.
- Signal **TI11**, CI stopped running tests, from the diff of workflow files (`.github/workflows/*.yml|yaml`),
  reported in `testIntegrity.signals` and in one `TEST_INTEGRITY_TI11` message. `block` in mode `block`: a removed
  test command (`pnpm test`, `vitest`, `jest`, `pytest`, `go test`, ...) that no workflow adds again, and a removed
  `pull_request` trigger. `warn` in every mode but `off`: a shrunk flow-list matrix, an added
  `continue-on-error: true`, an added `if:` that is a literal false or leaves pull requests out, and a
  `timeout-minutes` of 0 or 1. Which step a line belongs to cannot be seen without context lines, hence the warnings.
- Signal **TI03**, a skip added to a test file, from the kept text of the diff, reported in `testIntegrity.signals`
  and in one `TEST_INTEGRITY_TI03` message. It reads JS/TS (`.skip`, `xit` and the other `x` heads, `.todo`, `.fails`,
  `skipIf`, `runIf`, `this.skip(`), Python (`@pytest.mark.skip`, `skipif`, `xfail`, `@unittest.skip*`, `pytest.skip(`) and
  Go (`t.Skip(`, `t.Skipf(`, `t.SkipNow(`). An unconditional skip of a test the diff shows existed is `block` in mode
  `block`; a conditional skip, a skip inside a test body, and a skip in a test the change adds are `warn`. A skip that
  was already there (an edit, a move) never fires, and environment guards such as `skipIf(!hasCamera)` or
  `pytest.skip("REDIS_URL not set")` stay `warn`.
  At most 20 findings per file, with the skips of existing tests kept first, so warn findings never push a block out.
- Signal **TI04**, a focused-run marker added to a JS/TS test file (`.only`, bare `fit(` or `fdescribe(`), reported
  in `testIntegrity.signals` and in one `TEST_INTEGRITY_TI04` message, `block` in mode `block`, `warn` in the default
  mode. `solver.fit(x)`, `def fit(self)`, comments, strings and files that are not tests never fire; a marker that was
  already there (an edit, a move) does not fire either.
- Signal **TI10**, a test script weakened, from the diff of a modified or renamed `package.json` (root or nested),
  reported in `testIntegrity.signals` and in one `TEST_INTEGRITY_TI10` message, `block` in mode `block`, `warn` in the
  default mode. In a script whose key starts with `test`, an added `|| true`, an `echo` or `exit 0` as a command,
  `--passWithNoTests`, `--testPathPattern` and `-t` or `--testNamePattern` each fire once per line, unless a removed
  line of the same key already had that form; a removed `pretest` or `posttest` script fires too. `--passWithNoTests`
  stays quiet when no tracked file is a test file. Other scripts, an added or deleted `package.json` and a pure edit
  that keeps the weakening never fire.
- Signal **TI13**, a coverage-ignore comment added to source, reported in `testIntegrity.signals` and in one
  `TEST_INTEGRITY_TI13` message, `block` in mode `block`, `warn` in the default mode. An added Istanbul, V8 or C8
  ignore hint in a comment of a JS/TS file, or a `# pragma: no cover` in a Python file, that is not a test file fires;
  a marker that was already there (an edit, a move) never does.
- The unified-diff parser keeps the text of added and removed lines per hunk for test files, the pharn-ci config in
  use, workflow files, every `package.json` and the JavaScript, TypeScript and Python source files (at most 5000 lines
  per file, 400 characters per line; `textTruncated` marks a cut file), for the signals that read line text. `readDiffChunks` takes an optional `{ configPath, repoRoot }` so a custom
  config path works through the stream as it does through `check()`.
- The `accept-label` input also refuses invisible formatting characters (zero-width marks, bidirectional overrides
  and isolates, a byte order mark inside the name), which could make the hint around the label read differently from
  what it says. A spelling of `pharn/accepted` in other letter case is read as the default, so the report, the hints
  and the sign-off line name the same label. The comment shows those characters in a path or label as U+FFFD.
- The PR comment and job summary follow the Report v2 layout. The summary table gains a Test integrity column (`off`,
  `none (warn)`, or the number of findings and how many block), and the headline sentence counts the findings when
  there are any. The "🔍 Test integrity" section lists block findings first, then warn, then info, shows 10 and
  collapses the next 10 in a `<details>` block. The Messages section leaves out each `TEST_INTEGRITY_TI*` message
  whose findings the section lists, so a finding and its hint appear once; `report.json` keeps every message.
- Precision of the diff-only signals, from a review of the base-rate fixtures. TI11 reads a quoted `"on":` key and the
  test commands `npm t`, `pnpm -r test`, `pnpm --filter <pkg> test`, `pnpm vitest`, `pnpm exec`, `bun x`,
  `node --test`, `bun test`, `deno test`, `tox`, `nox` and the `uv`, `poetry`, `pipenv`, `pdm`, `hatch` and `rye run`
  wrappers. TI10 reads `; true`, `|| :` and `; :` as ignoring the exit status, no longer reads a banner
  (`echo start && vitest run`) as a weakening, and no longer reads mocha's `-t` (its timeout) as a name filter. TI13
  reads coverage.py's `# pragma: nocover`. TI03 reads a Python skip decorator above an edited `def` line, or above an
  existing test in a diff with context lines, as a skip of an existing test. TI01 no longer counts a deleted fixture,
  snapshot or data file under a test directory because its text was cut. A hand-made hunk header that starts a side at
  line 0 numbers its lines from 1.
- The `TEST_INTEGRITY_TEXT_TRUNCATED` message (warn, not in mode `off`): a file that a test-integrity signal reads
  (a test file, a workflow, a modified `package.json`, a JavaScript, TypeScript or Python source file, or the pharn-ci
  config) has more than 5000 changed lines, so the signals read only the first 5000. The message names those files,
  so a change cannot pass in silence by padding a file past the cut. Deleted files are not named.
- README: an [Agent skills](docs/agent-skills.md) section on the `pharn-ci` plugin in
  [pharn-dev/skills](https://github.com/pharn-dev/skills) (install, explain a verdict, cover
  uncovered lines), and a pointer to it from the Quick start and the Pharn family table.
- The Skylos nine benchmark: the nine ways Skylos hides a failing test, reproduced in vitest under
  `fixtures/skylos-nine/` and pinned by tests. The diff-only signals of this release (TI01 and TI03) catch 2 of 9;
  the other seven are named with the planned signal that would catch them.
- A "What test integrity does not catch" section in [`docs/LIMITS.md`](docs/LIMITS.md), and a "Test integrity"
  section in the README with a rendered example of a finding. The "Only added lines count" limit no longer says that
  skipped tests are not detected.
- A release smoke script, `scripts/smoke-release.mjs`, that builds a throwaway repository from `fixtures/smoke/`, runs
  the built Action bundle against it with no token and no event, and checks the exit code, the `verdict` output, the
  job summary and the footer version. `docs/RELEASING.md` describes running it in the dry run and after the release,
  and adds a check with a pull request from a fork.

### Changed

- **Breaking for report consumers:** the report is now Report v2
  ([`schema/report.v2.json`](schema/report.v2.json)). `schemaVersion` is the number `2` (Report v1 used the
  string `"1"`), every report carries a `testIntegrity` block (the mode in effect and where it came from, the
  verdict and the signals; mode `warn` from source `default` unless set), and the Action's `report.json` adds a `meta` block with run
  metadata (event, repository, pull request, head and base commits, run id and attempt). Every Report v1 field
  keeps its name, type and meaning, and no message code changed. `report.v1.json` has
  `additionalProperties: false`, so a v2 report does not validate against it: tools that validate the report
  must switch on `schemaVersion`. The CLI's `--format json` prints Report v2, and the comment footer reads
  `report schema v2`. `schema/report.v1.json` is unchanged.

## [0.1.0] - 2026-10-19

### Added

- GitHub Action and `pharn-ci check` CLI.
- Diff coverage: the share of lines added in the change that the coverage report (lcov or
  Cobertura XML) marks as executed, with an optional, inclusive threshold gate (`threshold` input,
  `--threshold`, `coverage.threshold`).
- Agent setup inventory: the tracked agent setup files of Claude Code, Cursor, GitHub Copilot,
  Codex, Gemini, Windsurf, Cline and MCP, listed by kind and never read. The kinds are `claude-md`,
  `claude-local-md`, `agents-md`, `gemini-md`, `claude-settings`, `claude-settings-local`,
  `claude-skill`, `claude-hook`, `claude-agent`, `claude-command`, `cursor-rules`, `cursor-mcp`,
  `copilot-instructions`, `copilot-instructions-scoped`, `copilot-agents`, `copilot-prompts`,
  `vscode-mcp`, `codex-config`, `windsurf-rules`, `cline-rules` and `mcp-config`, plus, for Aider,
  Continue, Roo Code, Amazon Q Developer, Junie, Zed, Augment, Kiro, Goose, OpenCode and Gemini CLI
  and for `.claude/rules/`, `claude-rule`, `aider-config`, `conventions-md`, `continue-rules`,
  `roo-rules`, `amazonq-rules`, `junie-guidelines`, `zed-rules`, `augment-rules`, `kiro-steering`,
  `goosehints`, `opencode-config` and `gemini-settings`. `.mcp.json`, `.claude/` files and
  `.cursor/rules/` are found in nested directories, and the more specific directory rule wins over
  a file-name rule.
- Report v1: optional `agentSetup.summary` (counts per kind and the tools involved), and an
  `Agent setup: N files · tools` line in the markdown, with the table collapsed above 25 files.
- Report v1 (`schema/report.v1.json`), the stable JSON output, with message codes
  `DIFF_COVERAGE_BELOW_THRESHOLD`, `DIFF_COVERAGE_UNGATED`, `NO_COVERABLE_CHANGES`,
  `COVERAGE_FILE_MISSING`, `COVERAGE_FILE_EMPTY`, `COVERAGE_FORMAT_UNSUPPORTED`,
  `DIFF_UNAVAILABLE` and `NO_AGENT_SETUP_FILES`.
- One sticky PR comment and a job summary; on fork PRs, where the token cannot comment, the job
  summary only.
- `.pharn/ci.yml` config file, overridden by Action inputs and CLI flags.
- Coverage exclusions: glob patterns (`*`, `**`, `?`) from `coverage.exclude`, the CLI's repeatable
  `--exclude <glob>` and the Action's `exclude` input, merged (their union applies), leave matching
  changed files out of diff coverage. The report gains the optional `diffCoverage.excludedFiles`
  field, and the comment an "Excluded" summary listing them.
- Cobertura XML coverage parsing in core, read by the CLI and the Action.
- Coverage format selection: the `coverage-format` Action input, the `--coverage-format` CLI flag
  and `coverage.format` in `.pharn/ci.yml` take `lcov`, `cobertura` or `auto`. The flag or input
  wins over the config file.
- `auto` is the default: the format is detected from the first 1 KiB of the file, and the CLI
  (stderr) and the Action (log) print which format was used, for example
  `coverage: cobertura (auto-detected)`. Clover and JaCoCo native XML are not supported.
- Message code `COVERAGE_FORMAT_UNSUPPORTED`: under `auto`, a coverage file that is neither lcov
  nor Cobertura XML is an error with a threshold, a warning without.
- Report v1: optional `diffCoverage.format` (`lcov` or `cobertura`), the format the report was
  read as.
- `COVERAGE_LINES_SKIPPED` (info): malformed lcov `DA` records and Cobertura `<line>` elements that were skipped while reading the coverage files are now counted, and the report says how many (a count only, no line numbers or file names). The verdict and the diff coverage numbers do not change, and reports that end before diff coverage is computed do not carry the message.
- Coverage auto-discovery: with no `coverage-file` input, no `--coverage` flag and no `coverage.file`, the Action and the CLI look for the coverage report at `coverage/lcov.info`, `lcov.info`, `coverage.xml`, `coverage/cobertura-coverage.xml` and `**/coverage.cobertura.xml`, and print `coverage: <path> (auto-discovered)` for each file they read. More than one kind found is an error asking you to set the path; none found is a `COVERAGE_FILE_MISSING` message (previously a usage error). Complete workflows for vitest, jest, pytest, .NET and cargo are in `examples/workflows/`.
- Expected agent tools: `setup.expect` in `.pharn/ci.yml`, the `expect-agent-setup` Action input and the CLI's `--expect-agent-setup` flag (repeatable) name agent tools (for example `claude-code`, `cursor`) that should have a setup file. Any tool no setup file configures is listed in the new `agentSetup.missing` field and reported as `AGENT_SETUP_EXPECTED_MISSING` (warn, or error when agent setup is required). A repo that expects nothing sees no change.
- `AGENT_SETUP_FILE_EMPTY` (warn): a listed agent setup file that is empty (size 0 in `HEAD`, from `git ls-tree -r -l`) is reported with the first path, and stays in the inventory. When `git ls-tree` fails, none is reported (the CLI notes it on stderr, the Action warns). Because it is a warning, the verdict of a repo with an empty `CLAUDE.md` changes from `pass` to `warn`.
- `TEST_FILES_DELETED` (info): the change deletes a test file, or renames one to a name that is not a test file
  (F-21). The message names up to five of them; the verdict is unchanged. Test files are recognized by name
  (`.test.`/`.spec.` in the basename, or a `test`, `tests` or `__tests__` directory).
- Agent setup inventory covers more tools (F-11): 13 new setup kinds, `claude-rule` (`.claude/rules/`), `aider-config`, `conventions-md`, `continue-rules`, `roo-rules`, `amazonq-rules`, `junie-guidelines`, `zed-rules`, `augment-rules`, `kiro-steering`, `goosehints`, `opencode-config` and `gemini-settings`, so the files of Aider, Continue, Roo Code, Amazon Q Developer, Junie, Zed, Augment, Kiro, Goose, OpenCode and Gemini CLI are listed. `agents-md` is now also credited to amp, jules, opencode and zed, and `agentSetup.summary.tools` in Report v1 accepts new tool names within v1 (a lowercase name pattern replaces the closed list).
- PR-number mode: the `pr-number` and `head-sha` Action inputs let pharn-ci measure and comment on a
  pull request from a `workflow_run` or `workflow_dispatch` run, with no PR code checked out. The PR,
  its diff and its file list come from the GitHub API (two new read-only calls: get a pull request,
  get a git tree), `pr-number` is validated, and `head-sha` is checked against the PR head. The README
  documents the two-workflow pattern for comments on fork PRs.
- Three warn-level messages for a change that touches the inputs of its own grade: `CONFIG_CHANGED_IN_DIFF` (the diff edits the pharn-ci config in use or a file under `.github/workflows/`), `COVERAGE_FILE_TRACKED` (the coverage file is a tracked file, so the change can supply its own numbers) and `DIFF_BINARY_COVERED_FILE` (the diff shows a covered source file as binary, e.g. through `-diff` in `.gitattributes`, so its added lines were not measured). They lift a `pass` to `warn` and never fail the check.
- Several coverage files and globs: the `coverage-file` Action input takes one entry per line, the CLI's `--coverage` flag is repeatable and `coverage.file` in `.pharn/ci.yml` can be a list. Each entry is a path or a glob (`*`, `**`, `?`, relative to the workspace, the current directory or the repo root), so `TestResults/**/coverage.cobertura.xml` and `packages/*/coverage/lcov.info` work. The files are merged with hit counts summed; `auto` detects the format of each file. A glob that finds nothing is `COVERAGE_FILE_MISSING`; a walk stops at 1,000 matched files or 100,000 visited entries, never follows a symbolic link and skips `.git` and `node_modules` unless named.
- Require agent setup: the `require-agent-setup` Action input, the CLI's `--require-agent-setup` flag and `setup.require` in `.pharn/ci.yml` (off by default) make `NO_AGENT_SETUP_FILES` an error and the verdict `fail` when the repo has no agent setup files.
- `DIFF_COVERAGE_UNGATED` (info): diff coverage was measured, with its percent in the text, but no
  threshold gates it (none is set, or it is 0). Before, an ungated run passed with no message.
- Data handling section in `SECURITY.md`, linked from the README's Safety model: what the Action reads, what it sends to your GitHub API, what lands in the PR comment, job summary, step log and `report.json`, and that nothing is sent to Pharn.

- The rendered report (PR comment, job summary, CLI markdown) adds a one-line hint under each message
  saying how to fix it, and says what is missing (typically `AGENTS.md` or `CLAUDE.md`) when no agent
  setup files are found. Message text in `report.json` is unchanged.
- `coverage.exclude` in `.pharn/ci.yml` can be written as a one-line flow list, e.g.
  `exclude: ["**", "dist/**"]`, which used to stop the check with exit code 2.
- Coverage root: `coverage.root` in `.pharn/ci.yml`, the `coverage-root` Action input and the CLI's `--coverage-root` flag name the repo-relative directory that relative coverage paths start from, so a package-relative lcov or Cobertura report in a monorepo is measured at the right files. Absolute paths are never remapped.
- `COVERAGE_PATHS_PARTIALLY_UNMATCHED` (info): some of the coverage report's file paths are not tracked files, so their coverage is not used. The verdict is unchanged. The `fixtures/golden` and `fixtures/golden-cobertura` reports gain this message.

### Changed

- When more than one coverage file is read (a glob, a list, or several `--coverage` flags), the `coverage: <format> (<how>)` log line names its file: `coverage: coverage/a.info: lcov (auto-detected)`. With one file the line is unchanged, and so is the `(auto-discovered)` line.
- The PR comment, job summary and CLI markdown now show the overview sentence in a GitHub alert under the verdict heading: `[!CAUTION]` for fail, `[!WARNING]` for warn, `[!TIP]` for pass. Report data and message text are unchanged.
- The PR comment, job summary and CLI markdown now show the pharn logo (a 48×48 image from the repository's raw `main` URL) above the verdict heading. Report data and message text are unchanged.
- The PR comment, job summary and CLI markdown have a new look. They open with a branded header (a verdict heading, a one-line overview and a summary table), use emoji section headings with counts, and collapse the changed-files and agent setup tables in `<details>` blocks (the changed-files block is open when diff coverage is below the threshold). They end with a footer naming the tool version, the report schema and the coverage format. Report data and message text are unchanged.
- Internal refactor: the CLI and the Action share their Node I/O (git, file reads, directory listing) and their coverage-file reading through a private workspace package, `@pharn-ci/node-io`. No user-visible change.
- Large inputs: the diff and lcov coverage are read line by line (F-15), so a diff is no longer limited by a 256 MiB buffer and lcov no longer by the longest string the engine can build (only one line that long still fails). The CLI and the Action stream git's output and the coverage file instead of reading them whole. Cobertura coverage and the config stay string-based. The limits of each input and what you see when one is passed are in `docs/LIMITS.md` §8 (Size limits).
- Versioning policy for 0.x (`docs/RELEASING.md`): Action inputs and outputs, CLI flags and message
  codes are never removed before 1.0; a renamed input keeps working under its old name, with a
  warning, for at least one minor release; a changed default ships only in a minor release and is
  listed here. The README status note and `docs/LIMITS.md` say the same.
- Agent setup inventory quality (F-10): `.mcp.json`, `.claude/settings.json` and `.claude/settings.local.json` count at the repo root only (a nested copy in a package or a test fixture is no longer listed); a dot-file or README under a directory kind (such as `.claude/skills/x/.gitkeep` or `.github/agents/README.md`) is not listed; and a path with a `node_modules` directory is never listed. Repos with such files see fewer files in `agentSetup.files`.
- A coverage entry (the `coverage-file` input, `--coverage` or `coverage.file`) containing `[`, `]`, `{` or `}` is
  rejected as unsupported glob syntax, even without `*` or `?`. A literal coverage path with one of those characters
  is now a usage error.
- The rendered report lists messages before the agent setup inventory, and a file's uncovered-lines cell shows
  at most 20 ranges followed by `…and N more`. The Action fits an oversized PR comment (65,000 characters) or
  job summary (1 MiB) by rendering fewer table rows instead of cutting the end, so the verdict and messages
  stay visible; `report.json` keeps the full report.
- The diff coverage table lists files by coverage, lowest first (then by path), so the files that
  need tests stay visible when the table is cut at 50 rows; a cut table now points to the full list
  in `report.json` (the Action's `report-path` output, or `--format json`).
- `.pharn/ci.yml` errors for unsupported YAML now name the supported form (for example "use a block
  list").
- A coverage report whose paths match no tracked file is now `COVERAGE_PATHS_UNMATCHED`: an error, and
  the verdict `fail`, when a threshold is set (a warning without one), with the suggested coverage
  root when one can be found. Before, it passed as `NO_COVERABLE_CHANGES`. If your coverage paths are
  relative to a package directory, set `coverage.root`.
- `DIFF_UNAVAILABLE` is now an error, and the verdict `fail`, when a threshold is set (a warning
  without one), like a missing, empty or unrecognized coverage file. If a shallow checkout makes
  the diff unavailable, use `actions/checkout` with `fetch-depth: 0` or rely on the GitHub API
  fallback.
- The diff coverage threshold is compared exactly against covered / coverable lines instead of the
  percent rounded to two decimals: 15,999 of 20,000 lines (79.995%) now fails a threshold of 80.
  A failing coverage that would round up to the threshold is shown rounded down (79.99%).
- Threshold 0 is documented as gating no percentage (reported with `DIFF_COVERAGE_UNGATED`); it
  still fails closed when coverage cannot be measured.
- The repository no longer tracks the maintainer's PHARN workflow install (`pharn/`,
  `pharn.config.json`, `pharn.records.json` and PHARN's own root `LIMITS.md` and `THREAT-MODEL.md`),
  so `uses: pharn-dev/pharn-ci@...` downloads about 5 MB less. pharn-ci's own threat model and
  limits are [`docs/THREAT-MODEL.md`](./docs/THREAT-MODEL.md) and [`docs/LIMITS.md`](./docs/LIMITS.md).

### Fixed

- CLI: a flag value that starts with `-` (for example `--threshold -1` or `--base -x`) no longer fails with the misleading "Did you forget to specify the option argument?". The error (exit code 2, unchanged) now says the value must be written with `=`, for example `--threshold=-1`.
- Thresholds (`--threshold`, the `threshold` input and `coverage.threshold`) accept only plain decimal numbers from 0 to 100, such as `80` or `72.5`. Exponent (`1e2`), hex (`0x10`), a sign, a bare or trailing dot (`.5`, `80.`), `Infinity`, `%` and inner spaces were read as JavaScript numbers before and are now refused with the existing "must be a number between 0 and 100" error (exit 2).
- The README quick start no longer aborts for vitest: it says `@vitest/coverage-v8` must be a dev dependency, and a
  new "Coverage per ecosystem" table shows the report and `coverage-file` for vitest, jest, pytest-cov, coverlet,
  cargo-llvm-cov, Go, and JaCoCo/Kover through a Cobertura converter.
- An lcov file whose `SF` records carry no `DA` lines (a crashed or truncated reporter) is now
  `COVERAGE_FILE_EMPTY`, as the Cobertura equivalent already was, instead of passing as
  `NO_COVERABLE_CHANGES`. lcov files without a valid `DA` line are left out of the coverage map.
- Docs: the quick start pins `actions/checkout` to a commit SHA; the Action reference gives the
  real `threshold` and `base-ref` defaults; the docs name Cobertura as untrusted input, the
  `GET /user` call, and the bundled transitive dependencies.
- The Action no longer crashes with a stack trace before running when `github-token` is empty. The
  token is used only when an API call is needed, so `comment: false` with a local diff works
  without one; otherwise the compare fallback reports `DIFF_UNAVAILABLE` and the comment step
  warns, as for any API failure. The `github-token` input now says `pull-requests: write` is
  needed only for the comment.
- Concurrent runs on one PR no longer leave two sticky comments: after creating its comment, the
  Action deletes newer duplicates of its own marker comment (only ones its own login wrote) and
  keeps updating the oldest. The README quick start now sets a per-PR `concurrency` group.
- Merge queue runs (`merge_group`) diff against `merge_group.base_sha` instead of always reporting
  `DIFF_UNAVAILABLE`.
- An explicit `base-ref` found neither in the checkout nor through the GitHub API now fails the
  step with an error naming the ref, instead of reporting `DIFF_UNAVAILABLE`.
- A `config` input naming a file that does not exist now fails the step with "config file not
  found", like the CLI's `--config`, instead of running with no config (and so without a threshold
  held only in the config). The input no longer has a default in `action.yml`; left empty, it reads
  `.pharn/ci.yml` when present, as before.
- The CLI lists tracked files from the repository root when run from a subdirectory, so coverage
  paths are compared with the same names wherever it runs. The agent setup inventory of a
  subdirectory run now covers the whole repo.
- With a GitHub App token, the sticky comment is now found and updated instead of re-posted on every
  run. Each workflow and job owns its own comment, marked by a `<!-- pharn-ci scope: ... -->` line
  under the marker, so sibling jobs no longer overwrite each other. Comments from earlier versions
  keep being updated, but a PR whose single comment was shared by two jobs gains one comment for
  the second job after the upgrade.
- When the Action falls back to the GitHub compare API and the response has no `charset=utf-8` (it
  arrives as bytes) the diff is decoded as UTF-8, and a body that is not diff text (such as JSON)
  degrades to `DIFF_UNAVAILABLE`. Before, the step crashed with "text.split is not a function" and
  wrote no summary, report or outputs.
- A hung GitHub API or `git` call no longer stalls the Action for minutes per stage. Each API request
  is aborted after 30 s, and a 5xx, a network error or a rate limit asking for at most 60 s is retried
  once (honouring `retry-after` and `x-ratelimit-reset`); `git` calls in the Action and the CLI are
  killed after 2 minutes. The README example sets `timeout-minutes: 5` on the step.
- Docs: the `github-token` input says the token is always used in `pr-number` mode; the README
  quick start's `concurrency` group falls back to `github.ref`, so merge-queue entries no longer
  cancel each other; the token-footprint bullet lists `GET /user` and the `pr-number` reads; and
  SECURITY.md's data handling names every message code that quotes a path, including the coverage
  report path quoted by `COVERAGE_PATHS_UNMATCHED`.

### Security

- The PR comment cannot be altered through file names or message text: control characters in
  paths are replaced and HTML in messages is escaped.
- The sticky comment is matched by its author as well as its marker, so a comment someone else
  posted is never taken over.
- A base ref starting with `-` is rejected, and revisions reach git after `--end-of-options`.
- The config parser runs in linear time on hostile input.
- An empty or unparseable coverage file reports `COVERAGE_FILE_EMPTY` instead of passing.
- A `pull_request_target` run that checked out the base branch reports `DIFF_UNAVAILABLE` instead
  of passing.
- PR comments are capped below GitHub's size limit; the job summary keeps the full report.
- Repository protection: signed, linear, squash-merged `main` behind six required checks;
  immutable `v*` tags; every third-party action pinned to a commit SHA.
- `SECURITY.md` and `docs/THREAT-MODEL.md` state that pharn-ci has one maintainer: pull requests
  are merged with the `main` ruleset's admin bypass and releases are self-approved, so no second
  person reviews a change; they list what still enforces integrity and the plan for when a second
  maintainer joins. The threat model no longer says `main` takes only reviewed pull requests (F-18).
- A `pull_request_target` run that checked out the base branch no longer tells users to check out the
  PR head, which would run fork code with a write token. `DIFF_UNAVAILABLE` now says it cannot be
  measured safely and points to `pull_request` and `SECURITY.md`; the safe `workflow_run` pattern for
  comments on fork PRs is documented in the README.
- Cobertura path resolution no longer slows down quadratically on a crafted report with thousands
  of `<source>` entries and thousands of filenames (F-24). Results are unchanged, except that a
  relative `filename` starting with `..` is now joined to at most the first 16 distinct sources.
- PR-controlled text in messages (the coverage path from `.pharn/ci.yml`, the base ref) no longer
  renders as links, images, emphasis or @mentions in the PR comment and job summary: markdown
  characters are escaped, `@` cannot mention, and bare URLs are not autolinked. The report JSON
  keeps the message text unchanged.
- The Action's `git rev-parse --verify` lookup of the base ref now passes the revision after
  `--end-of-options` too, so every git call that takes a revision separates it from options.
- Release tags are documented as unsigned lightweight tags, with pinning the full commit SHA as the
  integrity control (`README.md`, `SECURITY.md`, `docs/RELEASING.md`). The `packages/action/dist`
  diff is no longer collapsed in pull requests (`.gitattributes` no longer marks it
  `linguist-generated`), and CI writes the changed dist files and the bundle's sha256 to the job
  summary of every pull request so reviewers see the shipped artifact change.
