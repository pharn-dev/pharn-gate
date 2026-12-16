import { TEST_ID_MAX_UNITS } from "../junit/testId.js";
import { isUnsafeTestSourcePath } from "../testSources.js";
import { utf8ByteLength } from "../text.js";
import {
  SWAP_CASES_CAP,
  SWAP_MODES,
  SWAP_OUTCOMES,
  SWAP_PATH_MAX_UNITS,
  SWAP_REASONS,
  SWAP_RESULTS,
  SWAP_RUNNERS,
  type SwapCase,
  type SwapCheck,
} from "./types.js";

/** The largest swap report read, in bytes: 200 cases of the longest path and id fit with room to spare. */
export const SWAP_REPORT_MAX_BYTES = 1_048_576;

/**
 * Why a swap report file was not used, in fixed words (the report message names it; never the path or the file's text):
 * `not-found`, `not-a-file` (a directory, a symbolic link or another kind), `too-large` (over 1 MiB), `not-json`,
 * `invalid` (valid JSON that is not a swap check as schema/report.v2.json describes `swapCheck`), `inconsistent` (a
 * result its own cases do not support), `unreadable` (the read failed).
 */
export const SWAP_REPORT_UNUSABLE = [
  "not-found",
  "not-a-file",
  "too-large",
  "not-json",
  "invalid",
  "inconsistent",
  "unreadable",
] as const;
export type SwapReportUnusable = (typeof SWAP_REPORT_UNUSABLE)[number];

const OBJECT_ID = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;
const KEYS = new Set(["result", "mode", "base", "reason", "runner", "lockfileChanged", "cases", "truncated"]);
const CASE_KEYS = new Set(["path", "id", "outcome", "headPassed"]);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const oneOf = <T extends string>(list: readonly T[], value: unknown): value is T =>
  typeof value === "string" && (list as readonly string[]).includes(value);
const hasControl = (text: string): boolean => {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) return true;
  }
  return false;
};

function readCase(value: unknown): SwapCase | null {
  if (!isRecord(value) || Object.keys(value).some((key) => !CASE_KEYS.has(key))) return null;
  const { path, id, outcome, headPassed } = value;
  if (typeof path !== "string" || path.length > SWAP_PATH_MAX_UNITS || isUnsafeTestSourcePath(path)) return null;
  if (typeof id !== "string" || id === "" || id.length > TEST_ID_MAX_UNITS || hasControl(id)) return null;
  if (!oneOf(SWAP_OUTCOMES, outcome) || typeof headPassed !== "boolean") return null;
  return { path, id, outcome, headPassed };
}

/**
 * The swap check a `--swap-report` or `swap-report` file holds, or why it is not used. The text must be at most 1 MiB of
 * UTF-8 and one JSON object with exactly the fields schema/report.v2.json allows for `swapCheck`, each of its type and
 * list (a 40- or 64-digit lowercase object id for `base`, at most 200 cases, each path repo-relative with no `.` or `..`
 * segment and no control character, each id 1 to 500 units). Its result must also follow from its own cases: `proof`
 * needs a case that passed on the head and failed on the base, `tests-do-not-detect-change` needs every case that
 * passed on the head to have passed on the base and no `cannot-run` case, `not-applicable` has no cases, and a reason
 * goes with `no-proof` and `not-applicable` only (`no-changed-test` and `no-source-change` with `not-applicable`, the others
 * with `no-proof`). Never throws.
 */
export function parseSwapReport(
  text: string,
): { ok: true; check: SwapCheck } | { ok: false; reason: SwapReportUnusable } {
  if (utf8ByteLength(text) > SWAP_REPORT_MAX_BYTES) return { ok: false, reason: "too-large" };
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return { ok: false, reason: "not-json" };
  }
  const invalid = { ok: false, reason: "invalid" } as const;
  if (!isRecord(value) || Object.keys(value).some((key) => !KEYS.has(key))) return invalid;
  const { result, mode, base, reason, runner, lockfileChanged, cases, truncated } = value;
  if (!oneOf(SWAP_RESULTS, result) || !oneOf(SWAP_MODES, mode)) return invalid;
  if (typeof base !== "string" || !OBJECT_ID.test(base)) return invalid;
  if (reason !== undefined && !oneOf(SWAP_REASONS, reason)) return invalid;
  if (runner !== undefined && !oneOf(SWAP_RUNNERS, runner)) return invalid;
  if (typeof lockfileChanged !== "boolean" || typeof truncated !== "boolean") return invalid;
  if (!Array.isArray(cases) || cases.length > SWAP_CASES_CAP) return invalid;
  const read: SwapCase[] = [];
  for (const item of cases) {
    const one = readCase(item);
    if (one === null) return invalid;
    read.push(one);
  }
  const check: SwapCheck = {
    result,
    mode,
    base,
    ...(reason === undefined ? {} : { reason }),
    ...(runner === undefined ? {} : { runner }),
    lockfileChanged,
    cases: read,
    truncated,
  };
  return consistent(check) ? { ok: true, check } : { ok: false, reason: "inconsistent" };
}

const notApplicable = (reason: SwapCheck["reason"]): boolean =>
  reason === "no-changed-test" || reason === "no-source-change";

/** Whether a check's result follows from its cases (see `finishSwapCheck`), as far as 200 cases can show it. */
function consistent(check: SwapCheck): boolean {
  const counted = check.cases.filter((c) => c.headPassed || c.outcome === "cannot-run");
  const proving = counted.some((c) => c.outcome === "assertion-failed" || c.outcome === "exception-failed");
  const hasReason = check.reason !== undefined;
  switch (check.result) {
    case "proof":
      return proving && !hasReason;
    case "tests-do-not-detect-change":
      return !hasReason && counted.length > 0 && counted.every((c) => c.outcome === "passed");
    case "not-applicable":
      return notApplicable(check.reason) && check.cases.length === 0;
    case "no-proof":
      return hasReason && !notApplicable(check.reason) && !proving;
  }
}
