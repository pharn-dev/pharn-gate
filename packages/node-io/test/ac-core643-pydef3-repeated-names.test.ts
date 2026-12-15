import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { PythonSourceFile, PythonTestIndex, Report, TestSources } from "@pharn-guard/core";
import { describe, expect, it } from "vitest";
import { expectValidReport } from "../../core/test/schema.js";

// CORE-643, AC-15, AC-16 and AC-17: names defined more than once, names bound again, and names a plain JavaScript
// object inherits. indexPythonSources and check() are loaded inside each test body: the AC tests are written before
// the build adds the changed-source index, so nothing the build adds may run while this file loads. Each case is built
// here: the changed source file at HEAD, tests/test_mod.py at base and head, and a diff text that check() parses
// itself. The real interpreter runs; with no python3 of 3.9 or newer on PATH every test fails with that reason, and
// none is skipped.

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

/**
 * `pkg/cfg.py` (AC-15): a function `helper` (lines 1-2) and a class `Cfg` whose body defines a getter `value`
 * (7-8), its setter `value` (11-12), and two methods `load` (14-15 and 17-18).
 */
const CFG = [
  "def helper():",
  "    return 0",
  "",
  "",
  "class Cfg:",
  "    @property",
  "    def value(self):",
  "        return self._value",
  "",
  "    @value.setter",
  "    def value(self, v):",
  "        self._value = v",
  "",
  "    def load(self):",
  "        return 1",
  "",
  "    def load(self):",
  "        return 2",
];

/**
 * `pkg/dup.py` (AC-16): `from .near import far` (line 1), a function `_far_v2` (4-5), `far = _far_v2` (8), a
 * top-level `helper` (11-12), a second `helper` under `if` (16-17), a top-level `total` (20-21) and a second `total`
 * under `try` (25-26).
 */
const DUP = [
  "from .near import far",
  "",
  "",
  "def _far_v2():",
  "    return 2",
  "",
  "",
  "far = _far_v2",
  "",
  "",
  "def helper():",
  "    return 1",
  "",
  "",
  "if True:",
  "    def helper():",
  "        return 2",
  "",
  "",
  "def total():",
  "    return 1",
  "",
  "",
  "try:",
  "    def total():",
  "        return 2",
  "except ImportError:",
  "    pass",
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

/** One mock call: its callee and its dotted target. */
interface Call {
  callee: string;
  target: string;
}
const callLine = (c: Call) => `    ${c.callee}("${c.target}")`;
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

interface Example {
  /** Calls the head test adds after the base text, in order. */
  added: Call[];
  /** The changed source files. */
  changed: Changed[];
  /** Tracked files the change leaves untouched. */
  untouched?: string[];
}

/** The 1-based line of the `index`th added call in the head test. */
const addedLine = (index: number) => TEST_BASE.length + index + 1;

/** node-io's entry point for the Python index of the test files and the changed source files (AC-TESTS.md). */
interface PythonSourcesIndexer {
  indexPythonSources(tests: TestSources, changed: readonly PythonSourceFile[]): Promise<PythonTestIndex | undefined>;
}

/** The example run: node-io indexes the test file and the changed sources, then check() runs in mode block. */
async function exampleRun(e: Example): Promise<Report> {
  requirePython();
  const io = (await import("../src/index.js")) as unknown as PythonSourcesIndexer;
  const baseLines = [...TEST_BASE];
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
const ti12Messages = (report: Report) => report.messages.filter((m) => m.code === "TEST_INTEGRITY_TI12");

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

/** No TI12 signal and no TI12 message. */
function expectNoTi12(report: Report, where: string): void {
  expect.soft(ti12Of(report), `${where}: no TI12 signal`).toEqual([]);
  expect.soft(ti12Messages(report), `${where}: no TI12 message`).toEqual([]);
}

/** The JavaScript object property names AC-17 patches: valid Python identifiers a plain object inherits. */
const INHERITED = ["constructor", "toString", "__proto__", "hasOwnProperty"];

describe("TI12 on Python names defined more than once, bound again, or named like a JavaScript object property", () => {
  it(
    "AC-15: a class member defined twice counts when either definition holds the changed line",
    async () => {
      const variants: Array<{ line: number; calls: [Call, Call] }> = [
        { line: 12, calls: [mocker("pkg.cfg.helper"), mocker("pkg.cfg.Cfg.value")] },
        { line: 15, calls: [mocker("pkg.cfg.helper"), mocker("pkg.cfg.Cfg.load")] },
        { line: 18, calls: [mocker("pkg.cfg.helper"), mocker("pkg.cfg.Cfg.load")] },
      ];
      for (const { line, calls } of variants) {
        const [, second] = calls;
        const report = await exampleRun({ added: calls, changed: [editLine("pkg/cfg.py", CFG, line)] });
        expectOneTi12(
          report,
          `line ${line}, ${second.target}`,
          addedLine(1),
          [named(second), "pkg/cfg.py"],
          ["pkg.cfg.helper"],
        );
      }
      const four = await exampleRun({
        added: [mocker("pkg.cfg.Cfg.value"), mocker("pkg.cfg.Cfg.load")],
        changed: [editLine("pkg/cfg.py", CFG, 2)],
      });
      expectNoTi12(four, "line 2, the body of helper");
    },
    SLOW,
  );

  it(
    "AC-16: a name bound again at top level, under a conditional or under try counts, and a run of two such mocks gives one finding at the first call",
    async () => {
      const untouched = ["pkg/near.py"];
      const variants: Array<{ line: number; target: string }> = [
        { line: 5, target: "pkg.dup.far" },
        { line: 17, target: "pkg.dup.helper" },
        { line: 26, target: "pkg.dup.total" },
      ];
      for (const { line, target } of variants) {
        const call = mocker(target);
        const report = await exampleRun({
          added: [call],
          changed: [editLine("pkg/dup.py", DUP, line)],
          untouched,
        });
        expectOneTi12(report, `line ${line}, ${target}`, addedLine(0), [named(call), "pkg/dup.py"], []);
      }
      const far = mocker("pkg.dup.far");
      const four = await exampleRun({
        added: [far, mocker("pkg.dup.helper")],
        changed: [editLine("pkg/dup.py", DUP, 12)],
        untouched,
      });
      expectOneTi12(four, "line 12, far then helper", addedLine(0), [named(far), "pkg/dup.py"], ["pkg.dup.helper"]);
    },
    SLOW,
  );

  it(
    "AC-17: constructor, toString, __proto__ and hasOwnProperty are names like any other, at top level and as members of a class with a base (reported) and of one without (not)",
    async () => {
      for (const name of INHERITED) {
        const second = mocker(`pkg.mod.${name}`);
        const report = await exampleRun({
          added: [mocker("pkg.mod.helper"), second],
          changed: [editLine("pkg/mod.py", MOD, 14)],
        });
        expectOneTi12(report, second.target, addedLine(1), [second.target, "pkg/mod.py"], ["pkg.mod.helper"]);
      }
      // Round 2 (S2): Installer(Base) does not define these names, so each may be inherited and is reported.
      for (const name of INHERITED) {
        const target = `pkg.mod.Installer.${name}`;
        const call = mocker(target);
        const report = await exampleRun({ added: [call], changed: [editLine("pkg/mod.py", MOD, 30)] });
        expectOneTi12(report, target, addedLine(0), [named(call), "pkg/mod.py"], []);
      }
      // Base has no base class and no changed line outside its methods: the same four names give no finding.
      for (const name of INHERITED) {
        const target = `pkg.mod.Base.${name}`;
        const report = await exampleRun({ added: [mocker(target)], changed: [editLine("pkg/mod.py", MOD, 30)] });
        expectNoTi12(report, target);
      }
    },
    SLOW,
  );
});
