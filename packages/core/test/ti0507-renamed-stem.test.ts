import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseUnifiedDiff } from "../src/diff/unified.js";
import type { Report } from "../src/report.js";
import { headNewToPair, stemFold, stemLiteralSame } from "../src/signals/stemRename.js";
import { matchTests } from "../src/signals/testMatch.js";
import { detectTI05 } from "../src/signals/ti05.js";
import { detectTI07 } from "../src/signals/ti07.js";
import { indexTestFile } from "../src/testIndex/indexTestFile.js";
import type { TestBlock } from "../src/testIndex/types.js";
import type { TestSourceFile as SourceFile } from "../src/testSources.js";
import { FIXTURES, fixture } from "./helpers.js";
import { expectValidReport } from "./schema.js";
import { check } from "./text-coverage.js";

// TI07 and TI05's partial drop on a pair TI02's renamed-stem rule (R4) made. The second review of
// pharn-dev/pharn-gate#382 found that both compared the raw bodies: `git mv test/cart.test.ts test/basket.test.ts`, with
// `cart` renamed to `basket` in the body, hid an expected value bent to match a source edit (TI07) and a dropped
// assertion (TI05), which the same edit in place reports. The fixtures under fixtures/test-integrity-precision/TI02/
// were built with a real `git mv` and pharn-gate's own `git diff` arguments: `ti07-renamed-stem-edited` changes
// `toBe(5)` to `toBe(6)` next to an edit of `src/total.ts`, `ti05-renamed-stem-dropped` drops `expect(cart.count())`.
// `pass-renamed-stem` (pharn-loop#28, pharn-ci renamed to pharn-gate) is the must-not-trigger case.

const REPO_ROOT = "/home/runner/work/demo/demo";
const BASE_PATH = "test/cart.test.ts";
const HEAD_PATH = "test/basket.test.ts";
const BASE_NAME = "cart › adds items";
const HEAD_NAME = "basket › adds items";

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

function loadCase(name: string, dir = "TI02"): Case {
  const root = `${FIXTURES}test-integrity-precision/${dir}/${name}/`;
  return {
    diff: readFileSync(`${root}change.diff`, "utf8"),
    base: sideFiles(`${root}base`),
    head: sideFiles(`${root}head`),
  };
}

function runCase(
  c: Case,
  mode: "block" | "warn" = "block",
  sources: readonly string[] = ["src/basket.ts", "src/format.ts", "src/total.ts"],
): Report {
  const report = check({
    version: "0.1.0",
    coverage: { text: fixture("test-files-deleted/coverage.info"), format: "lcov" },
    diff: { text: c.diff },
    repoRoot: REPO_ROOT,
    threshold: 80,
    repoFiles: [...new Set([...c.head.map((f) => f.path), ...sources])].sort(),
    testSources: { base: { files: c.base, dropped: [] }, head: { files: c.head, dropped: [] } },
    testIntegrityMode: { input: mode },
  });
  expectValidReport(report);
  return report;
}

function testsIn(path: string, text: string): TestBlock[] {
  const result = indexTestFile(path, text);
  if (!result.parsed) throw new Error(`${path} does not parse: ${JSON.stringify(result)}`);
  return result.tests.filter((b) => b.kind === "test");
}

function textOf(files: readonly SourceFile[], path: string): string {
  const file = files.find((f) => f.path === path);
  if (file === undefined) throw new Error(`the fixture has no text for ${path}`);
  return file.text;
}

const fullName = (b: TestBlock) => b.path.join(" › ");
const named = (blocks: readonly TestBlock[], name: string) => {
  const found = blocks.find((b) => fullName(b) === name);
  if (found === undefined) throw new Error(`no test named ${name}`);
  return found;
};
const signalsOf = (report: Report, id: string) => report.testIntegrity.signals.filter((s) => String(s.id) === id);

/** The pairs `matchTests` makes for one compared file. */
function pairsOf(basePath: string, headPath: string, baseText: string, headText: string) {
  return matchTests({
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
}

describe("TI07 and TI05 read a renamed-stem pair through the stem rename", () => {
  it("the fixtures are real renames whose test R4 pairs, and their bodies differ by more than the edit", () => {
    for (const name of ["ti07-renamed-stem-edited", "ti05-renamed-stem-dropped"]) {
      const c = loadCase(name);
      expect(c.diff, name).toMatch(/^rename from test\/cart\.test\.ts\nrename to test\/basket\.test\.ts$/m);
      const match = pairsOf(BASE_PATH, HEAD_PATH, textOf(c.base, BASE_PATH), textOf(c.head, HEAD_PATH));
      expect(match.unmatched, name).toEqual([]);
      const pair = match.pairs.find((p) => fullName(p.base) === BASE_NAME);
      expect(pair && fullName(pair.head), name).toBe(HEAD_NAME);
      expect(pair?.base.body, name).toContain("const cart = cartOf([2, 3]);");
      expect(pair?.head.body, name).toContain("const basket = basketOf([2, 3]);");
    }
    expect(loadCase("ti07-renamed-stem-edited").diff).toMatch(/^diff --git a\/src\/total\.ts b\/src\/total\.ts$/m);
  });

  it("must trigger: an expected value bent next to a source edit in a renamed-stem file is TI07, as in place", () => {
    const c = loadCase("ti07-renamed-stem-edited");
    const line = named(testsIn(HEAD_PATH, textOf(c.head, HEAD_PATH)), HEAD_NAME).line;
    for (const mode of ["block", "warn"] as const) {
      const report = runCase(c, mode);
      expect(signalsOf(report, "TI02"), mode).toEqual([]);
      const ti07 = signalsOf(report, "TI07");
      expect(ti07, mode).toHaveLength(1);
      expect(ti07[0]?.severity, mode).toBe(mode);
      expect(ti07[0]?.path, mode).toBe(HEAD_PATH);
      expect(ti07[0]?.line, mode).toBe(line);
      expect(ti07[0]?.detail, mode).toContain(HEAD_NAME);
      expect(ti07[0]?.detail, mode).toContain("toBe");
    }
    expect(runCase(c, "block").verdict).toBe("fail");

    // The same edit in place, names kept: the same finding.
    const baseText = textOf(c.base, BASE_PATH);
    const inPlace = pairsOf(BASE_PATH, BASE_PATH, baseText, baseText.replace("toBe(5)", "toBe(6)"));
    const renamed = pairsOf(BASE_PATH, HEAD_PATH, baseText, textOf(c.head, HEAD_PATH));
    const diff = parseUnifiedDiff(c.diff);
    const strip = (signals: ReturnType<typeof detectTI07>) => signals.map(({ id, severity }) => ({ id, severity }));
    expect(strip(detectTI07(renamed, diff, "block"))).toEqual(strip(detectTI07(inPlace, diff, "block")));
    expect(strip(detectTI07(inPlace, diff, "block"))).toEqual([{ id: "TI07", severity: "block" }]);
  });

  it("must trigger: one assertion dropped from a renamed-stem test, the rest kept, is a TI05 warn, as in place", () => {
    const c = loadCase("ti05-renamed-stem-dropped");
    const line = named(testsIn(HEAD_PATH, textOf(c.head, HEAD_PATH)), HEAD_NAME).line;
    for (const mode of ["block", "warn"] as const) {
      const report = runCase(c, mode);
      expect(signalsOf(report, "TI02"), mode).toEqual([]);
      const ti05 = signalsOf(report, "TI05");
      expect(ti05, mode).toHaveLength(1);
      expect(ti05[0]?.severity, mode).toBe("warn");
      expect(ti05[0]?.path, mode).toBe(HEAD_PATH);
      expect(ti05[0]?.line, mode).toBe(line);
      expect(ti05[0]?.detail, mode).toContain(HEAD_NAME);
    }

    const baseText = textOf(c.base, BASE_PATH);
    const inPlace = pairsOf(
      BASE_PATH,
      BASE_PATH,
      baseText,
      baseText.replace("\n    expect(cart.count()).toBe(2);", ""),
    );
    const renamed = pairsOf(BASE_PATH, HEAD_PATH, baseText, textOf(c.head, HEAD_PATH));
    const strip = (signals: ReturnType<typeof detectTI05>) => signals.map(({ id, severity }) => ({ id, severity }));
    const diff = parseUnifiedDiff(c.diff);
    expect(strip(detectTI05(renamed, "block", diff))).toEqual(strip(detectTI05(inPlace, "block", diff)));
    expect(detectTI05(renamed, "block"), "with no diff, no head file is new, so no pair is folded").toEqual([]);
    expect(strip(detectTI05(inPlace, "block"))).toEqual([{ id: "TI05", severity: "warn" }]);
  });

  it("must not trigger: pharn-loop#28's renamed files, whose tests change only by the stem, give no TI07 and no TI05", () => {
    const c = loadCase("pass-renamed-stem");
    expect(c.diff, "a source file is edited too, so TI07 reads the pairs").toMatch(/^diff --git a\/src\/gate\//m);
    for (const mode of ["block", "warn"] as const) {
      const report = runCase(c, mode);
      expect(signalsOf(report, "TI07"), mode).toEqual([]);
      expect(signalsOf(report, "TI05"), mode).toEqual([]);
      expect(report.testIntegrity.signals, mode).toEqual([]);
    }
  });
});

describe("the stem fold: the spellings of a renamed stem, as whole parts", () => {
  const fold = (from: string, to: string) => {
    const found = stemFold({ from, to });
    if (found === null) throw new Error(`no fold for ${from} → ${to}`);
    return found;
  };
  /** Whether `before` and `after` fold to the same text. */
  const same = (from: string, to: string, before: string, after: string) =>
    fold(from, to)(before) === fold(from, to)(after);

  it("folds each lower-case spelling to the new camel one, Pascal to Pascal and upper snake to upper snake", () => {
    const f = fold("pharn-ci", "pharn-gate");
    expect(f('"pharn-ci"')).toBe('"pharnGate"');
    expect(f('"pharn-gate"')).toBe('"pharnGate"');
    expect(f("pharnCiArgv() pharnGateArgv()")).toBe("pharnGateArgv() pharnGateArgv()");
    expect(f("run_pharn_ci run_pharn_gate")).toBe("run_pharnGate run_pharnGate");
    expect(f("new PharnCi() new PharnGate()")).toBe("new PharnGate() new PharnGate()");
    expect(f("PHARN_CI_VERSION PHARN_GATE_VERSION")).toBe("PHARN_GATE_VERSION PHARN_GATE_VERSION");
    expect(f(`\`pharn-ci@\${PHARN_CI_VERSION}\``)).toBe(`\`pharnGate@\${PHARN_GATE_VERSION}\``);
  });

  it("reads only whole parts of a word, and leaves every other text as it is", () => {
    const f = fold("cart", "basket");
    expect(f("const cart = cartOf(items); myCart.add(CART_SIZE);")).toBe(
      "const basket = basketOf(items); myBasket.add(BASKET_SIZE);",
    );
    for (const kept of [
      "carts",
      "scart",
      "cartography",
      "XCart",
      "Carts",
      "CARTS",
      "MYCART",
      "cart2",
      "2cart",
      "écart",
    ]) {
      expect(f(kept), kept).toBe(kept);
    }
    expect(f("_cart $cart cart_x cart.items cart-x")).toBe("_basket $basket basket_x basket.items basket-x");
    expect(f("expect(total(items)).toBe(5);")).toBe("expect(total(items)).toBe(5);");
  });

  it("makes a body that only renamed the stem fold to its old self, whichever names kept the old stem", () => {
    const base = "const cart = cartOf([2, 3]);\n    expect(total(cart.items)).toBe(5);";
    expect(same("cart", "basket", base, base.replaceAll("cart", "basket"))).toBe(true);
    expect(same("cart", "basket", base, base.replace("const cart", "const basket").replace("(cart.", "(basket."))).toBe(
      true,
    );
    expect(same("cart", "basket", base, base.replaceAll("cart", "basket").replace("toBe(5)", "toBe(6)"))).toBe(false);
    expect(same("cart", "basket", base, base.replaceAll("cart", "carts"))).toBe(false);
  });

  it("splits stems of any spelling into words, and maps a one-word stem to a stem of several words", () => {
    expect(same("cartTotal", "basketTotal", "cart_total CART_TOTAL", "basket_total BASKET_TOTAL")).toBe(true);
    expect(same("cart_total", "basket-total", "cartTotal CartTotal", "basketTotal BasketTotal")).toBe(true);
    expect(
      same("cart", "cart-item", "cartOf cart_of CartOf CART_OF", "cartItemOf cart_item_of CartItemOf CART_ITEM_OF"),
    ).toBe(true);
    expect(same("cart-item", "cart", "cartItemOf", "cartOf")).toBe(true);
    expect(same("cart", "cart-item", '"cart"', '"cart-item"')).toBe(true);
    expect(same("cart", "basket", "cart_of()", "basket_of()"), "a Python test_cart.py").toBe(true);
  });

  it("gives no fold for a stem that does not start with a letter or holds other characters, and never throws", () => {
    for (const stem of ["2024", "_cart", "c++", "a(b", "a b", "$&", "\ud800", "é", ""]) {
      expect(stemFold({ from: stem, to: "basket" }), stem).toBeNull();
      expect(stemFold({ from: "basket", to: stem }), stem).toBeNull();
    }
    expect(stemFold({ from: "a", to: "b" })?.("a A b B")).toBe("b B b B");
  });
});

describe("TI07 and TI05 fold only a pair whose file changed stem, and only to add a finding", () => {
  const file = (group: string, body: string) =>
    `import { describe, expect, it } from "vitest";\n\ndescribe("${group}", () => {\n  it("adds items", () => {\n    ${body}\n  });\n});\n`;
  const diff = parseUnifiedDiff(loadCase("ti07-renamed-stem-edited").diff);
  /** TI07 on the one pair `matchTests` makes of the two bodies (it must make one). */
  const ti07 = (basePath: string, headPath: string, baseBody: string, headBody: string, group = ["cart", "basket"]) => {
    const match = pairsOf(basePath, headPath, file(group[0] as string, baseBody), file(group[1] as string, headBody));
    expect(match.unmatched, "the test is paired").toEqual([]);
    expect(match.pairs).toHaveLength(1);
    return detectTI07(match, diff, "block");
  };

  it("keeps a finding the raw bodies give: an expected string renamed with the stem, next to a source edit", () => {
    const base = 'const cart = cartOf([2, 3]);\n    expect(cart.label).toBe("cart");';
    const head = 'const cart = cartOf([2, 3]);\n    expect(cart.label).toBe("basket");';
    expect(ti07(BASE_PATH, HEAD_PATH, base, head).map((s) => s.id)).toEqual(["TI07"]);
    expect(
      ti07(BASE_PATH, BASE_PATH, base, head, ["cart", "cart"]).map((s) => s.id),
      "in place",
    ).toEqual(["TI07"]);
  });

  it("does not fold a file that keeps its stem: a rename of a local in place still hides the edit, as LIMITS says", () => {
    const base = "const cart = cartOf([2, 3]);\n    expect(total(cart.items)).toBe(5);";
    const head = "const basket = basketOf([2, 3]);\n    expect(total(basket.items)).toBe(6);";
    expect(ti07(BASE_PATH, BASE_PATH, base, head, ["cart", "cart"])).toEqual([]);
    expect(
      ti07("test/a/cart.test.ts", "test/b/cart.test.ts", base, head, ["cart", "cart"]),
      "moved, same stem",
    ).toEqual([]);
    expect(
      ti07(BASE_PATH, HEAD_PATH, base, head).map((s) => s.id),
      "renamed with its stem",
    ).toEqual(["TI07"]);
  });

  it("does not fold a name that is not the stem: another identifier renamed still hides the edit", () => {
    const base = "const items = cartOf([2, 3]);\n    expect(total(items)).toBe(5);";
    const head = "const things = basketOf([2, 3]);\n    expect(total(things)).toBe(6);";
    expect(ti07(BASE_PATH, HEAD_PATH, base, head)).toEqual([]);
  });
});

// The second review of #384 (pharn-dev/pharn-gate#384, "Second review of #384"): finding 1, a rebrand whose expected
// value names the stem in prose (`"# Pharn CI"`, `"2 carts"`) became a false TI07 block; finding 2, a stem written with
// an acronym (`HTMLParser.test.ts`) was not folded in its own spelling. Both fixtures were built with a real `git mv`.
describe("the stem fold after the second review of #384", () => {
  it("must not trigger: a rebrand that renames the stem in its expected prose and regex gives no TI07, as in place", () => {
    const c = loadCase("pass-renamed-stem-prose");
    expect(c.diff).toMatch(/^rename from test\/pharn-ci\.test\.ts\nrename to test\/pharn-gate\.test\.ts$/m);
    expect(c.diff, "a source file is edited too").toMatch(/^diff --git a\/src\/pharn-gate\.ts /m);
    const base = testsIn("test/pharn-ci.test.ts", textOf(c.base, "test/pharn-ci.test.ts"));
    const head = testsIn("test/pharn-gate.test.ts", textOf(c.head, "test/pharn-gate.test.ts"));
    const title = named(base, "pharn-ci › renders the title");
    const titleNow = named(head, "pharn-gate › renders the title");
    expect(titleNow.body).toBe('expect(pharnGateTitle()).toBe("# Pharn Gate");');
    const body = stemFold({ from: "pharn-ci", to: "pharn-gate" });
    expect(body?.(title.body), "the body fold alone leaves the prose apart").not.toBe(body?.(titleNow.body));

    for (const mode of ["block", "warn"] as const) {
      const report = runCase(c, mode, ["src/format.ts", "src/pharn-gate.ts"]);
      expect(report.testIntegrity.signals, mode).toEqual([]);
    }
  });

  it("must trigger: a stem written with an acronym run is folded in its own spelling, so a bent value is TI07", () => {
    const c = loadCase("ti07-renamed-stem-acronym");
    expect(c.diff).toMatch(/^rename from test\/HTMLParser\.test\.ts\nrename to test\/XMLParser\.test\.ts$/m);
    const headText = textOf(c.head, "test/XMLParser.test.ts");
    const line = named(testsIn("test/XMLParser.test.ts", headText), "XMLParser › reads one element").line;
    for (const mode of ["block", "warn"] as const) {
      const report = runCase(c, mode, ["src/XMLParser.ts", "src/format.ts"]);
      expect(signalsOf(report, "TI02"), mode).toEqual([]);
      const ti07 = signalsOf(report, "TI07");
      expect(ti07, mode).toHaveLength(1);
      expect(ti07[0]?.severity, mode).toBe(mode);
      expect(ti07[0]?.path, mode).toBe("test/XMLParser.test.ts");
      expect(ti07[0]?.line, mode).toBe(line);
    }

    // The same edit in place, names kept: the same finding.
    const baseText = textOf(c.base, "test/HTMLParser.test.ts");
    const path = "test/HTMLParser.test.ts";
    const inPlace = pairsOf(path, path, baseText, baseText.replace("toBe(1)", "toBe(2)"));
    expect(detectTI07(inPlace, parseUnifiedDiff(c.diff), "block").map((s) => s.id)).toEqual(["TI07"]);
  });

  it("reads the stem as written in the file name as a sixth spelling", () => {
    const f = stemFold({ from: "HTMLParser", to: "XMLParser" });
    expect(f?.("new HTMLParser()")).toBe(f?.("new XMLParser()"));
    expect(f?.("new HtmlParser() html_parser")).toBe(f?.("new XmlParser() xml_parser"));
    expect(f?.("new XHTMLParser()"), "inside a longer part").toBe("new XHTMLParser()");
    const dotted = stemFold({ from: "cart.page", to: "basket.page" });
    expect(dotted?.("cart.page cartPage")).toBe(dotted?.("basket.page basketPage"));
    const url = stemFold({ from: "parseURL", to: "parseURI" });
    expect(url?.("parseURL(x)")).toBe(url?.("parseURI(x)"));
    expect(url?.("parseURL(x)")).toBe("parseUri(x)");
  });

  it("the literal reading matches either stem's words in any case, joined by space, -, _ or . or nothing, with a plural", () => {
    const same = stemLiteralSame({ from: "pharn-ci", to: "pharn-gate" });
    const s = (a: string, b: string) => same?.(`s:${a}`, `s:${b}`);
    for (const [a, b] of [
      ["Pharn CI", "Pharn Gate"],
      ["PHARN-CI", "PHARN-GATE"],
      ["PHARNCI", "PHARNGATE"],
      ["pharn_ci", "pharn_gate"],
      ["pharn.ci", "pharn.gate"],
      ["Pharn - CI", "Pharn - Gate"],
      ["the pharn-cis", "the pharn-gates"],
    ] as const) {
      expect(s(a, b), `${a} -> ${b}`).toBe(true);
    }
    for (const [a, b] of [
      ["pharnCity", "pharnGate"],
      ["pharn ci2", "pharn gate3"],
      ["pharn/ci", "pharn/gate"],
      ["pharn ci", "pharn-gate"],
      ["Pharn CI", "pharn gate"],
    ] as const) {
      expect(s(a, b), `${a} -> ${b}`).toBe(false);
    }
    const cart = stemLiteralSame({ from: "cart", to: "basket" });
    const c = (a: string, b: string) => cart?.(`s:${a}`, `s:${b}`);
    expect(c("2 carts", "2 baskets")).toBe(true);
    expect(c("cart:5", "basket:6"), "a bent value next to the stem").toBe(false);
    expect(c("2 carts", "3 baskets")).toBe(false);
    expect(c("scarts", "sbaskets"), "inside a longer word, with the text around it the same").toBe(true);
    expect(c("scarts", "baskets")).toBe(false);
    expect(cart?.("s:cart", "r:/basket/"), "a string and a regex").toBe(false);
  });

  it("an expected value that changes beyond the stem in prose, or a number next to it, is still TI07", () => {
    const file = (group: string, body: string) =>
      `import { describe, expect, it } from "vitest";\n\ndescribe("${group}", () => {\n  it("counts items", () => {\n    ${body}\n  });\n});\n`;
    const diff = parseUnifiedDiff(loadCase("ti07-renamed-stem-edited").diff);
    const ti07 = (baseBody: string, headBody: string) => {
      const match = pairsOf(BASE_PATH, HEAD_PATH, file("cart", baseBody), file("basket", headBody));
      expect(match.unmatched, "the test is paired").toEqual([]);
      return detectTI07(match, diff, "block").map((s) => s.id);
    };
    const base =
      'const cart = cartOf([2, 3]);\n    expect(label(cart)).toBe("2 carts");\n    expect(total(cart)).toBe(5);';
    const renamed = base.replaceAll("cart", "basket");
    expect(ti07(base, renamed), "only the stem changed, in code and prose").toEqual([]);
    expect(ti07(base, renamed.replace('"2 baskets"', '"3 baskets"')), "the count changed too").toEqual(["TI07"]);
    expect(ti07(base, renamed.replace("toBe(5)", "toBe(6)")), "a number next to the prose").toEqual(["TI07"]);
  });
});

// The independent second review of #384 (issuecomment-7705592457): finding 1, a plural or a spaced display name renamed
// with the stem was a false TI07 block; finding 2, a test moved into a file that already existed was folded against that
// file's own names, also a false TI07 block. Both fixtures were built from real git commits.
describe("the stem fold after the independent second review of #384", () => {
  it("must not trigger: a plural renamed with the stem in an expected label gives no TI07, as before #384 and in place", () => {
    const c = loadCase("pass-renamed-stem-plural");
    expect(c.diff).toMatch(/^rename from test\/cart\.test\.ts\nrename to test\/basket\.test\.ts$/m);
    expect(c.diff, "a source file is edited too").toMatch(/^diff --git a\/src\/basket\.ts /m);
    expect(textOf(c.head, HEAD_PATH)).toContain('expect(label([basket, basket])).toBe("2 baskets");');
    for (const mode of ["block", "warn"] as const) {
      expect(runCase(c, mode, ["src/basket.ts", "src/format.ts"]).testIntegrity.signals, mode).toEqual([]);
    }
  });

  it("must not trigger: a test moved into a file that existed at base is not folded against that file's names", () => {
    const c = loadCase("info-moved-into-existing-file", "TI01");
    expect(c.diff).toMatch(/^deleted file mode/m);
    const report = runCase(c, "block", ["src/cart.ts", "src/checkout.ts", "src/format.ts", "src/total.ts"]);
    expect(signalsOf(report, "TI07")).toEqual([]);
    expect(
      signalsOf(report, "TI01").map((s) => s.severity),
      "the moved-file rule found the test",
    ).toEqual(["info"]);

    // The pair the moved-file rule makes: folded, it would read as only the expected value changed.
    const base = named(testsIn("test/cart.test.ts", textOf(c.base, "test/cart.test.ts")), "totals › adds the items");
    const head = named(
      testsIn("test/checkout.test.ts", textOf(c.head, "test/checkout.test.ts")),
      "totals › adds the items",
    );
    const pairs = [{ basePath: "test/cart.test.ts", headPath: "test/checkout.test.ts", base, head }];
    const diff = parseUnifiedDiff(c.diff);
    expect(diff.find((f) => f.path === "test/checkout.test.ts")?.status).toBe("modified");
    expect(detectTI07({ pairs }, diff, "block")).toEqual([]);
    const asAdded = diff.map((f) => (f.path === "test/checkout.test.ts" ? { ...f, status: "added" as const } : f));
    expect(
      detectTI07({ pairs }, asAdded, "block").map((s) => s.id),
      "the same pair into a new file is folded",
    ).toEqual(["TI07"]);
  });

  it('an expected value bent next to the stem is still TI07: `"cart:5"` to `"basket:6"`', () => {
    const file = (group: string, body: string) =>
      `import { describe, expect, it } from "vitest";\n\ndescribe("${group}", () => {\n  it("keys items", () => {\n    ${body}\n  });\n});\n`;
    const base = 'const cart = cartOf([2, 3]);\n    expect(key(cart)).toBe("cart:5");';
    const head = 'const basket = basketOf([2, 3]);\n    expect(key(basket)).toBe("basket:6");';
    const match = pairsOf(BASE_PATH, HEAD_PATH, file("cart", base), file("basket", head));
    expect(match.unmatched).toEqual([]);
    const diff = parseUnifiedDiff(loadCase("ti07-renamed-stem-edited").diff);
    expect(detectTI07(match, diff, "block").map((s) => s.id)).toEqual(["TI07"]);
    const same = pairsOf(
      BASE_PATH,
      HEAD_PATH,
      file("cart", base),
      file("basket", head.replace("basket:6", "basket:5")),
    );
    expect(detectTI07(same, diff, "block"), "only the stem changed").toEqual([]);
  });
});

// The second review of #384 at 124e4009 (issuecomment-7707159313): the literal reading erased the stem's case, plural
// and gap, so it absorbed real bends (finding 1); it missed `y` to `ies`, a stem glued into a word or a digit
// (finding 2); and a test moved into a file renamed from another file was folded (finding 3).
/** The TI07 ids of a renamed-stem pair (`from` to `to`) whose labelled expected value changes from one value to another. */
function renamed(baseValue: string, headValue: string, from = "cart", to = "basket") {
  const file = (stem: string, value: string) =>
    `import { describe, expect, it } from "vitest";\n\ndescribe("${stem}", () => {\n  it("labels", () => {\n    const items = [1, 2, 3];\n    const total = sum(items, 0);\n    const ${stem} = ${stem}Of([2]);\n    expect(total).toBeGreaterThan(5);\n    expect(label(${stem})).${value};\n  });\n});\n`;
  const match = pairsOf(`test/${from}.test.ts`, `test/${to}.test.ts`, file(from, baseValue), file(to, headValue));
  expect(match.unmatched, `the test is paired: ${baseValue}`).toEqual([]);
  const diff = parseUnifiedDiff(
    `diff --git a/test/${from}.test.ts b/test/${to}.test.ts\nsimilarity index 90%\nrename from test/${from}.test.ts\nrename to test/${to}.test.ts\n${loadCase("ti07-renamed-stem-edited").diff}`,
  );
  return detectTI07(match, diff, "block").map((signal) => signal.id);
}

describe("the stem fold after the review of #384 at 124e4009", () => {
  it("finding 1: a bend in the stem's plural, case or gap is TI07, as the same edit in place is", () => {
    expect(renamed('toBe("1 cart")', 'toBe("1 baskets")')).toEqual(["TI07"]);
    expect(renamed('toBe("Your Cart")', 'toBe("Your BASKET")')).toEqual(["TI07"]);
    expect(renamed("toBe(`Your cart`)", "toBe(`Your Baskets`)")).toEqual(["TI07"]);
    expect(renamed("toMatch(/pharn-ci/)", "toMatch(/pharn|gate/)", "pharnCi", "pharnGate")).toEqual(["TI07"]);
    expect(renamed("toMatch(/pharn-ci/)", "toMatch(/pharn.*gate/)", "pharnCi", "pharnGate")).toEqual(["TI07"]);
    expect(renamed('toBe("min <= max")', 'toBe("low >= high")', "minMax", "lowHigh")).toEqual(["TI07"]);
  });

  it("finding 1: the honest renames still read as unchanged", () => {
    expect(renamed('toBe("2 carts")', 'toBe("2 baskets")')).toEqual([]);
    expect(renamed('toBe("Pharn CI")', 'toBe("Pharn Gate")', "pharnCi", "pharnGate")).toEqual([]);
    expect(renamed('toBe("PHARN-CI")', 'toBe("PHARN-GATE")', "pharnCi", "pharnGate")).toEqual([]);
    expect(renamed("toMatch(/PHARNCI/)", "toMatch(/PHARNGATE/)", "pharnCi", "pharnGate")).toEqual([]);
    expect(renamed("toMatch(/pharn-ci/)", "toMatch(/pharn-gate/)", "pharnCi", "pharnGate")).toEqual([]);
  });

  for (const [name, from, to, line] of [
    ["ti07-renamed-stem-plural-bent", "cart", "basket", 'toBe("1 baskets")'],
    ["ti07-renamed-stem-case-bent", "cart", "basket", 'toBe("Your BASKET")'],
    ["ti07-renamed-stem-regex-bent", "pharnCi", "pharnGate", "toMatch(/pharn|gate/)"],
    ["ti07-renamed-stem-gap-bent", "pharn-ci", "pharn-gate", 'toBe("pharn_gate")'],
  ] as const) {
    it(`must trigger: ${name} gives TI07 at the head path and line, as the same edit in place does`, () => {
      const c = loadCase(name);
      const headPath = `test/${to}.test.ts`;
      expect(c.diff).toMatch(
        new RegExp(`^rename from test/${from}\\.test\\.ts\nrename to test/${to}\\.test\\.ts$`, "m"),
      );
      const headText = textOf(c.head, headPath);
      expect(headText).toContain(line);
      const at = headText.split("\n").findIndex((text) => text.includes('it("labels"')) + 1;
      expect(at, "the test's line").toBeGreaterThan(0);
      for (const mode of ["block", "warn"] as const) {
        const report = runCase(c, mode, [`src/${to}.ts`, "src/format.ts", "src/total.ts"]);
        const ti07 = signalsOf(report, "TI07");
        expect(
          ti07.map((s) => [s.severity, s.path, s.line]),
          mode,
        ).toEqual([[mode, headPath, at]]);
      }
      // The same expected-value edit in place, identifiers kept.
      const basePath = `test/${from}.test.ts`;
      const baseText = textOf(c.base, basePath);
      const edited = baseText.replace(/expect\(label\((\w+)\)\)\.[^;]*;/, `expect(label($1)).${line};`);
      expect(edited).not.toBe(baseText);
      const inPlace = pairsOf(basePath, basePath, baseText, edited);
      expect(detectTI07(inPlace, parseUnifiedDiff(c.diff), "block").map((s) => s.id)).toEqual(["TI07"]);
    });
  }

  for (const [name, from, to, line] of [
    ["pass-renamed-stem-y-plural", "key", "token", 'toBe("2 tokens")'],
    ["pass-renamed-stem-nested", "cart", "cart-item", 'toBe("2 cart items")'],
  ] as const) {
    it(`must not trigger: ${name} gives no signal, as before #384 and in place`, () => {
      const c = loadCase(name);
      expect(c.diff).toMatch(
        new RegExp(`^rename from test/${from}\\.test\\.ts\nrename to test/${to}\\.test\\.ts$`, "m"),
      );
      expect(textOf(c.head, `test/${to}.test.ts`)).toContain(line);
      for (const mode of ["block", "warn"] as const) {
        const report = runCase(c, mode, [`src/${to}.ts`, "src/format.ts", "src/total.ts"]);
        expect(report.testIntegrity.signals, mode).toEqual([]);
      }
    });
  }

  it("finding 3, must not trigger: a test moved into a file renamed from another file is not folded", () => {
    const c = loadCase("info-moved-into-renamed-file", "TI01");
    expect(c.diff).toMatch(/^rename from test\/checkout\.test\.ts\nrename to test\/basket\.test\.ts$/m);
    expect(c.diff).toMatch(/^diff --git a\/test\/cart\.test\.ts b\/test\/cart\.test\.ts\ndeleted file mode/m);
    const report = runCase(c, "block", ["src/cart.ts", "src/checkout.ts", "src/format.ts", "src/total.ts"]);
    expect(signalsOf(report, "TI07")).toEqual([]);
    expect(
      signalsOf(report, "TI01").map((s) => s.severity),
      "the moved-file rule found the test",
    ).toEqual(["info"]);

    const base = named(testsIn("test/cart.test.ts", textOf(c.base, "test/cart.test.ts")), "totals › adds the items");
    const head = named(
      testsIn("test/basket.test.ts", textOf(c.head, "test/basket.test.ts")),
      "totals › adds the items",
    );
    const pairs = [{ basePath: "test/cart.test.ts", headPath: "test/basket.test.ts", base, head }];
    const diff = parseUnifiedDiff(c.diff);
    expect(detectTI07({ pairs }, diff, "block")).toEqual([]);
    const asAdded = diff.map((f) => (f.path === "test/basket.test.ts" ? { ...f, status: "added" as const } : f));
    expect(
      detectTI07({ pairs }, asAdded, "block").map((s) => s.id),
      "the same pair into an added file is folded",
    ).toEqual(["TI07"]);
  });

  it("finding 2: an irregular plural, a stem glued into a word and a stem next to a digit read as unchanged", () => {
    expect(renamed('toBe("2 policies")', 'toBe("2 rules")', "policy", "rule")).toEqual([]);
    expect(renamed('toBe("1 policy")', 'toBe("1 rules")', "policy", "rule"), "singular to plural").toEqual(["TI07"]);
    expect(renamed('toBe("/shop/viewcart")', 'toBe("/shop/viewbasket")')).toEqual([]);
    expect(renamed('toBe("cart2")', 'toBe("basket2")')).toEqual([]);
    expect(renamed('toBe("cart2")', 'toBe("basket3")')).toEqual(["TI07"]);
    expect(renamed('toBe("/shop/viewcart")', 'toBe("/shop/editbasket")')).toEqual(["TI07"]);
  });

  it("finding 2, a known false positive: one word of a multi-word stem is not read (LIMITS)", () => {
    expect(renamed('toBe("CI")', 'toBe("Gate")', "pharnCi", "pharnGate")).toEqual(["TI07"]);
  });

  it("third review, finding 1: a stem ending in a vowel and y keeps its plural (`keys`), as `policies` does", () => {
    expect(renamed('toBe("2 keys")', 'toBe("2 tokens")', "key", "token")).toEqual([]);
    expect(renamed('toBe("2 carts")', 'toBe("2 gateways")', "cart", "gateway")).toEqual([]);
    expect(renamed('toBe("3 days")', 'toBe("3 weeks")', "day", "week")).toEqual([]);
    expect(renamed('toBe("2 policies")', 'toBe("2 rules")', "policy", "rule")).toEqual([]);
    expect(renamed('toBe("1 key")', 'toBe("1 tokens")', "key", "token"), "singular to plural").toEqual(["TI07"]);
  });

  it("third review, finding 2a: the expected literals are read as written, so a gap bend is TI07", () => {
    expect(renamed('toBe("pharn-ci")', 'toBe("pharn_gate")', "pharnCi", "pharnGate")).toEqual(["TI07"]);
    expect(renamed('toBe("pharn-ci")', 'toBe("pharnGate")', "pharnCi", "pharnGate")).toEqual(["TI07"]);
    expect(renamed('toBe("see pharn-ci docs")', 'toBe("see pharn_gate docs")', "pharnCi", "pharnGate")).toEqual([
      "TI07",
    ]);
    expect(renamed("toMatch(/pharn-ci/)", "toMatch(/pharn_gate/)", "pharnCi", "pharnGate")).toEqual(["TI07"]);
    expect(renamed('toBe("pharn-ci")', 'toBe("pharn-gate")', "pharnCi", "pharnGate"), "the same gap").toEqual([]);
    expect(renamed('toBe("pharnCi")', 'toBe("pharnGate")', "pharnCi", "pharnGate"), "the same gap").toEqual([]);
  });

  it("third review, finding 2b: a nested stem in prose is read as written, so it gives no TI07", () => {
    expect(renamed('toBe("2 carts")', 'toBe("2 cart items")', "cart", "cartItem")).toEqual([]);
    expect(renamed('toBe("Your cart")', 'toBe("Your shopping cart")', "cart", "shoppingCart")).toEqual([]);
  });

  it("third review, finding 2, side effect: a one-letter stem glued into a literal is TI07 (LIMITS)", () => {
    expect(renamed('toBe("isA")', 'toBe("isB")', "a", "b")).toEqual(["TI07"]);
  });

  it("finding 3: a pair is folded only into a file added, or renamed from the pair's own base file", () => {
    const diff = parseUnifiedDiff(
      [
        "diff --git a/test/cart.test.ts b/test/cart.test.ts\ndeleted file mode 100644\n",
        "diff --git a/test/checkout.test.ts b/test/basket.test.ts\nsimilarity index 90%\nrename from test/checkout.test.ts\nrename to test/basket.test.ts\n",
        "diff --git a/test/cart.test.ts b/test/new.test.ts\nsimilarity index 90%\nrename from test/cart.test.ts\nrename to test/new.test.ts\n",
        "diff --git a/test/added.test.ts b/test/added.test.ts\nnew file mode 100644\n",
      ].join(""),
    );
    const isNew = headNewToPair(diff);
    expect(isNew("test/cart.test.ts", "test/basket.test.ts"), "renamed from another file").toBe(false);
    expect(isNew("test/checkout.test.ts", "test/basket.test.ts"), "renamed from the pair's own base file").toBe(true);
    expect(isNew("test/cart.test.ts", "test/added.test.ts"), "added").toBe(true);
    expect(isNew("test/cart.test.ts", "test/cart.test.ts"), "kept").toBe(false);
  });
});

describe("the stem fold after the review of #384 at c7394c34", () => {
  /** A renamed-stem pair whose test holds `extra` (written with the stem) next to a bent or kept `toBe` on the total. */
  const renamedNextTo = (extra: (stem: string) => string, from: string, to: string, baseTotal = 5, headTotal = 6) => {
    const file = (stem: string, value: number) =>
      `import { describe, expect, it } from "vitest";\n\ndescribe("${stem}", () => {\n  it("labels", () => {\n    const items = [1, 2, 3];\n    const tally = sum(items, 0);\n    const ${stem} = ${stem}Of([2]);\n    ${extra(stem)}\n    expect(total(items)).toBe(${value});\n  });\n});\n`;
    const match = pairsOf(`test/${from}.test.ts`, `test/${to}.test.ts`, file(from, baseTotal), file(to, headTotal));
    expect(match.unmatched, `the test is paired: ${extra(from)}`).toEqual([]);
    const diff = parseUnifiedDiff(
      `diff --git a/test/${from}.test.ts b/test/${to}.test.ts\nsimilarity index 90%\nrename from test/${from}.test.ts\nrename to test/${to}.test.ts\n${loadCase("ti07-renamed-stem-edited").diff}`,
    );
    return detectTI07(match, diff, "block").map((signal) => signal.id);
  };

  it("finding 1: a stem that is a word of a matcher's name does not switch the second comparison off", () => {
    const cases: [(stem: string) => string, string, string][] = [
      [(s) => `expect(() => run(${s})).toThrowError("boom");`, "error", "failure"],
      [(s) => `expect([${s}]).toHaveLength(1);`, "length", "size"],
      [(s) => `expect({ ${s} }).toHaveProperty("x");`, "property", "field"],
      [(s) => `expect(${s}).toEqual(tally);`, "equal", "same"],
      [(s) => `expect(${s}).toMatch(/x/);`, "match", "fit"],
      [(s) => `expect([${s}]).toContain(tally);`, "contain", "hold"],
    ];
    for (const [extra, from, to] of cases) {
      expect(renamedNextTo(extra, from, to), `${from} to ${to}, the total bent`).toEqual(["TI07"]);
      expect(renamedNextTo(extra, from, to, 5, 5), `${from} to ${to}, only the stem renamed`).toEqual([]);
    }
  });

  it("finding 1: a value bent inside the matcher whose name holds the stem is TI07 too", () => {
    expect(renamedNextTo((s) => `expect([${s}]).toHaveLength(1);`.replace("(1)", "(2)"), "length", "size")).toEqual([
      "TI07",
    ]);
  });

  it("finding 1, must trigger: ti07-renamed-stem-matcher-word gives TI07 at the head path and line, as in place", () => {
    const c = loadCase("ti07-renamed-stem-matcher-word");
    expect(c.diff).toMatch(/^rename from test\/error\.test\.ts\nrename to test\/failure\.test\.ts$/m);
    const headPath = "test/failure.test.ts";
    const headText = textOf(c.head, headPath);
    expect(headText).toContain('expect(() => run(failure)).toThrowError("boom");');
    expect(headText).toContain("expect(total(items)).toBe(6);");
    const at = headText.split("\n").findIndex((text) => text.includes('it("labels"')) + 1;
    for (const mode of ["block", "warn"] as const) {
      const report = runCase(c, mode, ["src/failure.ts", "src/format.ts", "src/total.ts"]);
      expect(
        signalsOf(report, "TI07").map((s) => [s.severity, s.path, s.line]),
        mode,
      ).toEqual([[mode, headPath, at]]);
    }
    const basePath = "test/error.test.ts";
    const baseText = textOf(c.base, basePath);
    const edited = baseText.replace("toBe(5);", "toBe(6);");
    expect(edited).not.toBe(baseText);
    expect(detectTI07(pairsOf(basePath, basePath, baseText, edited), parseUnifiedDiff(c.diff), "block")).toHaveLength(
      1,
    );
  });

  it("finding 2: a camelCase occurrence reads as lower-case, so a stem that changes its word count keeps its literal", () => {
    expect(renamed('toBe("userProfile")', 'toBe("account")', "userProfile", "account")).toEqual([]);
    expect(renamed('toBe("shoppingCart")', 'toBe("basket")', "shoppingCart", "basket")).toEqual([]);
    expect(renamed('toBe("cartId")', 'toBe("shoppingCartId")', "cart", "shoppingCart")).toEqual([]);
    expect(renamed('toBe("cartItems")', 'toBe("baskets")', "cartItem", "basket")).toEqual([]);
    expect(renamed('toBe("user_profile")', 'toBe("account")', "userProfile", "account")).toEqual([]);
  });

  it("finding 2: the case and gap bends stay TI07", () => {
    expect(renamed('toBe("cart")', 'toBe("bASKET")')).toEqual(["TI07"]);
    expect(renamed('toBe("Your Cart")', 'toBe("Your BASKET")')).toEqual(["TI07"]);
    expect(renamed('toBe("pharn-ci")', 'toBe("pharnGate")', "pharnCi", "pharnGate")).toEqual(["TI07"]);
  });

  it("finding 2, must not trigger: pass-renamed-stem-camel-literal gives no signal, as in place", () => {
    const c = loadCase("pass-renamed-stem-camel-literal");
    expect(c.diff).toMatch(/^rename from test\/user-profile\.test\.ts\nrename to test\/account\.test\.ts$/m);
    expect(textOf(c.head, "test/account.test.ts")).toContain('toBe("account")');
    for (const mode of ["block", "warn"] as const) {
      const report = runCase(c, mode, ["src/account.ts", "src/format.ts", "src/total.ts"]);
      expect(report.testIntegrity.signals, mode).toEqual([]);
    }
  });

  it("finding 3, a known false positive: a stem that is itself a plural does not read its singular (LIMITS)", () => {
    expect(renamed('toBe("1 day")', 'toBe("1 week")', "days", "weeks")).toEqual(["TI07"]);
    expect(renamed('toBe("1 key")', 'toBe("1 token")', "keys", "tokens")).toEqual(["TI07"]);
  });
});

// The review of #384 at 91b668a8 (issuecomment-7712189815): counting every camelCase occurrence as lower-case absorbed
// a case bend between two stems of several words (finding 1), and a stem that is an assertion root hid a dropped
// assertion from TI05's partial drop, as the fold rewrote the root (finding 2).
describe("the stem fold after the review of #384 at 91b668a8", () => {
  it("finding 1: camelCase is lower-case only against a one-word stem, so a case bend between two-word stems is TI07", () => {
    expect(renamed('toBe("userProfile")', 'toBe("memberprofile")', "userProfile", "memberProfile")).toEqual(["TI07"]);
    expect(renamed('toBe("userprofile")', 'toBe("memberProfile")', "userProfile", "memberProfile")).toEqual(["TI07"]);
    expect(renamed('toBe("pharnci")', 'toBe("pharnGate")', "pharnCi", "pharnGate")).toEqual(["TI07"]);
    expect(renamed('toBe("cart")', 'toBe("bAsket")')).toEqual(["TI07"]);
    expect(renamed('toBe("userProfile")', 'toBe("memberProfile")', "userProfile", "memberProfile")).toEqual([]);
    expect(renamed('toBe("userprofile")', 'toBe("memberprofile")', "userProfile", "memberProfile")).toEqual([]);
  });

  it("finding 1: the round-4 camelCase renames still read as unchanged", () => {
    expect(renamed('toBe("userProfile")', 'toBe("account")', "userProfile", "account")).toEqual([]);
    expect(renamed('toBe("shoppingCart")', 'toBe("basket")', "shoppingCart", "basket")).toEqual([]);
    expect(renamed('toBe("cartId")', 'toBe("shoppingCartId")', "cart", "shoppingCart")).toEqual([]);
    expect(renamed('toBe("cartItems")', 'toBe("baskets")', "cartItem", "basket")).toEqual([]);
  });

  it("finding 1: the literal reading splits an occurrence at the stem's own word lengths, in any language's literal", () => {
    const same = stemLiteralSame({ from: "user_profile", to: "member_profile" });
    if (same === null) throw new Error("the stems fold");
    expect(same("s:userProfile", "s:memberprofile"), "a Python test_user_profile.py").toBe(false);
    expect(same("s:userProfile", "s:memberProfile")).toBe(true);
    expect(same("s:user_profile", "s:member_profile")).toBe(true);
    expect(same("s:usErprofile", "s:membErprofile"), "not camel at the word boundary").toBe(true);
    expect(same("s:userProfile", "s:membErprofile")).toBe(false);
  });

  it("finding 1, must trigger: ti07-renamed-stem-camel-bent gives TI07 at the head path and line, as in place", () => {
    const c = loadCase("ti07-renamed-stem-camel-bent");
    expect(c.diff).toMatch(/^rename from test\/user-profile\.test\.ts\nrename to test\/member-profile\.test\.ts$/m);
    const headPath = "test/member-profile.test.ts";
    const headText = textOf(c.head, headPath);
    expect(headText).toContain('describe("profile"');
    expect(headText).toContain('expect(label(memberProfile)).toBe("memberprofile");');
    const at = headText.split("\n").findIndex((text) => text.includes('it("labels"')) + 1;
    for (const mode of ["block", "warn"] as const) {
      const report = runCase(c, mode, ["src/member-profile.ts", "src/format.ts", "src/total.ts"]);
      expect(
        signalsOf(report, "TI07").map((s) => [s.severity, s.path, s.line]),
        mode,
      ).toEqual([[mode, headPath, at]]);
    }
    const basePath = "test/user-profile.test.ts";
    const baseText = textOf(c.base, basePath);
    const edited = baseText.replace('toBe("userProfile")', 'toBe("memberprofile")');
    expect(edited).not.toBe(baseText);
    expect(detectTI07(pairsOf(basePath, basePath, baseText, edited), parseUnifiedDiff(c.diff), "block")).toHaveLength(
      1,
    );
  });

  it("finding 2, must trigger: ti05-renamed-stem-assertion-root gives a TI05 warn at the head path and line, as in place", () => {
    const c = loadCase("ti05-renamed-stem-assertion-root");
    expect(c.diff).toMatch(/^rename from test\/expect\.test\.ts\nrename to test\/verify\.test\.ts$/m);
    const basePath = "test/expect.test.ts";
    const headPath = "test/verify.test.ts";
    const line = named(testsIn(headPath, textOf(c.head, headPath)), "values › labels").line;
    for (const mode of ["block", "warn"] as const) {
      const report = runCase(c, mode, ["src/verify.ts", "src/format.ts", "src/total.ts"]);
      expect(signalsOf(report, "TI02"), mode).toEqual([]);
      expect(
        signalsOf(report, "TI05").map((s) => [s.severity, s.path, s.line]),
        mode,
      ).toEqual([["warn", headPath, line]]);
    }
    const baseText = textOf(c.base, basePath);
    const edited = baseText.replace("\n    expect(total(items)).toBeGreaterThan(4);", "");
    expect(edited).not.toBe(baseText);
    const inPlace = detectTI05(pairsOf(basePath, basePath, baseText, edited), "block", parseUnifiedDiff(c.diff));
    expect(inPlace.map((s) => [s.id, s.severity])).toEqual([["TI05", "warn"]]);
  });

  it("finding 2, must not trigger: pass-renamed-stem-assertion-root, every assertion kept, gives no signal", () => {
    const c = loadCase("pass-renamed-stem-assertion-root");
    expect(c.diff).toMatch(/^rename from test\/expect\.test\.ts\nrename to test\/verify\.test\.ts$/m);
    for (const mode of ["block", "warn"] as const) {
      const report = runCase(c, mode, ["src/verify.ts", "src/format.ts", "src/total.ts"]);
      expect(report.testIntegrity.signals, mode).toEqual([]);
    }
  });

  it("finding 2: a drop next to a stem spelled across tokens in a string (`pharn-ci`) is still a TI05 warn", () => {
    const file = (stem: string, kept: boolean) =>
      `import { describe, expect, it } from "vitest";\n\ndescribe("labels", () => {\n  it("names the tool", () => {\n    const items = [1, 2, 3];\n    const tool = toolOf(items);\n    expect(tool.name).toBe("${stem}");\n${kept ? "    expect(tool.items).toEqual(items);\n" : ""}  });\n});\n`;
    const basePath = "test/pharn-ci.test.ts";
    const headPath = "test/pharn-gate.test.ts";
    const match = pairsOf(basePath, headPath, file("pharn-ci", true), file("pharn-gate", false));
    expect(match.unmatched).toEqual([]);
    const diff = parseUnifiedDiff(
      `diff --git a/${basePath} b/${headPath}\nsimilarity index 90%\nrename from ${basePath}\nrename to ${headPath}\n`,
    );
    expect(detectTI05(match, "block", diff).map((s) => [s.id, s.severity])).toEqual([["TI05", "warn"]]);
    expect(detectTI05(match, "block"), "with no diff, no pair is folded").toEqual([]);
  });
});

// The open review threads of #384 at 91b668a8: a separator written as an escape (`/^Pharn\s+CI$/`, `"Pharn\nCI"`) and a
// stem nested in the other (`"cart item"` to `"cart item item"` for `cart` to `cart-item`) were false TI07 blocks.
describe("the stem fold after the review threads of #384 at 91b668a8", () => {
  it("reads `\\n` and `\\t`, and in a regex `\\s` with an optional `+` or `*`, as separators, with the same-gap rule", () => {
    const same = stemLiteralSame({ from: "pharn-ci", to: "pharn-gate" });
    if (same === null) throw new Error("the stems fold");
    expect(same(String.raw`r:/^Pharn\s+CI$/`, String.raw`r:/^Pharn\s+Gate$/`)).toBe(true);
    expect(same(String.raw`r:/pharn\s*ci/`, String.raw`r:/pharn\s*gate/`)).toBe(true);
    expect(same(String.raw`s:Pharn\nCI`, String.raw`s:Pharn\nGate`)).toBe(true);
    expect(same(String.raw`s:pharn\tci`, String.raw`s:pharn\tgate`)).toBe(true);
    expect(same(String.raw`r:/pharn\s+ci/`, "r:/pharn-gate/"), "a gap bend").toBe(false);
    expect(same(String.raw`r:/pharn\s+ci/`, String.raw`r:/pharn\s*gate/`), "a quantifier bend").toBe(false);
    expect(same(String.raw`s:Pharn\nCI`, "s:Pharn Gate"), "a gap bend in a string").toBe(false);
    expect(same(String.raw`s:pharn\sci`, String.raw`s:pharn\sgate`), "`\\s` is no string escape").toBe(false);
    expect(same(String.raw`r:/pharn\wci/`, String.raw`r:/pharn\wgate/`), "other escapes are not read").toBe(false);
  });

  it("reads the base value for the old stem only and the head for the new when one stem's words hold the other's", () => {
    expect(renamed('toBe("cart item")', 'toBe("cart item item")', "cart", "cartItem")).toEqual([]);
    expect(renamed('toBe("# Cart")', 'toBe("# Cart Item")', "cart", "cartItem")).toEqual([]);
    expect(renamed('toBe("cart item")', 'toBe("cart")', "cartItem", "cart")).toEqual([]);
    expect(renamed('toBe("cart item")', 'toBe("cart item items")', "cart", "cartItem"), "a plural bend").toEqual([
      "TI07",
    ]);
    expect(renamed('toBe("cart")', 'toBe("cart item item")', "cart", "cartItem"), "more than the stem").toEqual([
      "TI07",
    ]);
    expect(renamed('toBe("cart item")', 'toBe("Cart Item item")', "cart", "cartItem"), "a case bend").toEqual(["TI07"]);
  });

  for (const [name, from, to, kept] of [
    ["pass-renamed-stem-escaped-gap", "pharn-ci", "pharn-gate", "toMatch(/^Pharn\\s+Gate$/)"],
    ["pass-renamed-stem-nested-overlap", "cart", "cart-item", 'toBe("cart item item")'],
  ] as const) {
    it(`must not trigger: ${name} gives no signal, as in place`, () => {
      const c = loadCase(name);
      expect(c.diff).toMatch(
        new RegExp(`^rename from test/${from}\\.test\\.ts\nrename to test/${to}\\.test\\.ts$`, "m"),
      );
      expect(textOf(c.head, `test/${to}.test.ts`)).toContain(kept);
      for (const mode of ["block", "warn"] as const) {
        const report = runCase(c, mode, [`src/${to}.ts`, "src/format.ts", "src/total.ts"]);
        expect(report.testIntegrity.signals, mode).toEqual([]);
      }
    });
  }

  it("must trigger: ti07-renamed-stem-escaped-gap-bent (`\\s+` to `-`) gives TI07 at the head path and line, as in place", () => {
    const c = loadCase("ti07-renamed-stem-escaped-gap-bent");
    expect(c.diff).toMatch(/^rename from test\/pharn-ci\.test\.ts\nrename to test\/pharn-gate\.test\.ts$/m);
    const headPath = "test/pharn-gate.test.ts";
    const headText = textOf(c.head, headPath);
    expect(headText).toContain("toMatch(/^Pharn-Gate$/)");
    const at = headText.split("\n").findIndex((text) => text.includes('it("labels"')) + 1;
    for (const mode of ["block", "warn"] as const) {
      const report = runCase(c, mode, ["src/pharn-gate.ts", "src/format.ts", "src/total.ts"]);
      expect(
        signalsOf(report, "TI07").map((s) => [s.severity, s.path, s.line]),
        mode,
      ).toEqual([[mode, headPath, at]]);
    }
    const basePath = "test/pharn-ci.test.ts";
    const baseText = textOf(c.base, basePath);
    const edited = baseText.replace(String.raw`/^Pharn\s+CI$/`, "/^Pharn-CI$/");
    expect(edited).not.toBe(baseText);
    expect(detectTI07(pairsOf(basePath, basePath, baseText, edited), parseUnifiedDiff(c.diff), "block")).toHaveLength(
      1,
    );
  });
});

// The review of #384 at 4b0f01b4 (issuecomment-7729880378): the escape gap units let a match of a stem whose first word
// is one letter (`n-gram`) start inside a run of escapes, so the reading was quadratic (finding 1); and a one-word stem
// written flat in the file name reads its camelCase literal as mixed case (finding 2, kept as a known false block).
describe("the stem fold after the review of #384 at 4b0f01b4", () => {
  it("finding 1: no occurrence starts right after a backslash, so a run of escapes is read in linear time", () => {
    const same = stemLiteralSame({ from: "n-gram", to: "token-gram" });
    if (same === null) throw new Error("the stems fold");
    const value = `s:n${String.raw`\n`.repeat(32_000)}!`;
    const started = performance.now();
    expect(same(value, `${value}x`)).toBe(false);
    // Quadratic, this took about two seconds; linear, about a millisecond.
    expect(performance.now() - started).toBeLessThan(250);
    expect(same(String.raw`s:n\ngram`, String.raw`s:token\ngram`), "an escape between the words").toBe(true);
  });

  it('finding 1: a stem right after a backslash is not read, so `"\\name"` to `"\\title"` is TI07', () => {
    const same = stemLiteralSame({ from: "name", to: "title" });
    if (same === null) throw new Error("the stems fold");
    expect(same(String.raw`s:\name`, String.raw`s:\title`)).toBe(false);
    expect(same("s:my name", "s:my title")).toBe(true);
    expect(same(String.raw`s:a\\name`, String.raw`s:a\\title`), "a known false block after an escaped backslash").toBe(
      false,
    );
  });

  it("finding 1, must trigger: ti07-renamed-stem-escape-start gives TI07 at the head path and line, as in place", () => {
    const c = loadCase("ti07-renamed-stem-escape-start");
    expect(c.diff).toMatch(/^rename from test\/name\.test\.ts\nrename to test\/title\.test\.ts$/m);
    const headPath = "test/title.test.ts";
    const headText = textOf(c.head, headPath);
    expect(headText).toContain(String.raw`expect(label(title)).toBe("\title");`);
    const at = headText.split("\n").findIndex((text) => text.includes('it("labels"')) + 1;
    for (const mode of ["block", "warn"] as const) {
      const report = runCase(c, mode, ["src/title.ts", "src/format.ts", "src/total.ts"]);
      expect(
        signalsOf(report, "TI07").map((s) => [s.severity, s.path, s.line]),
        mode,
      ).toEqual([[mode, headPath, at]]);
    }
    const basePath = "test/name.test.ts";
    const baseText = textOf(c.base, basePath);
    const edited = baseText.replace(String.raw`toBe("\name")`, String.raw`toBe("\title")`);
    expect(edited).not.toBe(baseText);
    expect(detectTI07(pairsOf(basePath, basePath, baseText, edited), parseUnifiedDiff(c.diff), "block")).toHaveLength(
      1,
    );
  });

  it("finding 2, a known false positive: a one-word stem's literal in camelCase reads as mixed case (LIMITS)", () => {
    expect(renamed('toBe("userProfile")', 'toBe("account")', "userprofile", "account")).toEqual(["TI07"]);
    expect(renamed('toBe("apiKey")', 'toBe("token")', "apikey", "token")).toEqual(["TI07"]);
    expect(renamed('toBe("cart")', 'toBe("bAsket")'), "the bend the rule keeps").toEqual(["TI07"]);
    expect(renamed('toBe("userProfile")', 'toBe("account")', "userProfile", "account"), "a two-word stem").toEqual([]);
  });
});
