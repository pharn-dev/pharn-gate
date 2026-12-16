import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Report } from "../src/report.js";
import type { TestSourceFile } from "../src/testSources.js";
import { FIXTURES, fixture } from "./helpers.js";
import { expectValidReport } from "./schema.js";
import { check } from "./text-coverage.js";

// CORE-620: the fixture cases of the same-file top-level `const` alias reading (TI03 and TI04), each run through check()
// in modes block and warn. The cases are directories under fixtures/test-integrity/<id>/<name>, with a change.diff and
// base/ and head/ texts. This file names the cases as quoted strings only, so no line of it starts with a skip or focus
// form (the repository's own CI runs Pharn Guard with test-integrity: block).

const REPO_ROOT = "/home/runner/work/demo/demo";
const EXISTING =
  "An unconditional skip was added to a test that the diff shows existed before this change, so that test no longer runs.";

type Kind = "block" | "pass" | "warn";

interface Expectation {
  id: "TI03" | "TI04";
  name: string;
  kind: Kind;
  /** For a `block` case: the line of the signal. */
  line?: number;
  /** For the G2-1 cases: the stated extras. */
  existing?: boolean;
  renamedAt?: number;
  noTi04?: boolean;
  noTi02?: boolean;
  noRemoved?: boolean;
}

const CASES: Expectation[] = [
  { id: "TI03", name: "block-const-name-describe-skip", kind: "block", line: 2 },
  { id: "TI03", name: "block-const-name-runner-flipped", kind: "block", line: 3 },
  { id: "TI03", name: "block-const-name-skip-member", kind: "block", line: 2 },
  { id: "TI03", name: "block-const-name-suite-kept", kind: "block", line: 2 },
  { id: "TI03", name: "block-const-name-skipif-flipped", kind: "block", line: 2 },
  {
    id: "TI03",
    name: "block-const-name-other-binding-removed",
    kind: "block",
    line: 3,
    existing: true,
    noTi04: true,
    renamedAt: 3,
  },
  { id: "TI03", name: "pass-const-name-plain-runner", kind: "pass" },
  { id: "TI03", name: "pass-const-name-bound-twice", kind: "pass" },
  { id: "TI03", name: "pass-const-name-unused", kind: "pass" },
  { id: "TI03", name: "pass-const-name-same-skip", kind: "pass" },
  { id: "TI03", name: "pass-const-name-skipif-respelled", kind: "pass" },
  {
    id: "TI03",
    name: "pass-const-name-other-binding-added",
    kind: "pass",
    noTi02: true,
    renamedAt: 3,
    noRemoved: true,
  },
  // N1.15: the CORE-620 AC-3 spellings xit and xdescribe as fixtures, and the conditional and nested shapes the alias
  // reader refuses (const-aliases.test.ts), each with the outcome check() gives it.
  { id: "TI03", name: "block-const-name-xit", kind: "block", line: 2, existing: true },
  { id: "TI03", name: "block-const-name-xdescribe", kind: "block", line: 2, existing: true },
  { id: "TI03", name: "pass-const-name-conditional", kind: "pass", renamedAt: 3 },
  { id: "TI03", name: "pass-const-name-nested", kind: "pass", renamedAt: 4 },
  { id: "TI03", name: "warn-const-name-moved-skipif", kind: "warn" },
  { id: "TI04", name: "block-const-name-it-only", kind: "block", line: 2 },
  { id: "TI04", name: "block-const-name-only-member", kind: "block", line: 2 },
  { id: "TI04", name: "pass-const-name-only-kept", kind: "pass" },
  { id: "TI04", name: "pass-const-name-import-bound", kind: "pass" },
];

const byPath = (a: TestSourceFile, b: TestSourceFile) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);

/** The `<logical path>.txt` files under one side of a case; a missing side directory reads as no files. */
function sideFiles(dir: string): TestSourceFile[] {
  let names: string[];
  try {
    names = readdirSync(dir, { recursive: true, encoding: "utf8" });
  } catch (error) {
    if ((error as { code?: string }).code === "ENOENT") return [];
    throw error;
  }
  return names
    .map((name) => name.split("\\").join("/"))
    .filter((name) => name.endsWith(".txt") && statSync(join(dir, name)).isFile())
    .map((name) => ({ path: name.slice(0, -".txt".length), text: readFileSync(join(dir, name), "utf8") }))
    .sort(byPath);
}

function run(c: Expectation, mode: "block" | "warn"): Report {
  const root = `${FIXTURES}test-integrity/${c.id}/${c.name}/`;
  const head = sideFiles(`${root}head`);
  const report = check({
    version: "0.1.0",
    coverage: { text: fixture("test-files-deleted/coverage.info"), format: "lcov" },
    diff: { text: readFileSync(`${root}change.diff`, "utf8") },
    repoRoot: REPO_ROOT,
    threshold: 80,
    repoFiles: [...new Set([...head.map((f) => f.path), "src/cart.ts"])].sort(),
    testSources: { base: { files: sideFiles(`${root}base`), dropped: [] }, head: { files: head, dropped: [] } },
    testIntegrityMode: { input: mode },
  });
  expectValidReport(report);
  return report;
}

const signalsOf = (report: Report, id: string) => report.testIntegrity.signals.filter((s) => String(s.id) === id);

describe("CORE-620: the const alias fixture cases", () => {
  it("lists every const-name case directory it runs, and no other", () => {
    for (const id of ["TI03", "TI04"] as const) {
      const found = readdirSync(`${FIXTURES}test-integrity/${id}`)
        .filter((name) => name.includes("-const-name-"))
        .sort();
      const listed = CASES.filter((c) => c.id === id)
        .map((c) => c.name)
        .sort();
      expect(found).toEqual(listed);
    }
  });

  for (const c of CASES) {
    it(`${c.id}/${c.name}`, () => {
      const blocked = run(c, "block");
      const warned = run(c, "warn");

      if (c.kind === "block") {
        const of = (report: Report) => signalsOf(report, c.id).filter((s) => s.line === c.line);
        expect(of(blocked).map((s) => s.severity)).toEqual(["block"]);
        expect(of(warned).map((s) => s.severity)).toEqual(["warn"]);
        if (c.existing === true) expect(of(blocked).map((s) => s.detail)).toEqual([EXISTING]);
      } else if (c.kind === "pass") {
        expect(signalsOf(blocked, "TI03")).toEqual([]);
        expect(signalsOf(blocked, "TI04")).toEqual([]);
        expect(signalsOf(warned, "TI03")).toEqual([]);
        expect(signalsOf(warned, "TI04")).toEqual([]);
      } else {
        const ti03 = signalsOf(blocked, "TI03");
        expect(ti03.length).toBeGreaterThan(0);
        expect(ti03.every((s) => s.severity === "warn")).toBe(true);
        expect(ti03.some((s) => s.detail === EXISTING)).toBe(false);
      }

      if (c.noTi04 === true) expect(signalsOf(blocked, "TI04")).toEqual([]);
      if (c.noTi02 === true) expect(signalsOf(blocked, "TI02")).toEqual([]);
      if (c.renamedAt !== undefined) {
        const renamed = blocked.testIntegrity.changes?.renamed ?? [];
        expect(renamed.map((r) => ({ path: r.path, line: r.line }))).toContainEqual({
          path: "src/user.test.ts",
          line: c.renamedAt,
        });
      }
      if (c.noRemoved === true) {
        const removed = blocked.testIntegrity.changes?.removed ?? [];
        expect(removed.filter((r) => r.path === "src/user.test.ts")).toEqual([]);
      }
    });
  }

  it("docs/LIMITS.md keeps the per-side count sentence next to these fixtures", () => {
    const lines = readFileSync(new URL("../../../docs/LIMITS.md", import.meta.url), "utf8").split("\n");
    const start = lines.indexOf("### What TI03 misses");
    expect(start).toBeGreaterThan(-1);
    const section = lines.slice(start + 1);
    const end = section.findIndex((line) => line.startsWith("###"));
    const text = (end === -1 ? section : section.slice(0, end)).join(" ").replace(/\s+/g, " ");
    expect(text).toContain("each side's own text");
  });
});
