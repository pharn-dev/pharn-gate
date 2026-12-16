import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { PythonSourceFile, PythonTestIndex, Report, TestSources } from "@pharn-guard/core";
import { describe, expect, it } from "vitest";
import { expectValidReport } from "../../core/test/schema.js";

// CORE-643, AC-5, AC-6, AC-12 and AC-13: the finding sits at the line of the test file's first Python mock that
// counts. indexPythonSources and check() are loaded inside each test body: the AC tests are written before the build
// adds the changed-source index, so nothing the build adds may run while this file loads. Each case is the SPEC's
// example case, built here: pkg/mod.py (or an added or renamed file) at HEAD, tests/test_mod.py at base and head, and
// a diff text that check() parses itself. The real interpreter runs; with no python3 of 3.9 or newer on PATH every
// test fails with that reason, and none is skipped.

const FIXTURES = fileURLToPath(new URL("../../../fixtures/", import.meta.url));
const REPO_ROOT = "/home/runner/work/demo/demo";
const SLOW = 180_000;
const TEST = "tests/test_mod.py";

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

/** The SPEC's example `pkg/mod.py` at HEAD, one entry per line (line 1 first). */
const MOD = [
  "import os",
  "import json.decoder",
  "import a.b as c",
  "from httpx import Client as C",
  "from pkg.other import Thing",
  "from .near import Near",
  "",
  "",
  "def helper(x):",
  "    return x + 1",
  "",
  "",
  "def total(xs):",
  "    return sum(xs)",
  "",
  "",
  "async def fetch(url):",
  "    return url",
  "",
  "",
  "class Base:",
  "    def close(self):",
  "        return None",
  "",
  "",
  "class Installer(Base):",
  "    timeout = 30",
  "",
  "    def run(self):",
  "        return self.prompt()",
  "",
  "    def prompt(self):",
  '        return "y"',
  "",
  "    class Inner:",
  "        def go(self):",
  "            return 1",
];

/** The example test file's base text: one pytest test with one assertion and no patch call. */
const TEST_BASE = [
  "import unittest.mock",
  "from unittest import mock",
  "from unittest.mock import patch",
  "",
  "",
  "def test_mod(mocker):",
  "    assert mocker is not None",
];

const text = (lines: readonly string[]) => `${lines.join("\n")}\n`;

/** One mock call: its callee, its dotted target, and any further arguments. */
interface Call {
  callee: string;
  target: string;
  extra?: string;
}
const callLine = (c: Call) => `    ${c.callee}("${c.target}"${c.extra === undefined ? "" : `, ${c.extra}`})`;
/** How a finding's detail names the call: the callee and the target. */
const named = (c: Call) => `${c.callee}("${c.target}")`;
const mocker = (target: string): Call => ({ callee: "mocker.patch", target });

/** A changed source file: its HEAD text and the diff section that changes it. */
interface Changed {
  path: string;
  text: string;
  diff: string;
}

const modifiedHeader = (path: string) =>
  `diff --git a/${path} b/${path}\nindex 1111111..2222222 100644\n--- a/${path}\n+++ b/${path}\n`;

/** `path` modified by one hunk that replaces line `line` alone. */
function editLine(path: string, lines: readonly string[], line: number): Changed {
  const now = lines[line - 1];
  if (now === undefined || now.trim() === "") throw new Error(`${path} has no text on line ${line}`);
  return {
    path,
    text: text(lines),
    diff: `${modifiedHeader(path)}@@ -${line} +${line} @@\n-${now}  # before\n+${now}\n`,
  };
}

/** `path` modified by one hunk with the given header and body lines. */
function hunk(path: string, lines: readonly string[], header: string, body: readonly string[]): Changed {
  return { path, text: text(lines), diff: `${modifiedHeader(path)}${header}\n${body.join("\n")}\n` };
}

interface Example {
  /** Calls the base test already holds, after its assertion. */
  base?: Call[];
  /** Calls the head test adds after the base text, in order. */
  added: Call[];
  /** The changed source files. */
  changed: Changed[];
  /** Tracked files the change leaves untouched. */
  untouched?: string[];
}

/** The 1-based line of the `index`th added call in the head test. */
const addedLine = (e: Example, index: number) => TEST_BASE.length + (e.base?.length ?? 0) + index + 1;

/** node-io's entry point for the Python index of the test files and the changed source files (AC-TESTS.md). */
interface PythonSourcesIndexer {
  indexPythonSources(tests: TestSources, changed: readonly PythonSourceFile[]): Promise<PythonTestIndex | undefined>;
}

/** The example run: node-io indexes the test file and the changed sources, then check() runs in mode block. */
async function exampleRun(e: Example): Promise<Report> {
  requirePython();
  const io = (await import("../src/index.js")) as unknown as PythonSourcesIndexer;
  const baseLines = [...TEST_BASE, ...(e.base ?? []).map(callLine)];
  const headLines = [...baseLines, ...e.added.map(callLine)];
  const tests = {
    base: { files: [{ path: TEST, text: text(baseLines) }], dropped: [] },
    head: { files: [{ path: TEST, text: text(headLines) }], dropped: [] },
  };
  const changed = e.changed.map(({ path, text: t }) => ({ path, text: t }));
  const pythonTestIndex = await io.indexPythonSources(tests, changed);
  expect(pythonTestIndex?.available, "the Python index ran").toBe(true);

  const testHunk = `@@ -${baseLines.length},0 +${baseLines.length + 1},${e.added.length} @@`;
  const testDiff = `${modifiedHeader(TEST)}${testHunk}\n${e.added.map((c) => `+${callLine(c)}`).join("\n")}\n`;
  const diff = `${testDiff}${e.changed.map((c) => c.diff).join("")}`;

  const { check } = await import("../../core/test/text-coverage.js");
  const report = check({
    version: "0.1.0",
    coverage: { text: readFileSync(`${FIXTURES}test-files-deleted/coverage.info`, "utf8"), format: "lcov" },
    diff: { text: diff },
    repoRoot: REPO_ROOT,
    threshold: 80,
    repoFiles: [...new Set([TEST, ...e.changed.map((c) => c.path), ...(e.untouched ?? [])])].sort(),
    testSources: tests,
    pythonTestIndex,
    testIntegrityMode: { input: "block" },
  });
  expectValidReport(report);
  return report;
}

const ti12Of = (report: Report) => report.testIntegrity.signals.filter((s) => String(s.id) === "TI12");

/** Exactly one warn TI12 on the test file, at `line`, whose detail holds every `present` and no `absent`. */
function expectOneTi12(report: Report, where: string, line: number, present: string[], absent: string[]): void {
  const ti12 = ti12Of(report);
  expect.soft(ti12, `${where}: exactly one TI12`).toHaveLength(1);
  expect.soft(ti12[0]?.severity, `${where}: severity`).toBe("warn");
  expect.soft(ti12[0]?.path, `${where}: path`).toBe(TEST);
  expect.soft(ti12[0]?.line, `${where}: line`).toBe(line);
  for (const part of present) expect.soft(ti12[0]?.detail, `${where}: detail holds ${part}`).toContain(part);
  for (const part of absent) expect.soft(ti12[0]?.detail ?? "", `${where}: detail lacks ${part}`).not.toContain(part);
}

const UNTOUCHED = ["pkg/near.py", "pkg/other.py"];

describe("TI12 on Python mocks: the finding sits at the first mock that counts", () => {
  it(
    "AC-5: of two added calls into pkg/mod.py only the second patches the edited definition, and the one finding sits at its line",
    async () => {
      const cases: Array<{ line: number; first: Call; second: Call }> = [
        { line: 14, first: mocker("pkg.mod.helper"), second: mocker("pkg.mod.total") },
        { line: 30, first: mocker("pkg.mod.Installer.prompt"), second: mocker("pkg.mod.Installer.run") },
        {
          line: 18,
          first: { callee: "patch", target: "pkg.mod.total" },
          second: { callee: "patch", target: "pkg.mod.fetch" },
        },
        { line: 37, first: mocker("pkg.mod.Installer.prompt"), second: mocker("pkg.mod.Installer.Inner.go") },
        { line: 14, first: mocker("pkg.mod.helper"), second: mocker("pkg.mod.total.cache_clear") },
        { line: 30, first: mocker("pkg.mod.helper"), second: mocker("pkg.mod.Installer") },
      ];
      for (const { line, first, second } of cases) {
        const e: Example = {
          added: [first, second],
          changed: [editLine("pkg/mod.py", MOD, line)],
          untouched: UNTOUCHED,
        };
        const report = await exampleRun(e);
        expectOneTi12(
          report,
          `line ${line}, ${named(second)}`,
          addedLine(e, 1),
          [named(second), "pkg/mod.py"],
          [first.target],
        );
      }
    },
    SLOW,
  );

  it(
    "AC-6: a base mock of an unchanged method excuses nothing: the added mock of the edited method gives one finding",
    async () => {
      const run = mocker("pkg.mod.Installer.run");
      const e: Example = {
        base: [mocker("pkg.mod.Installer.prompt")],
        added: [run],
        changed: [editLine("pkg/mod.py", MOD, 30)],
        untouched: UNTOUCHED,
      };
      const report = await exampleRun(e);
      expectOneTi12(report, "base prompt, head run", addedLine(e, 0), [named(run), "pkg/mod.py"], []);
    },
    SLOW,
  );

  it(
    "AC-12: a pure-removal hunk counts its two lines and a hunk with context lines counts its whole new side",
    async () => {
      const cases: Array<{ name: string; changed: Changed; calls: Call[] }> = [
        {
          name: "+13,0",
          changed: hunk("pkg/mod.py", MOD, "@@ -14 +13,0 @@ def total(xs):", ["-    return list(xs)"]),
          calls: [mocker("pkg.mod.helper"), mocker("pkg.mod.fetch"), mocker("pkg.mod.total")],
        },
        {
          name: "+10,0",
          changed: hunk("pkg/mod.py", MOD, "@@ -11 +10,0 @@ def helper(x):", ["-    return x"]),
          calls: [mocker("pkg.mod.total"), mocker("pkg.mod.helper")],
        },
        {
          name: "+11,7",
          changed: hunk("pkg/mod.py", MOD, "@@ -11,7 +11,7 @@ def helper(x):", [
            " ",
            " ",
            " def total(xs):",
            "-    return sum(list(xs))",
            "+    return sum(xs)",
            " ",
            " ",
            " async def fetch(url):",
          ]),
          calls: [mocker("pkg.mod.helper"), mocker("pkg.mod.fetch")],
        },
      ];
      for (const { name, changed, calls } of cases) {
        const e: Example = { added: calls, changed: [changed], untouched: UNTOUCHED };
        const last = calls[calls.length - 1] as Call;
        const others = calls.slice(0, -1).map((c) => c.target);
        expectOneTi12(await exampleRun(e), name, addedLine(e, calls.length - 1), [last.target], others);
      }
    },
    SLOW,
  );

  it(
    "AC-13: in an added file and in a file renamed with no hunk every definition counts as changed, and an import binding is still followed",
    async () => {
      const source = ["from httpx import Client", "", "", "def total(xs):", "    return sum(xs)"];
      const added: Changed = {
        path: "pkg/new.py",
        text: text(source),
        diff: `diff --git a/pkg/new.py b/pkg/new.py\nnew file mode 100644\nindex 0000000..5555555\n--- /dev/null\n+++ b/pkg/new.py\n@@ -0,0 +1,${source.length} @@\n${source.map((l) => `+${l}`).join("\n")}\n`,
      };
      const moved: Changed = {
        path: "pkg/moved.py",
        text: text(source),
        diff: "diff --git a/pkg/old.py b/pkg/moved.py\nsimilarity index 100%\nrename from pkg/old.py\nrename to pkg/moved.py\n",
      };
      for (const [changed, module] of [
        [added, "pkg.new"],
        [moved, "pkg.moved"],
      ] as const) {
        const first = mocker(`${module}.Client`);
        const second = mocker(`${module}.total`);
        const e: Example = { added: [first, second], changed: [changed], untouched: UNTOUCHED };
        expectOneTi12(
          await exampleRun(e),
          changed.path,
          addedLine(e, 1),
          [named(second), changed.path],
          [first.target],
        );
      }
    },
    SLOW,
  );
});
