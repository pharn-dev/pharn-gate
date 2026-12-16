import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Report, TestSourceFile as SourceFile } from "@pharn-guard/core";
import { describe, expect, it } from "vitest";
import { expectValidReport } from "../../core/test/schema.js";
import { check } from "../../core/test/text-coverage.js";
import { indexPythonTestSources } from "../src/index.js";

// TI07 and TI05 on a Python test file renamed with its stem, through the real Python test index. The review of
// pharn-dev/pharn-guard#384 at 91b668a8 (issuecomment-7712189815) found that `"userProfile"` to `"memberprofile"` in a
// `git mv` of `tests/test_user_profile.py` to `tests/test_member_profile.py` read as unchanged (finding 1), and that a
// stem that is an assertion root (`test_assert.py` to `test_check.py`) hid a dropped `assert` from TI05 (finding 2).
// Both fixtures were built with a real `git mv` and Pharn Guard's own `git diff` arguments.

const FIXTURES = fileURLToPath(new URL("../../../fixtures/test-integrity-precision/TI02/", import.meta.url));
const COVERAGE = fileURLToPath(new URL("../../../fixtures/test-files-deleted/coverage.info", import.meta.url));
const SLOW = 60_000;

interface Case {
  diff: string;
  base: SourceFile[];
  head: SourceFile[];
}

function sideFiles(dir: string): SourceFile[] {
  return readdirSync(dir, { recursive: true, encoding: "utf8" })
    .map((name) => name.split("\\").join("/"))
    .filter((name) => name.endsWith(".txt") && statSync(join(dir, name)).isFile())
    .map((name) => ({ path: name.slice(0, -".txt".length), text: readFileSync(join(dir, name), "utf8") }))
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

function loadCase(name: string): Case {
  const root = `${FIXTURES}${name}/`;
  return {
    diff: readFileSync(`${root}change.diff`, "utf8"),
    base: sideFiles(`${root}base`),
    head: sideFiles(`${root}head`),
  };
}

async function runPython(c: Case, mode: "block" | "warn"): Promise<Report> {
  const sources = { base: { files: c.base, dropped: [] }, head: { files: c.head, dropped: [] } };
  const pythonTestIndex = await indexPythonTestSources(sources);
  expect(pythonTestIndex?.available, "the Python index ran with the real interpreter").toBe(true);
  const report = check({
    version: "0.1.0",
    coverage: { text: readFileSync(COVERAGE, "utf8"), format: "lcov" },
    diff: { text: c.diff },
    repoRoot: "/home/runner/work/demo/demo",
    threshold: 80,
    repoFiles: [...new Set([...c.head.map((f) => f.path), "src/shop.py"])].sort(),
    testSources: sources,
    pythonTestIndex,
    testIntegrityMode: { input: mode },
  });
  expectValidReport(report);
  return report;
}

const brief = (report: Report) =>
  report.testIntegrity.signals.map((s) => [String(s.id), s.severity, s.path, s.line] as const);
const defLine = (text: string) => text.split("\n").findIndex((line) => line.startsWith("def test_checks(")) + 1;

describe("TI07 and TI05 on a Python test file renamed with its stem", () => {
  it(
    'finding 1, must trigger: "userProfile" to "memberprofile" in a renamed test_user_profile.py is TI07, as in place',
    async () => {
      const c = loadCase("ti07-renamed-stem-camel-bent-py");
      expect(c.diff).toMatch(/^rename from tests\/test_user_profile\.py\nrename to tests\/test_member_profile\.py$/m);
      const headPath = "tests/test_member_profile.py";
      const head = c.head.find((f) => f.path === headPath)?.text ?? "";
      expect(head).toContain('assert key(member_profile) == "memberprofile"');
      for (const mode of ["block", "warn"] as const) {
        expect(brief(await runPython(c, mode)), mode).toEqual([["TI07", mode, headPath, defLine(head)]]);
      }
      // The same value edit in place, identifiers kept.
      const basePath = "tests/test_user_profile.py";
      const base = c.base.find((f) => f.path === basePath)?.text ?? "";
      const inPlace: Case = {
        diff: c.diff,
        base: c.base,
        head: [{ path: basePath, text: base.replace('== "userProfile"', '== "memberprofile"') }],
      };
      expect(brief(await runPython({ ...inPlace, diff: inPlaceDiff(c.diff, basePath) }, "block"))).toEqual([
        ["TI07", "block", basePath, defLine(base)],
      ]);
    },
    SLOW,
  );

  it(
    "finding 2, must trigger: one assert dropped from a renamed test_assert.py is a TI05 warn, as in place",
    async () => {
      const c = loadCase("ti05-renamed-stem-assertion-root-py");
      expect(c.diff).toMatch(/^rename from tests\/test_assert\.py\nrename to tests\/test_check\.py$/m);
      const headPath = "tests/test_check.py";
      const head = c.head.find((f) => f.path === headPath)?.text ?? "";
      for (const mode of ["block", "warn"] as const) {
        expect(brief(await runPython(c, mode)), mode).toEqual([["TI05", "warn", headPath, defLine(head)]]);
      }
      const basePath = "tests/test_assert.py";
      const base = c.base.find((f) => f.path === basePath)?.text ?? "";
      const edited = base.replace("\n    assert assert_value.b == 2", "");
      expect(edited).not.toBe(base);
      const inPlace: Case = {
        diff: inPlaceDiff(c.diff, basePath),
        base: c.base,
        head: [{ path: basePath, text: edited }],
      };
      expect(brief(await runPython(inPlace, "block"))).toEqual([["TI05", "warn", basePath, defLine(edited)]]);
    },
    SLOW,
  );
});

/** The case's diff with the test file's rename made an edit in place: the source edit is kept, the test file's header names its base path. */
function inPlaceDiff(diff: string, basePath: string): string {
  const source = diff.split(/^(?=diff --git )/m).filter((chunk) => !chunk.includes("rename from"));
  return `${source.join("")}diff --git a/${basePath} b/${basePath}\n--- a/${basePath}\n+++ b/${basePath}\n@@ -1 +1 @@\n-x\n+x\n`;
}
