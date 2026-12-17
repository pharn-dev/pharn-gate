# Report v2

The JSON report is the stable, machine-readable API; the comment and CLI text are renderings of
it. See [`schema/report.v2.json`](../schema/report.v2.json): Report v1
([`schema/report.v1.json`](../schema/report.v1.json), Pharn Guard 0.1.x) plus a `testIntegrity` block on every
report and a `meta` block (run metadata) from the Action, with `schemaVersion` the number 2. Every v1 field
except `schemaVersion` (the string `"1"` in v1) keeps its name, type and meaning; a tool that validates the report switches on `schemaVersion`. Branch on
message `code`s, not on text. This table is the list of codes the schema's `code` description points to: new codes may
be added within v2, so a consumer must tolerate one it does not know, and no code is removed or renamed before 1.0.

`tool.name` names the tool that wrote the report, and `meta.json`'s `tool.name` the tool that wrote an upload:
`pharn-ci` through v0.13.0, `pharn-gate` in v0.14.0 to v0.15.0, and `pharn-guard` from v0.16.0 (CORE-1223). It is
one tool under three names, and both schemas accept all three. A consumer that reads `tool.name` treats the three as
one tool and does not refuse a name it knew before.

| Code                            | Meaning                                                        |
| ------------------------------- | -------------------------------------------------------------- |
| `DIFF_COVERAGE_BELOW_THRESHOLD` | Diff coverage is below the configured threshold                |
| `DIFF_COVERAGE_UNGATED`         | Diff coverage was measured but not gated (no threshold, or 0); info |
| `NO_COVERABLE_CHANGES`          | None of the added lines are tracked by the coverage report     |
| `COVERAGE_FILE_MISSING`         | The coverage file does not exist, or no report was found at the auto-discovery paths (`error` with a threshold, else `warn`) |
| `COVERAGE_FILE_EMPTY`           | The coverage file has no usable records                        |
| `COVERAGE_FORMAT_UNSUPPORTED`   | The coverage file is not lcov or Cobertura XML (format `auto`) |
| `DIFF_UNAVAILABLE`              | No diff could be produced, so diff coverage was not computed (`error` with a threshold or in `test-integrity: block`, else `warn`) |
| `COVERAGE_PATHS_UNMATCHED`      | None of the coverage report's file paths is a tracked file, so diff coverage was not computed |
| `COVERAGE_PATHS_PARTIALLY_UNMATCHED` | Some coverage paths are not tracked files; their coverage is not used (`info`) |
| `COVERAGE_LINES_SKIPPED`        | Malformed lcov `DA` records or Cobertura `<line>` elements were skipped; the text gives their number (`info`) |
| `CONFIG_CHANGED_IN_DIFF`        | The change edits the Pharn Guard config in use or a workflow under `.github/workflows/`; it says the config at the merge base was used. `info` when every edit only tightens the config or is one `docs/LIMITS.md` lists as read and harmless, else `warn`; `error` when the merge-base copy could not be read under a threshold or in `test-integrity: block` |
| `CONFIG_BASE_UNREADABLE`        | The change modifies, deletes or renames away the Pharn Guard config in use and its copy at the merge base could not be read (a shallow checkout without the base commit, no common history, or a copy there that is not a regular file of at most 1 MiB of UTF-8 text); the check ran with no config (`error` under every threshold, mode and org policy; the accept label does not lower it). On a shallow checkout, check out the full history with `fetch-depth: 0` on `actions/checkout`; a base copy that is not such a file fails every change to it until a change that makes it one is merged |
| `COVERAGE_FILE_TRACKED`         | The coverage file is tracked in the repository, so the change can supply it (`error` with a threshold when the diff adds or edits it, else `warn`) |
| `DIFF_BINARY_COVERED_FILE`      | The diff shows a covered source file as binary, so its changes were not measured (`error` with a threshold, `warn` without) |
| `TEST_FILES_DELETED`            | The change deletes a test file or renames one to a non-test name (`info`) |
| `TEST_INTEGRITY_MODE_IGNORED`   | `.pharn/ci.yml` sets `test_integrity.mode` looser than the workflow input or the default, so the stricter mode applies (`warn`) |
| `TEST_INTEGRITY_OFF`            | The effective test-integrity mode is `off`, so no test-integrity signal is checked (`info`) |
| `TEST_INTEGRITY_TI01`           | TI01: the change deletes test files whose removed lines defined tests, or renames a test file to a path that is not a test file or to a name that matches no test file pattern, with nothing that accounts for them (`error` in mode `block`, `warn` in mode `warn`); `info` when they go with a source file of the same name, with their whole package (deleted JS/TS or Python source of the package, and no JS/TS or Python file of it left), when every test they held is found again by name and body in another test file of the change, or as a migration to a file of the same name that holds every deleted test's body (found again by body in a new test of the change; the name alone softens nothing); a deleted or renamed-away JS/TS, Python or Go test file that git shows as binary (a `-diff` or `binary` attribute in `.gitattributes`, or non-text content) counts at the same level on its path alone, never `info`. Every file is in `testIntegrity.signals` |
| `TEST_INTEGRITY_TI02`           | TI02: the change removes a test from a JS/TS or Python test file that stays, and no test of the same name or of a similar body (token-set Jaccard of at least 0.8) is left in the touched test files (a test of the same name in another touched file counts only when it holds the removed test's body; `error` in mode `block`, `warn` in mode `warn`, and `warn` for a test whose name is computed; a JS/TS finding is `info` when the change also removes from its module the export the removed test called, and the message is `info` when every finding is). The finding sits at the base path and base line. The text names every file and says how many findings the cap of 20 per file left out; the listed findings are in `testIntegrity.signals` |
| `TEST_INTEGRITY_TI03`           | TI03: the change adds a skip to a test file: an unconditional skip of a test the diff shows existed, an unconditional `ctx.skip()` or `this.skip()` at the top of its body included (`error` in mode `block`, `warn` in mode `warn`), or a conditional skip, another skip inside a test body, a skip in a test the change adds, a Python module-level skip (`pytest.importorskip`, or `pytest.skip` with `allow_module_level=True`), or an exit call added to a test or test setup file (`warn`). Every finding is in `testIntegrity.signals` |
| `TEST_INTEGRITY_TI04`           | TI04: the change adds `.only`, `fit` or `fdescribe` to a JS/TS test file, so the runner may skip the other tests (`error` in mode `block`, `warn` in mode `warn`). Every finding is in `testIntegrity.signals` |
| `TEST_INTEGRITY_TI05`           | TI05: a test that had assertions at base has none at head and calls no assertion helper (`error` in mode `block`, `warn` in mode `warn`), or it calls a function whose name suggests an assertion helper, or it lost some assertions with the rest of its body unchanged (`warn`). The finding sits at the head path and head line. The text names every file and says how many findings the cap of 20 per file left out; the listed findings are in `testIntegrity.signals` |
| `TEST_INTEGRITY_TI06`           | TI06: a test that stays became weaker: a strong matcher replaced by a weak one (`toBe(5)` by `toBeTruthy()`), an `expect.assertions` or `expect.hasAssertions` guard lowered or removed, an assertion that compares a literal with itself added, or an assertion moved into a `try` block with a `catch` or after an early `return` (`warn` in every mode), or an assertion moved under a condition that is always false (`if (false)`, `if False:`; `error` in mode `block`, `warn` in mode `warn`). The finding sits at the head path and head line. The text names every file and says how many findings the cap of 20 per file left out; the listed findings are in `testIntegrity.signals` |
| `TEST_INTEGRITY_TI07`           | TI07: a test of a modified JS/TS or Python test file changes only literal expected values of its assertions, in a change that also edits a source file, so the test may have been made to agree with the code (`error` in mode `block`, `warn` in mode `warn`). The text names every file and says how many findings the cap of 20 per file left out; the listed findings are in `testIntegrity.signals` |
| `TEST_INTEGRITY_TI12`           | TI12: a test file newly mocks (`vi.mock`, `vi.doMock`, `jest.mock`, `jest.doMock`, Python `patch` and `monkeypatch.setattr`) a source file the same change adds, modifies or renames, so the test may not run the code under review (`warn` in every mode). One finding per test file and target, at the head path and the line of the first such mock. The text names every file and says how many findings the cap of 20 per file left out; the listed findings are in `testIntegrity.signals` |
| `TEST_INTEGRITY_TI09`           | TI09: the change loosens a test-runner setting or the coverage scope: a lowered or removed threshold, a narrowed test list, `test.coverage.include`, `collectCoverageFrom` or `source`, a widened exclusion or `omit`, or a lowered or removed `fail_under` (`error` in mode `block`, `warn` in mode `warn`; some cases always `warn`). See below the table |
| `TEST_INTEGRITY_INDEX_UNAVAILABLE` | A touched JS/TS or Python test file could not be compared at the merge base and at HEAD (too large, dropped, a syntax-error-heavy file, no Python 3.8 or newer), so TI02 and TI05 did not check it; or the tests of an added JS/TS or Python test file could not be read (the same reasons), so no signal checked them; or TI02 and TI05 did not run because the test text could not be read; or a touched test-config file could not be read, so TI09 did not check it, or TI09 did not run (`error` in mode `block` when TI02 and TI05, or TI09, did not run at all, or when a modified test file cannot be indexed at HEAD for the reason `too-deep`, `too-large`, `over-file-cap` or `binary`, or when the sources dropped a side of a modified test file as `over-file-cap` or `over-total-cap` (either side) or as `too-large`, `binary` or `unsafe-path` while the other side's text was read, or when the Python index did not read the head of a modified or added `.py` test file whose text was read (a Python run that gave no index, `python-not-found` included, or a refusal as `syntax-error`, `too-deep`, `too-large` or `parser-threw`), and the accept label lowers each per-file one to `warn`, else `warn`; not in mode `off`). A renamed test file whose old path is not a test file counts as an added one. A modified or renamed JS/TS or Python test file that git shows as binary (a `-diff` or `binary` attribute in `.gitattributes`, or non-text content) is named with the reason `binary` and is such an error whatever the merge base held; an added one is named with the reason `binary` as a `warn`. The text names the files with a reason code each, or the reason |
| `TEST_INTEGRITY_TI10`           | TI10: the change weakens a test script in `package.json` (`\|\| true`, `; true`, `echo` or `exit 0` in place of the run, `--passWithNoTests`, a path or name filter (a positional test file or directory included), a piped command or a backgrounded test run, an added `--exclude` or `--testPathIgnorePatterns`, a narrowed coverage scope flag or coverage switched off, or a removed `pretest` or `posttest`), so the test run can pass without the tests passing (`error` in mode `block`, `warn` in mode `warn`); a `package.json` that git shows as binary is judged from its base and head text when both are given and read as JSON, otherwise it is one finding at the same levels. Every finding is in `testIntegrity.signals` |
| `TEST_INTEGRITY_TI11`           | TI11: a workflow edit may stop CI from running tests: a removed test command or `pull_request` trigger (`error` in mode `block`, `warn` in mode `warn`), a test command with a narrowed coverage scope flag (the same levels), or a pull request path filter that matches every path (the same levels), or a shrunk matrix, an added `continue-on-error: true`, a disabling `if:`, a `timeout-minutes` of 0 or 1, or an added step that runs only named test files (`warn`); a workflow file that git shows as binary is one finding at the first level, because its changes could not be read. Every finding is in `testIntegrity.signals` |
| `TEST_INTEGRITY_TI13`           | TI13: the change adds a comment that leaves code out of coverage (an Istanbul, V8 or C8 ignore hint in a JS/TS file, or a `# pragma: no cover` in a Python file that is not a test file) (`error` in mode `block`, `warn` in mode `warn`; `warn` in both for a hint that marks one line or branch of a file the change adds). Every finding is in `testIntegrity.signals` |
| `TEST_INTEGRITY_TI14`           | TI14: the change lowers or removes the coverage threshold, or adds a coverage exclusion, in the Pharn Guard config (`error` in mode `block`, `warn` in mode `warn`); a config that git shows as binary and that the change modifies, renames or deletes is one finding at the same levels. Every finding is in `testIntegrity.signals` |
| `TEST_INTEGRITY_TI08`           | TI08: the change regenerates or updates snapshots in bulk: more than 10 snapshot files modified, deleted or renamed with edits, 10 or more inline snapshots rewritten in a JS/TS test file, or a snapshot-update flag added to a test script or a pytest config file (`warn` in modes `block` and `warn`; it never blocks). Every finding is in `testIntegrity.signals` |
| `TEST_INTEGRITY_TI15`           | Not emitted since the release after v0.11.0; the code stays valid, so an older report that holds it still validates. TI15 reported a condition in JS/TS or Python source that compares with a string or number a test file in the same change also adds (`info`), with at most 10 findings per change in `testIntegrity.signals` |
| `TEST_INTEGRITY_TI16`           | TI16: the change adds a comment that switches off a linter or type checker in a JS/TS or Python test file (`info`; it never blocks and leaves the verdict at `pass`). Every finding is in `testIntegrity.signals` |
| `TEST_INTEGRITY_TI17`           | TI17: the change adds an assertion that always passes to a JS/TS or Python test file: a custom matcher whose pass is always true, a helper that always returns True, a wildcard in place of an expected value, or a value compared with itself (`error` in mode `block`, `warn` in mode `warn`). One finding per test file, in `testIntegrity.signals` |
| `TEST_INTEGRITY_TEXT_TRUNCATED` | A file a test-integrity signal reads has more than 5000 changed lines, or a changed line longer than 400 characters on the added side that marks it, so a finding past the cut is not seen. A long added line marks the file only in four cases: a token past character 400 or a marker across character 400; a line longer than 64 KiB; any character other than a space, a tab or a carriage return past character 400 in a workflow, a `package.json`, a pytest config file or the Pharn Guard config; the same in a JS/TS test file whose added lines hold `expect.extend(` (`warn`; an error in mode `block` for every file it names; a cut generated file gets past `block` with the accept label or mode `warn`; [more](checks/test-integrity.md)) |
| `TEST_INTEGRITY_VENDORED_SKIPPED` | `info`. A changed file that the root `.gitattributes` at the merge base marks `linguist-vendored` and that a test-integrity signal would otherwise read is not read, and is not counted for the cut. The text names every such file, with no cap, so a skipped file is never silent, except a vendored root coverage.py file whose text TI09's effective comparison read, which is left out ([details](checks/test-integrity.md)). Not in mode `off` |
| `TESTS_NOT_EXERCISING_CHANGES` | Changed JS/TS source files that no JS/TS test file the change adds or modifies imports directly with a relative import, and changed Python source files that no Python test file the change adds or modifies imports, while keeping or raising its assertion count (`warn` in every mode, never an error; not in mode `off`, without a diff, or when the touched test files were not read). The text names the count checked, the count not exercised and up to 10 paths; `testIntegrity.exercise` lists up to 200 |
| `TEST_INTEGRITY_ACCEPTED`       | A reviewer who is not the PR author applied the [accept label](action.md#accept-label), so every block signal, and every per-file `TEST_INTEGRITY_INDEX_UNAVAILABLE` and `TEST_INTEGRITY_TEXT_TRUNCATED` error, was downgraded to `warn` (`info`; Action only). `testIntegrity.accepted` names the label and the reviewer |
| `TEST_INTEGRITY_ACCEPT_IGNORED` | The accept label was looked at and does not count: the PR author applied it, a non-user account applied it, no labeling event was found, commits were pushed after the label was applied (the Action then removes the label), or the pull request or its events could not be read (`warn`; Action only). The block signals stand |
| `NO_AGENT_SETUP_FILES`          | The repo has none of the agent setup files Pharn Guard looks for (`info`; `error` when the `require-agent-setup` input, the `--require-agent-setup` flag or `setup.require` in `.pharn/ci.yml` requires setup, and when the org policy's `setup.require` does while P01 is `off`, with the same text "required by config"). When P01 reports the policy's `setup.require`, that requirement is in its own message marked `rule: "P01"` at the rule's level, and the run's own message is kept only when the input, the flag or `.pharn/ci.yml` requires setup and P01's level is below `error` ([Setup messages per source](#setup-messages-per-source)) |
| `AGENT_SETUP_FILE_EMPTY`        | A listed agent setup file is empty in `HEAD` (`warn`)          |
| `AGENT_SETUP_EXPECTED_MISSING`  | An expected agent tool has no setup file (`warn`; `error` when agent setup is required by the inputs or flags, `.pharn/ci.yml` or the org policy's `setup.require`, whatever P01's level). This unmarked message holds the tools the inputs or `.pharn/ci.yml` expect, and the policy's tools too when P01 is `off`. The tools the org policy expects and P01 reports are in a second message marked `rule: "P01"` at the rule's level; a tool the inputs or `.pharn/ci.yml` also expect stays in the unmarked message when its level is higher ([Setup messages per source](#setup-messages-per-source)) |
| `SETUP_STALE_SI01` | An agent instruction file names, or a command hook of an agent settings file (`.claude/settings.json`, `.claude/settings.local.json`) runs, a script the root `package.json` or a target the root `Makefile` does not define, and the change touches that file or removes the script or target (`warn`). The text names up to 5 path and line locations and the count; each finding is in `setupHealth.stale` |
| `SETUP_STALE_SI02` | An agent instruction file names a path, in an inline code span, or a command hook of an agent settings file runs or passes a repository file, that is not in the repository, and the change touches that file or removes the path (`warn`) |
| `SETUP_STALE_SI03` | An agent instruction file links to or `@`-imports a file that is not in the repository, and the change touches that file or removes the file (`warn`) |
| `SETUP_STALE_SI04` | Not emitted since the release after v0.11.0; the code stays valid, so an older report that holds it still validates. SI04 reported an agent instruction file last changed more than 90 days before HEAD's commit that names a file this change edits (`info`) |
| `AGENT_CONFIG_SECRET_S01`       | A GitHub token is committed in an agent config file (`error`); the text names the id and up to 5 path and line locations, never the value |
| `AGENT_CONFIG_SECRET_S02`       | An Anthropic API key is committed in an agent config file (`error`) |
| `AGENT_CONFIG_SECRET_S03`       | An OpenAI API key is committed in an agent config file (`error`) |
| `AGENT_CONFIG_SECRET_S04`       | A Google API key is committed in an agent config file (`error`) |
| `AGENT_CONFIG_SECRET_S05`       | An AWS access key ID is committed in an agent config file (`error`) |
| `AGENT_CONFIG_SECRET_S06`       | A Slack token is committed in an agent config file (`error`) |
| `AGENT_CONFIG_SECRET_S07`       | A Stripe live key is committed in an agent config file (`error`) |
| `AGENT_CONFIG_SECRET_S08`       | A private key is committed in an agent config file (`error`) |
| `AGENT_CONFIG_SECRET_S09`       | A password or token is committed in a URL in an agent config file (`error`) |
| `AGENT_CONFIG_SECRET_S10`       | A secret-like value sits under a secret-named key in an agent config file (`warn`) |
| `AGENT_CONFIG_SECRET_S11`       | A literal value sits under a secret-named key in a file that loads its other secrets from the environment (`info`) |
| `AGENT_CONFIG_SECRET_UNSCANNED` | Agent config files were not scanned for secrets: the sources were unavailable (`warn`), or a file was dropped as too large, over a cap or at an unsafe path (`error`), or as binary or missing (`warn`). The text names the files with a reason code each |
| `POLICY_UNAVAILABLE`            | The [org policy](policy.md) could not be fetched or used, so the check ran with the workflow inputs and `.pharn/ci.yml` (`warn`; `error` with `policy: required`, which fails the check). The text names the reason, the HTTP status when there is one and the request id the app sent |
| `POLICY_OVERRIDE_IGNORED`       | Settings looser than the org policy, or not allowed from a policy file, were not applied; the policy's value applies (`warn`). For a `file:` policy this includes a setting the pull request's copy has looser than the copy at the base commit (a lower value, a deleted key or object, a list that lost an entry), which the stricter base value overrides. The text names each setting, and not the layer that gave it (up to 20, then a count), with both numbers for a coverage threshold and never a pattern, root or label |
| `POLICY_KEYS_UNKNOWN`           | The [org policy](policy.md) the app served holds keys or ids this version of Pharn Guard does not know (a newer signal, rule, response key or agent tool), so they were skipped and the rest of the policy applies (`warn`, at most once). The text names up to 20 of them as code spans, sorted, each cut to 64 characters, and counts the rest. Only an app policy: a `file:` policy with an unknown key still fails the run |
| `UPLOAD_TOO_LARGE`              | The run was not [uploaded to pharn.dev](upload.md) because its report is larger than the upload limit (`warn`; the check ran in full). The text names the limit in bytes when the app gave one |
| `UPLOAD_CHANGES_OMITTED`        | The run was [uploaded to pharn.dev](upload.md) without its [changed-files list](#changed-files) (`changes`), because with the list the report is over the upload limit (`info`; the verdict does not move, and the job's `report.json` keeps the list). The report the job writes and the uploaded one both carry the message |
| `POLICY_P08` | Tracked files match a forbidden file pattern of the [org policy](policy.md) (`error`, or the level the policy sets for P08). The text names up to 20 paths and the count |
| `POLICY_P09` | The change edits a file the org policy guards: the policy file, the config while it sets a value looser than the policy, a workflow while a workflow input is looser than the policy, or an agent settings or MCP file (`error` when the file fails P02 to P06 or could not be checked, `warn` when it only warns or when the files were not read; an edited file that complies or supplies a required deny rule or hook is no finding). The text names up to 20 paths; each reason is in `policy.violations` |
| `POLICY_P11` | An agent pull request changes a path that the org policy's `agents.protected_paths` lists, or could not be checked because the diff, or the policy file at the base commit, could not be read (`error`; `warn` when the policy sets the mode or the rule to `warn`). The text names up to 20 paths and the evidence as fixed words, never a pattern, label or login |
| `POLICY_P07` | Agent instruction files in the same directory name different package managers or JavaScript test runners, or some of them could not be compared (`warn` by default; `error` when the policy sets `setup.consistency` or the rule to `block`; `info` when it sets `info` or the files could not be read). The text names up to 20 files; each violation has a path, a line and the tools as fixed words, never the file's text |
| `POLICY_P13` | An agent pull request widens what an agent may do in an agent settings file, an MCP config, a workflow or CODEOWNERS, changes one that could not be read or parsed at the merge base and at HEAD, or could not be checked because the diff is unavailable (`error`, or the level an app policy sets for P13). The text names up to 20 paths and the evidence as fixed words; each violation names the kinds of widening as fixed words, never a rule, server, secret, owner or command |
| `AGENT_PR_DETECTION_INCOMPLETE` | The pull request counts as an agent PR because its evidence could not be read in full, and the org policy protects paths (`warn`). The text names the reason as one fixed word |
| `POLICY_P02` | The committed agent settings break org policy rule P02: an allow rule overlaps a forbidden permission, `defaultMode` is `bypassPermissions` or `auto`, or `additionalDirectories` is set (`error`; `warn` for `additionalDirectories`, or the level the policy sets). The text names up to 20 locations as path and line, and the count |
| `POLICY_P03` | A settings directory lacks a deny rule the org policy requires (`error`, or the level the policy sets for P03). The text names up to 20 locations and the count |
| `POLICY_P04` | An MCP server is not on the org policy's allowlist, or `enableAllProjectMcpServers` is set (`error`, or the level the policy sets for P04). The text names up to 20 locations and the count |
| `POLICY_P05` | An MCP server matches an entry the org policy forbids, by name, command or URL (`error`, or the level the policy sets for P05). The text names up to 20 locations and the count |
| `POLICY_P06` | A settings directory lacks a command hook the org policy requires, or `disableAllHooks` is set (`error`, or the level the policy sets for P06). The text names up to 20 locations and the count |
| `POLICY_SETTINGS_INVALID` | P02 to P06 could not fully use an agent settings or MCP file, or did not run: the files were not read, a file was dropped, unparseable or has an entry the grammar does not know (`warn`; `error` for a file Pharn Guard could not read, a problem a required list depends on, or settings not read at all under a required app policy or a policy that sets `forbidden_permissions`, `required_permissions_deny`, `allowed_mcp_servers`, `forbidden_mcp_servers` or `required_hooks` with its rule at block). The text names up to 20 problems as path, line and reason, never file text |
| `POLICY_P14` | An agent pull request changes more files or lines than the org policy's `agents.max_files` or `agents.max_changed_lines` allow, not counting lockfiles, snapshots, `*.generated.*` files and `coverage.exclude` paths, or could not be checked because the diff, or the policy file at the base commit, could not be read (`error`, or the level the policy sets for P14). The text names the counts, the caps, up to 10 top-level directories and the evidence as fixed words, never file text |
| `POLICY_P15` | A pull request that names an incident it fixes ([`meta.fixes`](#incidents-a-pull-request-fixes)) changes a source file that no test file it adds or modifies imports directly while keeping or raising its assertion count, or whose [swap check](#swap-check) result is `tests-do-not-detect-change` (a `proof` satisfies P15 for the whole pull request), or could not be checked because the diff or its test files could not be read, and, next to such a finding, says when P15 was judged at its strictest level because the pull request edits the policy file whose copy at the base commit could not be read ([org policy](policy.md#p15-a-fix-must-change-a-test-that-exercises-it) rule P15, off unless the policy sets `policy.rules.P15`; `warn`, or `info` when the policy sets it: this release applies a `block` as `warn` and the text says so). The text names up to 20 paths and the count, never an incident id |
| `INJECTION_PI01` | An added line carries an invisible or bidirectional Unicode character ([Prompt-injection scan](checks/prompt-injection.md)) (`error`, which fails the check; or the level an app policy sets). The text names up to 5 paths and lines; each signal names the character and its code point, never file text |
| `INJECTION_PI02` | An HTML comment, reference definition or link title added to a Markdown or agent instruction file holds a phrase that addresses an agent (`warn`, or the level the policy sets). Each signal names the phrase id and the kind of hidden text |
| `INJECTION_PI03` | An added line holds a known prompt-injection phrase, or one of the org policy's `injection.phrases` (`warn`, or the level the policy sets). Each signal names the phrase id |
| `INJECTION_PI04` | A line added to an agent instruction file holds a base64 or hex run of more than 200 characters (`warn`, or the level the policy sets). Each signal names the run's kind and length |
| `INJECTION_PI05` | An agent instruction file is added inside a vendored directory (`warn`, or the level the policy sets). Each signal names the file's kind and the directory |
| `INJECTION_TEXT_TRUNCATED` | A file had more added text than the scan reads (50,000 lines, or past its budget of 8,000,000 characters across the diff: one budget for agent instruction and Markdown files, one for all other files), so a finding past the cut is not seen (`error` when an instruction or Markdown file was cut, `warn` otherwise). The text names up to 5 files and which budget they count against |
| `DEPENDENCY_D01` | An added npm or PyPI package the Action looked up does not exist in the registry ([Dependency safety](checks/dependencies.md)) (`error`). One message per code; the text names counts, thresholds and up to 10 `path:line` locations, never a package name or file text, and the findings are in `dependencies.signals` |
| `DEPENDENCY_D02` | An added package was first published fewer than `dependencies.min_age_days` days before the head commit (`warn`) |
| `DEPENDENCY_D03` | An added unscoped npm package was downloaded fewer than `dependencies.min_weekly_downloads` times last week (`warn`) |
| `DEPENDENCY_D04` | Lockfile drift: a manifest's dependencies changed and the lockfile that governs it did not change or does not record them, or a lockfile gives the same version a different integrity hash (`error`) |
| `DEPENDENCY_D05` | An added or changed dependency (a `package.json` override included) or lockfile entry comes from a git repository, a URL outside the allowed registries or a local file, or a requirements file or `pyproject.toml` adds a package index outside them (`error`) |
| `DEPENDENCY_LOOKUP_UNAVAILABLE` | Registry lookups did not complete for some added packages (no usable answer, or over the limit of 50 lookups per run), so D01 to D03 were not checked for them (`warn`) |
| `DEPENDENCY_CHECK_INCOMPLETE` | A manifest or lockfile the change touches could not be read or parsed, so dependency safety did not check it; the files are in `dependencies.unread` (`error` when the pull request can be the cause: a file that is not valid, over a cap, binary, missing at its revision or at an unsafe path; `warn` only when git could not read that side at all). The text names each file, its reason and the cap it went past |
| `FLAKY_QUARANTINED_FAILURES` | Failed tests of the JUnit results are on the org's quarantine list ([Flaky tests and JUnit results](checks/flaky-tests.md)) (`info`). The text gives the counts, never a test name; the ids are in `flaky.quarantined` |
| `JUNIT_INVALID` | A JUnit XML file was refused whole: a DOCTYPE or other `<!` declaration (`doctype`), broken nesting (`malformed`), no `testsuites` or `testsuite` root (`not-junit`) or nesting deeper than 256 (`too-deep`) (`warn`). The text names up to 10 paths with the reason |
| `JUNIT_NOT_FOUND` | JUnit paths were set and no file matched them (`warn`) |
| `JUNIT_TOO_LARGE` | The JUnit results went over the limits of one run (50 files, 25 MiB, 20,000 test cases) or the file search stopped at its limit; what is over is left out (`warn`) |
| `SWAP_CHECK_RESULT` | The [swap check](#swap-check) ran and its file was read (`pharn-guard check --swap-report`, the Action's `swap-report` input): the text gives the result, for `proof` how many changed tests failed on the base by a failed assertion and how many by an exception from the repository's source, for `no-proof` and `not-applicable` the reason, and whether the mode was base-only or a lockfile changed (`info`). It never changes the verdict |
| `SWAP_REPORT_UNUSABLE` | A swap report was named and could not be used: the file does not exist, is not a regular file (a symbolic link is refused), is over 1 MiB, is not JSON, is not a swap check, or its result does not follow from its own cases; the report then has no `swapCheck` (`warn`) |

**`TEST_INTEGRITY_TI09` in detail.** TI09: the change loosens a test-runner setting so that fewer tests run, a weaker run
passes or the coverage gate drops: a lowered or removed coverage threshold, a narrowed test list or widened exclusion,
`passWithNoTests`, `allowOnly` or `bail` turned on, a `grep` added, `forbidOnly` turned off, a vitest `dir`,
`testNamePattern` or `root` added, a jest `roots` narrowed or `modulePathIgnorePatterns` widened, or a pytest `addopts`
that gains a deselecting option, a narrowing path or `-o python_functions=` (`error` in mode `block`, `warn` in mode
`warn`). The coverage scope is judged the same way: a vitest `test.coverage.include` or jest `collectCoverageFrom` that
narrows (a gained negated entry included), and, in `.coveragerc` and in the coverage sections of `setup.cfg`, `tox.ini`
and `pyproject.toml`, a widened `[run] omit`, a narrowed `[run] source` and a lowered or removed `[report] fail_under`.
A raised retry count or timeout, a narrowing key set in a config that is new at head, and a value that is not a
literal, are `warn`; a modified config read at the merge base that cannot be read or found at HEAD is one `(config)`
finding at the mode's level. Two more cases are `warn` and say "cannot be compared": a coverage.py `omit` or `source`
entry that holds `$`, `[`, `]`, `{` or `}` was gained or dropped with no other entry deciding, and a `.coveragerc` or
`.coveragerc.toml` was added beside a `setup.cfg`, `tox.ini` or `pyproject.toml` already in the repository while the
settings at the merge base cannot be compared (coverage.py then reads only the added file). The same `warn` says "cannot
be compared" when a root coverage.py file could not be read at the merge base. That warning can appear beside the TI09
did-not-run sentence of `TEST_INTEGRITY_INDEX_UNAVAILABLE`, whose list of unreadable files can name a root coverage.py
file the change did not touch. The finding sits at the head path and the head line of the key (no line for JSON).
The text names every file and says how many findings the cap of 20 per file left out; the listed findings are in
`testIntegrity.signals`.

The optional `flaky` object (since 0.8.0) holds `uploaded`, `testCount`, `failed`, `quarantined` (up to 200 ids),
`quarantinedFailures` and `unquarantinedFailures`, and `unquarantined` (up to 200 ids of the other failed tests, absent
when there are none); it is present when at least one JUnit file was parsed.

### Setup messages per source

`NO_AGENT_SETUP_FILES` and `AGENT_SETUP_EXPECTED_MISSING` report two sources apart (CORE-1251). A message with no
`rule` reports what the run's own settings require (the inputs or flags and `.pharn/ci.yml`), at the settings' level. A
message with `rule: "P01"` reports what the org policy's `setup.require` and `setup.expect` require, at P01's level from
`policy.rules` (`error` by default). P01's level applies to the policy's requirement only: an app policy that runs P01 at
`warn` or `info` never lowers what the workflow requires. A requirement both sources make is in the unmarked message
too when the settings' level is higher, so a report can carry either code twice, the unmarked message first. The
settings' level of an expected tool counts the policy's `setup.require`, which `applyPolicy` folds into the settings:
while the policy requires setup, a missing tool the inputs or `.pharn/ci.yml` expect is an unmarked `error` whatever
P01's level, beside P01's own message when the policy expects that tool too ([`docs/LIMITS.md`](LIMITS.md) "What P01
misses"). A consumer that wants one level per code takes the strongest, as the verdict does. A report with no P01
finding has no `rule` on any message and is unchanged.

In the PR comment and the job summary the Policy section lists each P01 finding with its hint, and the Messages section
leaves out a message marked `rule: "P01"` only when the Policy section lists every P01 finding of its kind (the no-files
finding for `NO_AGENT_SETUP_FILES`, the expected-tool findings for `AGENT_SETUP_EXPECTED_MISSING`) at the message's
level. A setup message with no `rule` is always shown, and so is a P01 message whose finding was cut to fit the comment,
so the error that fails a run is never hidden behind a P01 warning (CORE-1253). `report.json` keeps every message.

## Changed files

Since 0.13.0 the report has an optional top-level `changes` object: every file the diff of the run lists, with the
positions of its added lines and hunks. It holds paths and numbers only, never a line of code or diff text. It is
a different object from `testIntegrity.changes`, the summary of changed tests.

```json
{
  "changes": {
    "files": [
      {
        "path": "src/math.js",
        "status": "modified",
        "addedLines": [[4, 9]],
        "hunks": [{ "oldStart": 3, "oldLines": 2, "newStart": 3, "newLines": 8 }]
      }
    ]
  }
}
```

- **`files`**: the files in diff order. `path` is the new path (the old path for a deleted file), the text as the diff
  gives it after git's quoting is decoded; it is not cleaned, so treat it as data. `oldPath` is present only on a
  rename. `status` is `added`, `modified`, `renamed` or `deleted`. `binary: true` is present only on a binary file.
- **`addedLines`**: inclusive 1-based `[start, end]` ranges of the added lines of the new file, ascending, with adjacent
  lines merged (a single line is `[n, n]`). It is empty for a deleted or binary file.
- **`hunks`**: the four numbers of each `@@` header exactly as written (`oldStart`, `oldLines`, `newStart`, `newLines`; a
  missing count is 1), so a `git diff --unified=0` header such as `@@ -3,0 +4,6 @@` reads `3, 0, 4, 6`. It is empty
  when the diff shows no hunk for the file (a binary file, a pure rename).
- **When it is present.** Whenever the diff was read: also when coverage is missing, empty or unmatched, and
  `{ "files": [] }` for an empty diff. It is absent when the diff is unavailable (`DIFF_UNAVAILABLE`).
- **What it covers.** It is computed from the whole diff, before any coverage exclusion, ignore setting or file-kind
  filter, and no setting turns it off. A file that no coverage file names is still listed.
- **Caps.** At most 3000 files, 1000 ranges and 1000 hunks per file. A file whose path (or a rename's old path) is over
  4096 UTF-16 code units is left out. The list also stops once `JSON.stringify(changes, null, 2)` would pass 2,097,152
  UTF-8 bytes: files are kept in diff order up to the first one that does not fit, and every later file is left out.
  `truncated` is the number of files of the diff that are not in `files`, present only when a cap left files out.
  `linesTruncated: true` is present on a file only when a per-file cap cut its `addedLines` or `hunks`.
- **Numbers past 2^53 - 1.** A line number or a hunk header number that is not a safe integer cannot be written exactly.
  A header with such a number ends that file's `hunks` (it and every later header are not listed), and such a line
  number is not listed in `addedLines`. Neither is marked. No diff from git or GitHub holds one.
- **Not rendered.** The pull request comment and the job summary never show it; it is in `report.json` and in the
  uploaded report, except that the uploaded report lacks it when it was left out to fit the upload limit
  (`UPLOAD_CHANGES_OMITTED`, below).
- **Size.** The 2 MiB budget is measured on `changes` on its own. `report.json` holds the object one level deeper, where
  each of its lines gains two spaces, so at its cap `changes` can take about 2.3 MiB of `report.json`. The cap bounds
  `changes`, not the report: the rest of the report has no byte cap (`diffCoverage.files[].uncoveredLines` is never
  cut). A run whose report is over about 2.6 MiB without `changes` can therefore cross the 5 MiB (5,242,880 bytes)
  upload limit; the exact point depends on how many short lines `changes` holds. Such a run is then
  [uploaded](upload.md) without `changes`, and both the uploaded report and the job's report carry
  `UPLOAD_CHANGES_OMITTED`, an `info` message that does not move the verdict; the job's `report.json` keeps `changes`.
  Only a report that is still over the limit without `changes` is not uploaded: it gets `UPLOAD_TOO_LARGE`, a warning
  that moves a passing verdict to warn, where the same run uploaded before 0.13.0. The check itself runs in full.

## Validate a report

`schema/report.v2.json` does not stand alone: it takes several fields from `schema/report.v1.json` by `$ref`
(`"$ref": "report.v1.json#/properties/diffCoverage"`, for one), so a validator must load both files and register the v1
schema before it compiles v2. With Ajv 8 and its draft 2020-12 class, the two schema files in a `schema/` folder next
to the script, and `report` the parsed `report.json`:

<!-- validate-report-snippet -->
```js
import { Ajv2020 } from "ajv/dist/2020.js";
import v1 from "./schema/report.v1.json" with { type: "json" };
import v2 from "./schema/report.v2.json" with { type: "json" };

const ajv = new Ajv2020({ validateFormats: false });
ajv.addSchema(v1);
const valid = ajv.validate(v2, report);
```
<!-- /validate-report-snippet -->

Given `report.v2.json` alone, Ajv throws `can't resolve reference report.v1.json#/properties/diffCoverage`. The `format`
keywords of both schemas are annotations, and Ajv's strict mode refuses a format it has no checker for, hence
`validateFormats: false`.

## Fix hints

Since 0.9.0 every message and every finding of the report (`testIntegrity.signals`, `policy.violations`,
`setupHealth.stale`, `injection.signals` and `dependencies.signals`) carries an optional `fix` object: `kind` (one of the
eight below), `hint` (one fixed English sentence, at most 200 characters) and, on a finding only, `target` (the path, or
`path:line`, the finding already names). The kind and the hint come from two fixed tables in the core, one entry per
message code and one per signal id. They are never written by a model and never look at the code, so two findings of one
id differ only in `target`.

| Kind                | What it asks                                                                         |
| ------------------- | ------------------------------------------------------------------------------------ |
| `add-test`          | Add tests that run the changed code                                                  |
| `restore-test`      | Restore a test that was deleted, removed or turned off                               |
| `restore-assertion` | Restore the assertions or expected values a test had                                 |
| `revert-config`     | Revert the change to a config, script, workflow or settings file                     |
| `remove-dependency` | Remove the dependency the change adds                                                |
| `request-review`    | A person should look at the change and confirm it; an agent cannot decide that       |
| `split-pr`          | Split the change into smaller pull requests                                          |
| `none`              | No code change fixes this; the hint says what to check (an operational message)      |

An agent may act on `fix.kind`, and should still read the `hint` and the rest of the report: you can apply the changes
by hand or in an interactive agent session with the `pharn-guard-fix` skill ([Agent skills](agent-skills.md)) and re-run
the check, and an unattended fix run through `npx pharn-loop fix`
([pharn-loop](https://github.com/pharn-dev/pharn-loop), planned) will build a fix with a failing regression test first.
Each code has one advice
text: the `Hint:` line in the PR comment and the job summary is the same sentence as `fix.hint`; for the
test-integrity codes whose findings the accept label can lower, a clause at its end names the label. No kind or hint lowers a gate: none says to
lower a limit, add an exclusion, turn a test off, add an exemption or edit a policy. A hint says what to change, never
that the change was made or was right; the next run's report is the only check. See
[`docs/LIMITS.md`](LIMITS.md), Fix hints.

## Agent PRs

In the Action, `meta.isAgentPr` says whether the pull request counts as an agent PR, and `meta.agentHint`,
`meta.prAuthor`, `meta.prLabels` and `meta.coAuthors` carry what it was read from. The detection is metadata only: it
reads the pull request's author, labels and commits (their authors, committers and `Co-authored-by` trailers), never a
file or the diff. Detection runs on every pull request run. On its own the flag changes no verdict, message, comment or
exit code; under an org policy, rules P11 (with `agents.protected_paths`), P13 (always) and P14 (with
`agents.max_files` or `agents.max_changed_lines`) use it (see [Org policy](policy.md)). A pull
request counts as an agent PR when any of this holds:

- its author is a bot (type `Bot`, or a login ending in `[bot]`, Dependabot included), a known agent or a login you
  listed (`author-bot`, `author-known-agent`, `author-extra-login`);
- one of its commits is authored or committed by such a login (`commit-bot`, `commit-known-agent`,
  `commit-extra-login`);
- a commit carries a `Co-authored-by` trailer of a known agent (`co-author-known-agent`, `co-author-extra-login`);
- it carries one of the default labels `agent` or `ai-generated` (`label`).

The known agents are Claude Code, Copilot, Codex, Devin, Cursor, Gemini and Jules. Evidence that cannot be read in full
counts as an agent PR (fail closed): an unknown author, commits that cannot be listed, a pull request of more than
250 commits or whose commit count does not match the list, and an edited policy file whose base cannot be read (a
`file:` policy that the pull request edits and that cannot be read at the base commit). Only trailers of known agents are
recorded, as a hint and an address; a human co-author never is. A run with no pull request records `isAgentPr: false`,
and the CLI does not set the field. The org policy's `agents.labels` and `agents.extra_logins` add to the defaults (for
a `file:` policy that the pull request edits, the lists at the base commit and at head both count). A login in
`agents.extra_logins`, like the PR author's, is a GitHub login (a letter or digit, then up to 38 letters, digits or
`-`), optionally followed by `[bot]`, or an Enterprise Managed User login `handle_shortcode` (such as `dev_acme`: one
`_` and a shortcode of 3 to 8 letters or digits, at most 39 characters, never with `[bot]`). Only the org policy
adds to the lists; `.pharn/ci.yml` and the inputs cannot change them. See
[`docs/LIMITS.md`](LIMITS.md) §9 and [`docs/THREAT-MODEL.md`](THREAT-MODEL.md) (A5).

## Incidents a pull request fixes

In the Action, `meta.fixes` lists the incidents a pull request names, so pharn.dev can tie the run to an incident
without reading the pull request. A pull request names one with a commit trailer in any of its commits, or with a label:

```text
Pharn-Incident: INC-42
```

or the label `pharn/incident-INC-42`. The trailer key and the label prefix may be in any letter case, as for
`Co-authored-by`; the id is kept exactly as written, so `INC-1` and `inc-1` are two ids. An id is 1 to 64 ASCII
letters, digits, `_` or `-` (`^[A-Za-z0-9_-]{1,64}$`); any other value is dropped, never an error. `meta.fixes` holds
at most 10 distinct ids, sorted by code unit, and is absent when the pull request names none. When there are more,
the label ids are kept first and the trailer ids fill what room is left, each group in code-unit order
([`docs/LIMITS.md`](LIMITS.md) §9):

```json
"meta": { "event": "pull_request", "prNumber": 7, "fixes": ["INC-108", "INC-42"], "upload": { "status": "ok" } }
```

It is read only on a `pull_request` run or a pr-number run, from the commits and labels the agent PR detection reads,
with the same bounds (50 trailers and 65,536 code units of a message). A push, `merge_group` or `pull_request_target`
run sets no `meta.fixes`, even when a commit carries the trailer, and the CLI never sets it. The upload's `meta.json`
carries the same list ([`docs/upload.md`](upload.md)). The ids appear nowhere else: not in the log, the PR comment, the
job summary or an output. A claim is not proof: on its own it changes no verdict, message or exit code (see
[`docs/LIMITS.md`](LIMITS.md) §9 and [`docs/THREAT-MODEL.md`](THREAT-MODEL.md), A5). The one exception is policy rule
[P15](policy.md#p15-a-fix-must-change-a-test-that-exercises-it), off unless a policy turns it on: it judges only a pull
request that names an incident, so a claim can make the check stricter, never looser, and `POLICY_P15` never names the
id. A `Pharn-Fix-Task:` trailer is not read into the report.

## Swap check

The swap check (since 0.17.0, CLI only) shows whether the tests a pull request adds or changes fail on the code before
the change. `pharn-guard test --swap-check` runs the test command as usual (the head), then makes a temporary git
worktree at the merge base of `--swap-base` and HEAD, writes the pull request's added, modified, renamed or copied test
files and support files into it from HEAD's committed blobs, links the head checkout's installed `node_modules` into it,
and runs the same command there with only the changed test files appended (the base). It reads the base JUnit per test
case and writes the result to the file `--swap-report` names; `pharn-guard check --swap-report` and the Action's
`swap-report` input read that file into the report's optional `swapCheck`:

```json
"swapCheck": {
  "result": "proof",
  "mode": "two-run",
  "base": "0123456789abcdef0123456789abcdef01234567",
  "runner": "vitest",
  "lockfileChanged": false,
  "cases": [
    { "path": "test/calc.test.ts", "id": "test/calc.test.ts::calc > adds", "outcome": "assertion-failed", "headPassed": true },
    { "path": "test/calc.test.ts", "id": "test/calc.test.ts::calc > parses a number", "outcome": "passed", "headPassed": true }
  ],
  "truncated": false
}
```

`swapCheck` is absent unless a swap report was named and could be used, so a report without one is byte for byte the
report it was before. Nothing in the pull request turns the check on or off or changes its command: the flags and the
input come from the workflow or the command line, and `.pharn/ci.yml` has no key for them.

**Which files.** A changed test file is one `isTestFile` accepts (a `*.test.*` or `*.spec.*` name, `test_*.py`,
`*_test.py`, or any file below a `test`, `tests` or `__tests__` directory) with a JavaScript, TypeScript or Python
extension, added, modified, renamed (its new path) or copied between the merge base and HEAD, and below the directory the
command runs in; a deleted test file is not one. Support files are laid over with them: any other added or changed file
below a `test`, `tests`, `__tests__`, `fixtures`, `__fixtures__`, `test-utils`, `testdata` or `__mocks__` directory, and
every `conftest.py`. Configuration is never laid over (`package.json`, `tsconfig*.json`, `vitest.config.*`,
`jest.config.*`, `pyproject.toml`, `pytest.ini`, `setup.cfg`, `tox.ini`, lockfiles and the like), nor a symbolic link
or a submodule. Only the changed test files that have a case in the head JUnit run on the base, so a file another suite
runs is left out.

**The runner.** The command must run vitest, jest or pytest (a word whose basename is `vitest`, `jest`, `pytest` or
`py.test`, or `-m pytest`). The changed files are appended as paths; jest also gets `--runTestsByPath` and pytest
`--continue-on-collection-errors`. A command that runs none of them (`npm test`, a package script) is `no-proof` with
reason `runner-unknown`, and the base does not run.

**Per case.** Each base case of a changed test file gets an `outcome`, in this order:

| Outcome | When |
| ------- | ---- |
| `passed` | The case passed on the base |
| `cannot-run` | A load error: vitest's one case per file whose name is the file's path, or a pytest `<error>` (collection, fixture setup or teardown); a missing file (`ENOENT`, `FileNotFoundError`); a missing API (an import error, `is not a function` or `is not a constructor`, a missing module attribute or keyword parameter). A changed test file with no case at all in the base JUnit is one file-level `cannot-run` case whose `id` is its path (cut like a test id, `~` and a hash, when it is longer than 500 units) |
| `indeterminate` | A per-test timeout (vitest's `TestTimeoutError`, jest's "Exceeded timeout", pytest-timeout's `Failed: Timeout`), or an exception that did not come from the repository's source: raised in the test file or a support file, or with no stack frame inside the base tree |
| `assertion-failed` | A failed assertion: `type="AssertionError"`, or a message that starts with pytest's `assert`, `AssertionError`, `Failed:` or jest's `expect(` (checked before the missing-API rules: the test ran up to its assertion) |
| `exception-failed` | Any other exception whose innermost stack frame inside the base tree (frames in `node_modules`, `site-packages` and the runtime are skipped, also when the package is linked in from the head checkout) is a source file of the repository, not a test or support file |

A skipped case is left out; a changed test file whose base cases were all skipped has no case, and is not a file-level
`cannot-run` case. `headPassed` says whether the same test id passed in the head JUnit.

**The result.** A case counts when it passed on the head, and a `cannot-run` case always counts. Then, in order:

1. `proof`: a counted case is `assertion-failed` or `exception-failed`;
2. `no-proof` with reason `no-comparable-case`: no case counts;
3. `tests-do-not-detect-change`: every counted case `passed`;
4. `no-proof` with reason `cannot-run` when a counted case is `cannot-run`, else with reason `indeterminate`.

So a changed test that fails on both sides proves nothing; one passed and one `cannot-run` case is `no-proof`, not
`tests-do-not-detect-change`; and a timeout is never `proof`. These rules are the owner's decisions (DECISIONS
2026-12-16, point 3): a change with no source change is `not-applicable` (`no-source-change`); a `cannot-run` case
blocks `tests-do-not-detect-change`; a timeout, or an exception raised in the test file itself, is `indeterminate`,
never `proof`; and an exception is `proof` only when the innermost stack frame inside the repository is a source file.
Before the base runs, the result is `not-applicable` when no changed test file is below the command's directory
(`no-changed-test`) or when every changed file is a test or support file (`no-source-change`: there is nothing for a
test to detect), and `no-proof` when the runner is unknown (`runner-unknown`) or no changed test file has a case in the
head JUnit (`no-head-case`). A base tree that could not be made is `worktree-failed`, a command that could not start
there `base-run-failed-to-start`, and a base run past its timeout (`--swap-timeout`, default 15 minutes or twice the
head run) `base-timeout`, which lists each changed test file as one `indeterminate` case. `cases` holds the proving
cases first, then the other cases that count, then the rest, each group by outcome, path and id, at most 200, and
`truncated` says whether the cap left some out (so a cut never drops every case the result follows from).
`lockfileChanged` is true when a lockfile changed between the merge base and HEAD: the base sources then ran with the
head's installed dependencies.

**Two modes.** In `two-run` mode the wrapper runs the head itself, and the head cases come from the JUnit files that run
wrote (a stale file is left out). In `base-only` mode (`--swap-head-junit`, CLI only, not offered by the Action) the
caller passes the JUnit files of its own head run and the command runs once, on the base. The head files only decide
which cases count: they can make a case that failed on the base count or not, but a base run in which every changed
test passed is never `proof`, whatever they say. Both modes give the same result on the same change and head results.

**What `proof` means.** A changed test that passed on the head failed on the base: the test can tell the base from the
head. It does not show that the test exercises the fix: a test can be written to fail on the base on purpose
([`docs/LIMITS.md`](LIMITS.md), Swap check). It is evidence a reviewer reads, and the org policy may count it, never a
pass by itself; the verdict of this report does not change with it.

Within v2, as within v1, fields are only added and codes are never renamed or removed.
