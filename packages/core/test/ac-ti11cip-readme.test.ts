import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { Report } from "../src/report.js";
import { expectValidReport } from "./schema.js";

// ti11-changed-in-place (CORE-412), AC-1. check() is loaded inside the test body: the test is written before TI11
// judges a test command changed in place, so nothing the build adds may run while this file loads. The added lines
// are read from the README quick start in the test body, so the test and the README cannot drift apart.

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const REPO_ROOT = "/home/runner/work/demo/demo";
const CI = ".github/workflows/ci.yml";
const PASSING_LCOV = "SF:src/cart.ts\nDA:1,1\nend_of_record\n";

const text = (lines: readonly string[]) => `${lines.join("\n")}\n`;

/** The test step line and the pharn-guard step lines of the yaml fence under `## Quick start` in README.md. */
function quickStartLines(): { testStep: string; pharnStep: string[] } {
  const lines = readFileSync(`${ROOT}README.md`, "utf8").split("\n");
  const section = lines.findIndex((line) => line.startsWith("## Quick start"));
  if (section === -1) throw new Error("README.md: no ## Quick start section");
  const open = lines.findIndex((line, i) => i > section && line.startsWith("```yaml"));
  if (open === -1) throw new Error("README.md: no yaml fence under ## Quick start");
  const close = lines.findIndex((line, i) => i > open && line.startsWith("```"));
  if (close === -1) throw new Error("README.md: the quick start yaml fence is not closed");
  const fence = lines.slice(open + 1, close);
  const testSteps = fence.filter((line) => /^\s*- run:.*\bvitest\b/.test(line));
  if (testSteps.length !== 1) throw new Error(`README.md: ${testSteps.length} vitest run steps, expected 1`);
  const uses = fence.findIndex((line) => /^\s*- uses: pharn-dev\/pharn-guard@/.test(line));
  if (uses === -1) throw new Error("README.md: no pharn-dev/pharn-guard step in the quick start");
  const indent = /^(\s*)/.exec(fence[uses] as string)?.[1]?.length ?? 0;
  const pharnStep = [fence[uses] as string];
  for (const line of fence.slice(uses + 1)) {
    const own = /^(\s*)/.exec(line)?.[1]?.length ?? 0;
    if (line.trim() === "" || own <= indent) break;
    pharnStep.push(line);
  }
  return { testStep: testSteps[0] as string, pharnStep };
}

describe("TI11: the README quick start edit is a test command changed in place to the same run", () => {
  it("AC-1: npm test replaced by the quick start's vitest step and pharn-guard step gives no TI11 and a passing test-integrity verdict in block", async () => {
    const { testStep, pharnStep } = quickStartLines();
    expect(testStep, "the quick start test step is a one-line run step").toMatch(/^ {6}- run: \S/);
    expect(pharnStep.length, "the pharn-guard step has its indented lines").toBeGreaterThan(1);
    expect(pharnStep[0], "the pharn-guard step sits at the step indentation").toMatch(/^ {6}- uses: /);

    const base = [
      "name: CI",
      "on:",
      "  pull_request:",
      "jobs:",
      "  test:",
      "    runs-on: ubuntu-latest",
      "    steps:",
      "      - uses: actions/checkout@v4",
      "      - run: npm ci",
      "      - run: npm test",
    ];
    const at = base.indexOf("      - run: npm test");
    const added = [testStep, ...pharnStep];
    const head = [...base.slice(0, at), ...added];
    const diff = text([
      `diff --git a/${CI} b/${CI}`,
      "index 1111111..2222222 100644",
      `--- a/${CI}`,
      `+++ b/${CI}`,
      `@@ -${at - 2},4 +${at - 2},${3 + added.length} @@`,
      ...base.slice(at - 3, at).map((line) => ` ${line}`),
      `-${base[at]}`,
      ...added.map((line) => `+${line}`),
    ]);

    const { check } = await import("./text-coverage.js");
    const report: Report = check({
      version: "0.1.0",
      coverage: { text: PASSING_LCOV, format: "lcov" },
      diff: { text: diff },
      repoRoot: REPO_ROOT,
      threshold: 80,
      repoFiles: [CI, "package.json", "src/cart.ts"],
      testIntegrityMode: { input: "block" },
      testSources: {
        base: { files: [], dropped: [] },
        head: {
          files: [
            { path: "package.json", text: `${JSON.stringify({ name: "demo", scripts: { test: "vitest run" } })}\n` },
            { path: CI, text: text(head) },
          ],
          dropped: [],
        },
      },
    });
    expectValidReport(report);
    expect(
      report.testIntegrity.signals.filter((s) => String(s.id) === "TI11"),
      "no TI11 signal",
    ).toEqual([]);
    expect(
      report.messages.filter((m) => String(m.code) === "TEST_INTEGRITY_TI11"),
      "no TEST_INTEGRITY_TI11 message",
    ).toEqual([]);
    expect(report.testIntegrity.verdict, "the test-integrity verdict").toBe("pass");
  });
});
