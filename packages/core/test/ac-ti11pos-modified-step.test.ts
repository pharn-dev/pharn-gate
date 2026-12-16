import { describe, expect, it } from "vitest";
import { fixture } from "./helpers.js";
import { expectValidReport } from "./schema.js";

// CORE-621: a file that gives TI11's removed-step signal gets no named-test-files warn; the added line on its own does.
// check() is loaded inside the test body, so nothing the build adds runs while the file loads.

const REPO_ROOT = "/home/runner/work/demo/demo";
const NAMED_TEST_FILES =
  "A workflow step was added that runs only named test files, so it may stand in for the full test run.";
// CORE-412: the modified step is a test command changed in place, so it gets the changed-command sentence.
const REMOVED_STEP = "A step's test command was changed to one Pharn Guard cannot read as the same test run.";

async function ti11(diff: string) {
  const { check } = await import("./text-coverage.js");
  const report = check({
    version: "0.1.0",
    coverage: { text: fixture("test-files-deleted/coverage.info"), format: "lcov" },
    diff: { text: diff },
    repoRoot: REPO_ROOT,
    threshold: 80,
    repoFiles: fixture("test-files-deleted/files.txt").trim().split("\n"),
    testIntegrityMode: { input: "block" },
  });
  expectValidReport(report);
  return report.testIntegrity.signals.filter((signal) => String(signal.id) === "TI11");
}

describe("CORE-621: a modified step that gains a named test file", () => {
  it("AC-17: the modified step gives the removed-step block and no warn; the added line alone gives one named-test-files warn", async () => {
    const diff = fixture("test-integrity/TI11/block-modified-positional.diff");
    const path = /^\+\+\+ b\/(.+)$/m.exec(diff)?.[1];
    expect(path, "a workflow file").toMatch(/^\.github\/workflows\/[^/]+\.ya?ml$/);
    expect(diff, "a modified file").not.toMatch(/^new file mode /m);
    const body = diff.split("\n").filter((line) => !line.startsWith("---") && !line.startsWith("+++"));
    const removed = body.filter((line) => line.startsWith("-"));
    const added = body.filter((line) => line.startsWith("+"));
    expect(removed, "one removed line").toHaveLength(1);
    expect(added, "one added line").toHaveLength(1);
    expect(removed[0], "the removed step runs vitest").toMatch(/npx vitest run\s*$/);
    expect(added[0], "the added step names src/one.test.ts").toMatch(/npx vitest run src\/one\.test\.ts\s*$/);

    const modified = await ti11(diff);
    expect(modified, "the fixture: exactly one TI11").toHaveLength(1);
    expect(modified[0]?.severity).toBe("block");
    expect(modified[0]?.detail).toBe(REMOVED_STEP);
    expect(modified.filter((signal) => signal.detail === NAMED_TEST_FILES)).toEqual([]);

    const addedText = (added[0] ?? "").slice(1);
    const onlyAdded = `${[
      `diff --git a/${path} b/${path}`,
      "index 1111111..2222222 100644",
      `--- a/${path}`,
      `+++ b/${path}`,
      "@@ -40,0 +41 @@",
      `+${addedText}`,
    ].join("\n")}\n`;
    const signals = await ti11(onlyAdded);
    expect(signals, "the added line alone: exactly one TI11").toHaveLength(1);
    expect(signals[0]?.severity).toBe("warn");
    expect(signals[0]?.detail).toBe(NAMED_TEST_FILES);
  });
});
