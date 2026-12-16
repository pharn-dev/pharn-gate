import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import {
  PYTHON_INDEX_MAX_STDOUT_BYTES,
  type PythonSourceFile,
  type PythonSourceIndexResult,
  planPythonIndex,
  planPythonSources,
  pythonIndexStdin,
} from "@pharn-guard/core";
import { describe, expect, it } from "vitest";
import { pythonIndexFromRaw } from "../../core/src/testIndex/pythonRaw.js";
import { MAX_PYTHON_REBOUND_NAMES } from "../../core/src/testIndex/pythonTypes.js";
import { PYTHON_BOOTSTRAP, PYTHON_INDEX_SCRIPT } from "../src/pythonIndexScript.js";

// CORE-643 review fixes: the real script on the module-scope names a changed source file binds again (R4), a star import
// under a statement, and a definition's start line at its first decorator (R3), read through core's strict check. The cap
// refusal is made to fire by replacing one pinned line of the script, as py-index-sources-budgets.test.ts does. Without
// python3 3.9 or newer each test fails with that reason, none is skipped.

const PYTHON = (() => {
  const run = spawnSync("python3", ["-c", "import sys; print(sys.version_info >= (3, 9), sys.version.split()[0])"], {
    encoding: "utf8",
    timeout: 10_000,
  });
  const [ok, version] = (run.stdout ?? "").trim().split(" ");
  const minor = Number((version ?? "").split(".")[1]);
  return { ok: run.status === 0 && ok === "True", version: version ?? "", minor };
})();

const TESTS: PythonSourceFile[] = [{ path: "tests/test_a.py", text: "def test_a():\n    assert True\n" }];

/** The script with each `[from, to]` line replaced, each `from` present exactly once as a line of its own. */
function patched(replacements: [string, string][]): string {
  let script = PYTHON_INDEX_SCRIPT;
  for (const [from, to] of replacements) {
    expect(script.split(`\n${from}\n`).length - 1, `${from} is present exactly once`).toBe(1);
    script = script.replace(`\n${from}\n`, `\n${to}\n`);
  }
  return script;
}

/** One run of `script` over `sources` (each a changed file `pkg/f<i>.py`), through core's strict check. */
function run(script: string, sources: string[]): PythonSourceIndexResult[] {
  if (!PYTHON.ok) throw new Error(`this test needs python3 3.9 or newer on PATH and found ${PYTHON.version || "none"}`);
  const tests = planPythonIndex(TESTS);
  const changed = planPythonSources(
    sources.map((text, i) => ({ path: `pkg/f${i}.py`, text })),
    tests.send.length,
  );
  const stdin = pythonIndexStdin([...tests.send, ...changed.send]);
  const env: Record<string, string> = {};
  if (process.env.PATH !== undefined) env.PATH = process.env.PATH;
  const out = spawnSync("python3", ["-I", "-S", "-B", "-c", PYTHON_BOOTSTRAP, script], {
    input: stdin,
    cwd: tmpdir(),
    env,
    timeout: 60_000,
    maxBuffer: PYTHON_INDEX_MAX_STDOUT_BYTES,
  });
  expect(out.status, out.stderr.toString()).toBe(0);
  const mapped = pythonIndexFromRaw(out.stdout.toString("utf8"), tests.send.length, changed.send.length);
  expect(mapped.available, mapped.available ? "" : mapped.detail).toBe(true);
  if (!mapped.available) throw new Error("unreachable");
  return (mapped.sources ?? []).map((source) => source);
}

function parsedOne(text: string, script: string = PYTHON_INDEX_SCRIPT) {
  const [result] = run(script, [text]);
  expect(result?.parsed, JSON.stringify(result)).toBe(true);
  if (result === undefined || !result.parsed) throw new Error("not parsed");
  return result;
}

const nameLines = (text: string) => parsedOne(text).definitions.map((d) => `${d.name}:${d.line}`);

describe("the script's rebound list and star flag", () => {
  it("lists every name bound at module scope by a statement other than a top-level import, def or class, once each, in source order", () => {
    const result = parsedOne(
      [
        "import os",
        "from pkg import a, b",
        "X = 1",
        "Y: int = 2",
        "Z += 3",
        "(P, [Q, *R]) = (1, [2, 3])",
        "X = 4",
        "for LOOP in range(3):",
        "    pass",
        'with open("f") as FH, other() as (W1, W2):',
        "    pass",
        "try:",
        "    pass",
        "except ValueError as ERR:",
        "    pass",
        "del GONE",
        "if os.name:",
        "    from m import IMP1",
        "    import n.o as IMP2",
        "    import n.o.p",
        "    def cond_def():",
        "        INSIDE = 1",
        "    class CondClass:",
        "        attr = 1",
        "while False:",
        "    async def wdef():",
        "        pass",
        "if (WALRUS := 5):",
        "    pass",
        "def top():",
        "    LOCAL = 1",
        "class Top:",
        "    member = 1",
        "",
      ].join("\n"),
    );
    expect(result.rebound).toEqual([
      "X",
      "Y",
      "Z",
      "P",
      "Q",
      "R",
      "LOOP",
      "FH",
      "W1",
      "W2",
      "ERR",
      "GONE",
      "IMP1",
      "IMP2",
      "n",
      "cond_def",
      "CondClass",
      "wdef",
      "WALRUS",
    ]);
    expect(result.starImport).toBe(false);
  });

  it("gives an empty list for a file whose names are all defined or imported at top level or inside definitions", () => {
    const result = parsedOne(
      ["import os", "from pkg import a", "def f():", "    X = 1", "    import zz", "class C:", "    attr = 1", ""].join(
        "\n",
      ),
    );
    expect(result.rebound).toEqual([]);
  });

  it("finds a walrus in a module-scope expression, a lambda's included, and in a try's except and else", () => {
    const result = parsedOne(
      [
        "f = lambda: (W1 := 1)",
        "print((W2 := 2))",
        "try:",
        "    pass",
        "except (E1 := Exception):",
        "    pass",
        "else:",
        "    ELSE = 1",
        "finally:",
        "    FIN = 1",
        "",
      ].join("\n"),
    );
    expect(result.rebound).toEqual(["W1", "f", "W2", "E1", "ELSE", "FIN"]);
  });

  it("sets star for a star import at the top level and for one under an if, a try, a with, a for or a while", () => {
    expect(parsedOne("from m import *\n").starImport).toBe(true);
    for (const wrapper of ["if True:", "try:", "with ctx():", "for i in range(1):", "while False:"]) {
      const text = `${wrapper}\n    from m import *\n${wrapper === "try:" ? "except ImportError:\n    pass\n" : ""}`;
      const result = parsedOne(text);
      expect(result.starImport, wrapper).toBe(true);
      expect(result.rebound, wrapper).toEqual(wrapper.startsWith("for") ? ["i"] : []);
    }
    expect(parsedOne("def f():\n    pass\n").starImport).toBe(false);
  });

  it("reads match captures where the interpreter has match, else refuses the source as a syntax error", () => {
    const text = [
      "match command:",
      "    case [CAP1, *CAP2]:",
      "        pass",
      '    case {"k": CAP3, **REST}:',
      "        pass",
      "    case Point(x=CAP4) if (G := 1):",
      "        pass",
      "    case CAP5:",
      "        pass",
      "",
    ].join("\n");
    const [result] = run(PYTHON_INDEX_SCRIPT, [text]);
    if (PYTHON.minor >= 10) {
      expect(result?.parsed).toBe(true);
      if (result?.parsed) expect(result.rebound).toEqual(["CAP1", "CAP2", "REST", "CAP3", "G", "CAP4", "CAP5"]);
    } else {
      expect(result).toEqual({ parsed: false, reason: "syntax-error" });
    }
  });

  it("holds the cap line once, equal to core's constant, and refuses a source with more names, or a name over 500 units, alone", () => {
    expect(PYTHON_INDEX_SCRIPT.split("\nMAX_REBOUND = 65536\n").length - 1).toBe(1);
    expect(MAX_PYTHON_REBOUND_NAMES).toBe(65_536);
    const small = patched([["MAX_REBOUND = 65536", "MAX_REBOUND = 3"]]);
    const results = run(small, ["A = 1\nB = 2\nC = 3\nD = 4\n", "A = 1\nB = 2\nC = 3\nA = 4\n", "X = 1\n"]);
    expect(results[0]).toEqual({ parsed: false, reason: "too-large" });
    expect(results[1]).toMatchObject({ parsed: true, rebound: ["A", "B", "C"] });
    expect(results[2]).toMatchObject({ parsed: true, rebound: ["X"] });
    const long = run(PYTHON_INDEX_SCRIPT, [`${"a".repeat(501)} = 1\n`, `${"a".repeat(500)} = 1\n`]);
    expect(long[0]).toEqual({ parsed: false, reason: "too-large" });
    expect(long[1]).toMatchObject({ parsed: true });
  });
});

describe("the script's definition start lines", () => {
  it("starts a top-level definition, a member and a class at their first decorator line", () => {
    const lines = nameLines(
      [
        "import os", // 1
        "", // 2
        "@decorator", // 3
        "def total(xs):", // 4
        "    return 1", // 5
        "", // 6
        "class A:", // 7
        "    x = 1", // 8
        "    @property", // 9
        "    def one(self):", // 10
        "        pass", // 11
        "    @staticmethod", // 12
        "    @other", // 13
        "    async def two():", // 14
        "        pass", // 15
        "", // 16
        "@deco", // 17
        "class B:", // 18
        "    pass", // 19
        "", // 20
        "def plain():", // 21
        "    pass", // 22
        "",
      ].join("\n"),
    );
    expect(lines).toEqual(["total:3", "A:7", "one:9", "two:12", "B:17", "plain:21"]);
  });

  it("starts at the at-sign when it sits on an earlier line: a backslash continuation or an opening parenthesis", () => {
    const lines = nameLines(
      [
        "# a comment ending with a backslash \\", // 1
        "@deco", // 2
        "def first():", // 3
        "    pass", // 4
        "", // 5
        "@\\", // 6
        "retry", // 7
        "def second():", // 8
        "    pass", // 9
        "", // 10
        "@(", // 11
        "    wrapped", // 12
        ")", // 13
        "def third():", // 14
        "    pass", // 15
        "",
      ].join("\n"),
    );
    expect(lines).toEqual(["first:2", "second:6", "third:11"]);
  });

  it("gives the definition's end line unchanged", () => {
    const result = parsedOne("@deco\ndef f():\n    pass\n");
    expect(result.definitions).toEqual([{ name: "f", kind: "def", line: 1, endLine: 3, parent: null }]);
  });
});
