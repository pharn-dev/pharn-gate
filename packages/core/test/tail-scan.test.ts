import { describe, expect, it } from "vitest";
import {
  MAX_SPELLING_ATOMS,
  MAX_TAIL_SCAN_CHARS,
  tailAtoms,
  tailMatcherShape,
  tailScanFor,
  tailWordsHold,
} from "../src/diff/tailScan.js";
import { type DiffFile, parseUnifiedDiff } from "../src/diff/unified.js";
import type { Report } from "../src/report.js";
import { EXTEND_CALL, holdsExtendCall } from "../src/signals/alwaysTrue.js";
import { type CodeFileKind, codeFileKind, lineCutSignalFiles, textCutSignalFiles } from "../src/signals/signalFiles.js";
import { TAIL_TRIGGER_TABLES, type TailTriggerTable } from "../src/signals/tailTriggers.js";
import { tailAliasNames } from "../src/signals/ti03Aliases.js";
import { NODE_EXIT } from "../src/signals/ti03Exit.js";
import { fixture } from "./helpers.js";
import { stubPythonIndex } from "./python-index-stub.js";
import { expectValidReport } from "./schema.js";
import { check } from "./text-coverage.js";

// text-truncated-tail-scan-3 (F7): the diff reader's tail scan of a long added line, its uncapped ink test, the one
// classifier of a code file, the fail-closed fallback, the config-first order, the scanner of a renamed file, a Python
// import alias end to end, the alias names and the matcher-definition call. Every marker is built from parts or read
// from the tables at run time, and every long line is built with repeat(), so no source line of this file is long and
// none holds a literal marker a signal detects.

const CODE = "TEST_INTEGRITY_TEXT_TRUNCATED";
const PAD = " ".repeat(420);
const CLEAN = `${PAD}${'log("runs");'}`;
const FOCUS = ["it", ".on", "ly(", '"runs", () => {});'].join("");
const V8_START = ["/* v8 ", "ignore ", "start */"].join("");
const keepText = () => true;

/** A path of each kind of code file, by `kind/language`. */
const PATH_OF: Record<string, string> = {
  "test/jsts": "src/probe.test.ts",
  "test/python": "tests/test_probe.py",
  "test/go": "pkg/probe_test.go",
  "source/jsts": "src/probe.ts",
  "source/python": "src/probe.py",
};

/** A diff that modifies `path` by adding `added` lines after its line 10, in one hunk. */
function modified(path: string, added: readonly string[]): string {
  const head = [`diff --git a/${path} b/${path}`, "index 1111111..2222222 100644", `--- a/${path}`, `+++ b/${path}`];
  return `${[...head, `@@ -10,0 +11,${added.length} @@`, ...added.map((l) => `+${l}`)].join("\n")}\n`;
}

/** The one entry of a parsed diff for `path`. */
function entryOf(text: string, path: string): DiffFile {
  const found = parseUnifiedDiff(text, { keepText }).find((file) => file.path === path);
  expect(found, path).toBeDefined();
  return found as DiffFile;
}

/** Whether one added line marks the file at `path`: no clean verdict, and named by the long-line rule. */
function marks(path: string, line: string): boolean {
  const text = modified(path, [line]);
  const entry = entryOf(text, path);
  const named = lineCutSignalFiles(parseUnifiedDiff(text, { keepText })).includes(path);
  expect(entry.textAddedTailClean === true, `${path}: the clean flag agrees with the rule`).toBe(!named);
  return named;
}

/** The kinds of code file a table's scanner reads. */
function kindsOf(table: TailTriggerTable): CodeFileKind[] {
  const kinds: ("test" | "source")[] = table.files === "both" ? ["test", "source"] : [table.files];
  return kinds.flatMap((kind) => table.languages.map((language) => ({ kind, language })));
}

/** One file of a hand-built diff, with kept added and removed text. */
function handFile(path: string, extra: Partial<DiffFile>, added: string[] = [], removed: string[] = []): DiffFile {
  return {
    path,
    oldPath: path,
    status: "modified",
    addedLines: added.map((_, i) => i + 1),
    hunks: [
      {
        oldStart: 1,
        newStart: 1,
        added: added.map((text, i) => ({ line: i + 1, text })),
        removed: removed.map((text, i) => ({ line: i + 1, text })),
      },
    ],
    ...extra,
  };
}

describe("F7 tail scan: every spelling of every table marks a file of its kind", () => {
  for (const [index, table] of TAIL_TRIGGER_TABLES.entries()) {
    for (const kind of kindsOf(table)) {
      const path = PATH_OF[`${kind.kind}/${kind.language}`] as string;
      it(`table ${index} (${table.match}) ${kind.kind}/${kind.language}: ${table.spellings.length} spellings padded past 400 mark ${path}`, () => {
        for (const spelling of table.spellings) {
          expect(marks(path, `${PAD}${spelling}`), JSON.stringify(spelling)).toBe(true);
          if (table.foldCase) {
            expect(marks(path, `${PAD}${spelling.toUpperCase()}`), `upper ${JSON.stringify(spelling)}`).toBe(true);
          }
          const atoms = tailAtoms(spelling);
          if (table.match === "atoms" && atoms.length > 1) {
            const spaced = `${atoms[0]} ${atoms.slice(1).join("")}`;
            expect(marks(path, `${PAD}${spaced}`), `spaced ${JSON.stringify(spaced)}`).toBe(true);
          }
          if (table.match === "substring") {
            expect(marks(path, `${PAD}x${spelling}`), `prefixed ${JSON.stringify(spelling)}`).toBe(true);
          }
        }
      });
    }
  }
});

describe("F7 tail scan: what does not mark", () => {
  it("a case-sensitive atom spelling with its case changed, and a token of the other language, leave the file clean", () => {
    const changedCase = `${PAD}${["it", ".On", "ly(", '"runs", () => {});'].join("")}`;
    expect(marks("src/probe.test.ts", changedCase)).toBe(false);
    const otherLanguage = `${PAD}${["sys", ".ex", "it(1)"].join("")}`;
    expect(marks("src/probe.ts", otherLanguage)).toBe(false);
    expect(entryOf(modified("src/probe.ts", [otherLanguage]), "src/probe.ts").textAddedTailClean).toBe(true);
  });

  it("a line whose part past 400 is only blanks gets neither key, even with a token in its first 400 characters", () => {
    const entry = entryOf(modified("src/probe.test.ts", [`${FOCUS}${" ".repeat(450)}`]), "src/probe.test.ts");
    expect("textAddedLineCut" in entry).toBe(false);
    expect("textAddedTailClean" in entry).toBe(false);
    expect("textAddedTailWords" in entry).toBe(false);
  });

  it("a word atom longer than every spelling atom, followed by a token, still marks; alone it marks nothing", () => {
    const long = "x".repeat(10_000);
    expect(marks("src/probe.ts", `${PAD}${long} ${NODE_EXIT}(0)`)).toBe(true);
    expect(marks("src/probe.ts", `${PAD}${long}`)).toBe(false);
  });
});

describe("F7 tail scan: atoms", () => {
  it("$ and a non-ASCII unit split atoms, and a non-breaking space is a blank", () => {
    expect(tailAtoms("a$b")).toEqual(["a", "$", "b"]);
    expect(tailAtoms("aéb")).toEqual(["a", "é", "b"]);
    expect(tailAtoms("a b")).toEqual(["a", "b"]);
    const [object, member] = NODE_EXIT.split(".");
    expect(marks("src/probe.ts", `${PAD}$${NODE_EXIT}(0)`)).toBe(true);
    expect(marks("src/probe.ts", `${PAD}é${NODE_EXIT}(0)`)).toBe(true);
    expect(marks("src/probe.ts", `${PAD}${object} . ${member}(0)`)).toBe(true);
  });

  it(`every atoms spelling has at most ${MAX_SPELLING_ATOMS} atoms, and the work per atom and per unit is bounded`, () => {
    for (const table of TAIL_TRIGGER_TABLES) {
      if (table.match !== "atoms") continue;
      for (const spelling of table.spellings) {
        expect(tailAtoms(spelling).length, spelling).toBeLessThanOrEqual(MAX_SPELLING_ATOMS);
      }
    }
    for (const key of Object.keys(PATH_OF)) {
      const [kind, language] = key.split("/") as [CodeFileKind["kind"], CodeFileKind["language"]];
      const shape = tailMatcherShape({ kind, language });
      expect(shape, key).not.toBeNull();
      expect(shape?.ring ?? 0, `${key}: ring`).toBeLessThanOrEqual(MAX_SPELLING_ATOMS);
      expect(shape?.lastAtom ?? 0, `${key}: spellings per last atom`).toBeLessThanOrEqual(12);
      expect(shape?.firstUnit ?? 0, `${key}: spellings per first unit`).toBeLessThanOrEqual(12);
    }
  });
});

describe("F7 tail scan: the bound and the uncapped ink test", () => {
  it(`a line of ${MAX_TAIL_SCAN_CHARS} units is read, and one unit more marks without being read`, () => {
    expect(marks("src/probe.ts", "x".repeat(MAX_TAIL_SCAN_CHARS))).toBe(false);
    expect(marks("src/probe.ts", "x".repeat(MAX_TAIL_SCAN_CHARS + 1))).toBe(true);
    expect(tailScanFor("src/probe.ts")?.scan("x".repeat(MAX_TAIL_SCAN_CHARS + 1))).toBe(true);
  });

  it("the ink test reads past the bound: a focus call behind 70,000 blanks marks the file, after the clean line or before it", () => {
    const path = "src/padded.test.ts";
    const blanks = " ".repeat(70_000);
    const behind = `${blanks}${FOCUS}`;
    expect(behind.indexOf(FOCUS)).toBeGreaterThan(MAX_TAIL_SCAN_CHARS);
    for (const added of [
      [CLEAN, behind],
      [behind, CLEAN],
    ]) {
      const text = modified(path, added);
      const entry = entryOf(text, path);
      expect(entry.textAddedLineCut).toBe(true);
      expect("textAddedTailClean" in entry).toBe(false);
      expect(lineCutSignalFiles(parseUnifiedDiff(text, { keepText }))).toEqual([path]);
    }
    const control = modified(path, [CLEAN, blanks]);
    expect(entryOf(control, path).textAddedTailClean).toBe(true);
    expect(lineCutSignalFiles(parseUnifiedDiff(control, { keepText }))).toEqual([]);
  });
});

describe("F7: codeFileKind, the one classifier", () => {
  const cases: [string, CodeFileKind | null][] = [
    ["src/a.test.ts", { kind: "test", language: "jsts" }],
    ["tests/test_a.py", { kind: "test", language: "python" }],
    ["pkg/a_test.go", { kind: "test", language: "go" }],
    ["src/a.ts", { kind: "source", language: "jsts" }],
    ["src/a.py", { kind: "source", language: "python" }],
    ["packages/tests/fixtures/app/page.tsx", { kind: "test", language: "jsts" }],
    ["conftest.py", { kind: "source", language: "python" }],
    ["vitest.setup.ts", { kind: "source", language: "jsts" }],
    [".github/workflows/ci.yml", null],
    ["package.json", null],
    ["pyproject.toml", null],
    [".pharn/ci.yml", null],
  ];
  it.each(cases)("%s", (path, kind) => {
    expect(codeFileKind(path)).toEqual(kind);
    expect(tailScanFor(path) !== null, `${path}: a scanner exactly for a code file`).toBe(kind !== null);
  });
});

describe("F7: the long-line rule", () => {
  it("fails closed: a hand-built entry with textAddedLineCut and no clean flag is named; with the flag it is not", () => {
    const cut = handFile("src/a.ts", { textAddedLineCut: true });
    expect(lineCutSignalFiles([cut])).toEqual(["src/a.ts"]);
    expect(lineCutSignalFiles([{ ...cut, textAddedTailClean: true }])).toEqual([]);
  });

  it("decides config before code: a Pharn Guard config with a JS name is named as the config, and not as a clean source", () => {
    const text = fixture("tail-scan/config-js-name.diff.txt").replace("PLACEHOLDER", "x".repeat(500));
    const parsed = parseUnifiedDiff(text, { keepText });
    expect(parsed[0]?.textAddedTailClean).toBe(true);
    expect(textCutSignalFiles(parsed, "ci/pharn.config.mjs")).toEqual(["ci/pharn.config.mjs"]);
    expect(textCutSignalFiles(parsed)).toEqual([]);
  });

  it("takes the scanner of the new path of a renamed file", () => {
    const fill = (name: string, line: string) => fixture(`tail-scan/${name}`).replace("PLACEHOLDER", line);
    const named = (text: string) => lineCutSignalFiles(parseUnifiedDiff(text, { keepText }));
    expect(named(fill("rename-test-to-source.diff.txt", `${PAD}${FOCUS}`))).toEqual([]);
    expect(named(fill("rename-source-to-test.diff.txt", `${PAD}${FOCUS}`))).toEqual(["src/cart.test.ts"]);
    expect(named(fill("rename-test-to-source.diff.txt", `${PAD}${V8_START}`))).toEqual(["src/cart.ts"]);
  });

  it("holdsExtendCall reads the kept added text only", () => {
    const call = `${EXTEND_CALL}{`;
    expect(holdsExtendCall(handFile("src/m.test.ts", {}, ["const a = 1;", `  ${call}`]))).toBe(true);
    expect(holdsExtendCall(handFile("src/m.test.ts", {}, ["const a = 1;"]))).toBe(false);
    expect(holdsExtendCall(handFile("src/m.test.ts", {}, ["const a = 1;"], [call]))).toBe(false);
  });
});

describe("F7: alias names and the word filter", () => {
  it("tailAliasNames counts a JS alias of a skip and Python aliases of the skip spellings, not a plain runner or numpy", () => {
    const js = new Map([
      ["maybe", ["it", ".sk", "ip"].join("")],
      ["plain", "it"],
    ]);
    expect(tailAliasNames(js, "src/a.test.ts")).toEqual(["maybe"]);
    const python = new Map([
      ["pt", "pytest"],
      ["m", "pytest.mark"],
      ["sk", "pytest.skip"],
      ["np", "numpy"],
    ]);
    expect(tailAliasNames(python, "tests/test_a.py")).toEqual(["pt", "m", "sk"]);
    expect(tailAliasNames(undefined, "tests/test_a.py")).toEqual([]);
  });

  it("tailWordsHold holds a word of the scanned line, misses an absent one, and splits a name at $", () => {
    const entry = entryOf(modified("src/a.test.ts", [`${PAD}maybe("runs", () => {});`]), "src/a.test.ts");
    expect(entry.textAddedTailClean).toBe(true);
    const words = entry.textAddedTailWords ?? [];
    expect(words).toHaveLength(32);
    expect(tailWordsHold(words, "maybe")).toBe(true);
    expect(tailWordsHold(words, "absentname")).toBe(false);
    expect(tailWordsHold(words, "$maybe")).toBe(true);
    expect(tailWordsHold(words, "$")).toBe(true);
    expect(entryOf(modified("src/a.ts", [`${PAD}maybe(1);`]), "src/a.ts").textAddedTailWords).toBeUndefined();
  });

  it("a Python import alias of pytest, padded past 400 in a test file, marks it through check()", () => {
    const path = "tests/test_alias.py";
    const text = fixture("tail-scan/test_alias.py.txt");
    const sources = {
      base: { files: [{ path, text }], dropped: [] },
      head: { files: [{ path, text }], dropped: [] },
    };
    const run = (line: string, pairs: readonly (readonly [string, string])[]): Report => {
      const report = check({
        version: "0.1.0",
        coverage: { text: fixture("test-files-deleted/coverage.info"), format: "lcov" },
        repoRoot: "/home/runner/work/demo/demo",
        threshold: null,
        repoFiles: [path, "src/app.ts"],
        testIntegrityMode: { input: "block" },
        diff: { text: fixture("tail-scan/python-alias.diff.txt").replace("PLACEHOLDER", line) },
        testSources: sources,
        pythonTestIndex: stubPythonIndex(sources, pairs.length === 0 ? {} : { [path]: pairs }),
      });
      expectValidReport(report);
      return report;
    };
    const cut = (report: Report) => report.messages.filter((m) => m.code === CODE);
    const alias = [["pt", "pytest"]] as const;
    expect(cut(run(`${PAD}log("runs")`, alias))).toEqual([]);
    const marked = run(`${PAD}pt.skip("later")`, alias);
    expect(cut(marked)).toHaveLength(1);
    expect(cut(marked)[0]?.level).toBe("error");
    expect(cut(marked)[0]?.text).toContain(`\`${path}\``);
    expect(marked.verdict).toBe("fail");
    expect(cut(run(`${PAD}pt.skip("later")`, []))).toEqual([]);
  }, 60_000);
});
