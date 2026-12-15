import { describe, expect, it } from "vitest";
import { isJsName, isJsTestHead } from "../src/jsTestNames.js";
import {
  parseJsTestCall,
  isJsName as readerIsJsName,
  isJsTestHead as readerIsJsTestHead,
} from "../src/signals/testLines.js";
import { indexTestFileWithImports } from "../src/testIndex/indexTestFile.js";
import type { TestBlock } from "../src/testIndex/types.js";

// CORE-620: unit tests of the alias reader, the test index through an alias, and `parseJsTestCall` with a map. Every
// source text is an array of quoted strings, so no line of this file starts with a skip or focus form, and this file
// declares no real alias of a runner spelling (the repository's own CI runs Pharn Guard with test-integrity: block).

const PATH = "src/user.test.ts";
const textOf = (lines: readonly string[]): string => `${lines.join("\n")}\n`;

/** The `[name, spelling]` aliases the index read for a text, or undefined when it reported none. */
function aliasesOf(lines: readonly string[]): Array<[string, string]> | undefined {
  return indexTestFileWithImports(PATH, textOf(lines)).aliases;
}

function blocksOf(lines: readonly string[]): TestBlock[] {
  const { result } = indexTestFileWithImports(PATH, textOf(lines));
  if (!result.parsed) throw new Error(`the index refused the file: ${result.reason}`);
  return result.tests;
}

const BODY = ['d("all", () => {', '  it("a", () => {});', "});"];

describe("the shared name grammar", () => {
  it("accepts ASCII names with $ and _ and refuses anything else", () => {
    for (const name of ["d", "_x", "$", "a1", "A_b$"]) expect(isJsName(name), name).toBe(true);
    for (const name of ["", "1a", "a-b", "a.b", "é", "a b", "dé"]) expect(isJsName(name), name).toBe(false);
  });

  it("knows the line reader's head words, and the reader re-exports the same functions", () => {
    for (const word of ["it", "test", "describe", "context", "specify", "xit", "xdescribe", "fit", "fdescribe"]) {
      expect(isJsTestHead(word), word).toBe(true);
    }
    for (const word of ["suite", "beforeEach", "d", "skip"]) expect(isJsTestHead(word), word).toBe(false);
    expect(readerIsJsName).toBe(isJsName);
    expect(readerIsJsTestHead).toBe(isJsTestHead);
  });
});

describe("which declarations are aliases", () => {
  it("reads a top-level const, export const, each declarator on its own, $ and _ names and three members", () => {
    expect(aliasesOf(["const d = describe.skip;"])).toEqual([["d", "describe.skip"]]);
    expect(aliasesOf(["export const d = it.only;"])).toEqual([["d", "it.only"]]);
    expect(aliasesOf(["const b = describe.only, a = it.skip;"])).toEqual([
      ["a", "it.skip"],
      ["b", "describe.only"],
    ]);
    expect(aliasesOf(["const $ = it.skip;", "const _x = test.skip;"])).toEqual([
      ["$", "it.skip"],
      ["_x", "test.skip"],
    ]);
    expect(aliasesOf(["const d = test.describe.only;"])).toEqual([["d", "test.describe.only"]]);
    expect(aliasesOf(["const d = describe;"])).toEqual([["d", "describe"]]);
  });

  it("does not read let, var, using, declare, a nested const or a destructured const", () => {
    const shapes: string[][] = [
      ["let d = describe.skip;"],
      ["var d = describe.skip;"],
      ["using d = describe;"],
      ["declare const d = describe;"],
      ["function f() {", "  const d = describe.skip;", "}"],
      ["{", "  const d = describe.skip;", "}"],
      ["const { d } = describe;"],
      ["const [d] = [describe];"],
    ];
    for (const shape of shapes) expect(aliasesOf(shape), shape.join(" ")).toBeUndefined();
  });

  it("does not read an initializer that is not a bare spelling", () => {
    const shapes: string[][] = [
      ["const d = it.skipIf(x);"],
      ['const d = it["skip"];'],
      ["const d = it?.skip;"],
      ["const d = (it.skip);"],
      ["const d = it.skip as any;"],
      ["const d = it.skip!;"],
      ["const d = cond ? describe : describe.skip;"],
      ["const d = suite.skip;"],
      ["const d = helper.skip;"],
      ["const d = describe.a.b.c.d;"],
      ["const d = 1;"],
    ];
    for (const shape of shapes) expect(aliasesOf(shape), shape.join(" ")).toBeUndefined();
  });

  it("does not read an alias of an alias: only the first name is an alias", () => {
    expect(aliasesOf(["const a = describe;", "const d = a;"])).toEqual([["a", "describe"]]);
  });

  it("does not read a name that is a line-reader head or a word the index reads", () => {
    const shapes: string[][] = [
      ["const xit = it;"],
      ["const it = test.skip;"],
      ["const suite = context;"],
      ["const beforeEach = describe.skip;"],
      ["const fit = it;"],
    ];
    for (const shape of shapes) expect(aliasesOf(shape), shape.join(" ")).toBeUndefined();
  });

  it("does not read a four-member chain, a spelling of 65 characters or a name with another letter", () => {
    expect(aliasesOf(["const d = describe.a.b.c.d;"])).toBeUndefined();
    expect(aliasesOf([`const d = it.${"m".repeat(61)};`])).toEqual([["d", `it.${"m".repeat(61)}`]]);
    expect(aliasesOf([`const d = it.${"m".repeat(62)};`])).toBeUndefined();
    // The letter U+00E9 is written as the JS escape in this source, so the checked text holds the letter itself.
    expect(aliasesOf(["const é = describe.skip;"])).toBeUndefined();
  });

  it("does not read a name or an initializer member written with an identifier escape", () => {
    expect(aliasesOf(["const \\u0064 = describe.skip;"])).toBeUndefined();
    expect(aliasesOf(["const d = describe.\\u0073kip;"])).toBeUndefined();
    expect(aliasesOf(["const d = d\\u0065scribe.skip;"])).toBeUndefined();
  });
});

describe("every binding of the name voids the alias", () => {
  const ALIAS = "const d = describe.skip;";
  const voids: Array<[string, string[]]> = [
    ["a second const", ["const d = it;"]],
    ["a nested const", ["function helper() { const d = 1; return d; }"]],
    ["a parameter", ["function helper(d) { return d; }"]],
    ["an arrow parameter", ["const helper = (d) => d;"]],
    ["a function declaration", ["function d() {}"]],
    ["a function expression name", ["const helper = function d() {};"]],
    ["a class declaration", ["class d {}"]],
    ["a class expression name", ["const helper = class d {};"]],
    ["an enum", ["enum d { A }"]],
    ["a namespace", ["namespace d { export const x = 1; }"]],
    ["a default import", ['import d from "./helpers";']],
    ["a namespace import", ['import * as d from "./helpers";']],
    ["a named import", ['import { d } from "./helpers";']],
    ["a renamed import", ['import { x as d } from "./helpers";']],
    ["an import equals", ['import d = require("./helpers");']],
    ["a plain assignment", ["d = describe;"]],
    ["a compound assignment", ['d += "";']],
    ["a logical assignment", ["d ??= describe;"]],
    ["an increment", ["d++;"]],
    ["a prefix decrement", ["--d;"]],
    ["a for-of head", ["for (d of list) {}"]],
    ["a for-in head", ["for (d in table) {}"]],
    ["a for-of const", ["for (const d of list) {}"]],
    ["a catch variable", ["try {} catch (d) {}"]],
    ["a destructured binding", ["function helper(obj) { const { d } = obj; return d; }"]],
    ["a renamed destructured binding", ["function helper(obj) { const { x: d } = obj; return d; }"]],
    ["an array destructuring assignment", ["[d] = list;"]],
    ["an object destructuring assignment", ["({ d } = obj);"]],
    ["a renamed object destructuring assignment", ["({ x: d } = obj);"]],
    ["a destructuring for-of head", ["for ([d] of list) {}"]],
  ];
  for (const [label, extra] of voids) {
    it(`${label}`, () => {
      expect(aliasesOf([ALIAS, ...extra]), label).toBeUndefined();
    });
  }

  it("keeps the alias when the name is only a property name, a type or a member", () => {
    const keeps: string[][] = [
      ["({ d: 1 }).d;"],
      ["({ d: y } = obj);"],
      ["type d = string;"],
      ["interface d { x: number }"],
      ["class K { d() {} }"],
      ["obj.d = 1;"],
    ];
    for (const extra of keeps) {
      expect(aliasesOf([ALIAS, ...extra]), extra.join(" ")).toEqual([["d", "describe.skip"]]);
    }
  });

  it("gives no alias to a file the index refuses, and no key to a file that has none", () => {
    const deep = `${"(".repeat(1100)}1${")".repeat(1100)}`;
    const refused = indexTestFileWithImports(PATH, `const d = describe.skip;\nconst x = ${deep};\n`);
    expect(refused.result.parsed).toBe(false);
    expect("aliases" in refused).toBe(false);
    const none = indexTestFileWithImports(PATH, textOf(['describe("all", () => {});']));
    expect(none.result.parsed).toBe(true);
    expect("aliases" in none).toBe(false);
  });
});

describe("the index reads a call through an alias", () => {
  it("opens a describe block under const d = describe, with the tests inside it under the alias name", () => {
    const tests = blocksOf(["const d = describe;", ...BODY]);
    expect(tests.map((t) => ({ kind: t.kind, path: t.path, modifiers: t.modifiers }))).toEqual([
      { kind: "describe", path: ["all"], modifiers: [] },
      { kind: "test", path: ["all", "a"], modifiers: [] },
    ]);
  });

  it("carries skip from describe.skip and only from a member written after the alias name", () => {
    const skipped = blocksOf(["const d = describe.skip;", ...BODY]);
    expect(skipped[0]?.modifiers).toEqual(["skip"]);
    const focused = blocksOf(["const d = describe;", 'd.only("all", () => {', '  it("a", () => {});', "});"]);
    expect(focused[0]?.modifiers).toEqual(["only"]);
  });

  it("reads a call of an aliased skipIf as the literal one", () => {
    const tests = blocksOf(["const d = it.skipIf;", 'd(true)("a", () => {});']);
    expect(tests.map((t) => ({ kind: t.kind, name: t.name, modifiers: t.modifiers }))).toEqual([
      { kind: "test", name: "a", modifiers: ["skipIf"] },
    ]);
  });

  it("always reads a word the index knows as it stands: an alias never changes a literal spelling", () => {
    const suite = blocksOf(["const suite = context;", 'suite.skip("g", () => {', '  it("a", () => {});', "});"]);
    expect(suite[0]).toMatchObject({ kind: "describe", modifiers: ["skip"] });
    const literal = blocksOf(["const d = describe.skip;", 'describe("g", () => {', '  it("a", () => {});', "});"]);
    expect(literal[0]).toMatchObject({ kind: "describe", modifiers: [] });
  });

  it("does not open a block for a call whose root is written with an escape", () => {
    const tests = blocksOf(["const d = describe.skip;", '\\u0064("all", () => {', '  it("a", () => {});', "});"]);
    expect(tests.map((t) => t.path)).toEqual([["a"]]);
  });

  it("counts the name on each side's own text", () => {
    const four = ["const d = describe.skip;", ...BODY];
    expect(blocksOf(four).map((t) => t.path)).toEqual([["all"], ["all", "a"]]);
    const five = [...four, "function helper(d) { return d; }"];
    expect(blocksOf(five).map((t) => t.path)).toEqual([["a"]]);
  });

  it("hands the pairs on sorted by name", () => {
    const indexed = indexTestFileWithImports(PATH, textOf(["const z = it.skip;", "const a = describe.only;"]));
    expect(indexed.aliases).toEqual([
      ["a", "describe.only"],
      ["z", "it.skip"],
    ]);
  });
});

describe("parseJsTestCall with an alias map", () => {
  const MAP = new Map([
    ["d", "describe.skip"],
    ["f", "it.only"],
    ["s", "it.skipIf"],
    ["e", "d"],
  ]);

  it("reads the spelling with the members after the name kept", () => {
    expect(parseJsTestCall('d("all", () => {', MAP)).toMatchObject({ kind: "call", token: "skip", name: "all" });
    expect(parseJsTestCall('f("a", () => {', MAP)).toMatchObject({ kind: "call", token: "only", name: "a" });
    expect(parseJsTestCall('  d.only("all", () => {', MAP)).toMatchObject({ token: "skip", name: "all" });
    expect(parseJsTestCall('  d.only("all", () => {', new Map([["d", "describe"]]))).toMatchObject({ token: "only" });
    expect(parseJsTestCall('s(true)("a", () => {', MAP)).toMatchObject({
      token: "skipIf",
      condition: "true",
      name: "a",
    });
  });

  it("leaves a literal line as it is and tries the literal spelling first", () => {
    expect(parseJsTestCall('it("a", () => {', MAP)).toEqual(parseJsTestCall('it("a", () => {'));
    expect(parseJsTestCall('describe.skip("a", () => {', MAP)).toEqual(parseJsTestCall('describe.skip("a", () => {'));
  });

  it("does not follow an alias of an alias, gives null for a name not in the map and for a line that is no call", () => {
    expect(parseJsTestCall('e("all", () => {', MAP)).toBeNull();
    expect(parseJsTestCall('x("all", () => {', MAP)).toBeNull();
    expect(parseJsTestCall("d = 1;", MAP)).toBeNull();
    expect(parseJsTestCall("d;", MAP)).toBeNull();
    expect(parseJsTestCall('d("all", () => {', new Map())).toBeNull();
    expect(parseJsTestCall('d("all", () => {')).toBeNull();
  });
});
