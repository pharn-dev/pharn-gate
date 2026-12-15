import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Report, TestSourceFile as SourceFile } from "@pharn-guard/core";
import { describe, expect, it } from "vitest";
import { expectValidReport } from "../../core/test/schema.js";

// CORE-645: in a Python test, one exact assertion replaced by `assert S.endswith(A)` with `assert not S.endswith(AA)`
// (or the same pair written with startswith) pins the same value, so TI06 reports no weakening. indexPythonTestSources
// and check() are loaded inside each test body, and the fixture cases are written by the build, so each test first
// checks that its fixture text holds the change the AC describes. The real interpreter runs; with no python3 of 3.9 or
// newer on PATH every test fails with that reason, and none is skipped.

const FIXTURES = fileURLToPath(new URL("../../../fixtures/", import.meta.url));
const REPO_ROOT = "/home/runner/work/demo/demo";
const PATH = "tests/test_render.py";
const SLOW = 60_000;
const COUNT_LINE = 'assert out.count("\\n") == 1';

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

interface Case {
  diff: string;
  base: SourceFile[];
  head: SourceFile[];
}

const byPath = (a: SourceFile, b: SourceFile) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);

/** The `<logical path>.txt` files under one side of a case, as test-source files sorted by logical path. */
function sideFiles(dir: string): SourceFile[] {
  return readdirSync(dir, { recursive: true, encoding: "utf8" })
    .map((name) => name.split("\\").join("/"))
    .filter((name) => name.endsWith(".txt") && statSync(join(dir, name)).isFile())
    .map((name) => ({ path: name.slice(0, -".txt".length), text: readFileSync(join(dir, name), "utf8") }))
    .sort(byPath);
}

function loadCase(name: string): Case {
  const root = `${FIXTURES}test-integrity/TI06/${name}/`;
  return {
    diff: readFileSync(`${root}change.diff`, "utf8"),
    base: sideFiles(`${root}base`),
    head: sideFiles(`${root}head`),
  };
}

const textAt = (files: SourceFile[], path: string) => {
  const file = files.find((f) => f.path === path);
  if (file === undefined) throw new Error(`the fixture has no text for ${path}`);
  return file.text;
};
/** How many lines of `text` are exactly `line` once trimmed. */
const linesEqual = (text: string, line: string) => text.split("\n").filter((l) => l.trim() === line).length;

/**
 * The case modifies tests/test_render.py: its base text holds the count assertion and neither pair line, and its head
 * text holds both pair lines, once each, and no longer the count assertion.
 */
function expectPairChange(c: Case, method: "endswith" | "startswith"): void {
  const positive = `assert out.${method}("\\n")`;
  const negated = `assert not out.${method}("\\n\\n")`;
  expect(c.diff).toContain(`--- a/${PATH}`);
  expect(c.diff).toContain(`+++ b/${PATH}`);
  const base = textAt(c.base, PATH);
  const head = textAt(c.head, PATH);
  expect(linesEqual(base, COUNT_LINE), `base holds ${COUNT_LINE}`).toBe(1);
  expect(linesEqual(base, positive), `base does not hold ${positive}`).toBe(0);
  expect(linesEqual(base, negated), `base does not hold ${negated}`).toBe(0);
  expect(linesEqual(head, COUNT_LINE), `head no longer holds ${COUNT_LINE}`).toBe(0);
  expect(linesEqual(head, positive), `head holds ${positive}`).toBe(1);
  expect(linesEqual(head, negated), `head holds ${negated}`).toBe(1);
}

/** Index the case's Python sources with node-io, then run check() on them in the given test-integrity mode. */
async function runPython(c: Case, mode: "warn" | "block"): Promise<Report> {
  const io = await import("../src/index.js");
  const sources = { base: { files: c.base, dropped: [] }, head: { files: c.head, dropped: [] } };
  const pythonTestIndex = await io.indexPythonTestSources(sources);
  expect(pythonTestIndex?.available, "the Python index ran").toBe(true);

  const { check } = await import("../../core/test/text-coverage.js");
  const report = check({
    version: "0.1.0",
    coverage: { text: readFileSync(`${FIXTURES}test-files-deleted/coverage.info`, "utf8"), format: "lcov" },
    diff: { text: c.diff },
    repoRoot: REPO_ROOT,
    threshold: 80,
    repoFiles: [...new Set(c.head.map((f) => f.path))].sort(),
    testSources: sources,
    pythonTestIndex,
    testIntegrityMode: { input: mode },
  });
  expectValidReport(report);
  expect(report.testIntegrity.languages, "the Python file was compared").toEqual(["py"]);
  return report;
}

function expectNoTI06(report: Report): void {
  expect(report.testIntegrity.signals.filter((s) => String(s.id) === "TI06")).toEqual([]);
  expect(report.messages.filter((m) => String(m.code) === "TEST_INTEGRITY_TI06")).toEqual([]);
}

describe("TI06 reads the endswith and startswith pair in a pytest test as one exact assertion", () => {
  for (const [name, method] of [
    ["pass-py-endswith-pair", "endswith"],
    ["pass-py-startswith-pair", "startswith"],
  ] as const) {
    for (const mode of ["warn", "block"] as const) {
      it(
        `AC-1: ${name}, assert out.count("\\n") == 1 becoming the ${method} pair, gives no TI06 signal and no TEST_INTEGRITY_TI06 message in mode ${mode}`,
        async () => {
          requirePython();
          const c = loadCase(name);
          expectPairChange(c, method);
          expectNoTI06(await runPython(c, mode));
        },
        SLOW,
      );
    }
  }
});
