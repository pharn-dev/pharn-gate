import type { JunitCase } from "../junit/parse.js";
import { byCodeUnit } from "../text.js";
import { type SwapTreeRoots, swapCaseFile, swapCaseOutcome } from "./classify.js";
import { type SwapRawChange, selectSwapFiles } from "./files.js";
import { swapBaseArgs, swapRunner } from "./runner.js";
import {
  SWAP_CASES_CAP,
  type SwapCase,
  type SwapCheck,
  type SwapMode,
  type SwapOutcome,
  type SwapReason,
  type SwapRunner,
} from "./types.js";

/** What the wrapper knows before the base run. */
export interface SwapPlanInput {
  mode: SwapMode;
  /** The merge base (full object id). */
  base: string;
  /** The test command as given after `--`. */
  command: readonly string[];
  /** The entries of `git diff --raw -z -M --no-abbrev <merge-base> HEAD`. */
  changes: readonly SwapRawChange[];
  /** The head run's JUnit cases (two-run: this run's files; base-only: the caller's), read with `details`. */
  headCases: readonly JunitCase[];
  /** The head checkout's roots and the command's directory; `base` is not known yet and may be empty. */
  roots: SwapTreeRoots;
}

/** What the base run needs: the files to write into the base tree and the words to append to the command. */
export interface SwapRun {
  runner: SwapRunner;
  /** The changed test files that have a case in the head JUnit (repo-relative, sorted): the ones that run on the base. */
  candidates: string[];
  /** The files to write into the base tree from HEAD's blobs. */
  layOver: Array<{ path: string; oid: string }>;
  /** Appended to the command on the base: the candidates (relative to the command's directory) and the runner's flag. */
  args: string[];
  /** The ids of the candidates' cases that passed on the head. */
  headPassed: string[];
  lockfileChanged: boolean;
}

export type SwapPlan = { done: SwapCheck } | { run: SwapRun };

const finished = (
  input: Pick<SwapPlanInput, "mode" | "base">,
  result: SwapCheck["result"],
  reason: SwapReason,
  lockfileChanged: boolean,
  runner?: SwapRunner,
): SwapPlan => ({
  done: {
    result,
    mode: input.mode,
    base: input.base,
    reason,
    ...(runner === undefined ? {} : { runner }),
    lockfileChanged,
    cases: [],
    truncated: false,
  },
});

/**
 * Decides, before any tree is made, whether the base run is needed: `not-applicable` when no test file the command's
 * directory holds was added, modified, renamed or copied (`no-changed-test`) or when every changed file is a test or
 * support file (`no-source-change`); `no-proof` when the command's runner is unknown (`runner-unknown`) or no changed
 * test file has a case in the head JUnit (`no-head-case`). Otherwise the run: the changed test files with a head case
 * are the candidates, and only they run on the base.
 */
export function planSwapCheck(input: SwapPlanInput): SwapPlan {
  const selection = selectSwapFiles(input.changes);
  const { prefix } = input.roots;
  const runnable = selection.changedTests.filter((path) => prefix === "" || path.startsWith(`${prefix}/`));
  if (runnable.length === 0) return finished(input, "not-applicable", "no-changed-test", selection.lockfileChanged);
  if (!selection.sourceChanged) {
    return finished(input, "not-applicable", "no-source-change", selection.lockfileChanged);
  }
  const runner = swapRunner(input.command);
  if (runner === null) return finished(input, "no-proof", "runner-unknown", selection.lockfileChanged);
  const candidates = new Set<string>();
  const headPassed = new Set<string>();
  for (const testCase of input.headCases) {
    const file = swapCaseFile(testCase, runnable, input.roots, runner);
    if (file === null) continue;
    candidates.add(file);
    if (testCase.status === "passed") headPassed.add(testCase.id);
  }
  if (candidates.size === 0) return finished(input, "no-proof", "no-head-case", selection.lockfileChanged, runner);
  const sorted = [...candidates].sort(byCodeUnit);
  const local = sorted.map((path) => (prefix === "" ? path : path.slice(prefix.length + 1)));
  return {
    run: {
      runner,
      candidates: sorted,
      layOver: selection.layOver,
      args: swapBaseArgs(runner, local),
      headPassed: [...headPassed].sort(byCodeUnit),
      lockfileChanged: selection.lockfileChanged,
    },
  };
}

/** How the base run ended: its JUnit cases (read with `details`), or why there are none. */
export type SwapBaseRun =
  | { cases: readonly JunitCase[] }
  | { failure: "worktree-failed" | "base-run-failed-to-start" | "base-timeout" };

const RANK: Readonly<Record<SwapOutcome, number>> = {
  "assertion-failed": 0,
  "exception-failed": 1,
  "cannot-run": 2,
  indeterminate: 3,
  passed: 4,
};

const proves = (c: SwapCase): boolean =>
  c.headPassed && (c.outcome === "assertion-failed" || c.outcome === "exception-failed");

/**
 * The swap check's result from the base run. Each base case of a candidate file gets an outcome (`swapCaseOutcome`);
 * a candidate with no base case at all gets one file-level `cannot-run` case (its id is its path). A case counts when
 * its test passed on the head, and a `cannot-run` case always counts. Then:
 *
 * - `proof` when a counted case failed by assertion or by an exception from the repository's source;
 * - else `no-proof` (`no-comparable-case`) when no case counts;
 * - else `tests-do-not-detect-change` when every counted case passed;
 * - else `no-proof`: `cannot-run` when a counted case could not run, otherwise `indeterminate`.
 *
 * A base run that could not start or did not end is `no-proof` with that reason; a timeout lists each candidate as a
 * file-level `indeterminate` case. The head results only decide which cases count: a base run in which every changed
 * test passed is never `proof`, whatever the head files say. Cases are sorted by outcome (the proving ones first), then
 * path and id, and cut at 200.
 */
export function finishSwapCheck(
  input: Pick<SwapPlanInput, "mode" | "base" | "roots">,
  run: SwapRun,
  baseRun: SwapBaseRun,
): SwapCheck {
  const shape = (result: SwapCheck["result"], reason: SwapReason | undefined, cases: SwapCase[]): SwapCheck => ({
    result,
    mode: input.mode,
    base: input.base,
    ...(reason === undefined ? {} : { reason }),
    runner: run.runner,
    lockfileChanged: run.lockfileChanged,
    ...capped(cases),
  });
  if ("failure" in baseRun) {
    const cases: SwapCase[] =
      baseRun.failure === "base-timeout"
        ? run.candidates.map((path) => ({ path, id: path, outcome: "indeterminate", headPassed: false }))
        : [];
    return shape("no-proof", baseRun.failure, cases);
  }
  const headPassed = new Set(run.headPassed);
  const cases: SwapCase[] = [];
  const seen = new Set<string>();
  for (const testCase of baseRun.cases) {
    const path = swapCaseFile(testCase, run.candidates, input.roots, run.runner);
    if (path === null) continue;
    const outcome = swapCaseOutcome(testCase, path, input.roots, run.runner);
    if (outcome === null) continue;
    seen.add(path);
    cases.push({ path, id: testCase.id, outcome, headPassed: headPassed.has(testCase.id) });
  }
  for (const path of run.candidates) {
    if (!seen.has(path)) cases.push({ path, id: path, outcome: "cannot-run", headPassed: false });
  }
  const counted = cases.filter((c) => c.headPassed || c.outcome === "cannot-run");
  let result: SwapCheck["result"];
  let reason: SwapReason | undefined;
  if (counted.some(proves)) result = "proof";
  else if (counted.length === 0) [result, reason] = ["no-proof", "no-comparable-case"];
  else if (counted.every((c) => c.outcome === "passed")) result = "tests-do-not-detect-change";
  else if (counted.some((c) => c.outcome === "cannot-run")) [result, reason] = ["no-proof", "cannot-run"];
  else [result, reason] = ["no-proof", "indeterminate"];
  return shape(result, reason, cases);
}

/** The cases sorted (proving first, then by outcome, path and id) and cut at 200. */
function capped(cases: SwapCase[]): { cases: SwapCase[]; truncated: boolean } {
  const sorted = [...cases].sort(
    (a, b) =>
      Number(proves(b)) - Number(proves(a)) ||
      RANK[a.outcome] - RANK[b.outcome] ||
      byCodeUnit(a.path, b.path) ||
      byCodeUnit(a.id, b.id),
  );
  return { cases: sorted.slice(0, SWAP_CASES_CAP), truncated: sorted.length > SWAP_CASES_CAP };
}
