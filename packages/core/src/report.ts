import type { ReportChanges } from "./changes.js";
import type { CoverageFormat } from "./coverage/types.js";
import { coverageNotDiscoveredText } from "./coverageDiscovery.js";
import type { ReportDependencies } from "./dependencies/check.js";
import { MAX_KEPT_LINE_CHARS, MAX_KEPT_LINES } from "./diff/unified.js";
import type { DiffCoverageFile, DiffCoverageResult } from "./diffCoverage.js";
import { withFixHints } from "./fix/attach.js";
import type { FixHint } from "./fix/table.js";
import type { ConfigSource } from "./gateInputs.js";
import type { AgentSetupFile, AgentSetupInventory } from "./setup/scan.js";
import { AGENT_TOOLS, type AgentSetupSummary, type AgentTool, summarizeAgentSetup } from "./setup/summary.js";
import {
  TEST_INTEGRITY_SIGNALS,
  type TestIntegrityMessageCode,
  type TestIntegritySignalDefinition,
  testIntegrityCode,
} from "./signals/registry.js";
import type { SwapCheck } from "./swap/types.js";
import type { ResolvedTestIntegrityMode } from "./testIntegrityMode.js";
import { hasBinaryReason, isBinaryUnreadable, ti09NotRunStart, ti0205NotRunStart } from "./testIntegrityUnreadable.js";
import { cutCodeUnits, replaceUnsafeChars } from "./text.js";

/**
 * TypeScript mirror of schema/report.v2.json, which is Report v1 (schema/report.v1.json) plus optional top-level
 * objects. The schemas are the source of truth.
 */
export interface Report {
  schemaVersion: 2;
  tool: { name: "pharn-ci" | "pharn-gate" | "pharn-guard"; version: string };
  verdict: Verdict;
  diffCoverage: ReportDiffCoverage | null;
  agentSetup: {
    files: AgentSetupFile[];
    summary?: AgentSetupSummary;
    /** Sorted expected tools no setup file configures; present only when a tool was expected. */
    missing?: AgentTool[];
  };
  messages: Message[];
  /** Test-integrity findings; always present. */
  testIntegrity: ReportTestIntegrity;
  /** Every changed file with its added-line ranges and hunk positions (since 0.13.0); present when the diff was read, absent when it is unavailable, never rendered. */
  changes?: ReportChanges;
  /** The org policy's findings; present only when a policy was asked for and is in force or unavailable. */
  policy?: ReportPolicy;
  /** Stale agent instructions and hook commands (SI01 to SI03; SI04 is not emitted); present only when there is at least one finding. */
  setupHealth?: ReportSetupHealth;
  /** The prompt-injection scan's findings; present only when there is at least one. */
  injection?: ReportInjection;
  /** The run's JUnit results; present only when at least one JUnit XML file was parsed. */
  flaky?: ReportFlaky;
  /** Dependency safety (since 0.8.0); present only when the change touched a manifest or lockfile it read. */
  dependencies?: ReportDependencies;
  /** Run metadata; present only when the caller (the Action) gave it. */
  meta?: ReportMeta;
  /**
   * The swap check (since 0.17.0): whether the changed tests fail on the base code, as `pharn-guard test --swap-check`
   * wrote it; present only when a swap report was named and could be used.
   */
  swapCheck?: SwapCheck;
}

/**
 * One stale-instruction finding: the instruction file or agent settings file (for a hook command, since CORE-627), the
 * 1-based line, what it names (`command`, `path` or `file`) and the signal id. `token` is the command in canonical form (`pnpm run build`, `make test`) or the path, present only
 * when every character is a repo-path character (plus `:` and `@` in a script name) and it is at most 200 long.
 */
export interface ReportStaleInstruction {
  /** SI04 is kept for older reports; it is not emitted since the release after v0.11.0. */
  id: "SI01" | "SI02" | "SI03" | "SI04";
  path: string;
  line: number;
  kind: "command" | "path" | "file";
  token?: string;
  /** How to fix it (since 0.9.0); set by `buildReport`. */
  fix?: FixHint;
}

/** The `setupHealth` object of the report. */
export interface ReportSetupHealth {
  stale: ReportStaleInstruction[];
}

/** One finding of the prompt-injection scan: what the pull request adds that targets the next agent reading the repo. */
export interface ReportInjectionSignal {
  /** One of the five prompt-injection signal ids. */
  id: string;
  severity: "block" | "warn" | "info";
  path: string;
  /** 1-based line in the head file, or null for a file-level finding (an instruction file in vendored code). */
  line: number | null;
  /** Fixed words, a character name and code point, or a phrase id; never file text. */
  detail: string;
  /** How to fix it (since 0.9.0); set by `buildReport`. */
  fix?: FixHint;
}

/** The `injection` object of the report. */
export interface ReportInjection {
  signals: ReportInjectionSignal[];
}

/**
 * The `flaky` object of the report: the run's JUnit results under the org's quarantine list. `quarantined` holds the
 * distinct ids of the quarantined tests that failed in this run, sorted in code-unit order, at most 200; `uploaded` is
 * true only when the normalised results were stored on pharn.dev. `unquarantined` holds the distinct ids
 * of the other failed tests, sorted the same way, at most 200; it is absent when every failed test is quarantined or
 * none failed.
 */
export interface ReportFlaky {
  uploaded: boolean;
  testCount: number;
  failed: number;
  quarantined: string[];
  quarantinedFailures: number;
  unquarantinedFailures: number;
  unquarantined?: string[];
}

/** One finding of an org-policy rule, as the report carries it. */
export interface ReportPolicyViolation {
  id: string;
  severity: "block" | "warn" | "info" | "pending";
  path: string | null;
  line: number | null;
  detail: string;
  /** How to fix it (since 0.9.0); set by `buildReport`. */
  fix?: FixHint;
}

/** The `policy` object of the report: where the policy came from and what the rules found. */
export interface ReportPolicy {
  /** `config` is reserved by the schema and never produced: no policy is read from `.pharn/ci.yml`. */
  source: "app" | "input" | "config" | "none";
  version: number | null;
  fetchedAt?: string;
  violations: ReportPolicyViolation[];
}

export type TestIntegrityMode = "block" | "warn" | "off";

export interface TestIntegritySignal {
  /** TI01–TI17. */
  id: string;
  severity: "block" | "warn" | "info";
  path: string;
  /** 1-based line in the head file, or null. */
  line: number | null;
  detail: string;
  base?: string;
  head?: string;
  /** How to fix it (since 0.9.0); set by `buildReport`. */
  fix?: FixHint;
}

export interface ReportTestIntegrity {
  /** The effective mode after precedence. */
  mode: TestIntegrityMode;
  /** Where the effective mode came from. */
  source: "default" | "input" | "config" | "policy";
  verdict: Verdict;
  accepted?: { label: string; by: string | null } | null;
  /**
   * The accept label the Action was given, written only when it is not the default `pharn/accepted`. Never set by
   * `check()` or the CLI.
   */
  acceptLabel?: string;
  signals: TestIntegritySignal[];
  /** Which detectors ran. `go` is reserved by the schema and never produced: no detector reads Go test text yet. */
  languages: ("ts" | "js" | "py" | "go")[];
  /** The tests the touched test files add, remove, modify or rename; present only when at least one test changed. */
  changes?: ReportTestChanges;
  /**
   * The changed JavaScript and TypeScript source files no test file of the change imports (the tests-exercise check); present only when at
   * least one is not exercised.
   */
  exercise?: ReportTestExercise;
}

/** The tests-exercise check: how many changed source files it checked, and those no changed test imports. */
export interface ReportTestExercise {
  checked: number;
  /** Sorted in code-unit order, at most 200. */
  notExercised: string[];
  /** How many paths the 200-entry cap left out of `notExercised`; absent when none were. */
  truncated?: number;
}

/** One test in the tests-changed summary. `name` is the full name, cut to 120 characters. */
export interface ReportTestChange {
  path: string;
  name: string;
  line: number;
}

/** One test file's row of the tests-changed summary. */
export interface ReportTestChangesFile {
  path: string;
  language: "ts" | "js" | "py";
  added: number;
  removed: number;
  modified: number;
  renamed: number;
}

/** The tests-changed summary: counts per kind and per file, and the tests by name (at most 200 across the lists). */
export interface ReportTestChanges {
  totals: { added: number; removed: number; modified: number; renamed: number };
  files: ReportTestChangesFile[];
  added: ReportTestChange[];
  removed: ReportTestChange[];
  modified: ReportTestChange[];
  renamed: ReportTestChange[];
  /** How many tests the 200-entry cap left out of the lists; absent when none were. */
  truncated?: number;
}

export type ReportMetaEvent = "pull_request" | "merge_group" | "push" | "workflow_run" | "workflow_dispatch" | "other";

export interface ReportMeta {
  event: ReportMetaEvent;
  /** owner/name */
  repository: string;
  repositoryId?: number;
  prNumber?: number | null;
  /** 40 or 64 lowercase hex characters. */
  headSha: string;
  baseSha?: string | null;
  mergeBase?: string | null;
  /** workflow/job */
  scope: string;
  runId: number;
  runAttempt: number;
  actor?: string;
  /** The pull request's author, when the Action read a valid login and type; `null` when it could not. */
  prAuthor?: { login: string; type: "User" | "Bot" | "Organization" } | null;
  /** The pull request's label names: at most 100, each cut to 50 code points. */
  prLabels?: string[];
  /** The agent co-authors of its commits, as `<hint or login> <email>`; at most 20. A person is never recorded. */
  coAuthors?: string[];
  /** The known agent the evidence points to, or `null`. */
  agentHint?: string | null;
  /** `true` when the pull request counts as an agent PR, including when the evidence could not be read in full. */
  isAgentPr?: boolean;
  /**
   * The incident ids the pull request names (`Pharn-Incident:` trailers of its commits and `pharn/incident-<id>`
   * labels): distinct, sorted, at most 10 (label ids kept first), each matching `^[A-Za-z0-9_-]{1,64}$`. Absent when it names none; set by the
   * Action on a pull request run only. A claim, not proof.
   */
  fixes?: string[];
  upload: { status: "ok" | "skipped" | "failed" | "too_large"; runUrl?: string };
}

/** The test-integrity block of a run in which no detector ran: the default mode, nothing found. */
export function emptyTestIntegrity(): ReportTestIntegrity {
  return { mode: "warn", source: "default", verdict: "pass", signals: [], languages: [] };
}

export type Verdict = "pass" | "warn" | "fail";

export interface ReportDiffCoverage {
  /** The coverage format the report was read as. Absent when the producer did not say. */
  format?: CoverageFormat;
  percent: number | null;
  threshold: number | null;
  coveredLines: number;
  coverableLines: number;
  files: DiffCoverageFile[];
  /** Sorted repo-relative paths of changed files left out by an exclusion pattern; present only when at least one was. */
  excludedFiles?: string[];
}

export type MessageLevel = "info" | "warn" | "error";

/**
 * Stable message codes. Add new ones here and in the code table of docs/output.md; never rename. The
 * `TEST_INTEGRITY_<id>` codes come from the signal registry (`signals/registry.ts`). TEST_INTEGRITY_TI15 and
 * SETUP_STALE_SI04 are not emitted since the release after v0.11.0; they stay so an older report still type-checks.
 */
export type MessageCode =
  | "DIFF_COVERAGE_BELOW_THRESHOLD"
  | "DIFF_COVERAGE_UNGATED"
  | "NO_COVERABLE_CHANGES"
  | "COVERAGE_FILE_MISSING"
  | "COVERAGE_FILE_EMPTY"
  | "COVERAGE_FORMAT_UNSUPPORTED"
  | "DIFF_UNAVAILABLE"
  | "COVERAGE_PATHS_UNMATCHED"
  | "COVERAGE_PATHS_PARTIALLY_UNMATCHED"
  | "COVERAGE_LINES_SKIPPED"
  | "CONFIG_CHANGED_IN_DIFF"
  | "CONFIG_BASE_UNREADABLE"
  | "COVERAGE_FILE_TRACKED"
  | "DIFF_BINARY_COVERED_FILE"
  | "TEST_FILES_DELETED"
  | "NO_AGENT_SETUP_FILES"
  | "AGENT_SETUP_FILE_EMPTY"
  | "AGENT_SETUP_EXPECTED_MISSING"
  | "TEST_INTEGRITY_MODE_IGNORED"
  | "TEST_INTEGRITY_OFF"
  | TestIntegrityMessageCode
  | "TEST_INTEGRITY_INDEX_UNAVAILABLE"
  | "TEST_INTEGRITY_TEXT_TRUNCATED"
  | "TEST_INTEGRITY_VENDORED_SKIPPED"
  | "TEST_INTEGRITY_ACCEPTED"
  | "TEST_INTEGRITY_ACCEPT_IGNORED"
  | "AGENT_CONFIG_SECRET_S01"
  | "AGENT_CONFIG_SECRET_S02"
  | "AGENT_CONFIG_SECRET_S03"
  | "AGENT_CONFIG_SECRET_S04"
  | "AGENT_CONFIG_SECRET_S05"
  | "AGENT_CONFIG_SECRET_S06"
  | "AGENT_CONFIG_SECRET_S07"
  | "AGENT_CONFIG_SECRET_S08"
  | "AGENT_CONFIG_SECRET_S09"
  | "AGENT_CONFIG_SECRET_S10"
  | "AGENT_CONFIG_SECRET_S11"
  | "AGENT_CONFIG_SECRET_UNSCANNED"
  | "POLICY_UNAVAILABLE"
  | "POLICY_OVERRIDE_IGNORED"
  | "UPLOAD_TOO_LARGE"
  | "UPLOAD_CHANGES_OMITTED"
  | "POLICY_P08"
  | "POLICY_P09"
  | "POLICY_P11"
  | "AGENT_PR_DETECTION_INCOMPLETE"
  | "POLICY_P02"
  | "POLICY_P03"
  | "POLICY_P04"
  | "POLICY_P05"
  | "POLICY_P06"
  | "POLICY_SETTINGS_INVALID"
  | "POLICY_P07"
  | "POLICY_P13"
  | "POLICY_P14"
  | "TESTS_NOT_EXERCISING_CHANGES"
  | "SETUP_STALE_SI01"
  | "SETUP_STALE_SI02"
  | "SETUP_STALE_SI03"
  | "SETUP_STALE_SI04"
  | "INJECTION_PI01"
  | "INJECTION_PI02"
  | "INJECTION_PI03"
  | "INJECTION_PI04"
  | "INJECTION_PI05"
  | "INJECTION_TEXT_TRUNCATED"
  | "JUNIT_NOT_FOUND"
  | "JUNIT_INVALID"
  | "JUNIT_TOO_LARGE"
  | "FLAKY_QUARANTINED_FAILURES"
  | "DEPENDENCY_D01"
  | "DEPENDENCY_D02"
  | "DEPENDENCY_D03"
  | "DEPENDENCY_D04"
  | "DEPENDENCY_D05"
  | "DEPENDENCY_LOOKUP_UNAVAILABLE"
  | "DEPENDENCY_CHECK_INCOMPLETE"
  | "POLICY_KEYS_UNKNOWN"
  | "SWAP_CHECK_RESULT"
  | "SWAP_REPORT_UNUSABLE"
  | "POLICY_P15";

export interface Message {
  level: MessageLevel;
  code: MessageCode;
  text: string;
  /**
   * The org policy rule whose own requirement this message reports, at that rule's level (CORE-1251): only `P01`, on
   * `NO_AGENT_SETUP_FILES` and `AGENT_SETUP_EXPECTED_MISSING`. Absent: the message reports the run's own settings.
   */
  rule?: "P01";
  /** How to fix it (since 0.9.0): one kind and one fixed sentence per code, never a `target`. */
  fix?: FixHint;
}

/**
 * The findings of one file and signal id that a cap left out of `testIntegrity.signals`: the 20-per-file cap of the
 * base-and-head signals (an older report may also hold the 10-per-change cap of TI15, which is no longer emitted).
 */
export interface OmittedSignals {
  id: string;
  path: string;
  count: number;
}

/**
 * Test files that TI02 and TI05 could not compare, or why they did not run at all. The `{ files }` form also carries the
 * added test files whose tests could not be read (`added`): nothing that reads an added file's tests checked them. A
 * `files` entry with `changeMadeUnreadable` is a modified test file the change made unreadable at HEAD
 * (see `testIntegrityUnreadable.ts`); it makes the message an error in mode `block`. An entry of either list with
 * `failsClosed` (a dropped side or a Python head the index did not read, see `sourcesDropFailsClosed` and
 * `pythonHeadFailsClosed`) does the same, without the binary routing of `changeMadeUnreadable`. Both flags are inputs
 * only and never reach the report. A modified test file whose diff entry git shows as binary is a `files` entry with the
 * reason `binary` and `changeMadeUnreadable`, whatever the merge base held; an added one is an `added` entry with the
 * reason `binary`.
 */
export type TestIndexUnavailable =
  | {
      files: readonly { path: string; reason: string; changeMadeUnreadable?: boolean; failsClosed?: boolean }[];
      added?: readonly { path: string; reason: string; failsClosed?: boolean }[];
    }
  | { notRun: string };

/** Touched test-config files that TI09 could not read, or why it did not run at all. */
export type TestConfigUnavailable = { files: readonly { path: string; reason: string }[] } | { notRun: string };

export interface BuildReportInput {
  version: string;
  /** null when no coverage data was available; see `coverageFile`. */
  diffCoverage: DiffCoverageResult | null;
  /** Threshold that applies even when diff coverage could not be computed. */
  threshold: number | null;
  /** The Pharn Guard config in use, as a repo path (null outside the repo); absent means `.pharn/ci.yml`. */
  configRepoPath?: string | null | undefined;
  /** The format the coverage file was read as; carried into `diffCoverage.format` when given. */
  coverageFormat?: CoverageFormat | undefined;
  /** Why diff coverage is missing, when it is. */
  missing?:
    | { reason: "coverage-file-missing"; coverageFile: string }
    | { reason: "coverage-not-discovered" }
    | { reason: "coverage-file-empty"; coverageFile: string | null }
    | { reason: "coverage-format-unsupported"; coverageFile: string | null }
    | { reason: "diff-unavailable"; detail: string }
    | { reason: "coverage-paths-unmatched"; total: number; example: string; suggestedRoot: string | null }
    | undefined;
  /** Count of distinct coverage paths that are not tracked files, when some but not all are; absent or 0 adds no message. */
  untrackedCoveragePaths?: number | undefined;
  /** Count of malformed coverage records the parsers skipped; absent or 0 adds no message. Only set when diff coverage was computed. */
  skippedCoverageLines?: number | undefined;
  /** Repo-relative paths the diff edits that configure this check (the config in use, workflows); absent or empty adds no message. */
  changedConfigPaths?: readonly string[] | undefined;
  /**
   * Where the config in use was read from when the change touches it (`CheckInput.configSource`). Only read
   * when `changedConfigPaths` names the config in use. `unreadable` also adds a `CONFIG_BASE_UNREADABLE` error.
   */
  configSource?: ConfigSource | undefined;
  /**
   * True when `check()` read every edit `changedConfigPaths` names as one the owner treats as harmless (CORE-415: a
   * config edit that only tightens, a workflow edit outside the guarded places). The `CONFIG_CHANGED_IN_DIFF` message is
   * then a note (`info`) instead of a warning; an `error` (an unreadable merge-base copy under a gate) stays an error.
   * Absent or false: the message is a warning.
   */
  configChangeInfo?: boolean | undefined;
  /** Repo-relative path of the coverage file when it is a tracked file; absent adds no message. */
  trackedCoverageFile?: string | undefined;
  /**
   * True when the diff adds, modifies or renames to `trackedCoverageFile`, so the change under review wrote its own
   * coverage numbers; with a threshold that makes `COVERAGE_FILE_TRACKED` an error. Absent means false.
   */
  trackedCoverageChanged?: boolean | undefined;
  /** Changed files the diff shows as binary that the coverage report knows; absent or empty adds no message. */
  binaryCoveredPaths?: readonly string[] | undefined;
  /** Repo-relative test files the diff deletes or renames to a non-test name; absent or empty adds no message. */
  deletedTestFiles?: readonly string[] | undefined;
  agentSetup: AgentSetupInventory;
  /** Sorted paths of inventoried agent setup files whose size in HEAD is 0; absent or empty adds no message. */
  emptyAgentSetupFiles?: readonly string[] | undefined;
  /** When true, a repo with no agent setup files is an error instead of info. Off when absent. */
  requireAgentSetup?: boolean | undefined;
  /**
   * Agent tools the report names when no setup file configures them. Only names from the fixed tool list
   * reach the report; absent or empty adds no field and no message.
   */
  expectedAgentTools?: readonly AgentTool[] | undefined;
  /** Run metadata copied into the report as given; absent adds no field. */
  meta?: ReportMeta | undefined;
  /** The effective test-integrity mode (see `resolveTestIntegrityMode`). Absent means the default `warn`. */
  testIntegrity?: ResolvedTestIntegrityMode | undefined;
  /**
   * The test-integrity signals the detectors found, each with its effective severity (sorted by the caller). They fill
   * `testIntegrity.signals` and `testIntegrity.verdict`; each signal id also adds one `TEST_INTEGRITY_<id>` message
   * (TI01, TI03, TI04, TI08, TI10, TI11, TI13, TI14, TI16, TI17).
   * Absent or empty adds nothing.
   */
  testIntegritySignals?: readonly TestIntegritySignal[] | undefined;
  /**
   * The files whose kept diff text was cut, past 5000 lines or at a long line, where a signal reads the added lines
   * (see `textCutSignalFiles`), so a finding past the cut is not seen. Adds one `TEST_INTEGRITY_TEXT_TRUNCATED`
   * message unless the mode is off: a warning, or an error in mode `block` for every file it names, which the accept
   * label lowers to a warning. Absent or empty adds nothing.
   */
  textTruncatedFiles?: readonly string[] | undefined;
  /**
   * The subset of `textTruncatedFiles` that was cut at a long line (see `lineCutSignalFiles`). It changes only the
   * message text, which then also names the 400-character line cap. Absent or empty keeps the text of a cut past
   * 5000 lines.
   */
  textLineCutFiles?: readonly string[] | undefined;
  /**
   * The changed files the merge base's `.gitattributes` marks `linguist-vendored` that a test-integrity signal would
   * otherwise have read by name, sorted. Adds one `TEST_INTEGRITY_VENDORED_SKIPPED` info message naming every one of
   * them, with no cap, unless the mode is off. Absent or empty adds nothing.
   */
  vendoredSkippedFiles?: readonly string[] | undefined;
  /** The sorted languages of the test files the base-and-head signals indexed; fills `testIntegrity.languages`. */
  testIntegrityLanguages?: readonly ("ts" | "js" | "py" | "go")[] | undefined;
  /** Findings the per-file cap left out of `testIntegrity.signals`; the TI02, TI05, TI06, TI09 and TI12 messages say how many. */
  omittedSignals?: readonly OmittedSignals[] | undefined;
  /**
   * Touched test files TI02 and TI05 could not compare, or why they did not run; adds one message: a warn, except an
   * error in mode `block` when they did not run at all (the `{ notRun }` form) or when a `files` entry carries
   * `changeMadeUnreadable` (a modified test file made unreadable at HEAD, or whose diff entry git shows as binary), or
   * when a `files` or `added` entry carries `failsClosed` (a side the sources dropped, or a Python head the index did
   * not read).
   */
  testIndexUnavailable?: TestIndexUnavailable | undefined;
  /** The changed files with their added-line ranges and hunk positions (see `buildChanges`); copied into `changes`. Absent adds no key. */
  changes?: ReportChanges | undefined;
  /** The tests-changed summary (see `summarizeTestChanges`); fills `testIntegrity.changes`. Absent adds nothing. */
  testChanges?: ReportTestChanges | undefined;
  /**
   * What the tests-exercise check found (see `detectUnexercisedChanges`), with every path not exercised, sorted. With at
   * least one such path and a mode that is not off, it fills `testIntegrity.exercise` (at most 200 paths) and adds one
   * `TESTS_NOT_EXERCISING_CHANGES` warn message. Absent, or none not exercised, adds nothing.
   */
  testExercise?: { checked: number; notExercised: readonly string[] } | undefined;
  /**
   * Touched test-config files TI09 could not read, or why it did not run. Adds one TI09 sentence to the one
   * `TEST_INTEGRITY_INDEX_UNAVAILABLE` message, after the TI02 and TI05 sentence when there is one. The `{ notRun }`
   * form makes that message an error in mode `block`.
   */
  testConfigUnavailable?: TestConfigUnavailable | undefined;
  /**
   * The stale-instruction findings (see `detectStaleInstructions`), copied into `setupHealth.stale`; absent or empty adds
   * no key.
   */
  staleInstructions?: readonly ReportStaleInstruction[] | undefined;
  /**
   * The stale-instruction messages (see `staleInstructionMessages`), appended after the agent setup messages and before
   * the agent config secret messages, as given. Absent or empty adds nothing.
   */
  staleInstructionMessages?: readonly Message[] | undefined;
  /**
   * The messages of the agent config secret check (see `agentConfigSecretMessages`), appended after the agent setup
   * messages as given. They name a shape id, paths and line numbers, never a value. Absent or empty adds nothing.
   */
  agentConfigSecretMessages?: readonly Message[] | undefined;
  /**
   * The messages of the prompt-injection scan (see `injectionMessages`), appended after the agent config secret
   * messages as given. They name signal ids, paths and line numbers, never file text. Absent or empty adds nothing.
   */
  injectionMessages?: readonly Message[] | undefined;
  /** The prompt-injection scan's findings, copied into the report as `injection.signals`; absent or empty adds no key. */
  injectionSignals?: readonly ReportInjectionSignal[] | undefined;
  /**
   * Dependency safety (see `checkDependencies`): the report's `dependencies` object, copied as given, and its messages,
   * appended after the agent config secret messages and before the org policy messages. Absent adds nothing.
   */
  dependencies?: { report: ReportDependencies; messages: readonly Message[] } | undefined;
  /**
   * The messages of the org policy (the unavailable message, the per-rule messages and the ignored-settings message,
   * in that order), appended after the agent config secret messages as given, so they follow every other
   * message. Absent or empty adds nothing.
   */
  policyMessages?: readonly Message[] | undefined;
  /**
   * The levels the org policy's agent setup rule (P01) sets, for the policy's own requirement only (CORE-1251).
   * `noFiles`: the level of P01's no-setup-files finding, reported in its own `NO_AGENT_SETUP_FILES` message marked
   * `rule: "P01"`. `expectedMissing`: the level of P01's expected-tool findings, reported for `policyTools` (absent:
   * every missing tool) in their own `AGENT_SETUP_EXPECTED_MISSING` message marked `rule: "P01"`. `beforePolicy`: what
   * the run's own settings required before the policy; a requirement named there keeps its own message at the settings
   * level when P01's level is lower. A missing tool P01 does not flag keeps the settings level. Absent keeps today's
   * levels and texts.
   */
  agentSetupLevels?:
    | {
        noFiles?: MessageLevel | undefined;
        expectedMissing?: MessageLevel | undefined;
        policyTools?: readonly AgentTool[] | undefined;
        beforePolicy?: { require: boolean; expect: readonly AgentTool[] } | undefined;
      }
    | undefined;
  /** The org policy object, copied into the report as given; absent adds no key. */
  policy?: ReportPolicy | undefined;
  /** The JUnit results of the run (see `junitReport`), copied into the report's `flaky` as given; absent adds no key. */
  flaky?: ReportFlaky | undefined;
  /**
   * The JUnit messages (see `junitReport`), appended after the org policy's messages as given. Absent or empty adds
   * nothing.
   */
  flakyMessages?: readonly Message[] | undefined;
  /** The swap check, copied into the report's `swapCheck` as given; absent adds no key. */
  swapCheck?: SwapCheck | undefined;
  /** The swap check's message (see `swapCheckMessages`), appended last as given. Absent or empty adds nothing. */
  swapMessages?: readonly Message[] | undefined;
}

/** The one message of each emitted signal id, from the registry, in its order (TI15 has none: not emitted). */
const SIGNAL_MESSAGES: ReadonlyArray<{
  id: string;
  code: MessageCode;
  message: NonNullable<TestIntegritySignalDefinition["message"]>;
}> = TEST_INTEGRITY_SIGNALS.flatMap((signal) => {
  const { message }: TestIntegritySignalDefinition = signal;
  return message === undefined ? [] : [{ id: signal.id, code: testIntegrityCode(signal.id), message }];
});

/**
 * The one `TEST_INTEGRITY_<id>` message per signal id found, in the fixed id order. A message's level is the highest
 * severity among the findings of its id (error for block, warn, else info), and its text names those files. One rule,
 * used by `buildReport` and again when a downgrade changes severities.
 */
export function testIntegritySignalMessages(
  signals: readonly TestIntegritySignal[],
  options: { omitted?: readonly OmittedSignals[]; previous?: readonly Message[] } = {},
): Message[] {
  const messages: Message[] = [];
  for (const {
    id,
    code,
    message: { allPaths, text },
  } of SIGNAL_MESSAGES) {
    const own = signals.filter((signal) => signal.id === id);
    if (own.length === 0) continue;
    const top = own.some((s) => s.severity === "block")
      ? "block"
      : own.some((s) => s.severity === "warn")
        ? "warn"
        : "info";
    const level = top === "block" ? "error" : top === "warn" ? "warn" : "info";
    // An id whose text is kept (TI02, TI05, TI06, TI07, TI09, TI12) keeps the text a previous message had, with the "not listed" counts the
    // findings no longer carry; only the level follows the severities.
    const previous = allPaths === true ? options.previous?.find((message) => message.code === code) : undefined;
    if (previous !== undefined) {
      messages.push({ level, code, text: previous.text });
      continue;
    }
    const named = [...new Set(own.filter((s) => allPaths === true || s.severity === top).map((s) => s.path))];
    messages.push({ level, code, text: text(top, pathList(named), notListedText(id, options.omitted ?? [])) });
  }
  return messages;
}

/** The sentence that names how many findings of an id the cap left out, per file; empty when none were. */
function notListedText(id: string, omitted: readonly OmittedSignals[]): string {
  const own = omitted.filter((entry) => entry.id === id && entry.count > 0);
  if (own.length === 0) return "";
  const named = own
    .slice(0, MAX_NAMED_PATHS)
    .map((entry) => `${entry.count} more in ${codeSpan(entry.path)}`)
    .join(", ");
  const more = own.length - MAX_NAMED_PATHS;
  return ` Not listed: ${named}${more > 0 ? ` and ${more} more files` : ""}.`;
}

/** `info < warn < error`. */
const LEVEL_RANK: Readonly<Record<MessageLevel, number>> = { info: 0, warn: 1, error: 2 };

export function buildReport(input: BuildReportInput): Report {
  const messages: Message[] = [];
  const dc = input.diffCoverage;
  const summary = summarizeAgentSetup(input.agentSetup.files);
  const expected = input.expectedAgentTools ?? [];
  // Filtering the fixed list keeps only its names, once each, whatever a direct caller passes. Named apart from
  // `input.missing` (why diff coverage is missing), which the branch below reads.
  const missingTools = AGENT_TOOLS.filter((tool) => expected.includes(tool) && !summary.tools.includes(tool)).sort();

  if (dc === null) {
    const missing = input.missing ?? { reason: "diff-unavailable", detail: "no diff coverage data" };
    // Diff coverage could not be computed (no coverage file, none discovered, an empty or unrecognized one, coverage paths that
    // match no tracked file, or no diff). With a
    // threshold the user asked for a gate, and a gate that cannot measure must fail closed, so this is an error
    // (threshold 0 included). Without a threshold Pharn Guard only reports, so it stays a warning.
    const level: MessageLevel = input.threshold === null ? "warn" : "error";
    // The unavailable diff itself also fails closed in test-integrity mode block: block asked for a test-integrity
    // gate, and a gate that cannot see the change must not pass it (pre-sale review item 4).
    const diffLevel: MessageLevel =
      input.threshold !== null || input.testIntegrity?.mode === "block" ? "error" : "warn";
    if (missing.reason === "coverage-file-missing") {
      messages.push({
        level,
        code: "COVERAGE_FILE_MISSING",
        text: `Coverage file not found: ${barePath(missing.coverageFile)}`,
      });
    } else if (missing.reason === "coverage-not-discovered") {
      // The existing code: no coverage file, here because none of the auto-discovery candidates exists.
      messages.push({ level, code: "COVERAGE_FILE_MISSING", text: coverageNotDiscoveredText() });
    } else if (missing.reason === "coverage-file-empty") {
      const where =
        missing.coverageFile === null ? "The coverage report" : `Coverage file ${barePath(missing.coverageFile)}`;
      messages.push({
        level,
        code: "COVERAGE_FILE_EMPTY",
        text: `${where} contains no coverage records; check its format and that the tests wrote it.`,
      });
    } else if (missing.reason === "coverage-format-unsupported") {
      const where =
        missing.coverageFile === null ? "The coverage report" : `Coverage file ${barePath(missing.coverageFile)}`;
      messages.push({
        level,
        code: "COVERAGE_FORMAT_UNSUPPORTED",
        text: `${where} is not in a recognized coverage format; Pharn Guard reads lcov and Cobertura XML.`,
      });
    } else if (missing.reason === "coverage-paths-unmatched") {
      messages.push({ level, code: "COVERAGE_PATHS_UNMATCHED", text: unmatchedText(missing) });
    } else {
      messages.push({
        level: diffLevel,
        code: "DIFF_UNAVAILABLE",
        // The detail is a fixed sentence from the caller around a base ref or git text: only those characters change.
        text: `Diff coverage was not computed: ${replaceUnsafeChars(missing.detail, " ")}`,
      });
    }
  } else if (dc.coverableLines === 0) {
    messages.push({
      level: "info",
      code: "NO_COVERABLE_CHANGES",
      text: "No added lines are tracked by the coverage report; nothing to measure.",
    });
  } else if (!dc.meetsThreshold && dc.threshold !== null) {
    messages.push({
      level: "error",
      code: "DIFF_COVERAGE_BELOW_THRESHOLD",
      text: `Diff coverage ${formatNumber(dc.percent ?? 0)}% is below the threshold of ${formatNumber(dc.threshold)}%.`,
    });
  } else if (dc.threshold === null || dc.threshold === 0) {
    // Measured but not gated: say so, so a pass is not read as "met a threshold".
    const why = dc.threshold === null ? "no threshold is set" : "a threshold of 0% accepts any coverage";
    messages.push({
      level: "info",
      code: "DIFF_COVERAGE_UNGATED",
      text: `Diff coverage ${formatNumber(dc.percent ?? 0)}% is not gated: ${why}.`,
    });
  }

  const untracked = input.untrackedCoveragePaths ?? 0;
  if (untracked > 0) {
    const subject =
      untracked === 1
        ? "1 file path in the coverage report is not a tracked file in the repository; its coverage is not used."
        : `${untracked} file paths in the coverage report are not tracked files in the repository; their coverage is not used.`;
    messages.push({ level: "info", code: "COVERAGE_PATHS_PARTIALLY_UNMATCHED", text: subject });
  }

  const skippedLines = input.skippedCoverageLines ?? 0;
  if (skippedLines > 0) {
    const subject =
      skippedLines === 1
        ? "1 malformed coverage record was skipped (an lcov DA record or Cobertura line with an invalid line number or hit count, or a DA record outside an SF record), so diff coverage leaves it out; check that the coverage reporter finished writing the file."
        : `${skippedLines} malformed coverage records were skipped (lcov DA records or Cobertura lines with an invalid line number or hit count, or DA records outside an SF record), so diff coverage leaves them out; check that the coverage reporter finished writing the file.`;
    messages.push({ level: "info", code: "COVERAGE_LINES_SKIPPED", text: subject });
  }

  if (input.changedConfigPaths !== undefined && input.changedConfigPaths.length > 0) {
    // Which copy of the config in use the check ran with, when the change touches it. Unreadable under a
    // threshold or in mode block is an error: the check could not run with the config the repository has. An
    // unreadable copy is also always a CONFIG_BASE_UNREADABLE error, whatever the threshold, the mode or the policy.
    // When every edit is one `check()` read as harmless (`configChangeInfo`), the message is a note, not a warning.
    const config = input.configRepoPath === undefined ? ".pharn/ci.yml" : input.configRepoPath;
    const source = config !== null && input.changedConfigPaths.includes(config) ? input.configSource : undefined;
    const gated = input.threshold !== null || input.testIntegrity?.mode === "block";
    const error = source === "unreadable" && gated;
    messages.push({
      level: error ? "error" : input.configChangeInfo === true ? "info" : "warn",
      code: "CONFIG_CHANGED_IN_DIFF",
      text: `This change edits files that configure this check: ${pathList(input.changedConfigPaths)}.${configSourceText(source, config, error)} Review them before trusting the verdict.`,
    });
    if (source === "unreadable" && config !== null) {
      messages.push({
        level: "error",
        code: "CONFIG_BASE_UNREADABLE",
        text:
          `The Pharn Guard config ${codeSpan(config)} could not be read at the merge base (for example a shallow checkout ` +
          "without the base commit, or no regular file of at most 1 MiB of UTF-8 text there), and this change edits, " +
          "deletes or renames it away, so this check fails: it cannot run with the config the repository has. " +
          `On a shallow checkout, check out the full history (${codeSpan("fetch-depth: 0")} on actions/checkout) ` +
          "so it can be read. A copy at the merge base that is not such a file fails every change to it, " +
          "the change that replaces it included, until such a change is merged.",
      });
    }
  }
  if (input.trackedCoverageFile !== undefined) {
    // A gate (a threshold, 0 included) graded by a coverage report the change itself adds or edits is no gate: that is
    // an error. A tracked report the diff leaves alone, or no threshold, stays a warning.
    const path = input.trackedCoverageFile;
    const supplied = input.trackedCoverageChanged === true && input.threshold !== null;
    messages.push(
      supplied
        ? {
            level: "error",
            code: "COVERAGE_FILE_TRACKED",
            text: `The coverage file ${codeSpan(path)} is tracked in the repository and this change adds or edits it, so the change supplies the coverage numbers its threshold is checked against. Remove the report from git (${codeSpan(`git rm --cached ${path}`)}) and let the test run write it.`,
          }
        : {
            level: "warn",
            code: "COVERAGE_FILE_TRACKED",
            text: `The coverage file ${codeSpan(path)} is tracked in the repository, so the change under review can supply its own coverage numbers.`,
          },
    );
  }
  if (input.binaryCoveredPaths !== undefined && input.binaryCoveredPaths.length > 0) {
    // A source file shown as binary has no added lines to measure: with a threshold (0 included) the gate cannot
    // measure it, and the pull request can cause that through .gitattributes, so it fails closed.
    messages.push({
      level: input.threshold === null ? "warn" : "error",
      code: "DIFF_BINARY_COVERED_FILE",
      text: `The diff shows ${pathList(input.binaryCoveredPaths)} as binary, so their added lines were not measured; check .gitattributes for -diff or binary on source files.`,
    });
  }
  if (input.deletedTestFiles !== undefined && input.deletedTestFiles.length > 0) {
    messages.push({
      level: "info",
      code: "TEST_FILES_DELETED",
      text: `This change deletes or renames away test files: ${pathList(input.deletedTestFiles)}. Check that the tests they held were meant to go before trusting the result.`,
    });
  }

  const testIntegrity = input.testIntegrity;
  if (testIntegrity?.ignoredConfig !== undefined) {
    // With an org policy the message still names the mode the input and the config gave: the policy's own effect is
    // told by the policy messages.
    const against = testIntegrity.baseMode ?? testIntegrity.mode;
    messages.push({
      level: "warn",
      code: "TEST_INTEGRITY_MODE_IGNORED",
      text: `${configName(input.configRepoPath)} sets test_integrity.mode to ${testIntegrity.ignoredConfig}, which is looser than ${against}, so ${against} applies: the config can only make the check stricter.`,
    });
  }
  if (testIntegrity?.mode === "off") {
    messages.push({
      level: "info",
      code: "TEST_INTEGRITY_OFF",
      text: "Test integrity is off for this run, so no test-integrity signal is checked.",
    });
  }

  const signals = [...(input.testIntegritySignals ?? [])];
  messages.push(...testIntegritySignalMessages(signals, { omitted: input.omittedSignals ?? [] }));
  if (testIntegrity?.mode !== "off") {
    const text = indexUnavailableText(input.testIndexUnavailable, input.testConfigUnavailable);
    if (text !== null) {
      messages.push({
        level: indexUnavailableLevel(testIntegrity?.mode, input.testIndexUnavailable, input.testConfigUnavailable),
        code: "TEST_INTEGRITY_INDEX_UNAVAILABLE",
        text,
      });
    }
  }
  const cut = input.textTruncatedFiles ?? [];
  const cutLevel = textTruncatedLevel(testIntegrity?.mode, cut);
  if (cutLevel !== null) {
    messages.push({
      level: cutLevel,
      code: "TEST_INTEGRITY_TEXT_TRUNCATED",
      text: textTruncatedText(cut, input.textLineCutFiles ?? []),
    });
  }
  const vendoredSkipped = input.vendoredSkippedFiles ?? [];
  if (testIntegrity?.mode !== "off" && vendoredSkipped.length > 0) {
    messages.push({
      level: "info",
      code: "TEST_INTEGRITY_VENDORED_SKIPPED",
      text: vendoredSkippedText(vendoredSkipped),
    });
  }
  const exercise =
    testIntegrity?.mode === "off" || input.testExercise === undefined || input.testExercise.notExercised.length === 0
      ? undefined
      : input.testExercise;
  if (exercise !== undefined) {
    messages.push({ level: "warn", code: "TESTS_NOT_EXERCISING_CHANGES", text: exerciseText(exercise) });
  }

  // The org policy's P01 reports its own requirement at its own level, in messages marked `rule: "P01"`; the run's own
  // settings keep theirs. A requirement both make is reported by the settings too only when their level is higher, so
  // each requirement ends at the stronger of the two and P01 below block never lowers what the workflow requires
  // (CORE-1251).
  const levels = input.agentSetupLevels;
  const required = input.requireAgentSetup === true;
  if (input.agentSetup.files.length === 0) {
    const found = "No agent setup files (CLAUDE.md, AGENTS.md, .cursor/rules, ...) were found";
    const configMessage: Message = {
      level: required ? "error" : "info",
      code: "NO_AGENT_SETUP_FILES",
      text: required ? `${found}, and agent setup is required by config.` : `${found}.`,
    };
    const policyLevel = levels?.noFiles;
    if (policyLevel === undefined) {
      messages.push(configMessage);
    } else {
      if (levels?.beforePolicy?.require === true && LEVEL_RANK[policyLevel] < LEVEL_RANK.error) {
        messages.push({ ...configMessage, level: "error" });
      }
      messages.push({
        level: policyLevel,
        code: "NO_AGENT_SETUP_FILES",
        text: `${found}, and agent setup is required by the org policy.`,
        rule: "P01",
      });
    }
  }

  if (missingTools.length > 0) {
    const settingsLevel: MessageLevel = required ? "error" : "warn";
    const plural = (tools: readonly string[]) => (tools.length === 1 ? "" : "s");
    const policyLevel = levels?.expectedMissing;
    const flagged =
      policyLevel === undefined
        ? []
        : missingTools.filter((tool) => (levels?.policyTools ?? missingTools).includes(tool));
    // A tool P01 does not flag, or one the settings expected before the policy at a higher level than P01's.
    const own = missingTools.filter(
      (tool) =>
        !flagged.includes(tool) ||
        (policyLevel !== undefined &&
          (levels?.beforePolicy?.expect ?? []).includes(tool) &&
          LEVEL_RANK[settingsLevel] > LEVEL_RANK[policyLevel]),
    );
    if (own.length > 0) {
      messages.push({
        level: settingsLevel,
        code: "AGENT_SETUP_EXPECTED_MISSING",
        text: `No agent setup file configures the expected tool${plural(own)}: ${own.join(", ")}.`,
      });
    }
    if (policyLevel !== undefined && flagged.length > 0) {
      messages.push({
        level: policyLevel,
        code: "AGENT_SETUP_EXPECTED_MISSING",
        text: `No agent setup file configures the tool${plural(flagged)} the org policy expects: ${flagged.join(", ")}.`,
        rule: "P01",
      });
    }
  }

  const empty = input.emptyAgentSetupFiles ?? [];
  const firstEmpty = empty[0];
  if (firstEmpty !== undefined) {
    const text =
      empty.length === 1
        ? `1 agent setup file is empty: ${codeSpan(firstEmpty)}.`
        : `${empty.length} agent setup files are empty, for example ${codeSpan(firstEmpty)}.`;
    messages.push({ level: "warn", code: "AGENT_SETUP_FILE_EMPTY", text });
  }

  messages.push(...(input.staleInstructionMessages ?? []));
  messages.push(...(input.agentConfigSecretMessages ?? []));
  messages.push(...(input.injectionMessages ?? []));
  messages.push(...(input.dependencies?.messages ?? []));
  messages.push(...(input.policyMessages ?? []));
  messages.push(...(input.flakyMessages ?? []));
  messages.push(...(input.swapMessages ?? []));
  const injectionSignals = input.injectionSignals ?? [];

  return withFixHints({
    schemaVersion: 2,
    tool: { name: "pharn-guard", version: input.version },
    verdict: verdictOf(messages),
    diffCoverage:
      dc === null
        ? null
        : {
            ...(input.coverageFormat === undefined ? {} : { format: input.coverageFormat }),
            percent: dc.percent,
            threshold: dc.threshold,
            coveredLines: dc.coveredLines,
            coverableLines: dc.coverableLines,
            files: dc.files,
            ...(dc.excludedFiles !== undefined && dc.excludedFiles.length > 0
              ? { excludedFiles: dc.excludedFiles }
              : {}),
          },
    agentSetup: {
      files: input.agentSetup.files,
      summary,
      ...(expected.length > 0 ? { missing: missingTools } : {}),
    },
    messages,
    testIntegrity: {
      ...emptyTestIntegrity(),
      ...(testIntegrity === undefined ? {} : { mode: testIntegrity.mode, source: testIntegrity.source }),
      verdict: signals.some((s) => s.severity === "block")
        ? "fail"
        : signals.some((s) => s.severity === "warn")
          ? "warn"
          : "pass",
      signals,
      languages: [...(input.testIntegrityLanguages ?? [])],
      ...(input.testChanges === undefined ? {} : { changes: input.testChanges }),
      ...(exercise === undefined ? {} : { exercise: reportExercise(exercise) }),
    },
    ...(input.changes === undefined ? {} : { changes: input.changes }),
    ...(input.policy === undefined ? {} : { policy: input.policy }),
    ...(input.staleInstructions === undefined || input.staleInstructions.length === 0
      ? {}
      : { setupHealth: { stale: [...input.staleInstructions] } }),
    ...(injectionSignals.length === 0
      ? {}
      : {
          injection: {
            signals: injectionSignals.map(({ id, severity, path, line, detail }) => ({
              id,
              severity,
              path,
              line,
              detail,
            })),
          },
        }),
    ...(input.flaky === undefined
      ? {}
      : {
          flaky: {
            ...input.flaky,
            quarantined: [...input.flaky.quarantined],
            ...(input.flaky.unquarantined === undefined ? {} : { unquarantined: [...input.flaky.unquarantined] }),
          },
        }),
    ...(input.dependencies === undefined ? {} : { dependencies: input.dependencies.report }),
    ...(input.meta === undefined ? {} : { meta: input.meta }),
    ...(input.swapCheck === undefined ? {} : { swapCheck: input.swapCheck }),
  });
}

/** The most paths `testIntegrity.exercise.notExercised` holds (camel case: report.ts names only message codes in capitals). */
const exercisePathCap = 200;
/** The most paths the tests-exercise message names. */
const exerciseNamedCap = 10;

/** `testIntegrity.exercise`: the count checked, the first 200 paths, and how many the cap left out. */
function reportExercise(exercise: { checked: number; notExercised: readonly string[] }): ReportTestExercise {
  const truncated = exercise.notExercised.length - exercisePathCap;
  return {
    checked: exercise.checked,
    notExercised: exercise.notExercised.slice(0, exercisePathCap),
    ...(truncated > 0 ? { truncated } : {}),
  };
}

/**
 * The text of the tests-exercise message: how many of the checked source files no changed test imports, the first 10
 * of them as code spans, then `+N more`, and the rule in fixed words. Counts and paths only.
 */
function exerciseText(exercise: { checked: number; notExercised: readonly string[] }): string {
  const n = exercise.notExercised.length;
  const named = exercise.notExercised.slice(0, exerciseNamedCap).map(codeSpan).join(", ");
  const more = n - exerciseNamedCap;
  const verb = n === 1 ? "is" : "are";
  const noun = exercise.checked === 1 ? "file" : "files";
  return `${n} of ${exercise.checked} changed source ${noun} ${verb} not imported by a test file this change adds or modifies: ${named}${more > 0 ? `, +${more} more` : ""}. A changed source file counts as exercised when a test file the change adds or modifies imports it directly (a relative import) and keeps or raises its assertion count.`;
}

/** The most characters of a sources reason a message quotes. */
const MAX_REASON_CHARS = 200;

/**
 * Text from outside on one line: control, invisible and bidirectional characters (see text.ts) and runs of whitespace
 * become one space; cut, not inside a pair.
 */
export function oneLine(text: string): string {
  const line = replaceUnsafeChars(text, " ").replace(/\s+/g, " ").trim();
  return cutCodeUnits(line, MAX_REASON_CHARS, { marker: false });
}

/**
 * The level of the `TEST_INTEGRITY_INDEX_UNAVAILABLE` message. In mode `block` it is an error when TI02 and TI05, or TI09,
 * did not run at all (the `{ notRun }` form): block asked for a test-integrity gate, and a gate that could not read the
 * touched test text fails closed (pre-sale review item 4). It is also an error when a `{ files }` entry carries
 * `changeMadeUnreadable` (a modified test file the change made unreadable at HEAD, or whose diff entry git shows as
 * binary). It is also an error when a `{ files }` entry or an `added` entry carries `failsClosed` (a side the sources
 * dropped, or a `.py` head the Python index did not read; `testIntegrityUnreadable.ts`). The other per-file entries and
 * every other mode stay a warning.
 */
function indexUnavailableLevel(
  mode: string | undefined,
  unavailable: TestIndexUnavailable | undefined,
  configUnavailable: TestConfigUnavailable | undefined,
): MessageLevel {
  if (mode !== "block") return "warn";
  const notRun =
    (unavailable !== undefined && "notRun" in unavailable) ||
    (configUnavailable !== undefined && "notRun" in configUnavailable);
  const unreadable =
    unavailable !== undefined &&
    "files" in unavailable &&
    (unavailable.files.some((f) => f.changeMadeUnreadable === true || f.failsClosed === true) ||
      (unavailable.added ?? []).some((f) => f.failsClosed === true));
  return notRun || unreadable ? "error" : "warn";
}

/**
 * The text of the one `TEST_INTEGRITY_INDEX_UNAVAILABLE` message: the TI02 and TI05 sentence, then the binary sentence,
 * then the added-files sentence, then the TI09 sentence, joined by one space, each only when it has something to say. The
 * TI02 and TI05 sentence names the touched test files that could not be compared with a code for each (at most 5, then a
 * count), or says they did not run, with the sources reason as one code span. The binary sentence names, the same way,
 * the touched files with the reason `binary` and `changeMadeUnreadable` (a binary diff entry, or a HEAD drop of a text
 * that indexed at the merge base): it is true for both, so it says only that not every signal could read their
 * changes; a `binary` entry without the flag (the merge base side was dropped) stays in the TI02 and TI05 sentence. The
 * added-files sentence names, the same way, the added test files whose tests could not be read; when it holds a
 * `binary` entry it says the tests are not fully checked, which is true for an added binary file whose text indexed.
 * The TI09 sentence does the same for the touched test-config files.
 * Neither a Python run's detail nor any file content is in it. Null when there is nothing to say.
 */
function indexUnavailableText(
  unavailable: TestIndexUnavailable | undefined,
  configUnavailable: TestConfigUnavailable | undefined,
): string | null {
  const parts: string[] = [];
  if (unavailable !== undefined) {
    if ("notRun" in unavailable) {
      parts.push(
        `${ti0205NotRunStart(codeSpan(oneLine(unavailable.notRun)))}, so removed tests and emptied assertions are not checked.`,
      );
    } else {
      const uncompared = unavailable.files.filter((f) => !isBinaryUnreadable(f));
      const binaryFiles = unavailable.files.filter(isBinaryUnreadable);
      if (uncompared.length > 0) {
        parts.push(
          `TI02 and TI05 could not compare these touched test files, so they are not checked for removed tests or emptied assertions: ${namedFiles(uncompared)}.`,
        );
      }
      if (binaryFiles.length > 0) {
        parts.push(
          `These touched test files are binary in the diff or in their text at HEAD, so not every signal could read their changes: ${namedFiles(binaryFiles)}.`,
        );
      }
      if (unavailable.added !== undefined && unavailable.added.length > 0) {
        parts.push(
          unavailable.added.some(hasBinaryReason)
            ? `Not every signal could read the tests in these added test files, so they are not fully checked: ${namedFiles(unavailable.added)}.`
            : `The tests in these added test files could not be read, so they are not checked: ${namedFiles(unavailable.added)}.`,
        );
      }
    }
  }
  if (configUnavailable !== undefined) {
    if ("notRun" in configUnavailable) {
      parts.push(
        `${ti09NotRunStart(codeSpan(oneLine(configUnavailable.notRun)))}, so loosened test settings are not checked.`,
      );
    } else if (configUnavailable.files.length > 0) {
      parts.push(
        `TI09 could not read these touched test-config files, so they are not checked for loosened settings: ${namedFiles(configUnavailable.files)}.`,
      );
    }
  }
  return parts.length === 0 ? null : parts.join(" ");
}

/** The first few files as `path (reason)` code spans joined with `, `, then ` and N more` when there are more. */
function namedFiles(files: readonly { path: string; reason: string }[]): string {
  const named = files
    .slice(0, MAX_NAMED_PATHS)
    .map((file) => `${codeSpan(file.path)} (${codeSpan(file.reason)})`)
    .join(", ");
  const more = files.length - MAX_NAMED_PATHS;
  return `${named}${more > 0 ? ` and ${more} more` : ""}`;
}

function unmatchedText(missing: { total: number; example: string; suggestedRoot: string | null }): string {
  const head =
    missing.total === 1
      ? "None of the 1 file path in the coverage report is a tracked file in the repository"
      : `None of the ${missing.total} file paths in the coverage report are tracked files in the repository`;
  const hint =
    missing.suggestedRoot === null
      ? "Write coverage paths relative to the repository root or as absolute paths under the checkout, or set coverage-root to the directory relative paths start from."
      : `The paths look relative to ${codeSpan(missing.suggestedRoot)}: set coverage-root: ${codeSpan(missing.suggestedRoot)} (coverage.root in .pharn/ci.yml, --coverage-root in the CLI).`;
  return `${head} (for example ${codeSpan(missing.example)}), so diff coverage was not measured. ${hint}`;
}

/** Most paths a message names; the rest are counted. */
const MAX_NAMED_PATHS = 5;

/** The first few paths as code spans joined with `, `, then ` and N more` when there are more. */
/** The config in use as a message names it: `.pharn/ci.yml` as plain text, any other path as a code span. */
/**
 * The sentence `CONFIG_CHANGED_IN_DIFF` adds to say which copy of the config in use the check ran with, with a
 * leading space; empty when the config was read from the working tree. It names the config's path only.
 */
function configSourceText(source: ConfigSource | undefined, config: string | null, error: boolean): string {
  if (source === undefined || config === null) return "";
  const name = codeSpan(config);
  if (source === "merge-base") {
    return ` This check used ${name} as it is at the merge base, not as this change leaves it; the change to it applies after merge.`;
  }
  if (source === "absent") {
    return ` ${name} is new in this change, so this check ran without it, on the inputs and the defaults; it applies after merge.`;
  }
  return (
    ` ${name} could not be read at the merge base (no base commit in the checkout, or no regular file there), so this check ran without it, on the inputs and the defaults; check out the full history (${codeSpan("fetch-depth: 0")} in actions/checkout) so it can be read.` +
    (error ? " With a threshold or test-integrity mode block in force, this fails the check." : "")
  );
}

function configName(path: string | null | undefined): string {
  if (path === undefined || path === ".pharn/ci.yml") return ".pharn/ci.yml";
  return path === null ? "The Pharn Guard config" : codeSpan(path);
}

/**
 * The level of `TEST_INTEGRITY_TEXT_TRUNCATED` for the files whose text a cut left unread, or `null` when the report
 * carries no such message (no file was cut, or the mode is `off`). In mode `block` it is an error for every file the
 * message names, because a change can pad any file a signal reads past the bound to hide a finding (CORE-407); in
 * every other mode it is a warning. The accept label lowers the error afterwards. One rule for every kind of cut, so a
 * cut at a long line reuses it instead of adding a second one.
 */
export function textTruncatedLevel(
  mode: TestIntegrityMode | undefined,
  cutFiles: readonly string[],
): "error" | "warn" | null {
  if (cutFiles.length === 0 || mode === "off") return null;
  return mode === "block" ? "error" : "warn";
}

/**
 * The text of `TEST_INTEGRITY_TEXT_TRUNCATED`. With no file cut at a long line it is the sentence for a cut past 5000
 * lines, unchanged; otherwise it also names the 400-character line cap.
 */
function textTruncatedText(cut: readonly string[], lineCut: readonly string[]): string {
  const head = `This change is too large to check in full in ${pathList(cut)}: test integrity reads the first`;
  if (lineCut.length === 0)
    return `${head} ${MAX_KEPT_LINES} changed lines of a file, so a weakened test past them is not seen.`;
  const reads = `${MAX_KEPT_LINES} changed lines of a file and the first ${MAX_KEPT_LINE_CHARS} characters of a line`;
  return `${head} ${reads}, so a weakened test past them is not seen.`;
}

/**
 * The text of `TEST_INTEGRITY_VENDORED_SKIPPED`: every skipped path, none left out (the message exists so that a
 * skipped file is never silent), and where the marker was read from.
 */
function vendoredSkippedText(paths: readonly string[]): string {
  return `No test-integrity signal read ${allPaths(paths)}: the root \`.gitattributes\` at the merge base marks ${paths.length === 1 ? "it" : "them"} \`linguist-vendored\`. Check ${paths.length === 1 ? "it" : "them"} by hand if ${paths.length === 1 ? "it is" : "they are"} not generated or third-party code.`;
}

/** Every path as a code span joined with `, `, with no cap (`pathList` caps at `MAX_NAMED_PATHS`). */
function allPaths(paths: readonly string[]): string {
  return paths.map(codeSpan).join(", ");
}

function pathList(paths: readonly string[]): string {
  const named = paths.slice(0, MAX_NAMED_PATHS).map(codeSpan).join(", ");
  const more = paths.length - MAX_NAMED_PATHS;
  return more > 0 ? `${named} and ${more} more` : named;
}

/**
 * Quote untrusted text (a coverage path, or a directory name from the tracked files) as one code span on
 * one line: control characters, line breaks and the invisible and bidirectional characters (see text.ts) become
 * U+FFFD and backticks become `'`, so the text cannot end its span, start a new line, or hide or reorder its text.
 */
export function codeSpan(text: string): string {
  const safe = replaceUnsafeChars(text, "\uFFFD").replace(/`/g, "'");
  return `\`${safe}\``;
}

/**
 * A coverage file path as the coverage messages name it, without a code span (their text predates the spans): each
 * control, invisible or bidirectional character (see text.ts) becomes U+FFFD; any other path is kept as it is.
 */
function barePath(path: string): string {
  return replaceUnsafeChars(path, "�");
}

export function verdictOf(messages: readonly Message[]): Verdict {
  if (messages.some((m) => m.level === "error")) return "fail";
  if (messages.some((m) => m.level === "warn")) return "warn";
  return "pass";
}

export function formatNumber(n: number): string {
  return Number.isInteger(n) ? String(n) : n.toFixed(2).replace(/0$/, "");
}
