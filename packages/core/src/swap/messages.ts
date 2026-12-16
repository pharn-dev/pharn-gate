import type { Message } from "../report.js";
import type { SwapReportUnusable } from "./parse.js";
import type { SwapCheck, SwapReason } from "./types.js";

/**
 * What `check()` takes for the swap check: the parsed `--swap-report` / `swap-report` file, or why it was not used.
 * Absent when no swap report was named: the report then has no `swapCheck` and no swap message.
 */
export type SwapCheckInput = { check: SwapCheck } | { unusable: SwapReportUnusable };

const REASON_WORDS: Readonly<Record<SwapReason, string>> = {
  "no-changed-test": "the change adds or changes no test file the test command runs",
  "no-source-change": "the change touches only test and support files, so there is nothing for a test to detect",
  "runner-unknown": "the test command runs none of vitest, jest or pytest, so it was not run on the base",
  "no-head-case": "no changed test file has a case in the head JUnit",
  "worktree-failed": "the base tree could not be made",
  "base-run-failed-to-start": "the test command could not be started in the base tree",
  "base-timeout": "the base run did not end within its timeout",
  "cannot-run": "a changed test could not run on the base code, and none failed there",
  indeterminate:
    "a changed test ended on the base with no answer (a timeout, or an exception that did not come from the repository's source), and none failed there",
  "no-comparable-case": "no changed test both passed on the head and ran on the base",
};

const UNUSABLE_WORDS: Readonly<Record<SwapReportUnusable, string>> = {
  "not-found": "the file does not exist",
  "not-a-file": "it is not a regular file",
  "too-large": "it is larger than 1 MiB",
  "not-json": "it is not JSON",
  invalid: "it is not a swap check report",
  inconsistent: "its result does not follow from its own cases",
  unreadable: "it could not be read",
};

const tests = (n: number): string => `${n} changed test${n === 1 ? "" : "s"}`;

/** The one-sentence summary of a swap check, as the CLI prints it and the report message starts. */
export function swapCheckSummary(check: SwapCheck): string {
  const counted = check.cases.filter((c) => c.headPassed);
  // The cases that prove come first, so a cut leaves them out only when they fill the whole list.
  const atLeast = check.truncated ? "at least " : "";
  if (check.result === "proof") {
    const assertion = counted.filter((c) => c.outcome === "assertion-failed").length;
    const exception = counted.filter((c) => c.outcome === "exception-failed").length;
    const cut = check.truncated && assertion + exception === check.cases.length ? "at least " : "";
    return (
      `Swap check: proof. ${cut}${tests(assertion + exception)} that passed on the head failed on the base code ` +
      `(${assertion} by a failed assertion, ${exception} by an exception from the repository's source).`
    );
  }
  if (check.result === "tests-do-not-detect-change") {
    return (
      `Swap check: tests-do-not-detect-change. ${atLeast}${tests(counted.length)} that passed on the head also passed ` +
      "on the base code, so they do not detect this change."
    );
  }
  const reason = check.reason === undefined ? "" : ` (${REASON_WORDS[check.reason]})`;
  return `Swap check: ${check.result}${reason}.`;
}

/**
 * The report messages of the swap check: `SWAP_CHECK_RESULT` (info) with the summary, what `proof` does not show, the
 * base-only mode and a changed lockfile; or `SWAP_REPORT_UNUSABLE` (warn) when the file was not used. Neither changes
 * the verdict beyond the warning: the swap check is evidence for a reviewer and for the org policy, never a gate here.
 */
export function swapCheckMessages(input: SwapCheckInput): Message[] {
  if ("unusable" in input) {
    return [
      {
        level: "warn",
        code: "SWAP_REPORT_UNUSABLE",
        text: `The swap report could not be used (${UNUSABLE_WORDS[input.unusable]}), so this report has no swap check.`,
      },
    ];
  }
  const { check } = input;
  let text = swapCheckSummary(check);
  if (check.result === "proof") {
    text +=
      " This is evidence, not a pass: a test can be written to fail on the base without exercising the change, so read the tests that failed.";
  }
  if (check.mode === "base-only") text += " The head results came from the caller (base-only mode).";
  if (check.lockfileChanged) text += " A lockfile changed, so the base code ran with the head's dependencies.";
  return [{ level: "info", code: "SWAP_CHECK_RESULT", text }];
}
