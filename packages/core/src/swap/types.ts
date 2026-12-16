/**
 * The swap check (L3.5, CORE-786): the `pharn-guard test` wrapper runs the pull request's added or changed test files
 * against the base sources and reads, per test case, whether each changed test that passed on the head fails on the
 * base. The wrapper writes a `SwapCheck` to the file `--swap-report` names; `pharn-guard check --swap-report` and the
 * Action's `swap-report` input read it into the report's optional `swapCheck`. The rules are in `result.ts`, and
 * docs/output.md ("Swap check") states them for readers of the report.
 */

/** The swap check's answer, in the order docs/output.md lists them. */
export const SWAP_RESULTS = ["proof", "tests-do-not-detect-change", "no-proof", "not-applicable"] as const;
export type SwapResult = (typeof SWAP_RESULTS)[number];

/** `two-run`: the wrapper ran the command on the head, then on the base. `base-only`: the caller passed head JUnit. */
export const SWAP_MODES = ["two-run", "base-only"] as const;
export type SwapMode = (typeof SWAP_MODES)[number];

/** How one changed test ended on the base. */
export const SWAP_OUTCOMES = ["assertion-failed", "exception-failed", "passed", "cannot-run", "indeterminate"] as const;
export type SwapOutcome = (typeof SWAP_OUTCOMES)[number];

/** The runners whose command the wrapper knows how to narrow to the changed test files. */
export const SWAP_RUNNERS = ["vitest", "jest", "pytest"] as const;
export type SwapRunner = (typeof SWAP_RUNNERS)[number];

/**
 * Why the result is `not-applicable` or `no-proof` (absent for `proof` and `tests-do-not-detect-change`):
 *
 * - `no-changed-test`: the change adds, modifies, renames or copies no test file the command's directory holds.
 * - `no-source-change`: every changed file is a test or support file, so there is nothing for a test to detect.
 * - `runner-unknown`: the command runs none of vitest, jest or pytest, so it cannot be narrowed to the changed files and
 *   the base run is not started (a full-suite run on the base would double the job).
 * - `no-head-case`: no changed test file has a case in the head JUnit (another suite runs it, or no head JUnit was read).
 * - `worktree-failed`: the base tree could not be made.
 * - `base-run-failed-to-start`: the command could not be started in the base tree.
 * - `base-timeout`: the base run did not end within its timeout.
 * - `cannot-run`: at least one changed test could not run on the base (a load error, a missing API or file) and none
 *   failed there.
 * - `indeterminate`: at least one changed test ended on the base with no answer (a timeout, an exception that did not
 *   come from the repository's source) and none failed there.
 * - `no-comparable-case`: no changed test both passed on the head and ran on the base.
 */
export const SWAP_REASONS = [
  "no-changed-test",
  "no-source-change",
  "runner-unknown",
  "no-head-case",
  "worktree-failed",
  "base-run-failed-to-start",
  "base-timeout",
  "cannot-run",
  "indeterminate",
  "no-comparable-case",
] as const;
export type SwapReason = (typeof SWAP_REASONS)[number];

/** The most cases `swapCheck.cases` holds; the cases that prove come first, so a cut never drops one before the rest. */
export const SWAP_CASES_CAP = 200;
/** The longest `path` of a case, in UTF-16 code units. */
export const SWAP_PATH_MAX_UNITS = 1024;

/** One changed test as it ended on the base. */
export interface SwapCase {
  /** The repo-relative path of the changed test file (forward slashes). */
  path: string;
  /** The JUnit test id (`<classname>::<name>`, at most 500 units); a file-level case's id is its path. */
  id: string;
  outcome: SwapOutcome;
  /** Whether the same test id passed in the head JUnit. Only such a case can prove; a file-level case is never one. */
  headPassed: boolean;
}

/** The report's `swapCheck` object, and the JSON the wrapper writes to `--swap-report`. */
export interface SwapCheck {
  result: SwapResult;
  mode: SwapMode;
  /** The merge base of the base revision and HEAD: the commit whose sources the changed tests ran against. */
  base: string;
  /** Why the result is `not-applicable` or `no-proof`; absent otherwise. */
  reason?: SwapReason;
  /** The runner the command was recognised as; absent when none was, or the check stopped before it looked. */
  runner?: SwapRunner;
  /**
   * True when a lockfile (`package-lock.json`, `pnpm-lock.yaml`, `yarn.lock`, `poetry.lock`, `uv.lock`, a requirements
   * file) changed between the merge base and HEAD: the base sources then ran with the head's installed dependencies.
   */
  lockfileChanged: boolean;
  /** The changed tests as they ended on the base, the proving ones first, at most 200. */
  cases: SwapCase[];
  /** True when the 200-case cap left cases out. */
  truncated: boolean;
}
