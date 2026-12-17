import { describe, expect, it } from "vitest";
import { parseUnifiedDiff } from "../src/diff/unified.js";
import { detectTI14 } from "../src/signals/ti14.js";
import { fixture } from "./helpers.js";
import { expectValidReport } from "./schema.js";

// CORE-1257 (the same failure mode as the D04 detail): a TI14 detail quotes the threshold as written, and a plain number
// may be written with hundreds of digits (`70.000…0`, which the config reads as 70), so the detail went past the 300
// characters schema/report.v2.json allows. A written value over 40 characters is now shown as the number the config
// reads, or, when that number does not fit in 40 characters either, cut to 40 characters with `…`; the finding, its
// severity and its line are unchanged.

const CONFIG = ".pharn/ci.yml";
const REPO_ROOT = "/home/runner/work/demo/demo";
const LONG_70 = `70.${"0".repeat(380)}`;
const LONG_80 = `80.${"0".repeat(380)}`;

type Copies = { base: string | null; head: string | null };

async function ti14(diff: string, committed?: Copies) {
  const { check } = await import("./text-coverage.js");
  const report = check({
    version: "0.1.0",
    coverage: { text: fixture("test-files-deleted/coverage.info"), format: "lcov" },
    diff: { text: diff },
    repoRoot: REPO_ROOT,
    threshold: 80,
    repoFiles: fixture("test-files-deleted/files.txt").trim().split("\n"),
    testIntegrityMode: { input: "block" },
    ...(committed === undefined ? {} : { committedConfigCopies: committed }),
  });
  expectValidReport(report);
  return report.testIntegrity.signals
    .filter((signal) => String(signal.id) === "TI14")
    .map((signal) => ({ severity: signal.severity, path: signal.path, line: signal.line, detail: signal.detail }));
}

/** A diff of line 2 of the config: the removed lines, then the added lines. */
const lineTwoDiff = (removed: string[], added: string[]) =>
  [
    `diff --git a/${CONFIG} b/${CONFIG}`,
    "index 1111111..2222222 100644",
    `--- a/${CONFIG}`,
    `+++ b/${CONFIG}`,
    `@@ -2${removed.length === 1 ? "" : `,${removed.length}`} +${added.length === 0 ? "1,0" : "2"} @@ coverage:`,
    ...removed.map((line) => `-${line}`),
    ...added.map((line) => `+${line}`),
    "",
  ].join("\n");

const signal = (line: number | null, detail: string) => ({ severity: "block", path: CONFIG, line, detail });

describe("CORE-1257: a TI14 detail stays within 300 characters however the threshold is written", () => {
  it("a lowered threshold written with 380 trailing zeros is shown as the number the config reads", async () => {
    const found = await ti14(lineTwoDiff(["  threshold: 80"], [`  threshold: ${LONG_70}`]));
    expect(found).toEqual([signal(2, "Coverage threshold lowered from 80 to 70.")]);
  });

  it("the same when the committed copies decide", async () => {
    const found = await ti14(lineTwoDiff(["  threshold: 80"], [`  threshold: ${LONG_70}`]), {
      base: "coverage:\n  threshold: 80\n",
      head: `coverage:\n  threshold: ${LONG_70}\n`,
    });
    expect(found).toEqual([signal(2, "Coverage threshold lowered from 80 to 70.")]);
  });

  it("a removed long threshold, and a long one replaced by a value it cannot compare", async () => {
    expect(await ti14(lineTwoDiff([`  threshold: ${LONG_80}`], []))).toEqual([
      signal(2, "Coverage threshold removed (it was 80)."),
    ]);
    expect(await ti14(lineTwoDiff([`  threshold: ${LONG_80}`], ["  threshold: lots"]))).toEqual([
      signal(2, "Coverage threshold changed from 80 to a value this check cannot compare."),
    ]);
  });

  it("a value of at most 40 characters is quoted as written, as before", async () => {
    const written = `70.${"0".repeat(37)}`;
    expect(written).toHaveLength(40);
    expect(await ti14(lineTwoDiff(["  threshold: 80.0"], [`  threshold: ${written}`]))).toEqual([
      signal(2, `Coverage threshold lowered from 80.0 to ${written}.`),
    ]);
  });

  it("a long value whose plain number is over 40 characters too, or is not finite, is cut to 40 with …", async () => {
    const tiny = `0.${"0".repeat(45)}1`; // 1e-46, whose plain decimal form is 48 characters
    const huge = `1${"0".repeat(309)}`; // past the largest finite number: Number() reads Infinity
    expect(await ti14(lineTwoDiff(["  threshold: 80"], [`  threshold: ${tiny}`]))).toEqual([
      signal(2, `Coverage threshold lowered from 80 to 0.${"0".repeat(37)}….`),
    ]);
    expect(
      await ti14(lineTwoDiff(["  threshold: 80"], [`  threshold: ${tiny}`]), {
        base: "coverage:\n  threshold: 80\n",
        head: `coverage:\n  threshold: ${tiny}\n`,
      }),
    ).toEqual([signal(2, `Coverage threshold lowered from 80 to 0.${"0".repeat(37)}….`)]);
    expect(await ti14(lineTwoDiff([`  threshold: ${huge}`], []))).toEqual([
      signal(2, `Coverage threshold removed (it was 1${"0".repeat(38)}…).`),
    ]);
  });

  it("detectTI14 itself shows a 380-zero 70 as 70 within 300 characters, with severity and line unchanged", () => {
    const diff = parseUnifiedDiff(lineTwoDiff(["  threshold: 80"], [`  threshold: ${LONG_70}`]), {
      keepText: () => true,
    });
    const found = detectTI14(diff, { exclude: [], mode: "block" });
    expect(found.map((s) => ({ id: s.id, severity: s.severity, path: s.path, line: s.line }))).toEqual([
      { id: "TI14", severity: "block", path: CONFIG, line: 2 },
    ]);
    const detail = found[0]?.detail ?? "";
    expect([...detail].length).toBeLessThanOrEqual(300);
    expect(detail).toBe("Coverage threshold lowered from 80 to 70.");
  });
});
