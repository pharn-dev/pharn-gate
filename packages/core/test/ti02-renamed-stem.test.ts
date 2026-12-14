import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Report } from "../src/report.js";
import { bodyTokenSet, FOUR_FIFTHS, jaccardAtLeast } from "../src/signals/bodyTokens.js";
import { stemRenameOf } from "../src/signals/stemRename.js";
import { matchTests } from "../src/signals/testMatch.js";
import { indexTestFile } from "../src/testIndex/indexTestFile.js";
import type { TestBlock } from "../src/testIndex/types.js";
import type { TestSourceFile as SourceFile } from "../src/testSources.js";
import { FIXTURES, fixture } from "./helpers.js";
import { expectValidReport } from "./schema.js";
import { check } from "./text-coverage.js";

// TI02's renamed-stem rule (R4). pharn-dev/pharn-loop#28 renamed pharn-ci to pharn-gate with `git mv`: two test files
// kept every test, but each test that carried the old name carried the new one, in its describe or its own name, and
// in the identifiers of its body. TI02 reported two of them as removed. The fixtures under
// fixtures/test-integrity-precision/TI02/ are a reduced copy of that change (the unit file is the real one):
// `pass-renamed-stem` keeps every test, `block-renamed-stem-removed` deletes a test from a renamed file, and
// `block-renamed-stem-hollow` keeps a renamed test's new name over a hollow body.

const REPO_ROOT = "/home/runner/work/demo/demo";
const FIXTURE_BASE = "test/fixtures/pharn-ci.test.ts";
const FIXTURE_HEAD = "test/fixtures/pharn-gate.test.ts";
const UNIT_BASE = "test/unit/pharn-ci.test.ts";
const UNIT_HEAD = "test/unit/pharn-gate.test.ts";
const VERSION_TEST = ["the pinned pharn-ci", "answers the pinned version"];
const PIN_TEST = ["the pin", "package.json depends on pharn-ci at an exact version, the one the code calls"];

interface Case {
  diff: string;
  base: SourceFile[];
  head: SourceFile[];
}

const byPath = (a: SourceFile, b: SourceFile) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);

/** The `<logical path>.txt` files under one side of a case, as test-source files sorted by logical path. */
function sideFiles(dir: string): SourceFile[] {
  return readdirSync(dir, { recursive: true, encoding: "utf8" })
    .map((name) => name.split("\\").join("/"))
    .filter((name) => name.endsWith(".txt") && statSync(join(dir, name)).isFile())
    .map((name) => ({ path: name.slice(0, -".txt".length), text: readFileSync(join(dir, name), "utf8") }))
    .sort(byPath);
}

function loadCase(name: string): Case {
  const root = `${FIXTURES}test-integrity-precision/TI02/${name}/`;
  return {
    diff: readFileSync(`${root}change.diff`, "utf8"),
    base: sideFiles(`${root}base`),
    head: sideFiles(`${root}head`),
  };
}

function runCase(c: Case, mode: "block" | "warn" = "block"): Report {
  const report = check({
    version: "0.1.0",
    coverage: { text: fixture("test-files-deleted/coverage.info"), format: "lcov" },
    diff: { text: c.diff },
    repoRoot: REPO_ROOT,
    threshold: 80,
    repoFiles: [...new Set([...c.head.map((f) => f.path), "src/gate/pharn-gate.ts"])].sort(),
    testSources: { base: { files: c.base, dropped: [] }, head: { files: c.head, dropped: [] } },
    testIntegrityMode: { input: mode },
  });
  expectValidReport(report);
  return report;
}

/** The tests of one side's file, through the JS/TS test index. */
function testsOf(files: readonly SourceFile[], path: string): TestBlock[] {
  const file = files.find((f) => f.path === path);
  if (file === undefined) throw new Error(`the fixture has no text for ${path}`);
  return testsIn(path, file.text);
}

function testsIn(path: string, text: string): TestBlock[] {
  const result = indexTestFile(path, text);
  if (!result.parsed) throw new Error(`${path} does not parse: ${JSON.stringify(result)}`);
  return result.tests.filter((b) => b.kind === "test");
}

const fullName = (b: TestBlock) => b.path.join(" › ");
const named = (blocks: readonly TestBlock[], path: readonly string[]) => {
  const found = blocks.find((b) => fullName(b) === path.join(" › "));
  if (found === undefined) throw new Error(`no test named ${path.join(" › ")}`);
  return found;
};
const groupOf = (b: TestBlock) => JSON.stringify(b.path.slice(0, -1));
const renamedPath = (path: readonly string[]) => path.map((name) => name.replace("pharn-ci", "pharn-gate"));
const similar = (a: TestBlock, b: TestBlock) => jaccardAtLeast(bodyTokenSet(a.body), bodyTokenSet(b.body), FOUR_FIFTHS);
const ti02Of = (report: Report) => report.testIntegrity.signals.filter((s) => String(s.id) === "TI02");

describe("TI02: a test file renamed with its stem keeps the tests that carry the new stem", () => {
  it("the must-not-trigger fixture holds both pharn-loop#28 cases, out of reach of the earlier rules", () => {
    const c = loadCase("pass-renamed-stem");
    expect(c.diff).toMatch(
      /^rename from test\/fixtures\/pharn-ci\.test\.ts\nrename to test\/fixtures\/pharn-gate\.test\.ts$/m,
    );
    expect(c.diff).toMatch(/^rename from test\/unit\/pharn-ci\.test\.ts\nrename to test\/unit\/pharn-gate\.test\.ts$/m);

    // Case 1: only the describe is renamed, and two identifiers of a one-line body.
    const fixtureBase = testsOf(c.base, FIXTURE_BASE);
    const fixtureHead = testsOf(c.head, FIXTURE_HEAD);
    const version = named(fixtureBase, VERSION_TEST);
    const versionNow = named(fixtureHead, renamedPath(VERSION_TEST));
    expect(
      fixtureHead.some((b) => fullName(b) === fullName(version)),
      "no head test keeps the base name",
    ).toBe(false);
    expect(versionNow.line).toBe(version.line);
    expect(version.body).toBe("expect(installedVersion(pharnCiArgv(), process.env)).toBe(PHARN_CI_VERSION);");
    expect(versionNow.body).toBe("expect(installedVersion(pharnGateArgv(), process.env)).toBe(PHARN_GATE_VERSION);");
    expect(similar(version, versionNow), "phase 1 misses it: the Jaccard is under 4/5").toBe(false);
    expect(groupOf(versionNow), "the rename in place misses it: another group").not.toBe(groupOf(version));
    expect(fixtureHead).toHaveLength(fixtureBase.length);

    // Case 2: the test's own name is renamed, and its group gains a second new test.
    const unitBase = testsOf(c.base, UNIT_BASE);
    const unitHead = testsOf(c.head, UNIT_HEAD);
    const pin = named(unitBase, PIN_TEST);
    const pinNow = named(unitHead, renamedPath(PIN_TEST));
    expect(similar(pin, pinNow), "phase 1 misses it: the Jaccard is under 4/5").toBe(false);
    const baseNames = new Set(unitBase.map(fullName));
    const newInGroup = unitHead.filter((b) => groupOf(b) === groupOf(pin) && !baseNames.has(fullName(b)));
    expect(newInGroup.length, "the rename in place misses it: two new tests for one removed").toBe(2);
    expect(pinNow.assertionCount).toBe(pin.assertionCount + 1);
  });

  it("gives no TI02, and no other test-integrity finding, for pharn-loop#28's renamed files, in modes block and warn", () => {
    const c = loadCase("pass-renamed-stem");
    for (const mode of ["block", "warn"] as const) {
      const report = runCase(c, mode);
      expect(ti02Of(report), mode).toEqual([]);
      expect(report.testIntegrity.signals, mode).toEqual([]);
      expect(
        report.messages.filter((m) => m.code === "TEST_INTEGRITY_TI02"),
        mode,
      ).toEqual([]);
    }
  });

  it("pairs each renamed test with its new self, so TI05, TI06 and TI07 judge the pair", () => {
    const c = loadCase("pass-renamed-stem");
    const pairs = [
      [FIXTURE_BASE, FIXTURE_HEAD, VERSION_TEST],
      [UNIT_BASE, UNIT_HEAD, PIN_TEST],
    ] as const;
    for (const [basePath, headPath, path] of pairs) {
      const base = testsOf(c.base, basePath);
      const head = testsOf(c.head, headPath);
      const match = matchTests({
        pairs: [{ basePath, headPath, base, head, baseMocks: [], headMocks: [] }],
        added: [],
      });
      expect(match.unmatched).toEqual([]);
      const pair = match.pairs.find((p) => p.base === named(base, path));
      expect(pair?.head, basePath).toBe(named(head, renamedPath(path)));
      expect(match.moved).toEqual([]);
    }
  });

  it("must trigger: a test deleted from the renamed file is still a block TI02 at its base path and line", () => {
    const c = loadCase("block-renamed-stem-removed");
    const fixtureHead = testsOf(c.head, FIXTURE_HEAD);
    expect(
      fixtureHead.some((b) => b.path.at(-1) === VERSION_TEST[1]),
      "the test is gone at head",
    ).toBe(false);
    const version = named(testsOf(c.base, FIXTURE_BASE), VERSION_TEST);

    const ti02 = ti02Of(runCase(c));
    expect(ti02).toHaveLength(1);
    expect(ti02[0]?.path).toBe(FIXTURE_BASE);
    expect(ti02[0]?.line).toBe(version.line);
    expect(ti02[0]?.severity).toBe("block");
    expect(ti02[0]?.detail).toContain(VERSION_TEST.join(" › "));
  });

  it("must trigger: a renamed test kept under its new name over a hollow body is still a block TI02", () => {
    const c = loadCase("block-renamed-stem-hollow");
    const pin = named(testsOf(c.base, UNIT_BASE), PIN_TEST);
    const pinNow = named(testsOf(c.head, UNIT_HEAD), renamedPath(PIN_TEST));
    expect(pinNow.body).toBe("expect(PHARN_GATE_PACKAGE).toBeTruthy();");

    const ti02 = ti02Of(runCase(c));
    expect(ti02).toHaveLength(1);
    expect(ti02[0]?.path).toBe(UNIT_BASE);
    expect(ti02[0]?.line).toBe(pin.line);
    expect(ti02[0]?.severity).toBe("block");
  });

  it("the same change without the file rename gives the same TI02 as before: the rule reads renamed files only", () => {
    const c = loadCase("pass-renamed-stem");
    const base = testsOf(c.base, FIXTURE_BASE);
    const head = testsOf(c.head, FIXTURE_HEAD);
    const match = matchTests({
      pairs: [{ basePath: FIXTURE_HEAD, headPath: FIXTURE_HEAD, base, head, baseMocks: [], headMocks: [] }],
      added: [],
    });
    expect(match.unmatched.map((u) => fullName(u.block))).toEqual([VERSION_TEST.join(" › ")]);
  });
});

describe("TI02's renamed stem: what counts as a rename of the stem", () => {
  it("stemRenameOf gives the stems of a renamed test file, and null when the path or the stem stays", () => {
    expect(stemRenameOf(UNIT_BASE, UNIT_HEAD)).toEqual({ from: "pharn-ci", to: "pharn-gate" });
    expect(stemRenameOf("src/cart.spec.tsx", "src/basket.spec.tsx")).toEqual({ from: "cart", to: "basket" });
    expect(stemRenameOf("tests/test_cart.py", "tests/test_basket.py")).toEqual({ from: "cart", to: "basket" });
    expect(stemRenameOf(UNIT_BASE, UNIT_BASE)).toBeNull();
    expect(stemRenameOf("src/a/cart.test.ts", "src/b/cart.test.ts"), "moved, same stem").toBeNull();
    expect(stemRenameOf("src/cart.test.ts", "src/cart.spec.ts"), "same stem, other infix").toBeNull();
  });

  // A one-line body with two identifiers renamed: a Jaccard of 9/13 (under 4/5, over 1/2), 9 of 11 tokens kept.
  const file = (group: string, subject: string, constant: string) =>
    `import { describe, expect, it } from "vitest";\n\ndescribe("${group}", () => {\n  it("adds an item", () => {\n    expect(addItem(${subject}(), item)).toBe(${constant});\n  });\n});\n`;
  const unmatchedAfter = (basePath: string, headPath: string, baseText: string, headText: string) => {
    const match = matchTests({
      pairs: [
        {
          basePath,
          headPath,
          base: testsIn(basePath, baseText),
          head: testsIn(headPath, headText),
          baseMocks: [],
          headMocks: [],
        },
      ],
      added: [],
    });
    return match.unmatched.map((u) => fullName(u.block));
  };

  it("replaces the old stem as a whole word, case-sensitive, and nothing else", () => {
    const base = (group: string) => file(group, "cartOf", "CART_TOTAL");
    const head = (group: string) => file(group, "basketOf", "BASKET_TOTAL");
    const from = "src/cart.test.ts";
    const to = "src/basket.test.ts";
    expect(unmatchedAfter(from, to, base("cart"), head("basket"))).toEqual([]);
    expect(unmatchedAfter(from, to, base("the cart: totals"), head("the basket: totals"))).toEqual([]);
    expect(unmatchedAfter(from, to, base("carts"), head("baskets")), "inside a longer word").toEqual([
      "carts › adds an item",
    ]);
    expect(unmatchedAfter(from, to, base("Cart"), head("Basket")), "another case").toEqual(["Cart › adds an item"]);
    expect(unmatchedAfter(from, to, base("cart"), head("basket kept")), "a name changed beyond the stem").toEqual([
      "cart › adds an item",
    ]);
  });

  it("needs the body evidence: a body that shares too little, or drops an assertion chain, is still reported", () => {
    const from = "src/cart.test.ts";
    const to = "src/basket.test.ts";
    const base = file("cart", "cartOf", "CART_TOTAL");
    const other = file("basket", "basketOf", "BASKET_TOTAL").replace(
      "expect(addItem(basketOf(), item)).toBe(BASKET_TOTAL);",
      "const basket = basketOf();\n    basket.clear();\n    expect(basket.size).toBe(0);",
    );
    expect(unmatchedAfter(from, to, base, other)).toEqual(["cart › adds an item"]);

    // Two assertions; the head keeps every token but turns the second into a call that asserts nothing.
    const twoChecks = (group: string, subject: string, constant: string, second: string) =>
      file(group, subject, constant).replace(
        `expect(addItem(${subject}(), item)).toBe(${constant});`,
        `const total = addItem(${subject}(), item);\n    expect(total).toBe(${constant});\n    ${second};`,
      );
    const before = twoChecks("cart", "cartOf", "CART_TOTAL", "expect(total).toBeGreaterThan(0)");
    const kept = twoChecks("basket", "basketOf", "BASKET_TOTAL", "expect(total).toBeGreaterThan(0)");
    const dropped = twoChecks("basket", "basketOf", "BASKET_TOTAL", "total.toBeGreaterThan(0)");
    const [was, now] = [testsIn(from, before)[0] as TestBlock, testsIn(to, dropped)[0] as TestBlock];
    expect(similar(was, now), "phase 1 misses it").toBe(false);
    expect([...bodyTokenSet(was.body)].filter((t) => !bodyTokenSet(now.body).has(t))).toEqual(["cartOf", "CART_TOTAL"]);
    expect(unmatchedAfter(from, to, before, kept), "the chains are kept").toEqual([]);
    expect(unmatchedAfter(from, to, before, dropped), "the toBeGreaterThan chain is gone").toEqual([
      "cart › adds an item",
    ]);
  });
});
