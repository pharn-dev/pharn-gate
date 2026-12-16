import type { DiffFile } from "../../diff/unified.js";
import type { SwapCheck } from "../../swap/types.js";
import type { PolicyFileBase } from "../agents.js";
import type { ResolvedPolicy } from "../resolved.js";
import { resolveOptInSeverity } from "./severity.js";
import type { PolicyRuleInput, PolicyViolationSeverity, RuleFinding } from "./types.js";

/** The detail of a violation for a changed source file no test of the fix pull request exercises. Fixed words only. */
export const P15_PATH_DETAIL =
  "fix PR changes this source file and no test file it adds or modifies imports it and keeps or raises its assertions";
/** The detail of the one violation a missing diff gives. */
export const P15_DIFF_UNAVAILABLE_DETAIL =
  "diff unavailable; whether the fix PR's tests exercise it could not be checked";
/** The detail of the one violation for test files that were not read (test integrity off, or no test sources). */
export const P15_SOURCES_UNAVAILABLE_DETAIL =
  "test files not read; whether the fix PR's tests exercise its change could not be checked";
/** The detail of the one violation for changed test files that could not be compared (the merge-base side unreadable). */
export const P15_INDEX_UNAVAILABLE_DETAIL =
  "changed test files not compared; whether the fix PR's tests exercise its change could not be checked";
/** The detail of the one violation a swap check result of `tests-do-not-detect-change` gives (`swapResult`). */
export const P15_SWAP_UNDETECTED_DETAIL = "swap check: the fix PR's changed tests pass on the base sources too";
/**
 * The detail of the one violation added when the fix pull request edits the `file:` policy and its merge-base copy was
 * not read (`policyFileBaseUnknown`), so P15 applied at `P15_STRICTEST` whatever the head copy sets.
 */
export const P15_BASE_UNREADABLE_DETAIL =
  "policy file edited and unreadable at the merge base; P15 applied at its strictest level";

/**
 * Whether the pull request edits the `file:` policy it is checked against (the diff names its path, as new or old path)
 * while that file's merge-base copy was not read as a document: `unreadable` (no local diff, as in PR-number mode or with
 * a compare-API diff, or a copy that could not be read or parsed) or not read at all. What the merge-base copy set is
 * then unknown, so a head copy that deletes or lowers `policy.rules.P15` cannot be told apart from one that never set
 * it, and P15 fails closed (`p15Severity`). An `absent` base (the pull request adds the file) and a base read as a
 * document (united with the head copy) give false, and so do an app policy and a missing diff, where whether the file
 * was edited is not known (as for P11 and P14). Paths only: nothing is read.
 */
export function policyFileBaseUnknown(
  policy: ResolvedPolicy | undefined,
  diff: readonly DiffFile[] | null,
  base: PolicyFileBase | undefined,
): boolean {
  if (policy?.source !== "file" || typeof policy.path !== "string" || diff === null) return false;
  if (base !== undefined && base.kind !== "unreadable") return false;
  return diff.some((entry) => entry.path === policy.path || entry.oldPath === policy.path);
}

/**
 * What the tests-exercise check found for P15, as `check()` computes it for a fix pull request: how many changed source
 * files it asks about (`exerciseCandidates`, Python included; 0 means nothing is asked, so P15 gives nothing whatever
 * the swap check says) and those that no test file the pull request adds or modifies imports directly while keeping or
 * raising its assertion count (sorted, uncapped; empty when every file is exercised), or why it could not run: `diff` (no diff), `sources` (the test files were not read: test integrity
 * off, a compare-API diff, PR-number mode, or the head side unreadable) or `index` (the changed test files could not be
 * compared: the merge-base side of the sources is unreadable). `check()` gives `checked: 0` without reading anything
 * when the change asks about no source file, so only a change with a file to ask about fails closed.
 */
export type P15Exercise =
  | { checked: number; notExercised: readonly string[] }
  | { unavailable: "diff" | "sources" | "index" };

/**
 * What P15 reads of the swap check (L3.5, CORE-786): only the `result` of the report's `swapCheck`, which `check()` passes
 * as `swapResult` (`p15SwapResult`: a base-only `proof` is left out). `proof`: a changed test passed on the head and
 * failed on the base sources, which satisfies P15 for the
 * whole pull request, every flagged file at once, even when no test imports a file directly (an integration test).
 * `tests-do-not-detect-change`: the changed tests pass on the base too, a violation even when the imports and assertion
 * counts are there. `no-proof`, `not-applicable` or absent: the import and the assertion count are the evidence. Either
 * result counts only when the change has a source file P15 asks about. A `proof` is evidence, never a pass by itself: a
 * test written to fail on the base produces one (docs/LIMITS.md, What P15 misses).
 */
export type P15SwapResult = SwapCheck["result"];

/**
 * The swap result P15 reads from a usable swap report (`check()` passes it as `swapResult`): the report's `result`,
 * except that a `proof` of the base-only mode is left out (undefined), so P15 falls back to the import and the assertion
 * count. In base-only mode the caller's own head JUnit says which changed tests passed on the head, a trust the Action
 * does not offer (DECISIONS 2026-12-16 point 3(c); docs/action.md), and P15 judges only Action runs. A base-only
 * `tests-do-not-detect-change` still counts: it can only make P15 stricter. Undefined when there is no usable report.
 */
export function p15SwapResult(check: Pick<SwapCheck, "result" | "mode"> | undefined): P15SwapResult | undefined {
  if (check === undefined) return undefined;
  if (check.result === "proof" && check.mode !== "two-run") return undefined;
  return check.result;
}

/**
 * The strictest level P15 applies in this release: `warn`. Its evidence (a direct import and an assertion count) was
 * measured on the precision corpora (docs/PRECISION.md, "P15 on the precision corpora" and "P15 after the resolution
 * fixes") and falsely blocks more than 1 % of pull requests (2.3 % of the TypeScript corpus after the `.`, `..` and
 * Python package-root fixes), so P15 ships at warn only (CORE-470). `block` stays a valid value (the policy grammar is shared
 * with the app's policy editor and with older and newer builds) and applies as `warn`, and the POLICY_P15 message says
 * so. Raising this to `block` is the one change that ships it as block, once a re-run measures under 1 %.
 */
export const P15_STRICTEST: PolicyViolationSeverity = "warn";

const RANK: Record<PolicyViolationSeverity, number> = { info: 1, warn: 2, block: 3 };

/**
 * The severity of P15 under a policy: off by default, so null unless `policy.rules.P15` sets it (see
 * `resolveOptInSeverity`), and at most `P15_STRICTEST`. `capped` says the policy asked for more than that; `lowered`
 * reads the values the policy copies set, so a head copy below its base copy is named whatever applies. With
 * `baseUnknown` (`policyFileBaseUnknown`: the pull request edits a `file:` policy whose merge-base copy was not read) it
 * fails closed: `P15_STRICTEST`, whatever the head copy sets, since the base copy may have set it.
 */
export function p15Severity(
  policy: ResolvedPolicy,
  baseUnknown = false,
): {
  severity: PolicyViolationSeverity | null;
  lowered: boolean;
  capped: boolean;
} {
  const resolved = resolveOptInSeverity(policy, "P15");
  const capped = resolved.severity !== null && RANK[resolved.severity] > RANK[P15_STRICTEST];
  if (capped || (baseUnknown && policy.source === "file")) {
    return { severity: P15_STRICTEST, lowered: resolved.lowered, capped };
  }
  return { ...resolved, capped: false };
}

/**
 * Whether P15 judges this run: the pull request names at least one incident (`fixes`, `meta.fixes` of L3.2; `check()`
 * passes only ids of the incident grammar) and an app or file policy sets `policy.rules.P15` above off, or the pull
 * request edits the `file:` policy whose merge-base copy was not read (`baseUnknown`, see `p15Severity`). The CLI names
 * no incident, so it never judges.
 */
export function p15Applies(
  policy: ResolvedPolicy | undefined,
  fixes: readonly string[] | undefined,
  baseUnknown = false,
): boolean {
  return policy !== undefined && (fixes?.length ?? 0) > 0 && p15Severity(policy, baseUnknown).severity !== null;
}

const UNAVAILABLE_DETAIL = {
  diff: P15_DIFF_UNAVAILABLE_DETAIL,
  sources: P15_SOURCES_UNAVAILABLE_DETAIL,
  index: P15_INDEX_UNAVAILABLE_DETAIL,
} as const;

/**
 * P15, a fix pull request must change a test that exercises what it changes. Runs only for a pull request that names an
 * incident (`fixes`) under an app or file policy whose `policy.rules.P15` is not off (the default is off). One finding,
 * with the path and a fixed detail, per changed source file the tests-exercise check asks about that no test file the
 * pull request adds or modifies imports directly while keeping or raising its assertion count (`fixExercise`). When the
 * check could not run (no diff, test files not read or not compared), or `check()` gave no result, one path-less finding
 * says so: a demand that cannot be checked is not met (fail closed). A config-only change asks about nothing and gives
 * nothing, whatever the swap check says. Otherwise the swap check's result (`swapResult`) overrides that evidence:
 * `proof` gives nothing, and `tests-do-not-detect-change` adds one path-less finding. The severity is resolved here, so each finding's `fallback` is its severity.
 * When the pull request edits the `file:` policy and its merge-base copy was not read (`policyFileBaseUnknown`), P15
 * judges the run at `P15_STRICTEST` whatever the head copy sets, and any finding it gives is followed by one path-less
 * finding that names why (`P15_BASE_UNREADABLE_DETAIL`). Nothing here names an incident id or repeats file text.
 */
export function detectP15(input: PolicyRuleInput): RuleFinding[] {
  const { policy, fixes } = input;
  const baseUnknown = input.policyFileBaseUnknown === true;
  if (!p15Applies(policy, fixes, baseUnknown)) return [];
  const severity = p15Severity(policy, baseUnknown).severity as PolicyViolationSeverity;
  const finding = (path: string | null, detail: string): RuleFinding => ({
    id: "P15",
    fallback: severity,
    path,
    line: null,
    detail,
  });
  const exercise: P15Exercise = input.fixExercise ?? { unavailable: input.diff === null ? "diff" : "sources" };
  if ("checked" in exercise && exercise.checked === 0) return [];
  if (input.swapResult === "proof") return [];
  const findings: RuleFinding[] = [];
  if ("unavailable" in exercise) findings.push(finding(null, UNAVAILABLE_DETAIL[exercise.unavailable]));
  else for (const path of exercise.notExercised) findings.push(finding(path, P15_PATH_DETAIL));
  if (input.swapResult === "tests-do-not-detect-change") findings.push(finding(null, P15_SWAP_UNDETECTED_DETAIL));
  if (baseUnknown && findings.length > 0) findings.push(finding(null, P15_BASE_UNREADABLE_DETAIL));
  return findings;
}
