import { spawnSync } from "node:child_process";
import { PYTHON_INDEX_MAX_STDOUT_BYTES, type PythonSourceIndexResult } from "@pharn-guard/core";
import { describe, expect, it } from "vitest";
import { MAX_PYTHON_RAW_ARRAY } from "../../core/src/testIndex/pythonTypes.js";
import { indexPythonTests } from "../src/pythonIndex.js";
import { PYTHON_BOOTSTRAP, PYTHON_INDEX_SCRIPT } from "../src/pythonIndexScript.js";

// CORE-643: the real script on source text, read through core's strict check. It needs python3 3.9 or newer on PATH;
// without it each test fails with that reason, none is skipped.

const PYTHON = (() => {
  const run = spawnSync("python3", ["-c", "import sys; print(sys.version_info >= (3, 9), sys.version.split()[0])"], {
    encoding: "utf8",
    timeout: 10_000,
  });
  const [ok, version] = (run.stdout ?? "").trim().split(" ");
  return { ok: run.status === 0 && ok === "True", version: version ?? "" };
})();

function requirePython(): void {
  if (!PYTHON.ok) throw new Error(`this test needs python3 3.9 or newer on PATH and found ${PYTHON.version || "none"}`);
}

const TEST = { path: "tests/test_a.py", text: "def test_a():\n    assert True\n" };

/** The source results of one run over `texts` (each a changed file `pkg/f<i>.py`), through core's strict check. */
async function indexed(texts: string[]): Promise<PythonSourceIndexResult[]> {
  requirePython();
  const run = await indexPythonTests(
    [TEST],
    {},
    texts.map((text, i) => ({ path: `pkg/f${i}.py`, text })),
  );
  expect(run.available, run.available ? "" : `${run.reason}: ${run.detail}`).toBe(true);
  if (!run.available) throw new Error("unreachable");
  return (run.sources ?? []).map((source) => source.result);
}

async function parsedOne(text: string) {
  const [result] = await indexed([text]);
  expect(result?.parsed, JSON.stringify(result)).toBe(true);
  if (result === undefined || !result.parsed) throw new Error("not parsed");
  return result;
}

describe("the Python index script on changed source files", () => {
  it("gives definitions, members, nested classes and lines, a definition starting at its decorator, conditional definitions absent", async () => {
    const result = await parsedOne(
      [
        "import os",
        "",
        "@decorator",
        "def total(xs):",
        "    def inner():",
        "        pass",
        "    return 1",
        "",
        "class A:",
        "    x = 1",
        "    def one(self):",
        "        pass",
        "    class B:",
        "        async def two(self):",
        "            pass",
        "    def three(self):",
        "        pass",
        "",
        "if os.name:",
        "    def hidden():",
        "        pass",
        "",
        "async def last():",
        "    pass",
        "",
      ].join("\n"),
    );
    expect(result.definitions).toEqual([
      { name: "total", kind: "def", line: 3, endLine: 7, parent: null },
      { name: "A", kind: "class", line: 9, endLine: 17, parent: null, hasBases: false, rebound: ["x"] },
      { name: "one", kind: "def", line: 11, endLine: 12, parent: 1 },
      { name: "B", kind: "class", line: 13, endLine: 15, parent: 1, hasBases: false, rebound: [] },
      { name: "two", kind: "def", line: 14, endLine: 15, parent: 3 },
      { name: "three", kind: "def", line: 16, endLine: 17, parent: 1 },
      { name: "last", kind: "def", line: 23, endLine: 24, parent: null },
    ]);
  });

  it("gives every import form with its module, attr, level and plain flag, in source order", async () => {
    const result = await parsedOne(
      [
        "import os",
        "import a.b",
        "import a.b.c",
        "import a.b as c",
        "import a.b as a",
        "from m import n as k",
        "from m import n, o",
        "from .x import y",
        "from . import z",
        "from ..p.q import r",
        "from __future__ import annotations",
        "from star import *",
        "",
      ].join("\n"),
    );
    expect(result.bindings).toEqual([
      { name: "os", level: 0, module: "os", attr: null, plain: true },
      { name: "a", level: 0, module: "a.b", attr: null, plain: true },
      { name: "a", level: 0, module: "a.b.c", attr: null, plain: true },
      { name: "c", level: 0, module: "a.b", attr: null, plain: false },
      { name: "a", level: 0, module: "a.b", attr: null, plain: false },
      { name: "k", level: 0, module: "m", attr: "n", plain: false },
      { name: "n", level: 0, module: "m", attr: "n", plain: false },
      { name: "o", level: 0, module: "m", attr: "o", plain: false },
      { name: "y", level: 1, module: "x", attr: "y", plain: false },
      { name: "z", level: 1, module: "", attr: "z", plain: false },
      { name: "r", level: 2, module: "p.q", attr: "r", plain: false },
      { name: "annotations", level: 0, module: "__future__", attr: "annotations", plain: false },
    ]);
    expect(result.starImport).toBe(true);
  });

  it("does not walk imports under if, try or a function", async () => {
    const result = await parsedOne("try:\n    import a\nexcept ImportError:\n    pass\ndef f():\n    import b\n");
    expect(result.bindings).toEqual([]);
    expect(result.starImport).toBe(false);
  });

  it("refuses a syntax error and an over-long name alone, and keeps the other sources", async () => {
    const results = await indexed(["def broken(:\n", "x = 1\n", `def ${"n".repeat(501)}():\n    pass\n`]);
    expect(results[0]).toEqual({ parsed: false, reason: "syntax-error" });
    expect(results[1]).toMatchObject({ parsed: true });
    expect(results[2]).toEqual({ parsed: false, reason: "too-large" });
  });

  it("measures names in UTF-16 units: non-BMP identifiers kept at 500 units and refused at 502", async () => {
    // U+10400 is a letter outside the BMP that NFKC leaves alone (Python normalizes identifiers), two UTF-16 units each.
    const name = (units: number) => "\u{10400}".repeat(units / 2);
    const results = await indexed([
      `def ${name(500)}():\n    pass\n`,
      `def ${name(502)}():\n    pass\n`,
      `from ${name(500)}.${name(500)} import ${name(500)}\n`,
      `from m import ${name(502)}\n`,
    ]);
    expect(results[0]).toMatchObject({ parsed: true });
    expect(results[1]).toEqual({ parsed: false, reason: "too-large" });
    expect(results[3]).toEqual({ parsed: false, reason: "too-large" });
    // a module over 500 units is refused too (two parts of 500 and a dot)
    expect(results[2]).toEqual({ parsed: false, reason: "too-large" });
    const kept = await parsedOne(`from ${name(250)}.${name(248)} import ${name(500)}\n`);
    expect(kept.bindings).toHaveLength(1);
  });

  it("gives a deep relative import level, `from . import (a as b)`, a class with hundreds of members", async () => {
    const members = Array.from({ length: 400 }, (_, i) => `    def m${i}(self):\n        pass`).join("\n");
    const result = await parsedOne(
      `from ${".".repeat(30)}deep import x\nfrom . import (a as b)\nclass Big:\n${members}\n`,
    );
    expect(result.bindings).toEqual([
      { name: "x", level: 30, module: "deep", attr: "x", plain: false },
      { name: "b", level: 1, module: "", attr: "a", plain: false },
    ]);
    expect(result.definitions).toHaveLength(401);
    expect(result.definitions[400]).toMatchObject({ name: "m399", parent: 0 });
  });

  it("returns the test entries byte for byte whether or not sources ride along", () => {
    requirePython();
    const stdin = (items: unknown[]) => JSON.stringify(items);
    const args = ["-I", "-S", "-B", "-c", PYTHON_BOOTSTRAP, PYTHON_INDEX_SCRIPT];
    const run = (items: unknown[]) => {
      const out = spawnSync("python3", args, { input: stdin(items), timeout: 60_000 });
      expect(out.status, out.stderr.toString()).toBe(0);
      return out.stdout.toString("utf8");
    };
    const tests = [
      { id: 0, text: "def test_a():\n    assert True\n" },
      { id: 1, text: "def test_b(:\n" },
    ];
    const plain = run(tests);
    const withSources = run([...tests, { id: 2, text: "def f():\n    pass\n", source: true }]);
    const plainEntries = JSON.parse(plain) as unknown[];
    const richEntries = JSON.parse(withSources) as unknown[];
    expect(richEntries.slice(0, 2)).toEqual(plainEntries);
    expect(withSources.startsWith(plain.slice(0, -1))).toBe(true);
    // today's script wrote one json.dumps of the list: the same compact bytes
    expect(plain).toBe(JSON.stringify(plainEntries));
  });

  it("holds each pinned line exactly once, agreeing with core", () => {
    const once = (line: string) => expect(PYTHON_INDEX_SCRIPT.split(`\n${line}\n`).length - 1, line).toBe(1);
    once(`MAX_OUTPUT_BYTES = ${PYTHON_INDEX_MAX_STDOUT_BYTES}`);
    once(`MAX_SOURCE_ENTRIES = ${MAX_PYTHON_RAW_ARRAY}`);
    once("SOURCE_SECONDS = 20");
    once("CLOCK = time.monotonic");
    expect(PYTHON_INDEX_SCRIPT).not.toContain("\\");
    expect(PYTHON_INDEX_SCRIPT).not.toContain("`");
  });
});
