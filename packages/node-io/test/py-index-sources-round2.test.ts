import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import {
  type PythonSourceFile,
  type PythonSourceIndexResult,
  planPythonIndex,
  planPythonSources,
  pythonIndexStdin,
} from "@pharn-guard/core";
import { describe, expect, it } from "vitest";
import { pythonIndexFromRaw } from "../../core/src/testIndex/pythonRaw.js";
import { PYTHON_BOOTSTRAP, PYTHON_INDEX_SCRIPT } from "../src/pythonIndexScript.js";

// CORE-643 round 2: the real script's new fields (a class's `hasBases` and `rebound`, the `global` names in the module's
// `rebound`, and `reboundAttrs`), read through core's strict check, and each new list's cap refusing only its own
// source. The script is replaced on one pinned line for the cap rows, as py-index-sources-budgets.test.ts does. It needs
// python3 3.9 or newer on PATH; without it each test fails with that reason, none is skipped.

const PYTHON = (() => {
  const result = spawnSync("python3", ["-c", "import sys; print(sys.version_info >= (3, 9), sys.version.split()[0])"], {
    encoding: "utf8",
    timeout: 10_000,
  });
  const [ok, version] = (result.stdout ?? "").trim().split(" ");
  return { ok: result.status === 0 && ok === "True", version: version ?? "" };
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

/** The source results of one run of `script` over `sources` (each a changed file `pkg/f<i>.py`), through core's check. */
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
  });
  expect(out.status, out.stderr.toString()).toBe(0);
  const mapped = pythonIndexFromRaw(out.stdout.toString("utf8"), tests.send.length, changed.send.length);
  expect(mapped.available, mapped.available ? "" : mapped.detail).toBe(true);
  if (!mapped.available) throw new Error("unreachable");
  return mapped.sources ?? [];
}

function parsedOne(text: string, script: string = PYTHON_INDEX_SCRIPT) {
  const [result] = run(script, [text]);
  expect(result?.parsed, JSON.stringify(result)).toBe(true);
  if (result === undefined || !result.parsed) throw new Error("not parsed");
  return result;
}

/** The class entry named `name` of a parsed source. */
function classOf(text: string, name: string) {
  const found = parsedOne(text).definitions.find(
    (definition) => definition.name === name && definition.kind === "class",
  );
  if (found === undefined || found.kind !== "class") throw new Error(`no class ${name}`);
  return found;
}

describe("a class's hasBases", () => {
  it("is false for a class with no base, keyword or decorator", () => {
    expect(classOf("class A:\n    pass\n", "A").hasBases).toBe(false);
    expect(classOf("class A():\n    pass\n", "A").hasBases).toBe(false);
  });

  it("is true for a base, a keyword and a decorator, and for each of them on a nested class", () => {
    expect(classOf("class A(Base):\n    pass\n", "A").hasBases).toBe(true);
    expect(classOf("class A(metaclass=Meta):\n    pass\n", "A").hasBases).toBe(true);
    expect(classOf("@register\nclass A:\n    pass\n", "A").hasBases).toBe(true);
    expect(classOf("class Outer:\n    class Inner(Base):\n        pass\n", "Inner").hasBases).toBe(true);
    expect(classOf("class Outer(Base):\n    class Inner:\n        pass\n", "Inner").hasBases).toBe(false);
  });

  it("is absent from a def, which keeps exactly its five keys", () => {
    const result = parsedOne("def f():\n    pass\n");
    expect(Object.keys(result.definitions[0] ?? {}).sort()).toEqual(["endLine", "kind", "line", "name", "parent"]);
  });
});

describe("a class's rebound list", () => {
  it("holds the names every statement form of the body binds, once each, in source order", () => {
    const text = [
      "class A:",
      "    a = 1",
      "    b: int = 2",
      "    c: int",
      "    d += 1",
      "    e, (f, *g) = x",
      "    for h in y:",
      "        pass",
      "    with z as i:",
      "        pass",
      "    del j",
      "    k = l = 3",
      "    a = 4",
      "    def m(self):",
      "        q = 1",
      "",
    ].join("\n");
    expect(classOf(text, "A").rebound).toEqual(["a", "b", "c", "d", "e", "f", "g", "h", "i", "j", "k", "l"]);
  });

  it("holds the direct imports of the body, and not a direct def or class", () => {
    const text = [
      "class A:",
      "    import os",
      "    import a.b as c",
      "    from m import n as o, p",
      "    def f(self):",
      "        pass",
      "    class Inner:",
      "        pass",
      "",
    ].join("\n");
    expect(classOf(text, "A").rebound).toEqual(["os", "c", "o", "p"]);
  });

  it("holds a def, class or import nested under an if, try, with, for or while of the body", () => {
    const text = [
      "class A:",
      "    if flag:",
      "        def one(self):",
      "            pass",
      "    else:",
      "        class Two:",
      "            pass",
      "    try:",
      "        import three",
      "    except ImportError as err:",
      "        four = 1",
      "    finally:",
      "        five = 2",
      "    with ctx:",
      "        def six(self):",
      "            pass",
      "    for i in y:",
      "        def seven(self):",
      "            pass",
      "    while cond:",
      "        def eight(self):",
      "            pass",
      "",
    ].join("\n");
    // the order within a try statement (handler names before body names) is not part of the contract
    expect([...classOf(text, "A").rebound].sort()).toEqual(
      ["one", "Two", "three", "err", "four", "five", "six", "i", "seven", "eight"].sort(),
    );
  });

  it("does not enter the body of a nested class or of a method, and gives each class its own list", () => {
    const text = [
      "class Outer:",
      "    x = 1",
      "    class Inner:",
      "        y = 2",
      "    def method(self):",
      "        z = 3",
      "",
    ].join("\n");
    expect(classOf(text, "Outer").rebound).toEqual(["x"]);
    expect(classOf(text, "Inner").rebound).toEqual(["y"]);
  });
});

describe("the module's rebound list and global statements", () => {
  it("adds a name a function, a method or a class body declares global, after the walk's own names", () => {
    const text = [
      "A = 1",
      "def price(item):",
      "    return item",
      "def use_fast():",
      "    global price",
      "    price = fast",
      "class K:",
      "    def method(self):",
      "        global B, A",
      "        def inner():",
      "            global C",
      "    global D",
      "global E",
      "",
    ].join("\n");
    const { rebound } = parsedOne(text);
    // the module's own names come first, then each declared name once; the order among the globals is not contract
    expect(rebound[0]).toBe("A");
    expect([...rebound].sort()).toEqual(["A", "B", "C", "D", "E", "price"]);
  });

  it("leaves a source with no global statement as before", () => {
    expect(parsedOne("VERSION = 1\nif x:\n    def f():\n        pass\n").rebound).toEqual(["VERSION", "f"]);
  });
});

describe("reboundAttrs", () => {
  it("holds the dotted path of a module-scope assignment, augmented and annotated assignment, once each", () => {
    const text = ["Client.get = traced(Client.get)", "Client.get = 1", "A.b.c += 1", "Config.value: int = 2", ""].join(
      "\n",
    );
    expect(parsedOne(text).reboundAttrs).toEqual(["Client.get", "A.b.c", "Config.value"]);
  });

  it("holds the paths of an unpacking, a loop, a with and a del target", () => {
    const text = [
      "A.x, (B.y, *C.z) = pair",
      "for D.w in items:",
      "    pass",
      "with open(f) as E.v:",
      "    pass",
      "del F.u",
      "",
    ].join("\n");
    expect(parsedOne(text).reboundAttrs).toEqual(["A.x", "B.y", "C.z", "D.w", "E.v", "F.u"]);
  });

  it("holds a path assigned under an if, try, with, for or while at module scope", () => {
    const text = [
      "if flag:",
      "    A.one = 1",
      "try:",
      "    B.two = 2",
      "except ImportError:",
      "    C.three = 3",
      "with ctx:",
      "    D.four = 4",
      "for i in y:",
      "    E.five = 5",
      "while cond:",
      "    F.six = 6",
      "",
    ].join("\n");
    expect(parsedOne(text).reboundAttrs).toEqual(["A.one", "B.two", "C.three", "D.four", "E.five", "F.six"]);
  });

  it("holds none from a function body, a class body, a plain name, a call, a subscript or a constant", () => {
    const text = [
      "def f(self):",
      "    A.in_function = 1",
      "class K:",
      "    B.in_class = 2",
      "plain = 3",
      "get().attr = 4",
      "items[0].attr = 5",
      "a, b = 1, 2",
      "",
    ].join("\n");
    expect(parsedOne(text).reboundAttrs).toEqual([]);
  });
});

describe("the caps of the new lists", () => {
  it("holds the cap line once, and refuses a source whose class rebound list is over it, alone", () => {
    expect(PYTHON_INDEX_SCRIPT.split("\nMAX_REBOUND = 65536\n").length - 1).toBe(1);
    const small = patched([["MAX_REBOUND = 65536", "MAX_REBOUND = 3"]]);
    const results = run(small, [
      "class A:\n    a = 1\n    b = 2\n    c = 3\n    d = 4\n",
      "class A:\n    a = 1\n    b = 2\n    c = 3\n    a = 4\n",
      "class A:\n    x = 1\n",
    ]);
    expect(results[0]).toEqual({ parsed: false, reason: "too-large" });
    expect(results[1]).toMatchObject({ parsed: true });
    expect(results[2]).toMatchObject({ parsed: true });
  });

  it("refuses a source whose reboundAttrs list is over the cap, alone", () => {
    const small = patched([["MAX_REBOUND = 65536", "MAX_REBOUND = 3"]]);
    const results = run(small, [
      "A.a = 1\nA.b = 2\nA.c = 3\nA.d = 4\n",
      "A.a = 1\nA.b = 2\nA.c = 3\nA.a = 4\n",
      "A.a = 1\n",
    ]);
    expect(results[0]).toEqual({ parsed: false, reason: "too-large" });
    expect(results[1]).toMatchObject({ parsed: true, reboundAttrs: ["A.a", "A.b", "A.c"] });
    expect(results[2]).toMatchObject({ parsed: true, reboundAttrs: ["A.a"] });
  });

  it("refuses a source whose rebound list is over the cap only through its global names, alone", () => {
    const small = patched([["MAX_REBOUND = 65536", "MAX_REBOUND = 3"]]);
    const results = run(small, ["A = 1\nB = 2\ndef f():\n    global C, D\n", "A = 1\nB = 2\ndef f():\n    global C\n"]);
    expect(results[0]).toEqual({ parsed: false, reason: "too-large" });
    expect(results[1]).toMatchObject({ parsed: true, rebound: ["A", "B", "C"] });
  });

  it("refuses a source with an attribute path or a class-body name over 500 UTF-16 units, alone", () => {
    const results = run(PYTHON_INDEX_SCRIPT, [
      `A.${"x".repeat(499)} = 1\n`,
      `A.${"x".repeat(498)} = 1\n`,
      `class K:\n    ${"y".repeat(501)} = 1\n`,
      `class K:\n    ${"y".repeat(500)} = 1\n`,
    ]);
    expect(results[0]).toEqual({ parsed: false, reason: "too-large" });
    expect(results[1]).toMatchObject({ parsed: true });
    expect(results[2]).toEqual({ parsed: false, reason: "too-large" });
    expect(results[3]).toMatchObject({ parsed: true });
  });
});
