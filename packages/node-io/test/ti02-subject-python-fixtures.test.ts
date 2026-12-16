import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Report, TestSources } from "@pharn-guard/core";
import { describe, expect, it } from "vitest";
import { isTestFile } from "../../core/src/testFiles.js";
import { isTestConfigFile } from "../../core/src/testSources.js";
import { expectValidReport } from "../../core/test/schema.js";
import { check } from "../../core/test/text-coverage.js";
import { indexPythonTestSources } from "../src/index.js";

// The Python cases of fixtures/ti02-subject-gone/ (CORE-413), run with the real interpreter: the parametrize row rule
// (a `pass-…` case gives no TI02 and lists the parametrized test once under renamed; a `block-…` case keeps every
// removed test at block) and the Python subject-gone control, where the module's text reaches check() as
// `subjectSources` and the removal still blocks, since the rule reads JavaScript and TypeScript only. Test and
// test-config paths go to `testSources`, every other path to `subjectSources`, as the JS/TS runner in core splits them.

const DIR = fileURLToPath(new URL("../../../fixtures/ti02-subject-gone/", import.meta.url));
const SLOW = 60_000;

const PYTHON_CASES = [
  "block-parametrize-name",
  "block-parametrize-one-row",
  "block-parametrize-skipped-row",
  "block-pytest-subject-gone",
  "pass-parametrize-argvalues",
  "pass-parametrize-list",
  "pass-parametrize-marks-variable",
  "pass-parametrize-one-removed",
  "pass-parametrize-param-ids",
  "pass-parametrize-skipped-of-three",
  "pass-parametrize-stacked",
  "pass-parametrize-three-rows",
  "pass-parametrize-tuple",
];

const isTestPath = (path: string) => isTestFile(path) || isTestConfigFile(path);

type Side = { files: { path: string; text: string }[]; dropped: [] };
const byPath = (a: { path: string }, b: { path: string }) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);

function readSide(dir: string): { tests: Side; subjects: Side } {
  const tests: Side = { files: [], dropped: [] };
  const subjects: Side = { files: [], dropped: [] };
  const names = readdirSync(dir, { recursive: true, encoding: "utf8" })
    .map((name) => name.split("\\").join("/"))
    .filter((name) => statSync(join(dir, name)).isFile() && name.endsWith(".txt"));
  for (const name of names) {
    const path = name.slice(0, -".txt".length);
    (isTestPath(path) ? tests : subjects).files.push({ path, text: readFileSync(join(dir, name), "utf8") });
  }
  tests.files.sort(byPath);
  subjects.files.sort(byPath);
  return { tests, subjects };
}

async function runCase(name: string): Promise<{ report: Report; headTest: string }> {
  const dir = join(DIR, name);
  const base = readSide(join(dir, "base"));
  const head = readSide(join(dir, "head"));
  const testSources: TestSources = { base: base.tests, head: head.tests };
  const pythonTestIndex = await indexPythonTestSources(testSources);
  expect(pythonTestIndex?.available, "the Python index ran").toBe(true);
  const report = check({
    version: "0.1.0",
    coverage: { text: "SF:shop.py\nDA:1,1\nend_of_record\n", format: "lcov" },
    diff: { text: readFileSync(join(dir, "change.diff"), "utf8") },
    repoRoot: "/home/runner/work/demo/demo",
    threshold: null,
    repoFiles: readFileSync(join(dir, "files.txt"), "utf8").trim().split("\n"),
    testSources,
    subjectSources: { base: base.subjects, head: head.subjects },
    pythonTestIndex,
    testIntegrityMode: { input: "block" },
  });
  expectValidReport(report);
  return { report, headTest: head.tests.files[0]?.path ?? "" };
}

const ti02Of = (report: Report) => report.testIntegrity.signals.filter((s) => s.id === "TI02");

describe("fixtures/ti02-subject-gone: the Python cases", () => {
  it("lists exactly the cases whose base holds a Python file", () => {
    const python = readdirSync(DIR)
      .filter((name) =>
        readdirSync(join(DIR, name, "base"), { recursive: true, encoding: "utf8" }).some((f) => f.endsWith(".py.txt")),
      )
      .sort();
    expect(python).toEqual(PYTHON_CASES);
  });

  it.each(PYTHON_CASES.filter((name) => name.startsWith("pass-")))(
    "%s: no TI02, and the parametrized test is listed once under renamed",
    async (name) => {
      const { report, headTest } = await runCase(name);
      expect(ti02Of(report)).toEqual([]);
      const renamed = report.testIntegrity.changes?.renamed ?? [];
      expect(renamed.map((entry) => ({ path: entry.path, name: entry.name }))).toEqual([
        { path: headTest, name: "test_total" },
      ]);
    },
    SLOW,
  );

  it.each(PYTHON_CASES.filter((name) => name.startsWith("block-")))(
    "%s: every removed test is a TI02 at block, with an error message",
    async (name) => {
      const { report } = await runCase(name);
      const ti02 = ti02Of(report);
      expect(ti02.length).toBeGreaterThanOrEqual(1);
      expect(new Set(ti02.map((s) => s.severity))).toEqual(new Set(["block"]));
      expect(report.messages.find((m) => m.code === "TEST_INTEGRITY_TI02")?.level).toBe("error");
    },
    SLOW,
  );

  it(
    "block-pytest-subject-gone: the module's text is handed over, and test_legacy_add is still one TI02 at block",
    async () => {
      const { report } = await runCase("block-pytest-subject-gone");
      expect(ti02Of(report).map((s) => ({ path: s.path, severity: s.severity }))).toEqual([
        { path: "tests/test_math.py", severity: "block" },
      ]);
    },
    SLOW,
  );
});
