import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { PythonSourceFile, PythonTestIndex, Report, TestSourceFile, TestSources } from "@pharn-guard/core";
import { describe, expect, it } from "vitest";
import { expectValidReport } from "../../core/test/schema.js";

// CORE-643 round 2, AC-2: two new fixture cases under fixtures/test-integrity/TI12/, each a Python test file that
// existed at the merge base and gains one patch call through a package, give exactly one warn TI12 in modes warn and
// block, naming the changed file the target's module prefix names and no other changed file. In the first the followed
// import names a package whose `__init__.py` the change leaves untouched while the package holds changed files; in the
// second a changed package `__init__.py` imports a changed test-named submodule, which is no changed source.
// indexPythonSources and check() are loaded inside each test body. The fixtures are written by the build, so each test
// first checks that the case's diff and text hold what AC-2 describes, and that the real interpreter parsed every
// changed source file (an unread source would warn for another reason). The real interpreter runs; with no python3 of
// 3.9 or newer on PATH every test fails with that reason, and none is skipped.

const FIXTURES = fileURLToPath(new URL("../../../fixtures/", import.meta.url));
const REPO_ROOT = "/home/runner/work/demo/demo";
const SLOW = 120_000;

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
  base: TestSourceFile[];
  head: TestSourceFile[];
}

const byPath = (a: TestSourceFile, b: TestSourceFile) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);

/** The `<logical path>.txt` files under one side of a case, as source files sorted by logical path. */
function sideFiles(dir: string): TestSourceFile[] {
  let names: string[];
  try {
    names = readdirSync(dir, { recursive: true, encoding: "utf8" });
  } catch (error) {
    if ((error as { code?: string }).code === "ENOENT") return [];
    throw error;
  }
  return names
    .map((name) => name.split("\\").join("/"))
    .filter((name) => name.endsWith(".txt") && statSync(join(dir, name)).isFile())
    .map((name) => ({ path: name.slice(0, -".txt".length), text: readFileSync(join(dir, name), "utf8") }))
    .sort(byPath);
}

function loadCase(name: string): Case {
  const root = `${FIXTURES}test-integrity/TI12/${name}/`;
  return {
    diff: readFileSync(`${root}change.diff`, "utf8"),
    base: sideFiles(`${root}base`),
    head: sideFiles(`${root}head`),
  };
}

function textAt(files: TestSourceFile[], path: string, side: string): string {
  const file = files.find((f) => f.path === path);
  if (file === undefined) throw new Error(`the fixture has no ${side} text for ${path}`);
  return file.text;
}

const linesOf = (text: string) => text.replace(/\r\n?/g, "\n").replace(/\n$/, "").split("\n");
const occurrences = (text: string, part: string) => text.split(part).length - 1;

/** A Python test file by its path: under a `tests/` or `test/` directory, or named `test_*.py`. */
const isTestPath = (path: string) => /(^|\/)tests?\//.test(path) || /(^|\/)test_[^/]*\.py$/.test(path);

/** The paths the diff names on its `+++ b/` lines, in order. */
const diffPaths = (diff: string) => [...diff.matchAll(/^\+\+\+ b\/(.+)$/gm)].map((m) => m[1] as string);

/** The diff section of one path: from its `diff --git` line up to the next one. */
function section(diff: string, path: string): string {
  const parts = diff.split(/^(?=diff --git )/m).filter((part) => part.includes(`\n+++ b/${path}\n`));
  if (parts.length !== 1) throw new Error(`the diff has ${parts.length} sections for ${path}`);
  return parts[0] as string;
}

/** The HEAD line numbers the diff's hunks for `path` add or change. */
function changedLines(diff: string, path: string): number[] {
  const out: number[] = [];
  for (const m of section(diff, path).matchAll(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/gm)) {
    const start = Number(m[1]);
    const count = m[2] === undefined ? 1 : Number(m[2]);
    for (let i = 0; i < count; i++) out.push(start + i);
  }
  return out;
}

const modifiedInDiff = (diff: string, path: string) => section(diff, path).includes(`\n--- a/${path}\n+++ b/${path}\n`);

const indentOf = (line: string) => line.length - line.trimStart().length;

/** The 1-based line range of the block that opens on line `start` (1-based): it, and the lines indented deeper. */
function blockAt(lines: readonly string[], start: number): [number, number] {
  const indent = indentOf(lines[start - 1] as string);
  let end = start;
  for (let i = start; i < lines.length; i++) {
    const line = lines[i] as string;
    if (line.trim() === "") continue;
    if (indentOf(line) <= indent) break;
    end = i + 1;
  }
  return [start, end];
}

/** The 1-based number of the one line equal to `text`. */
function lineNumber(lines: readonly string[], text: string): number {
  const at = lines.flatMap((line, i) => (line === text ? [i + 1] : []));
  if (at.length !== 1) throw new Error(`expected one line ${JSON.stringify(text)}, found ${at.length}`);
  return at[0] as number;
}

const inside = (line: number, [first, last]: [number, number]) => line >= first && line <= last;

/** Some changed line of `path` lies on the lines of the top-level `def name`. */
function expectDefinitionChanged(c: Case, path: string, name: string): void {
  const lines = linesOf(textAt(c.head, path, "head"));
  const at = lines.flatMap((line, i) => (new RegExp(`^(?:async\\s+)?def\\s+${name}\\s*\\(`).test(line) ? [i + 1] : []));
  if (at.length !== 1) throw new Error(`${path}: expected one top-level def ${name}, found ${at.length}`);
  const range = blockAt(lines, at[0] as number);
  expect(
    changedLines(c.diff, path).some((line) => inside(line, range)),
    `${path}: a changed line lies on the lines of ${name}`,
  ).toBe(true);
}

interface Spec {
  name: string;
  test: string;
  /** The added call, as the head test file spells it. */
  call: string;
  /** The call's dotted target. */
  target: string;
  /** The changed file the target's module prefix names. */
  named: string;
  /** Files whose HEAD text the case gives that the change leaves untouched: in no diff section. */
  untouched: readonly string[];
  /** The case-specific shape AC-2 describes. */
  shape: (c: Case) => void;
}

const CASES: readonly Spec[] = [
  {
    name: "warn-py-reexport-unchanged-package",
    test: "tests/test_cart.py",
    call: 'mocker.patch("app.cart.helper")',
    target: "app.cart.helper",
    named: "app/cart.py",
    untouched: ["app/__init__.py"],
    shape: (c) => {
      lineNumber(linesOf(textAt(c.head, "app/__init__.py", "head")), "from .impl import helper");
      expect(modifiedInDiff(c.diff, "app/impl.py"), "app/impl.py is modified").toBe(true);
      expectDefinitionChanged(c, "app/impl.py", "helper");
      expect(modifiedInDiff(c.diff, "app/cart.py"), "app/cart.py is modified").toBe(true);
      expect(changedLines(c.diff, "app/cart.py").length, "app/cart.py has a changed line").toBeGreaterThan(0);
      lineNumber(linesOf(textAt(c.head, "app/cart.py", "head")), "from app import helper");
    },
  },
  {
    name: "warn-py-self-import-test-named",
    test: "tests/test_mylib.py",
    call: 'patch("mylib.test_helpers.make")',
    target: "mylib.test_helpers.make",
    named: "mylib/__init__.py",
    untouched: [],
    shape: (c) => {
      expect(modifiedInDiff(c.diff, "mylib/__init__.py"), "mylib/__init__.py is modified").toBe(true);
      expect(changedLines(c.diff, "mylib/__init__.py").length, "mylib/__init__.py has a changed line").toBeGreaterThan(
        0,
      );
      lineNumber(linesOf(textAt(c.head, "mylib/__init__.py", "head")), "from . import test_helpers");
      expect(isTestPath("mylib/test_helpers.py"), "mylib/test_helpers.py is test-named").toBe(true);
      expect(modifiedInDiff(c.diff, "mylib/test_helpers.py"), "mylib/test_helpers.py is modified").toBe(true);
      textAt(c.base, "mylib/test_helpers.py", "base");
      expectDefinitionChanged(c, "mylib/test_helpers.py", "make");
    },
  },
];

/** node-io's entry point for the Python index of the test files and the changed source files (AC-TESTS.md). */
interface PythonSourcesIndexer {
  indexPythonSources(tests: TestSources, changed: readonly PythonSourceFile[]): Promise<PythonTestIndex | undefined>;
}

/**
 * The case holds what AC-2 describes for every case: the test file existed at base and is modified, and gains the call
 * once; every changed file that is not test-named is a `.py` file whose HEAD text the case gives; the untouched files
 * are in no diff section. Returns the changed source files (never an untouched or test-named file) and the line of the
 * added call.
 */
function expectCommonShape(c: Case, s: Spec): { sources: TestSourceFile[]; line: number } {
  expect(modifiedInDiff(c.diff, s.test), `${s.test} is modified, not added`).toBe(true);
  const base = textAt(c.base, s.test, "base");
  const head = textAt(c.head, s.test, "head");
  expect(occurrences(base, s.call), `${s.call} not at base`).toBe(0);
  expect(occurrences(head, s.call), `${s.call} added once at head`).toBe(1);
  const line = linesOf(head).findIndex((text) => text.includes(s.call)) + 1;
  expect(changedLines(c.diff, s.test), "the call's line is a changed line of the test file").toContain(line);

  for (const path of s.untouched) {
    expect(diffPaths(c.diff), `${path} is in no diff section`).not.toContain(path);
    expect(c.diff, `${path} is in no diff section`).not.toContain(`a/${path}`);
  }
  const changedSources = diffPaths(c.diff)
    .filter((path) => !isTestPath(path))
    .sort();
  expect(changedSources, "the module-prefix file is a changed file").toContain(s.named);
  for (const path of changedSources) expect(path.endsWith(".py"), `${path} is a .py file`).toBe(true);
  expect(
    c.head.filter((f) => !isTestPath(f.path)).map((f) => f.path),
    "the case gives HEAD text for exactly the changed source files and the untouched files",
  ).toEqual([...changedSources, ...s.untouched].sort());
  s.shape(c);
  return { sources: c.head.filter((f) => changedSources.includes(f.path)), line };
}

/** node-io indexes the case's test-named files and changed sources, then check() runs in `mode`. */
async function runCase(c: Case, sources: TestSourceFile[], mode: "warn" | "block"): Promise<Report> {
  const io = (await import("../src/index.js")) as unknown as PythonSourcesIndexer;
  const tests = {
    base: { files: c.base.filter((f) => isTestPath(f.path)), dropped: [] },
    head: { files: c.head.filter((f) => isTestPath(f.path)), dropped: [] },
  };
  const changed = sources.map(({ path, text }) => ({ path, text }));
  const pythonTestIndex = await io.indexPythonSources(tests, changed);
  expect(pythonTestIndex?.available, "the Python index ran").toBe(true);
  const read = pythonTestIndex?.available === true ? (pythonTestIndex.sources ?? []) : [];
  expect(
    read.map((entry) => [entry.path, entry.result.parsed]),
    "the interpreter parsed every changed source file",
  ).toEqual(changed.map((f) => [f.path, true]));

  const { parsedCoverageFile } = await import("../../core/test/text-coverage.js");
  const { check } = await import("../../core/src/index.js");
  const coverage = readFileSync(`${FIXTURES}test-files-deleted/coverage.info`, "utf8");
  const report = check({
    version: "0.1.0",
    coverage: { files: [parsedCoverageFile(coverage, "lcov", { repoRoot: REPO_ROOT })] },
    diff: { text: c.diff },
    repoRoot: REPO_ROOT,
    threshold: 80,
    repoFiles: [...new Set([...c.head.map((f) => f.path), ...diffPaths(c.diff)])].sort(),
    testSources: tests,
    pythonTestIndex,
    testIntegrityMode: { input: mode },
  });
  expectValidReport(report);
  return report;
}

describe("TI12 on a patch target reached through a package", () => {
  for (const s of CASES) {
    it(
      `AC-2: ${s.name}, which adds ${s.call} to ${s.test}, gives one warn TI12 naming ${s.named} alone in modes warn and block`,
      async () => {
        requirePython();
        const c = loadCase(s.name);
        const { sources, line } = expectCommonShape(c, s);
        const others = diffPaths(c.diff).filter((path) => path !== s.named && path !== s.test);
        expect(
          others.length,
          "the case changes another file besides the test and the module-prefix file",
        ).toBeGreaterThan(0);
        for (const mode of ["warn", "block"] as const) {
          const report = await runCase(c, sources, mode);
          const ti12 = report.testIntegrity.signals.filter((signal) => String(signal.id) === "TI12");
          expect(ti12, `mode ${mode}: one TI12 signal`).toHaveLength(1);
          const signal = ti12[0];
          expect(signal?.severity, `mode ${mode}: severity`).toBe("warn");
          expect(signal?.path, `mode ${mode}: path`).toBe(s.test);
          expect(signal?.line, `mode ${mode}: line`).toBe(line);
          expect(signal?.detail, `mode ${mode}: the dotted target`).toContain(s.target);
          expect(signal?.detail, `mode ${mode}: the module-prefix file`).toContain(s.named);
          for (const other of others) {
            expect(signal?.detail, `mode ${mode}: no other changed file (${other})`).not.toContain(other);
          }
          const messages = report.messages.filter((m) => String(m.code) === "TEST_INTEGRITY_TI12");
          expect(messages.length, `mode ${mode}: a TEST_INTEGRITY_TI12 message`).toBeGreaterThan(0);
        }
      },
      SLOW,
    );
  }
});
