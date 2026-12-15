import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { Report } from "@pharn-guard/core";
import { describe, expect, it } from "vitest";
import { expectValidReport } from "../../core/test/schema.js";
import { indexPythonTestSources } from "../src/index.js";

// The two Python TI06 cases of fixtures/switched-off/ through the real Python index and check(), and the Python
// index's own bookkeeping for the new context slot. The real interpreter runs; with no python3 of 3.9 or newer on PATH
// the tests fail with that reason, and are never skipped (as ac-ti06-python-index.test.ts).

const FIXTURES = fileURLToPath(new URL("../../../fixtures/", import.meta.url));
const ROOT = `${FIXTURES}switched-off/`;
const PATH = "tests/test_cart.py";
const SLOW = 120_000;
const REASON = "an assertion moved under a condition that is always false";

const INTERPRETER = (() => {
  const run = spawnSync("python3", ["-c", "import sys; print(sys.version_info >= (3, 9), sys.version.split()[0])"], {
    encoding: "utf8",
    timeout: 10_000,
  });
  const [ok, version] = (run.stdout ?? "").trim().split(" ");
  return { ok: run.status === 0 && ok === "True", version: version ?? "", error: run.error?.message ?? "" };
})();

function requireInterpreter(): void {
  if (INTERPRETER.ok) return;
  const found =
    INTERPRETER.version === ""
      ? `none (${INTERPRETER.error || "python3 did not run"})`
      : `python3 ${INTERPRETER.version}`;
  throw new Error(`this test needs python3 3.9 or newer on PATH and found ${found}`);
}

async function runCase(name: string, mode: "block" | "warn"): Promise<Report> {
  const read = (path: string) => readFileSync(`${ROOT}${name}/${path}`, "utf8");
  const sources = {
    base: { files: [{ path: PATH, text: read(`base/${PATH}.txt`) }], dropped: [] },
    head: { files: [{ path: PATH, text: read(`head/${PATH}.txt`) }], dropped: [] },
  };
  const pyIndex = await indexPythonTestSources(sources);
  expect(pyIndex === undefined ? "no index" : pyIndex.available, "the Python index ran").toBe(true);
  const { check } = await import("../../core/test/text-coverage.js");
  const report = check({
    version: "0.1.0",
    coverage: { text: readFileSync(`${FIXTURES}test-files-deleted/coverage.info`, "utf8"), format: "lcov" },
    diff: { text: read("change.diff") },
    repoRoot: "/home/runner/work/demo/demo",
    threshold: 80,
    repoFiles: [PATH],
    testSources: sources,
    pythonTestIndex: pyIndex,
    testIntegrityMode: { input: mode },
  });
  expectValidReport(report);
  return report;
}

const ti06Of = (report: Report) =>
  report.testIntegrity.signals
    .filter((s) => String(s.id) === "TI06")
    .map((s) => ({ path: s.path, line: s.line, severity: s.severity, detail: s.detail }));

/** The head index of one file, from text. */
async function headTests(text: string) {
  const sources = {
    base: { files: [{ path: PATH, text }], dropped: [] },
    head: { files: [{ path: PATH, text }], dropped: [] },
  };
  const index = await indexPythonTestSources(sources);
  if (index === undefined || !index.available) throw new Error("the Python index did not run");
  const result = index.head[0]?.result;
  if (result === undefined || !result.parsed) throw new Error("the file was refused");
  return result.tests;
}

describe("TI06 (Python form): the fixtures", () => {
  it(
    "ti06-py-if-false gives one finding at the def at the mode's level: block in mode block, warn in mode warn",
    async () => {
      requireInterpreter();
      for (const mode of ["block", "warn"] as const) {
        const found = ti06Of(await runCase("ti06-py-if-false", mode));
        expect(found, mode).toHaveLength(1);
        expect(found[0], mode).toMatchObject({ path: PATH, line: 1, severity: mode });
        expect(found[0]?.detail, mode).toContain(REASON);
      }
    },
    SLOW,
  );

  it(
    "ti06-py-if-falsy-literals gives one finding per test under 0, None, an empty string in either quote, at the mode's level",
    async () => {
      requireInterpreter();
      for (const mode of ["block", "warn"] as const) {
        const found = ti06Of(await runCase("ti06-py-if-falsy-literals", mode));
        expect(
          found.map((s) => s.line),
          mode,
        ).toEqual([1, 5, 9, 13]);
        for (const signal of found) {
          expect(signal.severity, mode).toBe(mode);
          expect(signal.detail, mode).toContain(REASON);
        }
      }
    },
    SLOW,
  );
});

describe("the Python index: the false-if context slot", () => {
  it(
    "keeps removal tracking for the defs under an if, and flags only an assertion under if False in a test body",
    async () => {
      requireInterpreter();
      const text = [
        "import sys",
        "",
        "if sys:",
        "    def test_a():",
        "        assert 1 == 1",
        "",
        "    def test_a():",
        "        assert 2 == 2",
        "",
        "if False:",
        "    def test_b():",
        "        assert 3 == 3",
        "",
        "    def test_b():",
        "        assert 4 == 4",
        "",
        "def test_c():",
        "    if False:",
        "        assert 5 == 5",
        "",
      ].join("\n");
      const tests = await headTests(text);
      const named = (name: string) => tests.filter((t) => t.name === name);
      for (const name of ["test_a", "test_b"]) {
        const [first, second] = named(name);
        expect(first?.removedAt, `the first ${name} is taken out by the second`).toBeDefined();
        expect(second?.removedAt, `the second ${name} is kept`).toBeUndefined();
        expect(first?.guarded, name).toBe("if");
        expect(second?.guarded, name).toBe("if");
      }
      for (const block of [...named("test_a"), ...named("test_b")]) {
        for (const assertion of block.assertions) {
          expect("underFalseIf" in assertion, `module-level if: ${block.name}`).toBe(false);
        }
      }
      expect(named("test_c")[0]?.assertions.map((a) => a.underFalseIf)).toEqual([true]);
    },
    SLOW,
  );

  it(
    "carries the slot through a helper class, a test class, a helper nested in a test and a plain test",
    async () => {
      requireInterpreter();
      const text = [
        "class Helper:",
        "    def helper(self):",
        "        if False:",
        "            assert 1 == 1",
        "",
        "class TestK:",
        "    def test_m(self):",
        "        if False:",
        "            assert 2 == 2",
        "        assert 3 == 3",
        "",
        "def test_n():",
        "    if False:",
        "        def helper2():",
        "            assert 4 == 4",
        "    assert 5 == 5",
        "",
        "def test_p():",
        "    assert 6 == 6",
        "",
      ].join("\n");
      const tests = await headTests(text);
      const flags = (name: string) => tests.find((t) => t.name === name)?.assertions.map((a) => a.underFalseIf);
      expect(flags("test_m"), "the test-class method: the one under if False is flagged").toEqual([true, undefined]);
      expect(flags("test_n"), "the helper nested in a test under if False inherits it").toEqual([true, undefined]);
      expect(flags("test_p")).toEqual([undefined]);
    },
    SLOW,
  );
});
