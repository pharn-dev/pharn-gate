import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Report } from "../src/report.js";
import type { TestSourceFile } from "../src/testSources.js";
import { FIXTURES, fixture } from "./helpers.js";
import { expectValidReport } from "./schema.js";
import { check } from "./text-coverage.js";

// CORE-426: the fixture cases of TI04 deciding from the JS/TS test index, each run through check() with both sides of
// the sources in modes block and warn. The cases are directories under fixtures/test-integrity/TI04/<name>, with a
// change.diff and base/ and head/ texts. This file names the cases as quoted strings only, so no line of it starts
// with a focus form (the repository's own CI runs Pharn Guard with test-integrity: block).

const REPO_ROOT = "/home/runner/work/demo/demo";
const PATH = "src/user.test.ts";

interface Case {
  name: string;
  /** The lines of the TI04 signals, in order; empty for a case that gives none. */
  lines: number[];
}

// "block-index-alias-other-binding-removed" pins a known false positive that docs/LIMITS.md names (a change that only
// removes another binding of an alias name reads a focus the base already had through it as added), so a later fix
// changes this expectation on purpose. "block-index-copy-same-name" is PR 363's review case: a focus the base has only in
// a helper called with its flag off does not hide a new focus of the same kind and name, because the counts are compared.
// The "block-index-dead-*" cases are the re-review's: a base focus that never ran is dropped and a live one of the same
// kind and name is written on an added line, so the counts match and the added-line rule decides.
const CASES: Case[] = [
  { name: "block-index-after-statement", lines: [1] },
  { name: "block-index-wrapped-call", lines: [1] },
  { name: "block-index-alias-declaration-only", lines: [2] },
  { name: "block-index-alias-other-binding-removed", lines: [2] },
  { name: "block-index-copy-same-name", lines: [7] },
  { name: "block-index-callee-shapes", lines: [2, 3, 4, 5, 6, 7, 8, 10] },
  { name: "block-index-dead-helper-rewritten", lines: [8] },
  { name: "block-index-dead-helper-deleted", lines: [4] },
  { name: "block-index-dead-and-removed", lines: [3] },
  { name: "block-index-dead-commented-out", lines: [8] },
  { name: "block-index-dead-alias-unfocused", lines: [7] },
  { name: "block-index-dead-renamed-file", lines: [2] },
  { name: "block-index-dead-long-name", lines: [2] },
  { name: "pass-index-template-literal", lines: [] },
  { name: "pass-index-focus-reformatted", lines: [] },
  { name: "pass-index-focus-moved", lines: [] },
  { name: "pass-index-focus-line-moved", lines: [] },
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

function run(c: Case, mode: "block" | "warn"): Report {
  const root = `${FIXTURES}test-integrity/TI04/${c.name}/`;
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

const ti04Of = (report: Report) =>
  report.testIntegrity.signals.filter((s) => String(s.id) === "TI04" && s.path === PATH);
const messagesOf = (report: Report) => report.messages.filter((m) => m.code === "TEST_INTEGRITY_TI04");

describe("CORE-426: the TI04 test-index fixture cases", () => {
  it("lists every index case directory it runs, and no other", () => {
    const found = readdirSync(`${FIXTURES}test-integrity/TI04`)
      .filter((name) => name.includes("-index-"))
      .sort();
    expect(found).toEqual(CASES.map((c) => c.name).sort());
  });

  for (const c of CASES) {
    it(c.name, () => {
      const blocked = run(c, "block");
      const warned = run(c, "warn");
      if (c.lines.length === 0) {
        for (const report of [blocked, warned]) {
          expect(ti04Of(report)).toEqual([]);
          expect(messagesOf(report)).toEqual([]);
        }
        return;
      }
      expect(ti04Of(blocked).map((s) => [s.line, s.severity])).toEqual(c.lines.map((line) => [line, "block"]));
      expect(ti04Of(warned).map((s) => [s.line, s.severity])).toEqual(c.lines.map((line) => [line, "warn"]));
      expect(messagesOf(blocked)).toHaveLength(1);
      expect(messagesOf(warned)).toHaveLength(1);
    });
  }
});
