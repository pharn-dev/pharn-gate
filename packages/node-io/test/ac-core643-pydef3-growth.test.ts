import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { PythonSourceFile, PythonTestIndex, Report, TestSources } from "@pharn-guard/core";
import { describe, expect, it } from "vitest";
import { measureGrowth } from "../../core/test/growth.js";
import { expectValidReport } from "../../core/test/schema.js";

// CORE-643, AC-18: TI12's work on the changed Python source files grows linearly with them. indexPythonSources and
// check() are loaded inside the test body: the AC test is written before the build adds the changed-source index, so
// nothing the build adds may run while this file loads. The real interpreter indexes each case once; check() alone is
// measured, on this thread's CPU clock, by the ratio of its N = 400 run to its N = 100 run. No wall-clock budget is
// held. With no python3 of 3.9 or newer on PATH the test fails with that reason, and is not skipped.

const FIXTURES = fileURLToPath(new URL("../../../fixtures/", import.meta.url));
const REPO_ROOT = "/home/runner/work/demo/demo";
const TEST = "tests/test_mod.py";
const SOURCE = "pkg/mod.py";

/** The python3 on PATH and whether it is 3.9 or newer, decided once while the file loads (no build code runs). */
const PYTHON = (() => {
  const run = spawnSync("python3", ["-c", "import sys; print(sys.version_info >= (3, 9), sys.version.split()[0])"], {
    encoding: "utf8",
    timeout: 10_000,
  });
  const [ok, version] = (run.stdout ?? "").trim().split(" ");
  return { ok: run.status === 0 && ok === "True", version: version ?? "", error: run.error?.message ?? "" };
})();

/** Fails the test, with the reason, when no python3 of 3.9 or newer is on PATH. */
function requirePython(): void {
  if (!PYTHON.ok) {
    throw new Error(
      `this test needs python3 3.9 or newer on PATH and found ${PYTHON.version === "" ? `none (${PYTHON.error || "python3 did not run"})` : `python3 ${PYTHON.version}`}`,
    );
  }
}

const TEST_BASE = ["def test_mod(mocker):", "    assert mocker is not None"];
const text = (lines: readonly string[]) => `${lines.join("\n")}\n`;
const LETTERS = "abcdefghijklmnopqrstuvwxyz";

/**
 * The `i`th dotted import name of `parts` one-letter parts: the first two letters spell `i` in base 26, so names are
 * distinct up to 676, and every prefix is a run of one-letter modules no changed path names.
 */
function importName(i: number, parts: number): string {
  const head = [LETTERS[Math.floor(i / 26) % 26] as string, LETTERS[i % 26] as string];
  return [...head, ...Array.from({ length: parts - 2 }, () => "z")].join(".");
}

/** The `i`th patched rest of `parts` parts: a first part of its own, then one-letter parts. */
const restName = (i: number, parts: number) => [`n${i}`, ...Array.from({ length: parts - 1 }, () => "q")].join(".");

interface Shape {
  /** Import lines `import <D> as x`. */
  count: number;
  /** Parts of each `<D>`. */
  importParts: number;
  /** Parts of each patched `<R>`. */
  restParts: number;
}

interface Built {
  tests: TestSources;
  changed: PythonSourceFile[];
  diff: string;
}

/** node-io's entry point for the Python index of the test files and the changed source files (AC-TESTS.md). */
interface PythonSourcesIndexer {
  indexPythonSources(tests: TestSources, changed: readonly PythonSourceFile[]): Promise<PythonTestIndex | undefined>;
}

/** One case: pkg/mod.py with `count` imports bound to `x` and a function total, and a head test of `count` patches. */
function build(shape: Shape): Built {
  const source = [
    ...Array.from({ length: shape.count }, (_, i) => `import ${importName(i, shape.importParts)} as x`),
    "",
    "",
    "def total(xs):",
    "    return sum(xs)",
  ];
  const bodyLine = source.length;
  const calls = Array.from(
    { length: shape.count },
    (_, i) => `    mocker.patch("pkg.mod.x.${restName(i, shape.restParts)}")`,
  );
  const head = [...TEST_BASE, ...calls];
  const header = (path: string) =>
    `diff --git a/${path} b/${path}\nindex 1111111..2222222 100644\n--- a/${path}\n+++ b/${path}\n`;
  const diff = [
    `${header(TEST)}@@ -${TEST_BASE.length},0 +${TEST_BASE.length + 1},${calls.length} @@\n`,
    `${calls.map((c) => `+${c}`).join("\n")}\n`,
    `${header(SOURCE)}@@ -${bodyLine} +${bodyLine} @@\n-    return sum(list(xs))\n+${source[bodyLine - 1]}\n`,
  ].join("");
  return {
    tests: {
      base: { files: [{ path: TEST, text: text(TEST_BASE) }], dropped: [] },
      head: { files: [{ path: TEST, text: text(head) }], dropped: [] },
    },
    changed: [{ path: SOURCE, text: text(source) }],
    diff,
  };
}

const ti12Of = (report: Report) => report.testIntegrity.signals.filter((s) => String(s.id) === "TI12");

describe("TI12 on many import bindings of one name and many long patch targets", () => {
  it("AC-18: the three-import control gives no TI12, and check() grows linearly from N = 100 to N = 400", async () => {
    requirePython();
    const io = (await import("../src/index.js")) as unknown as PythonSourcesIndexer;
    const { check } = await import("../../core/test/text-coverage.js");
    const coverage = readFileSync(`${FIXTURES}test-files-deleted/coverage.info`, "utf8");

    const control = build({ count: 3, importParts: 3, restParts: 2 });
    const small = build({ count: 100, importParts: 120, restParts: 100 });
    const large = build({ count: 400, importParts: 120, restParts: 100 });
    for (const line of [...large.diff.split("\n"), ...(large.changed[0]?.text ?? "").split("\n")]) {
      expect(line.length, "every line stays under 400 characters").toBeLessThan(400);
    }

    const indexed = async (b: Built) => {
      const index = await io.indexPythonSources(b.tests, b.changed);
      expect(index?.available, "the Python index ran").toBe(true);
      return index;
    };
    const [controlIndex, smallIndex, largeIndex] = [await indexed(control), await indexed(small), await indexed(large)];

    const run = (b: Built, pythonTestIndex: typeof controlIndex): Report =>
      check({
        version: "0.1.0",
        coverage: { text: coverage, format: "lcov" },
        diff: { text: b.diff },
        repoRoot: REPO_ROOT,
        threshold: 80,
        repoFiles: [SOURCE, TEST],
        testSources: b.tests,
        pythonTestIndex,
        testIntegrityMode: { input: "block" },
      });

    const controlReport = run(control, controlIndex);
    expectValidReport(controlReport);
    expect(ti12Of(controlReport), "the control holds no TI12 signal").toEqual([]);
    expect(controlReport.messages.filter((m) => m.code === "TEST_INTEGRITY_TI12")).toEqual([]);

    // Warm-up runs, whose results are checked, so the JIT lands on neither measured side.
    for (const [name, report] of [
      ["N = 100", run(small, smallIndex)],
      ["N = 400", run(large, largeIndex)],
    ] as const) {
      expectValidReport(report);
      const ti12 = ti12Of(report);
      expect(ti12.length, `${name}: at most one TI12`).toBeLessThanOrEqual(1);
      for (const signal of ti12) {
        expect(signal.severity, `${name}: severity`).toBe("warn");
        expect(signal.path, `${name}: path`).toBe(TEST);
        expect(signal.detail, `${name}: detail`).toContain(SOURCE);
      }
    }

    const growth = await measureGrowth(
      () => run(small, smallIndex),
      () => run(large, largeIndex),
    );
    expect(growth.ratio, growth.detail).toBeLessThan(8);
  }, 600_000);
});
