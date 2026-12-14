import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseUnifiedDiff } from "../src/diff/unified.js";
import type { Report } from "../src/report.js";
import { stemFold, stemLiteralFold } from "../src/signals/stemRename.js";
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

  it("the literal fold reads either stem's words in any case, with a short gap or none, and a plural", () => {
    const f = stemLiteralFold({ from: "pharn-ci", to: "pharn-gate" });
    const mark = f?.("pharn-gate");
    for (const text of ["Pharn CI", "PHARNCI", "PHARN-CI", "pharn/ci", "Pharn - CI", "pharn    ci", "pharn-gates"]) {
      expect(f?.(text), text).toBe(mark);
    }
    for (const text of ["pharnCity", "xpharn ci", "pharn ci2", "pharn 2 ci"]) {
      expect(f?.(text), text).not.toBe(mark);
    }
    const cart = stemLiteralFold({ from: "cart", to: "basket" });
    expect(cart?.("2 carts")).toBe(cart?.("2 baskets"));
    expect(cart?.("cart:5"), "a bent value next to the stem").not.toBe(cart?.("basket:6"));
    expect(cart?.("2 carts")).not.toBe(cart?.("3 baskets"));
    expect(cart?.("scarts")).toBe("scarts");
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
    const renamed = base.replaceAll("cart", "basket").replace('"2 baskets"', '"2 baskets"');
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
