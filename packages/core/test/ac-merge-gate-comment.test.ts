import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { fixture } from "./helpers.js";
import { expectValidReport } from "./schema.js";

// readme-merge-gate-no-id-token-2 (CORE-416), AC-3. check() and renderMarkdown() are loaded, and the fixtures and the
// README are read, inside the test body: the fixture and the README example are written by the build, so nothing they
// hold may be read while this file loads.

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const REPO_ROOT = "/home/runner/work/demo/demo";
const TEST_FILE = "src/cart.test.ts";
const HEADING = "## 🛡️ Pharn Guard · ❌ Fail";
const COVERAGE_HEADING = "### 🧪 Diff coverage";
const INTEGRITY_HEADING = "### 🔍 Test integrity";
const START = "<!-- readme-example:start -->";
const END = "<!-- readme-example:end -->";

/** The top of the rendered comment: from its first `## ` line to the line before the blank after the first finding. */
function renderedTop(markdown: string): string[] {
  const lines = markdown.split("\n");
  const start = lines.findIndex((line) => line.startsWith("## "));
  expect(start, "the rendered comment: a ## heading line").toBeGreaterThanOrEqual(0);
  expect(lines[start], "the rendered comment's heading line").toBe(HEADING);
  const integrity = lines.indexOf(INTEGRITY_HEADING);
  expect(integrity, "the rendered comment: the Test integrity heading").toBeGreaterThan(start);
  const item = lines.findIndex((line, i) => i > integrity && line.startsWith("- "));
  expect(item, "the rendered comment: a list item under Test integrity").toBeGreaterThan(integrity);
  const blank = lines.findIndex((line, i) => i > item && line === "");
  expect(blank, "the rendered comment: a blank line after the first Test integrity item").toBeGreaterThan(item);
  return lines.slice(start, blank);
}

describe("the README's PR comment example is rendered from a fixture", () => {
  it("AC-3: the fixture's comment reports a diff-coverage failure and a TI03 finding, and the README example between its markers equals the top of that comment quoted line by line", async () => {
    const { check } = await import("./text-coverage.js");
    const { renderMarkdown } = await import("@pharn-guard/core");

    const repoFiles = fixture("readme-example/files.txt")
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line !== "");
    const report = check({
      version: "0.12.0",
      coverage: { text: fixture("readme-example/coverage.info"), format: "lcov", file: "coverage/lcov.info" },
      diff: { text: fixture("readme-example/pr.diff") },
      repoRoot: REPO_ROOT,
      threshold: 80,
      repoFiles,
      testIntegrityMode: { input: "block" },
      testSources: {
        base: { files: [{ path: TEST_FILE, text: fixture("readme-example/cart.test.base.txt") }], dropped: [] },
        head: { files: [{ path: TEST_FILE, text: fixture("readme-example/cart.test.head.txt") }], dropped: [] },
      },
    });
    expectValidReport(report);

    expect(report.verdict).toBe("fail");
    // The report carries no `meetsThreshold` field (schema/report.v2.json): diff coverage below the threshold is read as
    // a percent under the threshold it was held to.
    const coverage = report.diffCoverage;
    expect(coverage, "the report's diff coverage").not.toBeNull();
    expect(coverage?.threshold).toBe(80);
    expect(coverage?.percent, "the diff coverage percent").not.toBeNull();
    expect(coverage?.percent ?? 100, "diff coverage is below the threshold").toBeLessThan(80);
    const belowThreshold = report.messages.filter((m) => m.code === "DIFF_COVERAGE_BELOW_THRESHOLD");
    expect(belowThreshold, "DIFF_COVERAGE_BELOW_THRESHOLD messages").toHaveLength(1);
    expect(belowThreshold[0]?.level).toBe("error");
    const signals = report.testIntegrity.signals;
    expect(signals, "test-integrity signals").toHaveLength(1);
    expect(signals[0]?.id).toBe("TI03");
    expect(signals[0]?.severity).toBe("block");
    expect(signals[0]?.path).toBe(TEST_FILE);

    const top = renderedTop(renderMarkdown(report));
    expect(top, "the rendered top holds the Diff coverage heading").toContain(COVERAGE_HEADING);
    expect(top, "the rendered top holds the Test integrity heading").toContain(INTEGRITY_HEADING);
    expect(
      top.some((line) => line.includes("**TI03**")),
      "the rendered top holds the TI03 finding",
    ).toBe(true);

    const readme = readFileSync(`${ROOT}README.md`, "utf8").replace(/\r\n/g, "\n").split("\n");
    const section = readme.findIndex((line) => line.startsWith("## The PR comment"));
    expect(section, "README.md: the ## The PR comment section").toBeGreaterThanOrEqual(0);
    expect(
      readme.filter((line) => line === START),
      `README.md: ${START} lines`,
    ).toHaveLength(1);
    expect(
      readme.filter((line) => line === END),
      `README.md: ${END} lines`,
    ).toHaveLength(1);
    const start = readme.indexOf(START);
    const end = readme.indexOf(END);
    expect(start, `README.md: ${START} after ## The PR comment`).toBeGreaterThan(section);
    expect(end, `README.md: ${END} after ${START}`).toBeGreaterThan(start);

    const expected = top.map((line) => (line === "" ? ">" : `> ${line}`));
    expect(readme.slice(start + 1, end), "the README example equals the rendered top, quoted").toEqual(expected);
  });
});
