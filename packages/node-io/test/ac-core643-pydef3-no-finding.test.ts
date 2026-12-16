import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { PythonSourceFile, PythonTestIndex, Report, TestSources } from "@pharn-guard/core";
import { describe, expect, it } from "vitest";
import { expectValidReport } from "../../core/test/schema.js";

// CORE-643, AC-7, AC-8, AC-9 and AC-14: Python mocks that do not patch a changed definition give no TI12.
// indexPythonSources and check() are loaded inside each test body: the AC tests are written before the build adds the
// changed-source index, so nothing the build adds may run while this file loads. Each case is the SPEC's example
// case, built here: pkg/mod.py (and pkg/__init__.py) at HEAD, tests/test_mod.py at base and head, and a diff text that
// check() parses itself; pkg/near.py and pkg/other.py are tracked and untouched. The real interpreter runs; with no
// python3 of 3.9 or newer on PATH every test fails with that reason, and none is skipped.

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

/** No TI12 signal and no TI12 message; with `compared`, the Python test file was compared too. */
function expectNoTi12(report: Report, where: string, compared = false): void {
  if (compared) expect.soft(report.testIntegrity.languages, `${where}: languages`).toEqual(["py"]);
  expect.soft(ti12Of(report), `${where}: no TI12 signal`).toEqual([]);
  expect.soft(ti12Messages(report), `${where}: no TI12 message`).toEqual([]);
}

const UNTOUCHED = ["pkg/near.py", "pkg/other.py"];

describe("TI12 on Python mocks that do not patch a changed definition", () => {
  it(
    "AC-7: with only the body of total edited, each of the five callees patching another name gives no TI12",
    async () => {
      const calls: Call[] = [
        mocker("pkg.mod.helper"),
        { callee: "mock.patch", target: "pkg.mod.helper" },
        { callee: "unittest.mock.patch", target: "pkg.mod.helper" },
        { callee: "patch", target: "pkg.mod.helper" },
        { callee: "monkeypatch.setattr", target: "pkg.mod.helper", extra: "fake" },
        mocker("pkg.mod.fetch"),
        mocker("pkg.mod.helper.cache_clear"),
        mocker("pkg.mod.Installer"),
        mocker("pkg.mod.Base.close"),
      ];
      for (const call of calls) {
        const e: Example = { added: [call], changed: [editLine("pkg/mod.py", MOD, 14)], untouched: UNTOUCHED };
        expectNoTi12(await exampleRun(e), callLine(call).trim(), true);
      }
    },
    SLOW,
  );

  it(
    "AC-8: with only the body of run edited, a member Installer(Base) may inherit or binds in its body gives one TI12 naming pkg/mod.py; the nested class, its method and an attribute of prompt give none",
    async () => {
      // Round 2 (S2, S3): `close` is not defined in Installer's body and Installer has a base class, so it may be
      // inherited; `timeout` is a class-body assignment. Both are reported, naming pkg/mod.py.
      for (const target of ["pkg.mod.Installer.close", "pkg.mod.Installer.timeout"]) {
        const e: Example = {
          added: [mocker(target)],
          changed: [editLine("pkg/mod.py", MOD, 30)],
          untouched: UNTOUCHED,
        };
        const report = await exampleRun(e);
        const ti12 = ti12Of(report);
        expect.soft(ti12, `${target}: one TI12 signal`).toHaveLength(1);
        expect.soft(ti12[0]?.detail, `${target}: names pkg/mod.py`).toContain("pkg/mod.py");
        expect.soft(ti12Messages(report).length, `${target}: a TI12 message`).toBeGreaterThan(0);
      }
      const targets = [
        "pkg.mod.Installer.Inner",
        "pkg.mod.Installer.Inner.go",
        "pkg.mod.Installer.prompt.return_value",
      ];
      for (const target of targets) {
        const e: Example = {
          added: [mocker(target)],
          changed: [editLine("pkg/mod.py", MOD, 30)],
          untouched: UNTOUCHED,
        };
        expectNoTi12(await exampleRun(e), target);
      }
    },
    SLOW,
  );

  it(
    "AC-9: names imported into pkg/mod.py from modules the change does not touch give no TI12",
    async () => {
      const targets = [
        "pkg.mod.os.replace",
        "pkg.mod.os.path.join",
        "pkg.mod.json.decoder.JSONDecoder",
        "pkg.mod.c.load",
        "pkg.mod.C",
        "pkg.mod.Thing.run",
        "pkg.mod.Near.go",
      ];
      for (const target of targets) {
        const e: Example = {
          added: [mocker(target)],
          changed: [editLine("pkg/mod.py", MOD, 14)],
          untouched: UNTOUCHED,
        };
        expectNoTi12(await exampleRun(e), target);
      }
    },
    SLOW,
  );

  it(
    "AC-14: a VERSION-only pkg/__init__.py never answers a name imported from an untouched module; a changed pkg/__init__.py that imports near now gives one TI12 naming it (pkg holds a changed file)",
    async () => {
      const versionOnly = editLine("pkg/__init__.py", ['VERSION = "2"'], 1);
      for (const target of ["pkg.mod.Thing.run", "pkg.mod.Near.go"]) {
        const e: Example = {
          added: [mocker(target)],
          changed: [editLine("pkg/mod.py", MOD, 14), versionOnly],
          untouched: UNTOUCHED,
        };
        expectNoTi12(await exampleRun(e), `${target} beside a changed pkg/__init__.py`);
      }
      const importsNear = editLine("pkg/__init__.py", ["from . import near", 'VERSION = "2"'], 2);
      const e: Example = {
        added: [mocker("pkg.near.far")],
        changed: [importsNear],
        untouched: ["pkg/mod.py", ...UNTOUCHED],
      };
      // Round 2 (S1): `pkg` holds the changed __init__.py, whose import may re-export the name, so the patch is reported.
      const report = await exampleRun(e);
      const ti12 = ti12Of(report);
      expect.soft(ti12, "pkg.near.far through from . import near: one TI12 signal").toHaveLength(1);
      expect.soft(ti12[0]?.detail, "names pkg/__init__.py").toContain("pkg/__init__.py");
    },
    SLOW,
  );
});
