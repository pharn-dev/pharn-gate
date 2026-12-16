import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { PythonSourceFile, PythonTestIndex, Report, TestSources } from "@pharn-guard/core";
import { describe, expect, it } from "vitest";
import { expectValidReport } from "../../core/test/schema.js";

// CORE-643, AC-10 and AC-11: a Python mock that reaches a changed definition through import bindings counts, and the
// finding names the file that holds the patched definition. indexPythonSources and check() are loaded inside each
// test body: the AC tests are written before the build adds the changed-source index, so nothing the build adds may
// run while this file loads. Each case is built here: the changed source files at HEAD, tests/test_mod.py at base and
// head, and a diff text that check() parses itself. The real interpreter runs; with no python3 of 3.9 or newer on PATH
// every test fails with that reason, and none is skipped.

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

/** The SPEC's example `pkg/near.py` at HEAD. */
const NEAR = [
  "def far():",
  "    return 0",
  "",
  "",
  "class Near:",
  "    def go(self):",
  "        return 1",
  "",
  "    def stop(self):",
  "        return 2",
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

describe("TI12 on Python mocks that reach a changed definition through import bindings", () => {
  it(
    "AC-10: through from .near import Near, only a mock of the edited method or of its class counts, and a package import of the changed module counts; each finding names the file its module prefix names (pkg/mod.py, pkg/near.py)",
    async () => {
      const changed = [editLine("pkg/mod.py", MOD, 14), editLine("pkg/near.py", NEAR, 7)];
      const stop = mocker("pkg.mod.Near.stop");
      expectNoTi12(await exampleRun({ added: [stop], changed, untouched: ["pkg/other.py"] }), stop.target);

      for (const call of [mocker("pkg.mod.Near.go"), mocker("pkg.mod.Near")]) {
        const report = await exampleRun({ added: [call], changed, untouched: ["pkg/other.py"] });
        expectOneTi12(
          report,
          call.target,
          addedLine(0),
          [named(call), "pkg/mod.py"],
          ["pkg/near.py", "pkg/__init__.py"],
        );
      }

      const init = editLine("pkg/__init__.py", ["from . import near", 'VERSION = "2"'], 2);
      const near = mocker("pkg.near");
      const report = await exampleRun({
        added: [near],
        changed: [editLine("pkg/near.py", NEAR, 7), init],
        untouched: ["pkg/mod.py", "pkg/other.py"],
      });
      expectOneTi12(
        report,
        "pkg.near through from . import near",
        addedLine(0),
        [named(near), "pkg/__init__.py"],
        ["pkg/mod.py", "pkg/near.py"],
      );
    },
    SLOW,
  );

  it(
    "AC-11: three import bindings are followed from pkg/a.py to the class X of pkg/d.py, whose edited method go counts (the finding names pkg/a.py, its module prefix) and stop does not",
    async () => {
      const relay = (path: string, from: string) => editLine(path, [`from .${from} import X`, "VALUE = 1"], 2);
      const d = ["class X:", "    def go(self):", "        return 1", "", "    def stop(self):", "        return 2"];
      const changed = [
        relay("pkg/a.py", "b"),
        relay("pkg/b.py", "c"),
        relay("pkg/c.py", "d"),
        editLine("pkg/d.py", d, 3),
      ];

      const stop = mocker("pkg.a.X.stop");
      expectNoTi12(await exampleRun({ added: [stop], changed }), stop.target);

      const go = mocker("pkg.a.X.go");
      expectOneTi12(
        await exampleRun({ added: [go], changed }),
        go.target,
        addedLine(0),
        [named(go), "pkg/a.py"],
        ["pkg/d.py"],
      );
    },
    SLOW,
  );
});
