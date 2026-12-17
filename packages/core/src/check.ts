import { type AgentPrFacts, agentPrMetaFields, detectAgentPr } from "./agents.js";
import { buildChanges } from "./changes.js";
import { parseAgentToolNames, parseCoverageRoot, parseExcludePattern } from "./config.js";
import { configChangeIsInfo } from "./configChange/level.js";
import type { DetectedCoverageFormat } from "./coverage/detect.js";
import { matchCoveragePaths, resolveBackslashPaths } from "./coverage/match.js";
import { mergeCoverageMaps } from "./coverage/merge.js";
import type { CoverageFormat, CoverageMap } from "./coverage/types.js";
import type { CoverageDiscoveryNotFound } from "./coverageDiscovery.js";
import { checkDependencies } from "./dependencies/check.js";
import type { DependencyLookups } from "./dependencies/lookup.js";
import { type DependencySettingsLayers, resolveDependencySettings } from "./dependencies/settings.js";
import { tailWordsHold } from "./diff/tailScan.js";
import { type DiffFile, parseUnifiedDiff } from "./diff/unified.js";
import { computeDiffCoverage } from "./diffCoverage.js";
import { namedIncidents } from "./fixes.js";
import {
  binaryCoveredPaths,
  type ConfigSource,
  changedConfigPaths,
  configRepoPath,
  trackedCoverageFile,
  trackedCoverageInDiff,
} from "./gateInputs.js";
import { compileGlob } from "./glob.js";
import { injectionMessages } from "./injection/messages.js";
import { injectionSettingsOf } from "./injection/policy.js";
import { detectInjection, injectionTextPriority, keepInjectionText } from "./injection/scan.js";
import { junitReport } from "./junit/flaky.js";
import type { JunitResults } from "./junit/results.js";
import { agentPolicyOf, type PolicyFileBase } from "./policy/agents.js";
import {
  agentPrIncompleteMessage,
  policyKeysUnknownMessage,
  policyOverrideIgnoredMessage,
  policyUnavailableMessage,
} from "./policy/messages.js";
import type { IgnoredSetting, ResolvedPolicy, SignalOverrides } from "./policy/resolved.js";
import { evaluatePolicyRules } from "./policy/rules/evaluate.js";
import { policyRuleMessages } from "./policy/rules/messages.js";
import { expectDetail, NO_SETUP_DETAIL } from "./policy/rules/p01.js";
import { exclusionsApply } from "./policy/rules/p14.js";
import { type P15Exercise, p15Applies, p15SwapResult, policyFileBaseUnknown } from "./policy/rules/p15.js";
import { levelOf, strongest } from "./policy/rules/severity.js";
import type { PolicySettingsSources } from "./policy/settings/types.js";
import {
  type BuildReportInput,
  buildReport,
  type Message,
  type OmittedSignals,
  type Report,
  type ReportMeta,
  type ReportPolicy,
  type ReportTestChanges,
  type TestConfigUnavailable,
  type TestIndexUnavailable,
  type TestIntegritySignal,
} from "./report.js";
import { agentConfigSecretMessages } from "./secrets/messages.js";
import { type AgentConfigSources, agentConfigSecretPaths } from "./secrets/scan.js";
import { scanAgentSetup } from "./setup/scan.js";
import { detectStaleInstructions, type StaleInstructionSources, staleInstructionMessages } from "./setup/stale.js";
import { AGENT_TOOLS, summarizeAgentSetup } from "./setup/summary.js";
import { detectUnexercisedChanges, exerciseCandidates } from "./signals/exercise.js";
import { capFindings } from "./signals/findingCap.js";
import { applySignalOverrides } from "./signals/overrides.js";
import { keepPythonSourceRanges } from "./signals/pythonSourceFiles.js";
import { keepSignalFileText, lineCutSignalFiles, textCutSignalFiles } from "./signals/signalFiles.js";
import { subjectGoneTests } from "./signals/subjectGone.js";
import { summarizeTestChanges } from "./signals/testChanges.js";
import { matchTests } from "./signals/testMatch.js";
import { binaryTouchedTestFiles, indexTouchedTestFiles, withBinaryTestFiles } from "./signals/testPairs.js";
import { detectTI01, indexDeletedTestFiles } from "./signals/ti01.js";
import { detectTI02 } from "./signals/ti02.js";
import { detectTI03 } from "./signals/ti03.js";
import { tailAliasNames, ti03Aliases } from "./signals/ti03Aliases.js";
import { detectTI03Pairs, type Ti03Finding } from "./signals/ti03Pairs.js";
import { detectTI04 } from "./signals/ti04.js";
import { detectTI05 } from "./signals/ti05.js";
import { detectTI06 } from "./signals/ti06.js";
import { detectTI07 } from "./signals/ti07.js";
import { detectTI08 } from "./signals/ti08.js";
import { detectTI09 } from "./signals/ti09.js";
import { detectTI10 } from "./signals/ti10.js";
import { detectTI11 } from "./signals/ti11.js";
import { detectTI11Filters } from "./signals/ti11Filters.js";
import { detectTI12 } from "./signals/ti12.js";
import { detectTI13 } from "./signals/ti13.js";
import { detectTI14 } from "./signals/ti14.js";
import { detectTI16 } from "./signals/ti16.js";
import { detectTI17 } from "./signals/ti17.js";
import { splitVendoredFiles } from "./signals/vendoredFiles.js";
import { type SwapCheckInput, swapCheckMessages } from "./swap/messages.js";
import { deletedTestFiles } from "./testFiles.js";
import { type PythonTestIndex, pythonTestSourceFiles } from "./testIndex/pythonSides.js";
import { resolveTestIntegrityMode, type TestIntegrityModeSettings } from "./testIntegrityMode.js";
import type { TestSources } from "./testSources.js";
import { byCodeUnit } from "./text.js";

/**
 * One coverage file of a multi-file input: the map an adapter parsed from it (`readCoverageFiles`, through
 * `readCoverageChunks`), with the format that was chosen on the start of that file (`empty` and `unknown` included,
 * with an empty map) and the path it came from, for messages; or the path that was not found. A parsed entry may also
 * carry `skipped`, the number of malformed records the adapter dropped while parsing it; absent means 0.
 */
export type CoverageFileInput =
  | { parsed: CoverageMap; format: DetectedCoverageFormat; file?: string | undefined; skipped?: number | undefined }
  | { missingFile: string };

export interface CheckInput {
  version: string;
  /**
   * The coverage files as the adapter parsed them, in the order they were read, which are merged with hit counts
   * summed; or the path that was looked for when it is missing; or the not-found outcome of coverage auto-discovery
   * (`chooseDiscoveredCoverage`), which reports that no report was found at any of the candidate paths.
   */
  coverage: { files: readonly CoverageFileInput[] } | { missingFile: string } | CoverageDiscoveryNotFound;
  /** Unified diff text, or the files an adapter already parsed from it, or why no diff is available. */
  diff: { text: string } | { parsed: readonly DiffFile[] } | { unavailable: string };
  /** Absolute repo root, used to relativize an absolute config path and coverage file path. */
  repoRoot?: string | undefined;
  threshold: number | null;
  /** Repo-relative tracked paths (e.g. `git ls-files`). */
  repoFiles: readonly string[];
  /**
   * Glob patterns of changed files to leave out of diff coverage, from every source (config, flag, input) in
   * any order. Validated and de-duplicated here; an unsupported pattern throws a ConfigError.
   */
  exclude?: readonly string[] | undefined;
  /**
   * Sizes in bytes of tracked files in HEAD, from `git ls-tree -r -l` (see `parseLsTreeSizes`). A path missing
   * from the map has an unknown size; an absent map means sizes are unknown for every file.
   */
  repoFileBytes?: ReadonlyMap<string, number> | undefined;
  /**
   * When true, a repo with no agent setup files fails the check. Off when absent. With an org policy, the setting after
   * `applyPolicy` (the policy's `setup.require` folded in).
   */
  requireAgentSetup?: boolean | undefined;
  /**
   * Agent tools the report names when no setup file configures them, from every source (config, flag, input, and with
   * an org policy its `setup.expect`, as `applyPolicy` unites them). Validated here against the fixed tool list; an
   * unknown name throws a ConfigError. Absent or empty means nothing is expected.
   */
  expectAgentSetup?: readonly string[] | undefined;
  /**
   * What the inputs or flags and `.pharn/ci.yml` require of agent setup on their own, before an org policy
   * (`PolicyApplication.agentSetupBeforePolicy`). Read on every call: `expect` is validated like `expectAgentSetup` (an
   * unknown name throws a ConfigError, with or without a policy), and its tools are always reported as expected. It
   * changes a level only when the policy's P01 finds something (CORE-1251): `require: true` keeps the unmarked
   * `NO_AGENT_SETUP_FILES` error beside a P01 no-files finding below `error`, and a tool P01 flags that `expect` names
   * keeps an unmarked `AGENT_SETUP_EXPECTED_MISSING` message at the level `requireAgentSetup` gives it when that is
   * higher than P01's. Absent means the settings required nothing of their own, so P01's level applies to what P01
   * reports (every other requirement keeps the settings level).
   */
  agentSetupBeforePolicy?: { require: boolean; expect?: readonly string[] | undefined } | undefined;
  /**
   * Repo-relative directory that relative coverage paths start from (package-relative coverage in a
   * monorepo), as the adapter parsed the coverage with it; here it suggests the root a report whose paths match no
   * tracked file needs. Validated here; an invalid value throws a ConfigError. Absent means the repo root.
   */
  coverageRoot?: string | undefined;
  /**
   * Repo-relative path of the Pharn Guard config in use (an absolute path under `repoRoot` is made relative; one
   * outside the repo matches no diff path). Absent means `.pharn/ci.yml`. Used only to warn when the change
   * under review edits it.
   */
  configPath?: string | undefined;
  /**
   * Where the caller read the config in use from when the change touches it (CORE-95): `merge-base` (its copy at the
   * merge base: the change modifies or deletes it), `absent` (no config: the change adds it) or `unreadable` (no config:
   * the copy at the merge base could not be read). Absent: the config was read from the working tree. It changes
   * the `CONFIG_CHANGED_IN_DIFF` message, and only when that message names the config in use: its text says which copy
   * was used, and for `unreadable` under a threshold or in test-integrity mode block its level is error (it is a note,
   * `info`, only in the cases `docs/LIMITS.md` lists, CORE-415). For `unreadable`, in that case, the report also
   * carries one `CONFIG_BASE_UNREADABLE` error, whatever the threshold, the test-integrity mode or the org policy.
   */
  configSource?: ConfigSource | undefined;
  /**
   * The text of the config in use at the merge base and the text the change leaves (CORE-415), passed by the CLI and the
   * Action only when the check ran with the merge-base copy (`configSource` is `merge-base`) and the head copy was read.
   * It only sets the level of the `CONFIG_CHANGED_IN_DIFF` message (a note when the edit only tightens the config); it
   * never reaches a gate, a signal or a report field.
   */
  configCopies?: { base: string; head: string } | undefined;
  /**
   * The `coverage.exclude` patterns of the copy of the config in use that this change leaves, when the check did not run
   * with that copy (`configSource` set). TI14 reads them, with `exclude`, only to tell which added list items of the
   * config are exclusions, so an exclusion the change appends is still reported for the pull requests after it. They
   * never reach diff coverage or any other gate.
   */
  headConfigExclude?: readonly string[] | undefined;
  /**
   * The `coverage.exclude` patterns of the config's copy at the merge base (CORE-406): `[]` for a config the change
   * adds, absent when there is no readable base copy. TI14 reads them only to compare with `headConfigExclude`, so an
   * exclusion added to a padded line is found whatever the length of the line. They never reach diff coverage or any
   * other gate.
   */
  baseConfigExclude?: readonly string[] | undefined;
  /**
   * The config's committed copies at the merge base and at HEAD (CORE-426), `null` for a revision that has no entry at
   * the config's path; passed only when both are known. TI14 alone reads them, to decide its threshold and exclusion
   * findings from the parsed copies instead of the diff lines. The head side is HEAD's committed copy, not the working
   * tree's: `configCopies` holds that one. They never reach diff coverage, a gate, another signal or a report field.
   */
  committedConfigCopies?: { base: string | null; head: string | null } | undefined;
  /** Run metadata from the caller (the Action), copied into the report as given. Absent adds no `meta`. */
  meta?: ReportMeta | undefined;
  /**
   * The test-integrity mode settings: the `test-integrity` input (or flag) and `test_integrity.mode` from the
   * config. The input is the base (default `warn`); the config can only raise it. Absent means the default.
   */
  testIntegrityMode?: TestIntegrityModeSettings | undefined;
  /**
   * The text of the test and test-config files the change touches, at the merge base and at HEAD, gathered by the
   * CLI and the Action for the base-and-head test-integrity signals (TI02, TI05, TI06, TI07, TI09 and TI12) and for
   * TI01's moved-test check. TI02, TI05, TI06, TI07 and TI12 compare the JS/TS (and, with `pythonTestIndex`, Python)
   * test files the diff modifies, and the report's `testChanges` summarizes that comparison; TI09 compares the touched
   * test-runner config files and the coverage-scope settings in them (vitest `coverage.include`, jest
   * `collectCoverageFrom`, coverage.py `omit`, `source` and `fail_under`). For coverage.py it compares the effective
   * settings of the five root files (`.coveragerc`, `.coveragerc.toml`, `setup.cfg`, `tox.ini` and `pyproject.toml`)
   * whenever the change touches one of them, so the sources then hold all five on both sides (read from the whole
   * diff and `repoFiles`), and a nested file file by file. It warns when an added `.coveragerc` hides another
   * coverage config (it reads `repoFiles`).
   * TI01 indexes the base text of a deleted test file to find its tests again in a new test
   * of this change (`indexDeletedTestFiles` and `matchTests`), which makes the deletion `info`. TI03 judges the compared test pairs and resolves
   * `import pytest as pt` style aliases of the Python test files in it from the Python index's report of their
   * top-level imports (`pythonTestIndex`); a side the index did not read resolves no aliased spelling, only the
   * literal ones. A base side the sources dropped gives the removed lines no aliases, while a head side the sources
   * dropped reads its added lines with the base side's. The tests-exercise check reads the imports of the added and modified JS/TS test files at HEAD
   * (`detectUnexercisedChanges`) and adds one `TESTS_NOT_EXERCISING_CHANGES` warn message for the changed source files
   * none of them imports. Without it, or in mode off,
   * nothing is compared and the report is the one it was before: no signal, no message, no language. With a side
   * unavailable and a modified test file, the report carries one `TEST_INTEGRITY_INDEX_UNAVAILABLE` message; the same
   * message names a modified test file that could not be compared and an added test file whose tests could not be
   * read. In mode `block` that message is an error when TI02 and TI05 did not run, and also when a modified test file
   * cannot be indexed at HEAD for the reason `too-deep`, `too-large`, `over-file-cap` or `binary` while it was indexed at
   * the merge base or dropped there as `over-file-cap`; when the sources dropped a side of a compared file as
   * `over-file-cap` or `over-total-cap` (either side), or as `too-large`, `binary` or `unsafe-path` while the other side's
   * text was held; and when the Python index did not read the head of a modified or added `.py` test file (see
   * `pythonTestIndex`). A file already unreadable at the merge base for another reason, a drop that hit both sides, and
   * an added JS/TS test file stay a warning. A renamed file whose new path is a test file and whose old path is not one
   * counts as an added test file. A modified or added JS/TS or Python test file whose diff entry git shows as binary is
   * named with the reason `binary` even with no sources for it (a modified one is an error in mode `block` whatever the
   * merge base held, an added one a warning); it is still compared when both its sides index. It also holds the
   * copies of the changed workflow files, for TI11's path-filter rule, read with a budget of their own. That read also
   * carries the root `package.json` at HEAD, for TI11's in-place rule (a test command respelled in place). TI02's
   * subject-gone rule reads the test files' imports and the removed tests' calls from it, beside `subjectSources`.
   */
  testSources?: TestSources | undefined;
  /**
   * The text of the JavaScript and TypeScript source modules the change modifies, at the merge base and at HEAD
   * (`selectSubjectSourcePaths`: only when the change also modifies a JS/TS test file and removes a line of it), for
   * TI02's subject-gone rule (`subjectGoneTests`): a removed test whose module export the change also removes is
   * reported at `info`. node-io's `gatherSources` reads it from committed objects, from a local diff only, in a read of
   * its own with its own budget, so it never costs a test file its place. Absent (the compare-API diff, an unavailable
   * side, mode off), or a module missing from a side, softens nothing: TI02 is the finding it was.
   */
  subjectSources?: TestSources | undefined;
  /**
   * The text of the JavaScript, TypeScript and Python source files the change adds, modifies or renames, at the merge
   * base and at HEAD (`selectSourceCopyPaths`), for TI13 (CORE-426): it counts the coverage-ignore hints in the two
   * copies instead of reading the kept diff lines, so a hint padded past the kept-text cap is found. node-io's
   * `gatherSources` reads it from committed objects, from a local diff only, in a read of its own with the test files'
   * caps. A side that is unavailable, a file dropped or not listed, or the field's absence leaves that file to the
   * diff-line reader.
   */
  sourceCopies?: TestSources | undefined;
  /**
   * The Python test index of the `.py` test files in `testSources` (see `pythonTestSourceFiles` and
   * `pythonTestIndexFromRun`), built by the CLI and the Action. Absent means no `.py` text was read or the caller gave
   * none: the modified `.py` test files are then named per file, as a warning. An index that says `python-not-found`
   * (the CLI and the Action pass it only after trying to start an interpreter) with a modified `.py` test file means
   * TI02 and TI05 did not run, which is an error in mode `block`. Any other run that gave no index (`python-too-old`,
   * `python-failed`, `timeout`, `output-too-large`, `bad-output`), and a per-file refusal of the index (`syntax-error`,
   * `too-deep`, `too-large`, `parser-threw`) for the head of a modified or added `.py` test file whose text was read,
   * name the file and are an error in mode `block` too. A head the index read, with a base only it refused, stays a
   * warning; TI03 then (and for a base the sources dropped as `missing`) compares the head's skips against a base with
   * no skip. Its `sources` part (the changed Python source files, indexed in the same run) is read by TI12 alone: a
   * refused or unread source changes nothing else.
   */
  pythonTestIndex?: PythonTestIndex | undefined;
  /**
   * The text of the root `.gitattributes` at the merge base, read by the adapters (never at `HEAD` or in the working
   * tree, so a change cannot exempt its own file). A changed file it marks `linguist-vendored` (a set marker, in one
   * of five pattern forms; `gitattributes.ts`) is read by no test-integrity signal and is not counted by
   * `TEST_INTEGRITY_TEXT_TRUNCATED`; a changed file such a signal would have read is named in one
   * `TEST_INTEGRITY_VENDORED_SKIPPED` info message. Diff coverage and every check that is not a test-integrity signal
   * still read the whole diff. Absent means that copy was not read, is not there or could not be read: no file is exempt.
   */
  baseGitattributes?: string | undefined;
  /**
   * The text of the agent config files (the machine-readable agent setup kinds) as committed at HEAD, gathered by the
   * CLI and the Action for the secret scan of check A7: the files read and the files dropped with a reason, or why
   * none could be read. Absent means nothing is scanned and the report is the one it was: no message.
   */
  agentConfigSources?: AgentConfigSources | undefined;
  /**
   * The text of the agent instruction files at HEAD (the Markdown instruction kinds) for org-policy rule P07, gathered
   * by the CLI and the Action only under a policy with P07 in effect: the files read and the files dropped with a
   * reason, or why none could be read. It is never merged into `agentConfigSources`, so check A7 never sees Markdown.
   * Absent means P07 adds nothing and the report is the one it was.
   */
  agentInstructionSources?: AgentConfigSources | undefined;
  /**
   * The org policy of the run (see `ResolvedPolicy`), after `applyPolicy` gave the effective settings the other fields
   * carry; the adapters pass `PolicyApplication.policy`, which for a `file:` policy is united with its merge-base copy.
   * `check()` itself does not unite: a head-only policy with `policyFileBase` gets the base's lists and phrases only.
   * Its document runs the org-policy rules (P01 to P11 and P13 to P15; P12 is validated and not run), its
   * `unavailable` reason adds one POLICY_UNAVAILABLE message, the unknown keys of an app policy add one
   * POLICY_KEYS_UNKNOWN message, and the report carries a `policy` object for an app or file policy or an unavailable
   * one. Absent, or a policy of source `none` with no reason, adds nothing and the report is the one it was.
   */
  policy?: ResolvedPolicy | undefined;
  /**
   * The settings the policy beat or may not set (`PolicyApplication.ignored`). Together with the policy-file signal
   * severities that were lower than the computed ones, they add one POLICY_OVERRIDE_IGNORED message. Absent or empty adds nothing.
   */
  policyIgnored?: readonly IgnoredSetting[] | undefined;
  /**
   * The committed agent settings and MCP files for policy mode, gathered by the CLI and the Action when a policy is in
   * force (E3 item 23, policy settings). Absent: P02 to P06 emit nothing, there is no POLICY_SETTINGS_INVALID message,
   * and P09 class 4 is item 22's warn.
   */
  policySettingsSources?: PolicySettingsSources | undefined;
  /**
   * Per-signal severities from the policy (`PolicyApplication.signalOverrides`), applied to the signals found. For a
   * `file:` policy united with its merge-base copy they carry the two copies, so a head value looser than the base's is
   * named in POLICY_OVERRIDE_IGNORED.
   */
  signalOverrides?: SignalOverrides | undefined;
  /**
   * What the Action read of the pull request (see `AgentPrFacts`). Absent means no facts were gathered: no agent PR
   * detection runs, so there is no P11, no AGENT_PR_DETECTION_INCOMPLETE message and `meta` is left as it was.
   * `{ pr: null }` means a run with no pull request. With facts, one detection (the default lists united with the org
   * policy's `agents.labels` and `agents.extra_logins`) feeds the agent fields of `meta`, rule P11 and the message.
   */
  agentPrFacts?: AgentPrFacts | undefined;
  /**
   * The incident ids the pull request names, as the Action reads them for `meta.fixes` (L3.2, `incidentIdsOf`); only an
   * id of the incident grammar counts. Rule P15 judges a run only when one does and the policy turns P15 on. The report's
   * `meta.fixes` is still set by `withFixesMeta`, not here. Absent or empty: not a fix pull request; the report is the
   * one it was.
   */
  fixes?: readonly string[] | undefined;
  /**
   * The `file:` policy as the base commit of the local diff has it (see `PolicyFileBase`), read from committed objects by
   * the CLI and the Action (node-io `gatherPolicyFileBase`) before `applyPolicy`, which unites it with the head copy for
   * every key a file may set. Here its lists, caps and injection phrases are united again with the policy's document
   * (idempotent on a united one); an unreadable one with an edited policy file makes the pull request an agent PR. Absent
   * means it was not read.
   */
  policyFileBase?: PolicyFileBase | undefined;
  /**
   * The text of the agent settings, MCP, workflow and CODEOWNERS files the change touches, at the merge base and at
   * HEAD (`selectSelfModificationPaths`), gathered by the CLI and the Action (node-io `gatherSources`) under a policy in
   * force for org-policy rule P13. P13 judges only an agent pull request, so without the Action's `agentPrFacts` it adds
   * nothing. Absent means P13 adds nothing and the report is the one it was.
   */
  selfModificationSources?: TestSources | undefined;
  /**
   * What the stale-instruction signals (SI01 to SI03; SI04 is not emitted) read, gathered by the CLI and the Action
   * when the diff is available: the instruction files and the agent settings files (for their command hooks) at HEAD
   * and the root package.json and Makefile (see `StaleInstructionSources`). Only a diff starts them, and a finding is
   * kept only when the change touches the instruction or settings file or removes what it names. Absent means the
   * signals add nothing and the report is the one it was.
   */
  staleInstructionSources?: StaleInstructionSources | undefined;
  /**
   * The run's JUnit results (`parseJunitSources` of what the CLI or the Action read for the JUnit paths). They fill the
   * report's `flaky` object when at least one file was parsed and add the JUnit messages (`junitReport`); none of them
   * is an error, so test results never change a passing verdict into a failing one. Absent (no JUnit paths) adds
   * nothing and the report is the one it was.
   */
  junit?: JunitResults | undefined;
  /**
   * The test ids the org quarantines (the app's policy response, or the CLI's `--quarantine-file`). Applied to `junit`
   * unless the org policy sets `flaky.quarantine: false`. Absent quarantines nothing.
   */
  quarantine?: readonly string[] | undefined;
  /**
   * The swap check the `pharn-guard test --swap-check` step wrote, as the CLI's `--swap-report` or the Action's
   * `swap-report` input read it (`parseSwapReport`), or why that file was not used. It fills the report's `swapCheck` and
   * adds `SWAP_CHECK_RESULT` (info), or `SWAP_REPORT_UNUSABLE` (warn) and no `swapCheck`. Absent (no swap report named)
   * adds nothing and the report is the one it was.
   */
  swapCheck?: SwapCheckInput | undefined;
  /**
   * The layers of the dependency safety settings (the `dependencies` input, `.pharn/ci.yml` and the org policy; see
   * `resolveDependencySettings`). Absent means the defaults: mode `auto`.
   */
  dependencySettings?: DependencySettingsLayers | undefined;
  /**
   * The text of the manifests and lockfiles the change touches, at the merge base and at HEAD
   * (`selectDependencyPaths`), gathered by the CLI and the Action unless the mode is `never`. Absent means dependency
   * safety adds nothing and the report is the one it was.
   */
  dependencySources?: TestSources | undefined;
  /**
   * The registry lookups the Action made for the packages `planDependencyLookups` named, with the HEAD commit time. Only
   * read in mode `lookup`; absent there (the CLI never looks up) leaves `dependencies.lookups` at `off`.
   */
  dependencyLookups?: DependencyLookups | undefined;
}

/** Signals sorted by id, then path, then line (none first), then detail, in code-unit order. */
function sortSignals(signals: TestIntegritySignal[]): TestIntegritySignal[] {
  return signals.sort(
    (a, b) =>
      byCodeUnit(a.id, b.id) ||
      byCodeUnit(a.path, b.path) ||
      (a.line ?? 0) - (b.line ?? 0) ||
      byCodeUnit(a.detail, b.detail),
  );
}

/** The whole pharn-guard check as one pure function: raw inputs in, Report v2 out. */
export function check(input: CheckInput): Report {
  // Validate before any early return, so a bad pattern is an error even when nothing else is computed.
  const excludePatterns = [...new Set((input.exclude ?? []).map((p) => parseExcludePattern(p)))];
  const matchers = excludePatterns.map(compileGlob);
  const isExcluded = (path: string) => matchers.some((matches) => matches(path));
  const expectedAgentTools = parseAgentToolNames(input.expectAgentSetup ?? [], "expected agent tool");
  const beforePolicy =
    input.agentSetupBeforePolicy === undefined
      ? undefined
      : {
          require: input.agentSetupBeforePolicy.require === true,
          expect: parseAgentToolNames(input.agentSetupBeforePolicy.expect ?? [], "expected agent tool"),
        };
  const coverageRoot =
    input.coverageRoot === undefined ? undefined : parseCoverageRoot(input.coverageRoot, "coverage root");
  const agentSetup = scanAgentSetup(input.repoFiles);
  // The change under review can edit the inputs of its own grade or delete the tests that guard it; these
  // findings (gate inputs and deleted test files) ride on every report path where the diff is available.
  const parsedDiff =
    "text" in input.diff
      ? parseUnifiedDiff(input.diff.text, {
          keepText: keepSignalFileText(input.configPath, input.repoRoot),
          keepAddedText: keepInjectionText,
          priorityAddedText: injectionTextPriority,
          // check() asks for the hunk ranges of the Python source files; a diff given as `parsed` is used as given.
          keepRanges: keepPythonSourceRanges,
        })
      : "parsed" in input.diff
        ? input.diff.parsed
        : null;
  const configPaths = parsedDiff === null ? [] : changedConfigPaths(parsedDiff, input.configPath, input.repoRoot);
  const testPaths = parsedDiff === null ? [] : deletedTestFiles(parsedDiff);
  const testIntegrity = resolveTestIntegrityMode(input.testIntegrityMode);
  // The test-integrity signals and the cut read `signalDiff`: the diff without the entries the merge base's
  // `.gitattributes` marks `linguist-vendored`. With no such text, or in mode off, it is `parsedDiff` itself. The gate
  // inputs above, diff coverage, the injection scan, dependencies, stale instructions, the policy rules and the
  // tests-exercise check keep reading the whole diff.
  const vendored =
    parsedDiff === null || testIntegrity.mode === "off"
      ? undefined
      : splitVendoredFiles(parsedDiff, input.baseGitattributes, input.configPath, input.repoRoot);
  const signalDiff = vendored === undefined || parsedDiff === null ? parsedDiff : vendored.signalDiff;
  // The touched test files are indexed once, only with the sources, a diff and a mode that is not off: the
  // base-and-head signals compare them, and TI01 reads which deleted test files moved.
  const touched =
    signalDiff !== null && testIntegrity.mode !== "off" && input.testSources !== undefined
      ? indexTouchedTestFiles(signalDiff, input.testSources, input.pythonTestIndex)
      : null;
  // The tests-exercise check is not a test-integrity signal: a changed vendored test file still counts there as
  // evidence that the sources it imports were exercised, so it reads an index of the whole diff. With no exempt
  // entry that is `touched` itself and nothing is indexed twice.
  const exerciseTouched =
    signalDiff === parsedDiff
      ? touched
      : parsedDiff !== null && testIntegrity.mode !== "off" && input.testSources !== undefined
        ? indexTouchedTestFiles(parsedDiff, input.testSources, input.pythonTestIndex)
        : null;
  // The pairing runs once, when the touched files could be compared; it also finds the deleted test files whose tests
  // moved, which TI01 reads. `touched !== null` implies a diff and the sources.
  const deletedFiles =
    touched === null || touched.notRun !== null || signalDiff === null || input.testSources === undefined
      ? undefined
      : indexDeletedTestFiles(signalDiff, input.testSources, input.pythonTestIndex);
  const match = touched === null || touched.notRun !== null ? undefined : matchTests(touched, deletedFiles);
  // TI03's and TI04's alias maps, built once: the Python index's import bindings per side, and the JS/TS test index's
  // same-file top-level `const` aliases per side (the deleted files' base maps serve the base side of a moved file). Never
  // read from the test text here. TI04 reads the maps only on its line-reader fallback, for a JS/TS test file whose index
  // is unknown; a file whose index is known is decided by the index's focus records (`touched.jsFocus`).
  const ti03AliasMaps =
    testIntegrity.mode === "off"
      ? undefined
      : ti03Aliases(input.testSources, input.pythonTestIndex, touched?.jsAliases, deletedFiles?.jsAliases);
  // Whether a cut code file's scanned lines may hold a name its head-side alias map binds to a skip or a focus (the
  // word filter the diff reader kept; a false hit only marks the file). Read by the long-line rule below.
  const tailAliasHit = (file: DiffFile): boolean => {
    const words = file.textAddedTailWords;
    if (words === undefined || ti03AliasMaps === undefined) return false;
    const names = tailAliasNames(ti03AliasMaps.forFile(file).head, file.path);
    return names.some((name) => tailWordsHold(words, name));
  };
  // Mode off computes nothing; the signals carry their effective severity for the mode. TI15 is not emitted (CORE-144).
  const testIntegritySignals =
    signalDiff === null || testIntegrity.mode === "off"
      ? []
      : sortSignals([
          ...detectTI01(
            signalDiff,
            testIntegrity.mode,
            match?.movedFiles.moved,
            match?.movedFiles.compared,
            deletedFiles?.unparsed,
            input.repoFiles,
          ),
          ...detectTI04(signalDiff, testIntegrity.mode, ti03AliasMaps, touched?.jsFocus),
          ...detectTI08(signalDiff),
          ...detectTI10(signalDiff, {
            repoFiles: input.repoFiles,
            mode: testIntegrity.mode,
            ...(input.testSources === undefined ? {} : { sources: input.testSources }),
          }),
          ...detectTI11(signalDiff, testIntegrity.mode, input.testSources),
          ...detectTI11Filters(signalDiff, testIntegrity.mode, input.testSources),
          ...detectTI13(signalDiff, testIntegrity.mode, input.sourceCopies),
          ...detectTI14(signalDiff, {
            configPath: input.configPath,
            repoRoot: input.repoRoot,
            exclude: [...(input.exclude ?? []), ...(input.headConfigExclude ?? [])],
            mode: testIntegrity.mode,
            ...(input.baseConfigExclude !== undefined && input.headConfigExclude !== undefined
              ? { copies: { base: input.baseConfigExclude, head: input.headConfigExclude } }
              : {}),
            ...(input.committedConfigCopies === undefined ? {} : { committed: input.committedConfigCopies }),
          }),
          ...detectTI16(signalDiff),
          ...detectTI17(signalDiff, testIntegrity.mode, touched ?? undefined),
        ]);
  // The base-and-head signals: the touched test files are compared between the merge base and HEAD. Only with the
  // sources, a diff and a mode that is not off; otherwise nothing runs and the report is the one it was.
  let comparison: {
    signals: TestIntegritySignal[];
    omitted: OmittedSignals[];
    languages: Array<"ts" | "js" | "py">;
    unavailable: TestIndexUnavailable | undefined;
    configUnavailable: TestConfigUnavailable | undefined;
  } | null = null;
  const comparedMode = testIntegrity.mode;
  let testChanges: ReportTestChanges | undefined;
  let ti03Pairs: Ti03Finding[] = [];
  // The root coverage.py files TI09's effective comparison read; a vendored one among them is not named as skipped.
  let rootReadByTI09: readonly string[] = [];
  if (signalDiff !== null && comparedMode !== "off" && input.testSources !== undefined && touched !== null) {
    // The root coverage.py files' existence per side is read from the whole diff, as node-io selects them, so a vendored
    // root file still counts for which file coverage.py reads. `parsedDiff` is non-null here: `signalDiff` is.
    const configs = detectTI09(signalDiff, input.testSources, comparedMode, input.repoFiles, parsedDiff ?? signalDiff);
    rootReadByTI09 = configs.rootRead;
    const configUnavailable: TestConfigUnavailable | undefined =
      configs.notRun !== null
        ? { notRun: configs.notRun }
        : configs.unavailable.length > 0
          ? { files: configs.unavailable }
          : undefined;
    if (touched.notRun !== null) {
      const capped = capFindings(configs.signals);
      comparison = {
        signals: capped.kept,
        omitted: capped.omitted,
        languages: [],
        unavailable: { notRun: touched.notRun },
        configUnavailable,
      };
    } else if (match !== undefined) {
      testChanges = summarizeTestChanges(touched, match) ?? undefined;
      // A test of a deleted file that TI01 found again in another file is judged like any other pair, unless the match
      // already pairs that head test.
      const matchedHeads = new Set([...match.pairs, ...match.moved, ...match.replaced].map((pair) => pair.head));
      const movedPairs = match.movedFiles.pairs.filter((pair) => !matchedHeads.has(pair.head));
      const judged = movedPairs.length === 0 ? match : { ...match, pairs: [...match.pairs, ...movedPairs] };
      ti03Pairs = detectTI03Pairs({
        match: judged,
        touched,
        ...(deletedFiles === undefined
          ? {}
          : { movedGroups: new Map(deletedFiles.files.map((file) => [file.path, file.groups])) }),
        diff: signalDiff,
        sources: input.testSources,
        ...(ti03AliasMaps === undefined ? {} : { aliases: ti03AliasMaps }),
      });
      const capped = capFindings([
        ...detectTI02(
          match,
          comparedMode,
          subjectGoneTests({
            unmatched: match.unmatched,
            pairs: touched.pairs,
            diff: signalDiff,
            repoFiles: input.repoFiles,
            testSources: input.testSources,
            subjectSources: input.subjectSources,
          }),
        ),
        ...detectTI05(judged, comparedMode, signalDiff),
        ...detectTI06(judged, comparedMode),
        ...detectTI07(judged, signalDiff, comparedMode),
        ...detectTI12(
          touched,
          signalDiff,
          input.pythonTestIndex?.available === true ? input.pythonTestIndex.sources : undefined,
        ),
        ...configs.signals,
      ]);
      comparison = {
        signals: capped.kept,
        omitted: capped.omitted,
        languages: touched.languages,
        unavailable:
          touched.unavailable.length > 0 || touched.unreadAdded.length > 0
            ? {
                files: touched.unavailable,
                ...(touched.unreadAdded.length > 0 ? { added: touched.unreadAdded } : {}),
              }
            : undefined,
        configUnavailable,
      };
    }
  }
  if (comparison !== null && comparison.signals.length > 0) {
    testIntegritySignals.push(...comparison.signals);
    sortSignals(testIntegritySignals);
  }
  // TI03 runs after the comparison: its line pass and, when the test files were compared, its pair pass give one
  // finding per line.
  if (signalDiff !== null && testIntegrity.mode !== "off") {
    testIntegritySignals.push(...detectTI03(signalDiff, testIntegrity.mode, ti03AliasMaps, ti03Pairs));
    sortSignals(testIntegritySignals);
  }
  // The tests-exercise check (A8 step 1) reads the imports of the touched test files: only when they were indexed, so
  // with the sources' head side readable, a diff and a mode that is not off; otherwise it is silent. Python source files
  // are asked unless the run found no usable Python interpreter for the touched Python test files (CORE-104): without
  // python3 their imports could not be read, and the index-unavailable message already names those files. An absent
  // index with Python test text to index reads as python-not-found, as the comparison reads it.
  const pythonIndex = input.pythonTestIndex;
  const noInterpreter =
    pythonIndex === undefined
      ? input.testSources !== undefined && pythonTestSourceFiles(input.testSources).length > 0
      : !pythonIndex.available &&
        (pythonIndex.reason === "python-not-found" || pythonIndex.reason === "python-too-old");
  const testExercise =
    parsedDiff !== null &&
    exerciseTouched !== null &&
    exerciseTouched.notRun === null &&
    input.testSources !== undefined &&
    !("unavailable" in input.testSources.head)
      ? (detectUnexercisedChanges(parsedDiff, exerciseTouched, input.repoFiles, isExcluded, !noInterpreter) ??
        undefined)
      : undefined;
  // A file whose kept text was cut can hide a finding past the cut; the report names it rather than stay silent. In
  // mode block the message is an error for every cut file it names, because a change can pad any file a signal reads
  // past the bound to hide a finding. A long added line marks a code file only when the diff reader's tail scan found a
  // token on it or it was over the scan bound, when a JS/TS test file's added text holds the matcher-definition call,
  // or when the word filter may hold an alias name (`tailAliasHit`); a command or config file keeps the CORE-406 rule.
  // Computed from the diff (and the alias maps, when there are sources). A file cut at a long line (not only past 5000
  // lines) is also in `textLineCutFiles`, which changes the message text only.
  const cutOff = signalDiff === null || testIntegrity.mode === "off";
  const textTruncatedFiles = cutOff
    ? []
    : textCutSignalFiles(signalDiff, input.configPath, input.repoRoot, tailAliasHit);
  const textLineCutFiles = cutOff ? [] : lineCutSignalFiles(signalDiff, input.configPath, input.repoRoot, tailAliasHit);
  // A missing single file is several files with one entry, so there is one path through the check; discovery that found
  // no report has no file to read or name.
  const coverageInput = input.coverage;
  const files: readonly CoverageFileInput[] =
    "files" in coverageInput ? coverageInput.files : "missingFile" in coverageInput ? [coverageInput] : [];

  // With several files, the first tracked one the diff adds, modifies or renames to is named, else the first tracked
  // one: one is enough for the change to grade itself. A tracked file the diff writes fails a gated run (CORE-92), so
  // it is preferred over one the diff leaves alone. An unavailable diff shows no file as written.
  let trackedCoverage: string | null = null;
  let trackedCoverageChanged = false;
  for (const file of files) {
    if ("missingFile" in file) continue;
    const path = trackedCoverageFile(file.file, input.repoRoot, input.repoFiles);
    if (path === null) continue;
    trackedCoverage ??= path;
    if (parsedDiff !== null && trackedCoverageInDiff(path, parsedDiff)) {
      trackedCoverage = path;
      trackedCoverageChanged = true;
      break;
    }
  }
  const bytes = input.repoFileBytes;
  const emptyAgentSetupFiles =
    bytes === undefined ? [] : agentSetup.files.filter((file) => bytes.get(file.path) === 0).map((file) => file.path);
  const omittedBeforePolicy: OmittedSignals[] = [...(comparison?.omitted ?? [])];
  // Per-signal severities from the org policy, applied to what the detectors computed (mode off computed nothing).
  const overridden =
    input.signalOverrides === undefined || testIntegrity.mode === "off"
      ? undefined
      : applySignalOverrides(testIntegritySignals, omittedBeforePolicy, input.signalOverrides, testIntegrity.mode);
  const finalSignals = overridden?.signals ?? testIntegritySignals;
  const omittedSignals = overridden?.omitted ?? omittedBeforePolicy;
  // The agent PR detection runs once, only when the caller gathered the facts: one detection feeds `meta`, rule P11 and
  // the incomplete message. The org policy's lists add to the defaults and to the lists the caller passed.
  const agentFacts = input.agentPrFacts;
  const agentPolicy =
    agentFacts === undefined
      ? undefined
      : agentPolicyOf(input.policy, { base: input.policyFileBase, diff: parsedDiff });
  const detection =
    agentFacts === undefined || agentPolicy === undefined
      ? undefined
      : detectAgentPr({
          ...agentFacts,
          labels: [...(agentFacts.labels ?? []), ...agentPolicy.labels],
          extraLogins: [...(agentFacts.extraLogins ?? []), ...agentPolicy.extraLogins],
          listsIncomplete: agentFacts.listsIncomplete === true || agentPolicy.listsIncomplete,
        });
  // Rule P15 (a fix pull request must change a test that exercises what it changes) reads the tests-exercise check, run
  // again for it only when it judges the run: a pull request that names an incident under a policy that turns P15 on. It
  // asks about Python files even without a Python interpreter (their test files then give no evidence), indexes the
  // touched test files in mode off too when the sources were given, and leaves out `coverage.exclude` paths only when
  // the pull request could not have written the exclusions itself (`exclusionsApply`, as P14). A change that asks about
  // no source file gives nothing before anything is read, so only a change with a file to ask about fails closed. A
  // compared Python test file with no Python interpreter stops the comparison of every file (`notRun`); P15 then indexes
  // again without the Python index, so the JS/TS evidence still counts and only the Python test files give none.
  // A pull request that edits the `file:` policy whose merge-base copy was not read is judged as if that copy set P15 at
  // its strictest (`policyFileBaseUnknown`), so deleting or lowering the key in its own copy changes nothing.
  const fixes = namedIncidents(input.fixes);
  const configRepo = configRepoPath(input.configPath, input.repoRoot);
  const p15BaseUnknown = policyFileBaseUnknown(input.policy, parsedDiff, input.policyFileBase);
  let fixExercise: P15Exercise | undefined;
  if (p15Applies(input.policy, fixes, p15BaseUnknown)) {
    const sources = input.testSources;
    const excluded =
      parsedDiff !== null && input.policy !== undefined && exclusionsApply(input.policy, parsedDiff, configRepo)
        ? isExcluded
        : () => false;
    if (parsedDiff === null) fixExercise = { unavailable: "diff" };
    else if (exerciseCandidates(parsedDiff, excluded, true).length === 0)
      fixExercise = { checked: 0, notExercised: [] };
    else if (sources === undefined || "unavailable" in sources.head) fixExercise = { unavailable: "sources" };
    else {
      let fixTouched = exerciseTouched ?? indexTouchedTestFiles(parsedDiff, sources, input.pythonTestIndex);
      if (fixTouched.notRun === "python-not-found") fixTouched = indexTouchedTestFiles(parsedDiff, sources, undefined);
      if (fixTouched.notRun !== null) fixExercise = { unavailable: "index" };
      else {
        const result = detectUnexercisedChanges(parsedDiff, fixTouched, input.repoFiles, excluded, true);
        fixExercise = { checked: result?.checked ?? 0, notExercised: result?.notExercised ?? [] };
      }
    }
  }
  // P15 reads only the swap check's result: `proof` of the two-run mode satisfies it, `tests-do-not-detect-change`
  // violates it, and a base-only `proof` is left out (`p15SwapResult`).
  const swapResult = p15SwapResult(
    input.swapCheck !== undefined && "check" in input.swapCheck ? input.swapCheck.check : undefined,
  );
  // The org-policy rules (P01 to P11 and P13 to P15; no P12) run once, only when a policy was asked for.
  const policyEvaluation =
    input.policy === undefined
      ? null
      : evaluatePolicyRules({
          policy: input.policy,
          agentSetupFileCount: agentSetup.files.length,
          agentTools: summarizeAgentSetup(agentSetup.files).tools,
          repoFiles: input.repoFiles,
          diff: parsedDiff,
          configPath: configRepo,
          ignored: input.policyIgnored ?? [],
          coverageExclude: excludePatterns,
          ...(fixes.length === 0 ? {} : { fixes }),
          ...(fixExercise === undefined ? {} : { fixExercise }),
          ...(swapResult === undefined ? {} : { swapResult }),
          ...(p15BaseUnknown ? { policyFileBaseUnknown: true as const } : {}),
          ...(detection === undefined || agentPolicy === undefined ? {} : { agentPr: detection, agentPolicy }),
          ...(input.policySettingsSources === undefined ? {} : { settingsSources: input.policySettingsSources }),
          ...(input.agentInstructionSources === undefined ? {} : { agentInstructions: input.agentInstructionSources }),
          ...(input.selfModificationSources === undefined ? {} : { selfModification: input.selfModificationSources }),
        });
  // The prompt-injection scan reads the added lines of the diff (any mode, with or without a policy); the org policy can
  // add exemptions and phrases and change severities, a policy file only tighten.
  const injectionSettings = injectionSettingsOf(input.policy, input.policyFileBase);
  const injection = parsedDiff === null ? null : detectInjection(parsedDiff, injectionSettings);
  const injectionMessageList =
    injection === null ? [] : injectionMessages(injection.signals, injection.omitted, injection.cut);
  // The settings a policy beat, and the policy-file severities that were lower than the computed ones (signals and
  // rules), as one message.
  const policyIgnored: IgnoredSetting[] = [
    ...(input.policyIgnored ?? []),
    ...injectionSettings.ignored,
    ...(overridden?.lowered ?? []).map(
      (id): IgnoredSetting => ({ setting: `test_integrity.signals.${id}`, reason: "looser" }),
    ),
    ...(policyEvaluation?.lowered ?? []).map(
      (id): IgnoredSetting => ({ setting: `policy.rules.${id}`, reason: "looser" }),
    ),
    ...(policyEvaluation?.ignored ?? []),
  ];
  // The incomplete message is for a pull request that counts as an agent PR only because evidence could not be read,
  // and only where the org policy's protected paths are in effect.
  const incompleteMessage =
    agentFacts?.pr !== null &&
    agentFacts?.pr !== undefined &&
    detection?.incomplete !== null &&
    detection?.incomplete !== undefined &&
    agentPolicy !== undefined &&
    agentPolicy.severity !== null &&
    agentPolicy.protectedPaths.length > 0
      ? [agentPrIncompleteMessage(detection.incomplete)]
      : [];
  const policyMessages: Message[] = [
    ...(input.policy?.unavailable === undefined ? [] : [policyUnavailableMessage(input.policy.unavailable)]),
    // Only an app policy can carry keys this build skipped: a file: policy with an unknown key never validates.
    ...(input.policy?.source === "app" && input.policy.unknownKeys !== undefined && input.policy.unknownKeys.total > 0
      ? [policyKeysUnknownMessage(input.policy.unknownKeys)]
      : []),
    ...(policyEvaluation === null ? [] : policyRuleMessages(policyEvaluation)),
    ...incompleteMessage,
    ...(policyIgnored.length === 0 ? [] : [policyOverrideIgnoredMessage(policyIgnored)]),
  ];
  // P01 sets the levels of the agent setup messages for what the policy requires, and only for that: the requirement the
  // run's own settings make keeps its level when P01's is lower (CORE-1251), so the report carries one message per source.
  const p01 = (policyEvaluation?.violations ?? []).filter((violation) => violation.id === "P01");
  const noFilesViolation = p01.find((violation) => violation.detail === NO_SETUP_DETAIL);
  const expectedViolations = p01.filter((violation) => violation.detail !== NO_SETUP_DETAIL);
  const agentSetupLevels: NonNullable<BuildReportInput["agentSetupLevels"]> = {
    noFiles: noFilesViolation === undefined ? undefined : levelOf(noFilesViolation.severity),
    expectedMissing:
      expectedViolations.length === 0
        ? undefined
        : levelOf(strongest(expectedViolations.map((violation) => violation.severity))),
    policyTools: AGENT_TOOLS.filter((tool) => expectedViolations.some((v) => v.detail === expectDetail(tool))),
    beforePolicy,
  };
  // With the policy's expected tools in the report, a direct caller that did not pass them as `expectAgentSetup` still
  // gets the expected-tools message (and the verdict) for a P01 violation; the tools the settings expected before the
  // policy are always reported.
  const reportedTools = [
    ...new Set([
      ...expectedAgentTools,
      ...(beforePolicy?.expect ?? []),
      ...(agentSetupLevels.expectedMissing === undefined ? [] : (input.policy?.document?.setup?.expect ?? [])),
    ]),
  ];
  // The report's `policy` object: for an app or file policy, or an unavailable one; not for a bare `none`.
  const policySource = input.policy?.source;
  const reportPolicy: ReportPolicy | undefined =
    input.policy === undefined || policyEvaluation === null
      ? undefined
      : policySource === "app" || policySource === "file" || input.policy.unavailable !== undefined
        ? {
            source: policySource === "app" ? "app" : policySource === "file" ? "input" : "none",
            version: policySource === "app" ? input.policy.version : null,
            ...(policySource === "app" && input.policy.fetchedAt !== undefined
              ? { fetchedAt: input.policy.fetchedAt }
              : {}),
            violations: policyEvaluation.violations.map(({ id, severity, path, line, detail }) => ({
              id,
              severity,
              path,
              line,
              detail,
            })),
          }
        : undefined;
  // Check A7 does not depend on the mode or the diff: it rides on every report path, and only the sources start it.
  const agentConfigMessages =
    input.agentConfigSources === undefined
      ? []
      : agentConfigSecretMessages(input.agentConfigSources, agentConfigSecretPaths(agentSetup));
  // Stale instructions (SI01 to SI03) need the diff: without one nothing runs, so there is no finding and no message.
  const stale =
    parsedDiff === null || input.staleInstructionSources === undefined
      ? null
      : detectStaleInstructions({
          sources: input.staleInstructionSources,
          diff: parsedDiff,
          repoFiles: input.repoFiles,
          agentSetup,
        });
  const staleMessages = stale === null ? [] : staleInstructionMessages(stale.findings, stale.omitted);
  // The JUnit results ride on every report path; the org policy can turn its quarantine list off.
  const quarantineOn = input.policy?.document?.flaky?.quarantine !== false;
  const junit =
    input.junit === undefined ? null : junitReport(input.junit, quarantineOn ? input.quarantine : undefined);
  // Dependency safety (A13) needs the diff and the sources; mode never computes nothing.
  const dependencySettings = resolveDependencySettings(input.dependencySettings);
  const dependencyResult =
    parsedDiff === null || input.dependencySources === undefined || dependencySettings.mode === "never"
      ? undefined
      : checkDependencies({
          diff: parsedDiff,
          sources: input.dependencySources,
          repoFiles: input.repoFiles,
          settings: dependencySettings,
          ...(input.dependencyLookups === undefined ? {} : { lookups: input.dependencyLookups }),
        });
  // A modified or added test file that git shows as binary (CORE-50) is named whether or not the sources hold it: the
  // diff alone says its text was not read. Only with a diff and a mode that is not off.
  const testIndexUnavailable =
    signalDiff === null || testIntegrity.mode === "off"
      ? comparison?.unavailable
      : withBinaryTestFiles(comparison?.unavailable, binaryTouchedTestFiles(signalDiff));
  // The level of CONFIG_CHANGED_IN_DIFF (CORE-415): a note when every edit it names is one the level rules read as harmless.
  // The signals and the omitted ones are read before the org policy's overrides, so a policy cannot open it.
  const configChangeInfo =
    parsedDiff !== null &&
    configPaths.length > 0 &&
    configChangeIsInfo({
      changedPaths: configPaths,
      configPath: configRepoPath(input.configPath, input.repoRoot),
      diff: parsedDiff,
      configSource: input.configSource,
      configCopies: input.configCopies,
      mode: testIntegrity.mode,
      testSources: input.testSources,
      signals: testIntegritySignals,
      omitted: omittedBeforePolicy,
      signalsReadWholeDiff: signalDiff === parsedDiff,
      cutFiles: [...textTruncatedFiles, ...textLineCutFiles],
    });
  // An empty list and an absent one read the same in buildReport.
  const base: BuildReportInput = {
    version: input.version,
    // CORE-466: built from the whole diff, before the vendored split, the coverage exclusions and every filter; absent only when the diff is unavailable.
    changes: parsedDiff === null ? undefined : buildChanges(parsedDiff),
    diffCoverage: null,
    threshold: input.threshold,
    configRepoPath: input.configPath === undefined ? undefined : configRepoPath(input.configPath, input.repoRoot),
    agentSetup,
    requireAgentSetup: input.requireAgentSetup === true,
    expectedAgentTools: reportedTools,
    agentSetupLevels,
    policy: reportPolicy,
    changedConfigPaths: configPaths,
    // Only read when the change touches the config in use.
    configSource: input.configSource,
    configChangeInfo,
    deletedTestFiles: testPaths,
    trackedCoverageFile: trackedCoverage ?? undefined,
    trackedCoverageChanged,
    emptyAgentSetupFiles,
    meta:
      input.meta === undefined || detection === undefined || agentFacts === undefined
        ? input.meta
        : { ...input.meta, ...agentPrMetaFields(detection, agentFacts) },
    testIntegrity,
    testIntegritySignals: finalSignals,
    textTruncatedFiles,
    textLineCutFiles,
    // `TEST_INTEGRITY_VENDORED_SKIPPED` says no signal read the files it names, so a vendored root coverage.py file the
    // effective comparison read is left out of it (CORE-614).
    vendoredSkippedFiles: vendored?.skipped.filter((path) => !rootReadByTI09.includes(path)),
    testIntegrityLanguages: comparison?.languages,
    omittedSignals,
    testIndexUnavailable,
    testChanges,
    testExercise,
    testConfigUnavailable: comparison?.configUnavailable,
    staleInstructions: stale?.findings,
    staleInstructionMessages: staleMessages,
    agentConfigSecretMessages: agentConfigMessages,
    injectionMessages: injectionMessageList,
    injectionSignals: injection?.signals,
    dependencies: dependencyResult,
    policyMessages,
    flaky: junit?.flaky,
    flakyMessages: junit?.messages,
    swapCheck: input.swapCheck !== undefined && "check" in input.swapCheck ? input.swapCheck.check : undefined,
    swapMessages: input.swapCheck === undefined ? undefined : swapCheckMessages(input.swapCheck),
  };

  // The unavailable diff first: DIFF_UNAVAILABLE is the reason that fails closed under test-integrity block, and a
  // coverage reason in its place would let block pass a change nothing was checked against (CORE-91). The coverage
  // problem shows on the next run, once the diff is available.
  if ("unavailable" in input.diff) {
    return buildReport({
      ...base,
      diffCoverage: null,
      missing: { reason: "diff-unavailable", detail: input.diff.unavailable },
    });
  }
  if ("kind" in coverageInput) {
    return buildReport({ ...base, diffCoverage: null, missing: { reason: "coverage-not-discovered" } });
  }
  for (const file of files) {
    if ("missingFile" in file) {
      return buildReport({
        ...base,
        diffCoverage: null,
        missing: { reason: "coverage-file-missing", coverageFile: file.missingFile },
      });
    }
  }

  // Each file in order, with the format chosen on its start; the first bad one is the one reported.
  const maps: CoverageMap[] = [];
  const formats = new Set<CoverageFormat>();
  let skippedLines = 0;
  // A backslash in a coverage path is part of the file name when the path read that way is tracked (CORE-101).
  const tracked = new Set(input.repoFiles);
  for (const file of files) {
    if ("missingFile" in file) continue;
    const coverageFile = file.file ?? null;
    const { format } = file;
    if (format === "empty") {
      return buildReport({
        ...base,
        diffCoverage: null,
        missing: { reason: "coverage-file-empty", coverageFile },
      });
    }
    if (format === "unknown") {
      return buildReport({
        ...base,
        diffCoverage: null,
        missing: { reason: "coverage-format-unsupported", coverageFile },
      });
    }
    const count = file.skipped;
    if (count !== undefined && Number.isSafeInteger(count) && count > 0) skippedLines += count;
    // Merged within the file by the format's own rule, as the parser merges a file it lists twice.
    const parsed = resolveBackslashPaths(file.parsed, tracked, format === "lcov" ? (a, b) => a + b : Math.max);
    // An empty or unreadable report would otherwise make every change look uncovered-but-untracked
    // and pass as NO_COVERABLE_CHANGES. Say so instead.
    if (parsed.size === 0) {
      return buildReport({
        ...base,
        diffCoverage: null,
        missing: { reason: "coverage-file-empty", coverageFile },
      });
    }
    formats.add(format);
    maps.push(parsed);
  }
  // No file at all cannot be told from an unreadable one: fail closed.
  if (maps.length === 0) {
    return buildReport({
      ...base,
      diffCoverage: null,
      missing: { reason: "coverage-file-empty", coverageFile: null },
    });
  }
  const coverage = mergeCoverageMaps(maps);
  // The report names one format only when every file was read as that format.
  const [onlyFormat] = formats;
  const coverageFormat = formats.size === 1 ? onlyFormat : undefined;
  // The diff text was parsed up front; `diff` is only unavailable on the early return above.
  const diff = parsedDiff ?? [];
  const binaryPaths = binaryCoveredPaths(diff, coverage);
  // Coverage paths are compared with the tracked files by exact match. A report whose paths match none of
  // them would otherwise make every change look untracked and pass as NO_COVERABLE_CHANGES. An empty
  // tracked-files list (git failed) cannot be compared, so both checks are skipped then.
  let untrackedCoveragePaths = 0;
  if (input.repoFiles.length > 0) {
    const match = matchCoveragePaths(coverage, input.repoFiles, coverageRoot);
    if (match.unmatched.length === match.total) {
      return buildReport({
        ...base,
        diffCoverage: null,
        missing: {
          reason: "coverage-paths-unmatched",
          total: match.total,
          example: match.unmatched[0] ?? "",
          suggestedRoot: match.suggestedRoot,
        },
        binaryCoveredPaths: binaryPaths,
      });
    }
    untrackedCoveragePaths = match.unmatched.length;
  }
  return buildReport({
    ...base,
    coverageFormat,
    diffCoverage: computeDiffCoverage(diff, coverage, input.threshold, isExcluded),
    untrackedCoveragePaths,
    skippedCoverageLines: skippedLines,
    binaryCoveredPaths: binaryPaths,
  });
}
