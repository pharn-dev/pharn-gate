import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { fixture, foldToolNameToBase } from "./helpers.js";
import { expectValidReport } from "./schema.js";
import { withoutFix } from "./without-fix.js";

// pr-comment-bold-look AC-7. check() and the renderer are loaded inside the test body: the AC tests are written before
// the build, so nothing the build changes may run while the file loads.

/** sha256 of fixtures/golden/report.json as committed before this increment: the report data must not change. */
const GOLDEN_JSON_SHA256 = "37d7101a203ba54c38b9636631edc8c7bc03e82ff6deaaa0de84a2f62f8635f7";

/**
 * The committed golden report.json in its Report v1 form, the bytes the hash above was taken from. Report v2 changed
 * it only by setting schemaVersion to 2 and appending the empty testIntegrity block, both asserted below.
 */
function asV1File(json: string): string {
  // fix-hints (H6): the committed golden now carries a `fix` on each message; it is taken out, so the hash still pins
  // the bytes it was taken from.
  const parsed = withoutFix(JSON.parse(json));
  expect(parsed.schemaVersion).toBe(2);
  expect(parsed.testIntegrity).toEqual({
    mode: "warn",
    source: "default",
    verdict: "pass",
    signals: [],
    languages: [],
  });
  // CORE-466: `changes` is taken out with `testIntegrity`; it is newer than the v1 shape the hash pins.
  // CORE-788 and CORE-1223: `tool.name` moved from "pharn-ci" to "pharn-guard"; fold it back so every other byte stays pinned.
  const {
    testIntegrity: _testIntegrity,
    changes: _changes,
    ...v1
  } = {
    ...foldToolNameToBase(parsed),
    schemaVersion: "1",
  };
  return `${JSON.stringify(v1, null, 2)}\n`;
}

/**
 * The message and hint lines of fixtures/golden/report.md as committed before this increment (its lines 19 to 22),
 * written here so a regenerated golden cannot move them. U+2139 U+FE0F is the info icon.
 */
const GOLDEN_MESSAGE_LINES = [
  "- ❌ `DIFF_COVERAGE_BELOW_THRESHOLD` Diff coverage 71.43% is below the threshold of 80%.",
  // CORE-140: the hint lines are each code's fix.hint. CORE-14 follow-up: the fix hint names `coverage.root` again.
  "  - Hint: Add tests that run the changed lines listed in the report.",
  "- ℹ️ `COVERAGE_PATHS_PARTIALLY_UNMATCHED` 1 file path in the coverage report is not a tracked file in the repository; its coverage is not used.",
  "  - Hint: Check that the coverage paths start at the repository root or at `coverage.root`, so every changed file is matched; generated files and files outside the repository need nothing.",
];

/** The non-empty lines of the Messages section: from its heading to the next heading. */
function messageLines(lines: readonly string[]): string[] {
  const start = lines.findIndex((line) => line.startsWith("### 💬 Messages ("));
  if (start === -1) return [];
  const end = lines.findIndex((line, index) => index > start && line.startsWith("#"));
  return lines.slice(start + 1, end === -1 ? lines.length : end).filter((line) => line.trim() !== "");
}

describe("check() and renderMarkdown(): report data and message text unchanged", () => {
  it("AC-7: the golden report equals the committed report.json, and the Messages section carries the committed message and hint lines", async () => {
    const { check } = await import("./text-coverage.js");
    const { renderMarkdown } = await import("../src/render/markdown.js");

    const committed = fixture("golden/report.json");
    expect(createHash("sha256").update(asV1File(committed)).digest("hex"), "report.json as committed before").toBe(
      GOLDEN_JSON_SHA256,
    );

    const report = check({
      version: "0.1.0",
      coverage: { text: fixture("golden/coverage.info"), format: "lcov" },
      diff: { text: fixture("golden/pr.diff") },
      repoRoot: "/home/runner/work/demo/demo",
      threshold: 80,
      repoFiles: fixture("golden/files.txt").trim().split("\n"),
    });
    expectValidReport(report);
    expect(report).toEqual(JSON.parse(committed));

    const lines = renderMarkdown(report).split("\n");
    expect(messageLines(lines)).toEqual(GOLDEN_MESSAGE_LINES);
  });
});
