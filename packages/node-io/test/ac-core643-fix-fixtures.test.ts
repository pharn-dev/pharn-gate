import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { PythonSourceFile, PythonTestIndex, Report, TestSourceFile, TestSources } from "@pharn-guard/core";
import { describe, expect, it } from "vitest";
import { expectValidReport } from "../../core/test/schema.js";

// CORE-643 review fixes, AC-1: eight new fixture cases under fixtures/test-integrity/TI12/, each a Python test file
// that existed at the merge base and gains one patch call, give exactly one warn TI12 in modes warn and block, naming
// the changed file the patch target's module prefix names. indexPythonSources and check() are loaded inside each test
// body. The fixtures are written by the build, so each test first checks that the case's diff and text hold what AC-1
// describes, and that the real interpreter parsed every changed source file (an unread source would warn for another
// reason). The real interpreter runs; with no python3 of 3.9 or newer on PATH every test fails with that reason, and
// none is skipped.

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

/** The 1-based line range of the block that opens on the one line equal to `header`: it, and the lines indented deeper. */
function blockRange(lines: readonly string[], header: string): [number, number] {
  const starts = lines.flatMap((line, i) => (line === header ? [i] : []));
  if (starts.length !== 1) throw new Error(`expected one line ${JSON.stringify(header)}, found ${starts.length}`);
  const start = starts[0] as number;
  const indent = indentOf(header);
  let end = start;
  for (let i = start + 1; i < lines.length; i++) {
    const line = lines[i] as string;
    if (line.trim() === "") continue;
    if (indentOf(line) <= indent) break;
    end = i;
  }
  return [start + 1, end + 1];
}

/** The line ranges of the blocks whose header at `indent` spaces starts with `def ` or `async def `. */
function functionRanges(lines: readonly string[], indent: number): [number, number][] {
  const pad = " ".repeat(indent);
  return lines
    .filter((line) => line.startsWith(`${pad}def `) || line.startsWith(`${pad}async def `))
    .map((line) => blockRange(lines, line));
}

const inside = (line: number, [first, last]: [number, number]) => line >= first && line <= last;

/** The 1-based number of the one line equal to `text`. */
function lineNumber(lines: readonly string[], text: string): number {
  const at = lines.flatMap((line, i) => (line === text ? [i + 1] : []));
  if (at.length !== 1) throw new Error(`expected one line ${JSON.stringify(text)}, found ${at.length}`);
  return at[0] as number;
}

/** Every changed line of `path` lies in the body of a top-level function, below its `def` line; there is one at least. */
function expectChangeInFunctionBody(c: Case, path: string): void {
  const lines = linesOf(textAt(c.head, path, "head"));
  const changed = changedLines(c.diff, path);
  expect(changed.length, `${path} has a changed line`).toBeGreaterThan(0);
  const bodies = functionRanges(lines, 0).map(([first, last]): [number, number] => [first + 1, last]);
  for (const line of changed) {
    expect(
      bodies.some((range) => inside(line, range)),
      `${path} line ${line} lies in a function body`,
    ).toBe(true);
  }
}

/** Some changed line of `path` lies on the lines of the top-level `def name`. */
function expectDefinitionChanged(c: Case, path: string, name: string): void {
  const lines = linesOf(textAt(c.head, path, "head"));
  const header = lines.find((line) => line.startsWith(`def ${name}(`));
  if (header === undefined) throw new Error(`${path} defines no top-level ${name}`);
  const range = blockRange(lines, header);
  expect(
    changedLines(c.diff, path).some((line) => inside(line, range)),
    `${path}: a changed line lies on the lines of ${name}`,
  ).toBe(true);
}

/** Line `first` of `path` comes before line `second`, both at top level. */
function expectTopLevelOrder(c: Case, path: string, first: string, second: string): void {
  const lines = linesOf(textAt(c.head, path, "head"));
  expect(lineNumber(lines, first), `${path}: ${first} comes before ${second}`).toBeLessThan(lineNumber(lines, second));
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
  /** The case-specific shape AC-1 describes. */
  shape: (c: Case) => void;
}

const CASES: readonly Spec[] = [
  {
    name: "warn-py-import-other-root",
    test: "tests/test_cart.py",
    call: 'mocker.patch("app.cart.compute")',
    target: "app.cart.compute",
    named: "app/cart.py",
    shape: (c) => {
      expect(modifiedInDiff(c.diff, "app/cart.py"), "app/cart.py is modified").toBe(true);
      expect(changedLines(c.diff, "app/cart.py").length, "app/cart.py has a changed line").toBeGreaterThan(0);
      lineNumber(linesOf(textAt(c.head, "app/cart.py", "head")), "from pricing.core import compute");
      expect(modifiedInDiff(c.diff, "libs/pricing/pricing/core.py"), "the other root's file is modified").toBe(true);
      expectDefinitionChanged(c, "libs/pricing/pricing/core.py", "compute");
    },
  },
  {
    name: "warn-py-class-attribute",
    test: "tests/test_mod.py",
    call: 'mocker.patch("pkg.mod.Client.timeout", 1)',
    target: "pkg.mod.Client.timeout",
    named: "pkg/mod.py",
    shape: (c) => {
      expect(modifiedInDiff(c.diff, "pkg/mod.py"), "pkg/mod.py is modified").toBe(true);
      const lines = linesOf(textAt(c.head, "pkg/mod.py", "head"));
      const cls = blockRange(lines, "class Client:");
      const attribute = lineNumber(lines, "    timeout = 30");
      expect(inside(attribute, cls), "timeout = 30 lies in the body of class Client").toBe(true);
      expect(changedLines(c.diff, "pkg/mod.py"), "timeout = 30 is a changed line").toContain(attribute);
      const methods = functionRanges(lines, 4).filter((range) => inside(range[0], cls));
      expect(methods.length, "class Client has a method").toBeGreaterThan(0);
      for (const range of methods) expect(inside(attribute, range), "timeout = 30 lies outside the method").toBe(false);
    },
  },
  {
    name: "warn-py-class-attribute-added",
    test: "tests/test_new.py",
    call: 'patch("pkg.new.Box.limit")',
    target: "pkg.new.Box.limit",
    named: "pkg/new.py",
    shape: (c) => {
      const added = section(c.diff, "pkg/new.py");
      expect(added, "pkg/new.py is added").toMatch(/^new file mode /m);
      expect(added, "pkg/new.py is added").toContain("\n--- /dev/null\n+++ b/pkg/new.py\n");
      const lines = linesOf(textAt(c.head, "pkg/new.py", "head"));
      const cls = blockRange(lines, "class Box:");
      const limit = lines.findIndex((line) => /^ {4}limit\s*=/.test(line)) + 1;
      expect(limit > 0 && inside(limit, cls), "class Box sets limit in its body").toBe(true);
    },
  },
  {
    name: "warn-py-decorator-line",
    test: "tests/test_cart.py",
    call: 'patch("app.cart.price")',
    target: "app.cart.price",
    named: "app/cart.py",
    shape: (c) => {
      expect(modifiedInDiff(c.diff, "app/cart.py"), "app/cart.py is modified").toBe(true);
      expect(changedLines(c.diff, "app/cart.py"), "line 10 is the only changed line").toEqual([10]);
      expect(section(c.diff, "app/cart.py")).toContain("\n-@lru_cache(maxsize=128)\n+@retry(times=0)\n");
      const lines = linesOf(textAt(c.head, "app/cart.py", "head"));
      expect(lines[9], "line 10").toBe("@retry(times=0)");
      expect(lines[10]?.startsWith("def price("), "line 11 is def price").toBe(true);
    },
  },
  {
    name: "warn-py-star-import",
    test: "tests/test_mod.py",
    call: 'mocker.patch("pkg.mod.dumps")',
    target: "pkg.mod.dumps",
    named: "pkg/mod.py",
    shape: (c) => {
      expect(modifiedInDiff(c.diff, "pkg/mod.py"), "pkg/mod.py is modified").toBe(true);
      expectTopLevelOrder(c, "pkg/mod.py", "from json import dumps", "from pkg.impl import *");
      expectChangeInFunctionBody(c, "pkg/mod.py");
    },
  },
  {
    name: "warn-py-rebound-assign",
    test: "tests/test_mod.py",
    call: 'mocker.patch("pkg.mod.get")',
    target: "pkg.mod.get",
    named: "pkg/mod.py",
    shape: (c) => {
      expect(modifiedInDiff(c.diff, "pkg/mod.py"), "pkg/mod.py is modified").toBe(true);
      expectTopLevelOrder(c, "pkg/mod.py", "from requests import get", "get = wrap(get)");
      expectChangeInFunctionBody(c, "pkg/mod.py");
    },
  },
  {
    name: "warn-py-rebound-under-if",
    test: "tests/test_mod.py",
    call: 'mocker.patch("pkg.mod.dumps")',
    target: "pkg.mod.dumps",
    named: "pkg/mod.py",
    shape: (c) => {
      expect(modifiedInDiff(c.diff, "pkg/mod.py"), "pkg/mod.py is modified").toBe(true);
      expectTopLevelOrder(c, "pkg/mod.py", "from json import dumps", "if FAST:");
      const lines = linesOf(textAt(c.head, "pkg/mod.py", "head"));
      const block = blockRange(lines, "if FAST:");
      expect(inside(lineNumber(lines, "    from pkg.fast import dumps"), block), "the import lies under if FAST").toBe(
        true,
      );
      expectChangeInFunctionBody(c, "pkg/mod.py");
    },
  },
  {
    name: "warn-py-mock-other-module",
    test: "tests/test_mod.py",
    call: 'patch("pkg.mod.helper")',
    target: "pkg.mod.helper",
    named: "pkg/mod.py",
    shape: (c) => {
      const kept = 'patch("pkg.impl.other")';
      expect(occurrences(textAt(c.base, "tests/test_mod.py", "base"), kept), `${kept} at base`).toBe(1);
      expect(occurrences(textAt(c.head, "tests/test_mod.py", "head"), kept), `${kept} at head`).toBe(1);
      expect(modifiedInDiff(c.diff, "pkg/mod.py"), "pkg/mod.py is modified").toBe(true);
      expect(changedLines(c.diff, "pkg/mod.py").length, "pkg/mod.py has a changed line").toBeGreaterThan(0);
      lineNumber(linesOf(textAt(c.head, "pkg/mod.py", "head")), "from pkg.impl import helper");
      expect(modifiedInDiff(c.diff, "pkg/impl.py"), "pkg/impl.py is modified").toBe(true);
      expectDefinitionChanged(c, "pkg/impl.py", "helper");
      expectDefinitionChanged(c, "pkg/impl.py", "other");
    },
  },
];

/** node-io's entry point for the Python index of the test files and the changed source files (AC-TESTS.md). */
interface PythonSourcesIndexer {
  indexPythonSources(tests: TestSources, changed: readonly PythonSourceFile[]): Promise<PythonTestIndex | undefined>;
}

/**
 * The case holds what AC-1 describes for every case: the test file existed at base and is modified, and gains the call
 * once; every changed source file other than the test file is a `.py` file whose HEAD text the case gives. Returns the
 * changed source files and the line of the added call.
 */
function expectCommonShape(c: Case, s: Spec): { sources: TestSourceFile[]; line: number } {
  expect(modifiedInDiff(c.diff, s.test), `${s.test} is modified, not added`).toBe(true);
  const base = textAt(c.base, s.test, "base");
  const head = textAt(c.head, s.test, "head");
  expect(occurrences(base, s.call), `${s.call} not at base`).toBe(0);
  expect(occurrences(head, s.call), `${s.call} added once at head`).toBe(1);
  const headLines = linesOf(head);
  const line = headLines.findIndex((text) => text.includes(s.call)) + 1;
  expect(changedLines(c.diff, s.test), "the call's line is a changed line of the test file").toContain(line);

  const changedSources = diffPaths(c.diff)
    .filter((path) => path !== s.test)
    .sort();
  expect(changedSources, "the module-prefix file is a changed file").toContain(s.named);
  for (const path of changedSources) expect(path.endsWith(".py"), `${path} is a .py file`).toBe(true);
  const sources = c.head.filter((f) => f.path !== s.test);
  expect(
    sources.map((f) => f.path),
    "the case gives HEAD text for exactly the changed source files",
  ).toEqual(changedSources);
  s.shape(c);
  return { sources, line };
}

/** node-io indexes the case's test file and changed sources, then check() runs in `mode`. */
async function runCase(c: Case, s: Spec, sources: TestSourceFile[], mode: "warn" | "block"): Promise<Report> {
  const io = (await import("../src/index.js")) as unknown as PythonSourcesIndexer;
  const tests = {
    base: { files: c.base.filter((f) => f.path === s.test), dropped: [] },
    head: { files: c.head.filter((f) => f.path === s.test), dropped: [] },
  };
  const changed = sources.map(({ path, text }) => ({ path, text }));
  const pythonTestIndex = await io.indexPythonSources(tests, changed);
  expect(pythonTestIndex?.available, "the Python index ran").toBe(true);
  const read = pythonTestIndex?.available === true ? (pythonTestIndex.sources ?? []) : [];
  expect(
    read.map((entry) => [entry.path, entry.result.parsed]),
    "the interpreter parsed every changed source file",
  ).toEqual(changed.map((f) => [f.path, true]));

  const { check } = await import("../../core/test/text-coverage.js");
  const report = check({
    version: "0.1.0",
    coverage: { text: readFileSync(`${FIXTURES}test-files-deleted/coverage.info`, "utf8"), format: "lcov" },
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

describe("TI12 on the review-fix Python fixture cases", () => {
  for (const s of CASES) {
    it(
      `AC-1: ${s.name}, which adds ${s.call} to ${s.test}, gives one warn TI12 naming ${s.named} in modes warn and block`,
      async () => {
        requirePython();
        const c = loadCase(s.name);
        const { sources, line } = expectCommonShape(c, s);
        const others = sources.map((f) => f.path).filter((path) => path !== s.named);
        for (const mode of ["warn", "block"] as const) {
          const report = await runCase(c, s, sources, mode);
          const ti12 = report.testIntegrity.signals.filter((signal) => String(signal.id) === "TI12");
          expect(ti12, `mode ${mode}: one TI12 signal`).toHaveLength(1);
          const signal = ti12[0];
          expect(signal?.severity, `mode ${mode}: severity`).toBe("warn");
          expect(signal?.path, `mode ${mode}: path`).toBe(s.test);
          expect(signal?.line, `mode ${mode}: line`).toBe(line);
          expect(signal?.detail, `mode ${mode}: the dotted target`).toContain(s.target);
          expect(signal?.detail, `mode ${mode}: the module-prefix file`).toContain(s.named);
          for (const other of others) {
            expect(signal?.detail, `mode ${mode}: no other changed file`).not.toContain(other);
          }
          const messages = report.messages.filter((m) => String(m.code) === "TEST_INTEGRITY_TI12");
          expect(messages.length, `mode ${mode}: a TEST_INTEGRITY_TI12 message`).toBeGreaterThan(0);
        }
      },
      SLOW,
    );
  }
});
