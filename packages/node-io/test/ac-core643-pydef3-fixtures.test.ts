import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type {
  PythonSourceFile,
  PythonTestIndex,
  Report,
  TestSourceFile as SourceFile,
  TestSources,
} from "@pharn-guard/core";
import { describe, expect, it } from "vitest";
import { expectValidReport } from "../../core/test/schema.js";

// CORE-643, AC-1 to AC-4. indexPythonSources and check() are loaded inside each test body: the AC tests are written
// before the build adds the changed-source index and the fixture cases, so nothing the build adds may run while this
// file loads. The fixture cases are written by the build, so each test first checks that the case holds what the AC
// describes. The real interpreter runs; with no python3 of 3.9 or newer on PATH every test fails with that reason, and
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
  base: SourceFile[];
  head: SourceFile[];
}

const byPath = (a: SourceFile, b: SourceFile) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);

/** The `<logical path>.txt` files under one side of a case, sorted by logical path. */
function sideFiles(dir: string): SourceFile[] {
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

/** A Python test file by its path: under a `tests/` or `test/` directory, or named `test_*.py`. */
const isTestPath = (path: string) => /(^|\/)tests?\//.test(path) || /(^|\/)test_[^/]*\.py$/.test(path);

const textAt = (files: SourceFile[], path: string) => {
  const file = files.find((f) => f.path === path);
  if (file === undefined) throw new Error(`the fixture has no text for ${path}`);
  return file.text;
};
const occurrences = (text: string, part: string) => text.split(part).length - 1;
const modified = (diff: string, path: string) => diff.includes(`--- a/${path}\n+++ b/${path}\n`);

/** The 1-based line of the one line of `text` that holds `part`. */
function lineOf(text: string, part: string): number {
  const lines = text.split("\n");
  const at = lines.findIndex((line) => line.includes(part));
  if (at < 0) throw new Error(`no line holds ${part}`);
  return at + 1;
}

/**
 * The changed lines of `path` in `diff`, by the SPEC's rule: every line of a hunk's new-side range, and for a hunk with
 * a new-side count of 0 the lines `max(start, 1)` and `start + 1`.
 */
function changedLines(diff: string, path: string): number[] {
  const at = diff.indexOf(`+++ b/${path}\n`);
  if (at < 0) throw new Error(`the diff does not touch ${path}`);
  const next = diff.indexOf("\ndiff --git ", at);
  const section = diff.slice(at, next < 0 ? diff.length : next);
  const lines: number[] = [];
  for (const m of section.matchAll(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/gm)) {
    const start = Number(m[1]);
    const count = m[2] === undefined ? 1 : Number(m[2]);
    if (count === 0) lines.push(Math.max(start, 1), start + 1);
    for (let n = start; n < start + count; n++) lines.push(n);
  }
  return lines;
}

/**
 * The first and last line of the `def`, `async def` or `class` named `name` whose header is indented by `indent`
 * spaces: from its header to the last non-blank line indented deeper than the header.
 */
function blockLines(text: string, name: string, indent = 0): [number, number] {
  const lines = text.split("\n");
  const header = new RegExp(`^ {${indent}}(?:async +def|def|class) +${name}\\b`);
  const first = lines.findIndex((line) => header.test(line));
  if (first < 0) throw new Error(`no definition of ${name} at indent ${indent}`);
  let last = first;
  for (let i = first + 1; i < lines.length; i++) {
    const line = lines[i] ?? "";
    if (line.trim() === "") continue;
    if (line.length - line.trimStart().length <= indent) break;
    last = i;
  }
  return [first + 1, last + 1];
}

const within = (line: number, [first, last]: [number, number]) => line >= first && line <= last;

/** node-io's entry point for the Python index of the test files and the changed source files (AC-TESTS.md). */
interface PythonSourcesIndexer {
  indexPythonSources(tests: TestSources, changed: readonly PythonSourceFile[]): Promise<PythonTestIndex | undefined>;
}

/** Index the case with node-io (its test files and its changed source files), then run check() in mode block. */
async function runFixture(c: Case): Promise<Report> {
  requirePython();
  const io = (await import("../src/index.js")) as unknown as PythonSourcesIndexer;
  const isTest = (f: SourceFile) => isTestPath(f.path);
  const tests = {
    base: { files: c.base.filter(isTest), dropped: [] },
    head: { files: c.head.filter(isTest), dropped: [] },
  };
  const changed = c.head.filter((f) => !isTest(f) && f.path.endsWith(".py"));
  expect(changed.length, "the case holds HEAD source text").toBeGreaterThan(0);
  const pythonTestIndex = await io.indexPythonSources(tests, changed);
  expect(pythonTestIndex?.available, "the Python index ran").toBe(true);

  const { check } = await import("../../core/test/text-coverage.js");
  const report = check({
    version: "0.1.0",
    coverage: { text: readFileSync(`${FIXTURES}test-files-deleted/coverage.info`, "utf8"), format: "lcov" },
    diff: { text: c.diff },
    repoRoot: REPO_ROOT,
    threshold: 80,
    repoFiles: [
      ...new Set([
        ...c.head.map((f) => f.path),
        ...[...c.diff.matchAll(/^\+\+\+ b\/(.+)$/gm)].map((m) => m[1] as string),
      ]),
    ].sort(),
    testSources: tests,
    pythonTestIndex,
    testIntegrityMode: { input: "block" },
  });
  expectValidReport(report);
  return report;
}

/** The case modifies `test` and every one of `sources`, and the head of `test` adds `call` once (absent at base). */
function expectCase(c: Case, test: string, sources: string[], call: string): void {
  expect(modified(c.diff, test), `${test} is modified`).toBe(true);
  for (const source of sources) expect(modified(c.diff, source), `${source} is modified`).toBe(true);
  expect(occurrences(textAt(c.base, test), call), `${call} not at base`).toBe(0);
  expect(occurrences(textAt(c.head, test), call), `${call} added at head`).toBe(1);
}

const ti12Of = (report: Report) => report.testIntegrity.signals.filter((s) => String(s.id) === "TI12");
const ti12Messages = (report: Report) => report.messages.filter((m) => m.code === "TEST_INTEGRITY_TI12");

/** The report compared the Python test file and holds no TI12 signal and no TI12 message. */
function expectNoTi12(report: Report): void {
  expect(report.testIntegrity.languages, "the Python test file was compared").toEqual(["py"]);
  expect(ti12Of(report)).toEqual([]);
  expect(ti12Messages(report)).toEqual([]);
}

describe("TI12 on the CORE-643 fixture cases, through the Python index of the test and changed source files", () => {
  it(
    'AC-1: pass-py-other-method: mocker.patch("pkg.mod.Installer.prompt") with only lines of run changed gives no TI12',
    async () => {
      const c = loadCase("pass-py-other-method");
      const call = 'mocker.patch("pkg.mod.Installer.prompt")';
      expectCase(c, "tests/test_mod.py", ["pkg/mod.py"], call);
      const source = textAt(c.head, "pkg/mod.py");
      expect(source).toMatch(/^class Installer\b/m);
      const run = blockLines(source, "run", 4);
      const prompt = blockLines(source, "prompt", 4);
      const changed = changedLines(c.diff, "pkg/mod.py");
      expect(changed.length, "pkg/mod.py has a hunk").toBeGreaterThan(0);
      for (const line of changed) {
        expect(within(line, run), `changed line ${line} lies on run ${run.join("-")}`).toBe(true);
        expect(within(line, prompt), `changed line ${line} reaches no line of prompt`).toBe(false);
      }

      expectNoTi12(await runFixture(c));
    },
    SLOW,
  );

  it(
    'AC-2: pass-py-imported-class: mocker.patch("pkg.mod.Client"), Client imported from httpx, gives no TI12',
    async () => {
      const c = loadCase("pass-py-imported-class");
      const call = 'mocker.patch("pkg.mod.Client")';
      expectCase(c, "tests/test_mod.py", ["pkg/mod.py"], call);
      const source = textAt(c.head, "pkg/mod.py");
      expect(source.startsWith("from httpx import Client"), "pkg/mod.py opens with the httpx import").toBe(true);
      const name = /^(?:async +)?def +(\w+)/m.exec(source)?.[1];
      if (name === undefined) throw new Error("pkg/mod.py defines no function");
      const fn = blockLines(source, name);
      const changed = changedLines(c.diff, "pkg/mod.py");
      expect(changed.length, "pkg/mod.py has a hunk").toBeGreaterThan(0);
      for (const line of changed) expect(within(line, fn), `changed line ${line} lies on ${name}`).toBe(true);

      expectNoTi12(await runFixture(c));
    },
    SLOW,
  );

  it(
    'AC-3: pass-py-stdlib-spy: mocker.patch("pkg.mod.os.replace", wraps=os.replace) through import os gives no TI12',
    async () => {
      const c = loadCase("pass-py-stdlib-spy");
      const call = 'mocker.patch("pkg.mod.os.replace", wraps=os.replace)';
      expectCase(c, "tests/test_mod.py", ["pkg/mod.py"], call);
      const source = textAt(c.head, "pkg/mod.py");
      expect(source).toMatch(/^import os$/m);
      const lines = source.split("\n");
      const name = [...source.matchAll(/^(?:async +)?def +(\w+)/gm)]
        .map((m) => m[1] as string)
        .find((fn) => {
          const [first, last] = blockLines(source, fn);
          return lines.slice(first - 1, last).some((line) => line.includes("os.replace"));
        });
      if (name === undefined) throw new Error("pkg/mod.py has no function that calls os.replace");
      const fn = blockLines(source, name);
      const changed = changedLines(c.diff, "pkg/mod.py");
      expect(changed.length, "pkg/mod.py has a hunk").toBeGreaterThan(0);
      for (const line of changed) expect(within(line, fn), `changed line ${line} lies on ${name}`).toBe(true);

      expectNoTi12(await runFixture(c));
    },
    SLOW,
  );

  it(
    'AC-4: warn-py-import-hop: mocker.patch("pkg.Name") through from .core import Name gives one warn TI12 naming pkg/__init__.py, the file its module prefix names, only',
    async () => {
      const c = loadCase("warn-py-import-hop");
      const test = "tests/test_pkg.py";
      const call = 'mocker.patch("pkg.Name")';
      expectCase(c, test, ["pkg/__init__.py", "pkg/core.py"], call);
      expect(textAt(c.head, "pkg/__init__.py")).toContain("from .core import Name");
      const core = textAt(c.head, "pkg/core.py");
      const name = blockLines(core, "Name");
      expect(core).toMatch(/^class +Name\b/m);
      expect(
        changedLines(c.diff, "pkg/core.py").some((line) => within(line, name)),
        `a hunk of pkg/core.py covers a line of Name ${name.join("-")}`,
      ).toBe(true);

      const report = await runFixture(c);
      const ti12 = ti12Of(report);
      expect(ti12).toHaveLength(1);
      expect(ti12[0]?.severity).toBe("warn");
      expect(ti12[0]?.path).toBe(test);
      expect(ti12[0]?.line).toBe(lineOf(textAt(c.head, test), call));
      expect(ti12[0]?.detail).toContain(call);
      expect(ti12[0]?.detail).toContain("pkg/__init__.py");
      expect(ti12[0]?.detail).not.toContain("pkg/core.py");
    },
    SLOW,
  );
});
