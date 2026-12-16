import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type {
  PythonSourceFile,
  PythonSpawnResult,
  PythonTestIndex,
  Report,
  TestSourceFile,
  TestSources,
} from "@pharn-guard/core";
import { describe, expect, it } from "vitest";
import { expectValidReport } from "../../core/test/schema.js";

// CORE-643 round 2, AC-3: two new fixture cases under fixtures/test-integrity/TI12/, each a Python test file that
// existed at the merge base and gains one patch call, give exactly one warn TI12 naming pkg/mod.py in modes warn and
// block. In each the patched name's own definition holds no changed line, and the only changed line binds the name
// again from elsewhere: a function that declares it `global`, or a module-level assignment to an attribute chain. And
// core checks the Python index's output for a changed source strictly: the complete form of one source entry holding
// one class is an available run, and the same form with one field left out or of the wrong type is `bad-output`.
// indexPythonSources, check() and pythonRunOutcome are loaded inside each test body. The fixtures are written by the
// build, so each fixture test first checks that the case's diff and text hold what AC-3 describes, and that the real
// interpreter parsed every changed source file (an unread source would warn for another reason). The real interpreter
// runs; with no python3 of 3.9 or newer on PATH every fixture test fails with that reason, and none is skipped.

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

/** The 1-based numbers of the lines within `range` (the whole file when absent) that `pattern` matches. */
function linesMatching(lines: readonly string[], pattern: RegExp, range?: [number, number]): number[] {
  const [first, last] = range ?? [1, lines.length];
  const out: number[] = [];
  for (let n = first; n <= last; n++) if (pattern.test(lines[n - 1] as string)) out.push(n);
  return out;
}

/** The block of the one line within `range` that `pattern` matches. */
function oneBlock(lines: readonly string[], pattern: RegExp, what: string, range?: [number, number]): [number, number] {
  const at = linesMatching(lines, pattern, range);
  if (at.length !== 1) throw new Error(`expected one ${what}, found ${at.length}`);
  return blockAt(lines, at[0] as number);
}

const inside = (line: number, [first, last]: [number, number]) => line >= first && line <= last;

/** The `def` (or `async def`) header of `name` at exactly `indent` spaces. */
const defAt = (indent: number, name: string) => new RegExp(`^ {${indent}}(?:async\\s+)?def\\s+${name}\\s*\\(`);

interface Spec {
  name: string;
  test: string;
  /** The added call, as the head test file spells it. */
  call: string;
  /** The call's dotted target. */
  target: string;
  /** The changed file the target's module prefix names. */
  named: string;
  /** The case-specific shape AC-3 describes. */
  shape: (c: Case) => void;
}

/** The HEAD lines of pkg/mod.py and its one changed line; the file is modified and has exactly one changed line. */
function modWithOneChange(c: Case): { lines: string[]; only: number } {
  expect(modifiedInDiff(c.diff, "pkg/mod.py"), "pkg/mod.py is modified").toBe(true);
  const changed = changedLines(c.diff, "pkg/mod.py");
  expect(changed, "pkg/mod.py has exactly one changed line").toHaveLength(1);
  return { lines: linesOf(textAt(c.head, "pkg/mod.py", "head")), only: changed[0] as number };
}

const CASES: readonly Spec[] = [
  {
    name: "warn-py-global-rebound",
    test: "tests/test_mod.py",
    call: 'patch("pkg.mod.price")',
    target: "pkg.mod.price",
    named: "pkg/mod.py",
    shape: (c) => {
      const { lines, only } = modWithOneChange(c);
      const price = oneBlock(lines, defAt(0, "price"), "top-level def price");
      expect(inside(only, price), "def price holds no changed line").toBe(false);
      const useFast = oneBlock(lines, defAt(0, "use_fast"), "top-level def use_fast");
      const declared = linesMatching(lines, /^\s+global\s+price\s*$/, useFast);
      expect(declared, "the body of use_fast declares global price once").toHaveLength(1);
      const assigned = linesMatching(lines, /^\s+price = fast_price\s*$/, useFast);
      expect(assigned, "the body of use_fast holds price = fast_price once").toHaveLength(1);
      expect(assigned[0] as number, "price = fast_price comes after global price").toBeGreaterThan(
        declared[0] as number,
      );
      expect(only, "price = fast_price is the only changed line of pkg/mod.py").toBe(assigned[0]);
    },
  },
  {
    name: "warn-py-attribute-assign",
    test: "tests/test_mod.py",
    call: 'patch("pkg.mod.Client.get")',
    target: "pkg.mod.Client.get",
    named: "pkg/mod.py",
    shape: (c) => {
      const { lines, only } = modWithOneChange(c);
      const cls = oneBlock(lines, /^class\s+Client\s*:/, "top-level class Client:");
      const get = oneBlock(lines, defAt(4, "get"), "def get in class Client", cls);
      expect(inside(only, get), "def get holds no changed line").toBe(false);
      const assign = linesMatching(lines, /^Client\.get = traced\(Client\.get\)\s*$/);
      expect(assign, "the module holds Client.get = traced(Client.get) once, at top level").toHaveLength(1);
      expect(assign[0] as number, "the assignment comes after class Client").toBeGreaterThan(cls[1]);
      expect(only, "the assignment is the only changed line of pkg/mod.py").toBe(assign[0]);
    },
  },
];

/** node-io's entry point for the Python index of the test files and the changed source files (AC-TESTS.md). */
interface PythonSourcesIndexer {
  indexPythonSources(tests: TestSources, changed: readonly PythonSourceFile[]): Promise<PythonTestIndex | undefined>;
}

/**
 * The case holds what AC-3 describes for every case: the test file existed at base and is modified, and gains the call
 * once; every changed source file other than the test file is a `.py` file whose HEAD text the case gives. Returns the
 * changed source files and the line of the added call.
 */
function expectCommonShape(c: Case, s: Spec): { sources: TestSourceFile[]; line: number } {
  expect(modifiedInDiff(c.diff, s.test), `${s.test} is modified, not added`).toBe(true);
  const base = textAt(c.base, s.test, "base");
  const head = textAt(c.head, s.test, "head");
  expect(occurrences(base, s.call), `${s.call} not at base`).toBe(0);
  expect(occurrences(head, s.call), `${s.call} added once at head`).toBe(1);
  const line = linesOf(head).findIndex((text) => text.includes(s.call)) + 1;
  expect(changedLines(c.diff, s.test), "the call's line is a changed line of the test file").toContain(line);

  const changedSources = diffPaths(c.diff)
    .filter((path) => !isTestPath(path))
    .sort();
  expect(changedSources, "the module-prefix file is a changed file").toContain(s.named);
  for (const path of changedSources) expect(path.endsWith(".py"), `${path} is a .py file`).toBe(true);
  const sources = c.head.filter((f) => !isTestPath(f.path));
  expect(
    sources.map((f) => f.path),
    "the case gives HEAD text for exactly the changed source files",
  ).toEqual(changedSources);
  s.shape(c);
  return { sources, line };
}

/** node-io indexes the case's test files and changed sources, then check() runs in `mode`. */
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

describe("TI12 on a module-level name bound again from a function or through an attribute", () => {
  for (const s of CASES) {
    it(
      `AC-3: ${s.name}, which adds ${s.call} to ${s.test}, gives one warn TI12 naming ${s.named} in modes warn and block`,
      async () => {
        requirePython();
        const c = loadCase(s.name);
        const { sources, line } = expectCommonShape(c, s);
        for (const mode of ["warn", "block"] as const) {
          const report = await runCase(c, sources, mode);
          const ti12 = report.testIntegrity.signals.filter((signal) => String(signal.id) === "TI12");
          expect(ti12, `mode ${mode}: one TI12 signal`).toHaveLength(1);
          const signal = ti12[0];
          expect(signal?.severity, `mode ${mode}: severity`).toBe("warn");
          expect(signal?.path, `mode ${mode}: path`).toBe(s.test);
          expect(signal?.line, `mode ${mode}: line`).toBe(line);
          expect(signal?.detail, `mode ${mode}: the dotted target`).toContain(s.target);
          expect(signal?.detail, `mode ${mode}: the changed file`).toContain(s.named);
          const messages = report.messages.filter((m) => String(m.code) === "TEST_INTEGRITY_TI12");
          expect(messages.length, `mode ${mode}: a TEST_INTEGRITY_TI12 message`).toBeGreaterThan(0);
        }
      },
      SLOW,
    );
  }
});

const spawned = (stdout: string): PythonSpawnResult => ({
  errorCode: null,
  timedOut: false,
  exitCode: 0,
  stdout,
  stderr: "",
});

/**
 * The complete output for one changed source file holding one class, with every field the index gives for a parsed
 * source: the class has a base, its body binds `timeout` by an assignment, the module binds `VERSION` again and assigns
 * the attribute chain `Client.get`.
 */
const completeEntry = () => ({
  id: 0,
  parsed: true,
  defs: [{ name: "Client", kind: "class", line: 3, endLine: 8, parent: null, hasBases: true, rebound: ["timeout"] }],
  binds: [],
  star: false,
  rebound: ["VERSION"],
  reboundAttrs: ["Client.get"],
});

type Entry = ReturnType<typeof completeEntry>;
type ClassDef = Entry["defs"][number];

/** The complete entry with its one class definition changed by `edit`. */
const withClass = (edit: (def: Partial<Record<keyof ClassDef, unknown>>) => void): Record<string, unknown> => {
  const entry = completeEntry();
  const def: Partial<Record<keyof ClassDef, unknown>> = { ...entry.defs[0] };
  edit(def);
  return { ...entry, defs: [def] };
};

/** The complete entry with the source-level key `key` left out. */
const without = (key: keyof Entry): Record<string, unknown> => {
  const entry: Partial<Entry> = completeEntry();
  delete entry[key];
  return entry;
};

describe("core's check of the Python index's output for a changed source", () => {
  it("AC-3: the complete form of one source entry holding one class is an available run with the source parsed, and each form with one field left out or of the wrong type is bad-output", async () => {
    const { pythonRunOutcome } = await import("../../core/src/index.js");
    const read = (entry: Record<string, unknown>) =>
      pythonRunOutcome(spawned(JSON.stringify([entry])), 0, "python3", 1);

    const complete = read(completeEntry());
    expect(complete.available, "the complete form is an available run").toBe(true);
    const sources = complete.available ? (complete.sources ?? []) : [];
    expect(sources, "one result for the one source").toHaveLength(1);
    expect(sources[0]?.parsed, "the source entry is parsed").toBe(true);

    const malformed: [string, Record<string, unknown>][] = [
      ["the module's rebound list left out", without("rebound")],
      ["the module's reboundAttrs list left out", without("reboundAttrs")],
      [
        "the class's hasBases flag left out",
        withClass((def) => {
          delete def.hasBases;
        }),
      ],
      [
        "the class's rebound list left out",
        withClass((def) => {
          delete def.rebound;
        }),
      ],
      [
        "the class's hasBases flag given as the number 1",
        withClass((def) => {
          def.hasBases = 1;
        }),
      ],
    ];
    for (const [form, entry] of malformed) {
      expect(read(entry), form).toMatchObject({ available: false, reason: "bad-output" });
    }
  });
});
