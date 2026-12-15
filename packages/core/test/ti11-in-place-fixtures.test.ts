import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Report } from "../src/report.js";
import { FIXTURES } from "./helpers.js";
import { expectValidReport } from "./schema.js";
import { check } from "./text-coverage.js";

// CORE-412. The case directories `block-inplace-*` and `pass-inplace-*` of fixtures/test-integrity/TI11/ hold
// change.diff and, when the rule needs them, head/<path>.txt (the workflow's head copy and the root package.json).

const REPO_ROOT = "/home/runner/work/demo/demo";
const PASSING_LCOV = "SF:src/cart.ts\nDA:1,1\nend_of_record\n";
const TI11 = `${FIXTURES}test-integrity/TI11`;
const CI = ".github/workflows/ci.yml";
const CHANGED = "A step's test command was changed to one Pharn Guard cannot read as the same test run.";
const REMOVED = "A step that runs tests was removed from a workflow.";
const COVERAGE =
  "A test command in a workflow now narrows what coverage measures, so changed code can be missing from the coverage report.";

/** Each `block-inplace-*` case: the old-file line of its one signal and its sentence. */
const BLOCK: Record<string, { line: number; detail: string }> = {
  "block-inplace-coverage-exclude": { line: 9, detail: COVERAGE },
  "block-inplace-echo-script": { line: 9, detail: CHANGED },
  "block-inplace-make-test": { line: 9, detail: CHANGED },
  "block-inplace-npmrc-touched": { line: 9, detail: CHANGED },
  "block-inplace-root-module": { line: 9, detail: CHANGED },
  "block-inplace-step-deleted": { line: 9, detail: REMOVED },
  "block-inplace-uv-lock": { line: 9, detail: CHANGED },
  "block-inplace-working-directory": { line: 9, detail: CHANGED },
};

const PASS: readonly string[] = [
  "pass-inplace-npm-run-coverage",
  "pass-inplace-python-m-pytest",
  "pass-inplace-readme-vitest",
  "pass-inplace-vitest-script",
];

interface Side {
  files: { path: string; text: string }[];
  dropped: never[];
}

function readSide(dir: string): Side | null {
  if (!existsSync(dir)) return null;
  const names = readdirSync(dir, { recursive: true, encoding: "utf8" })
    .map((name) => name.split("\\").join("/"))
    .filter((name) => statSync(join(dir, name)).isFile() && name.endsWith(".txt"))
    .sort();
  return {
    files: names.map((name) => ({ path: name.slice(0, -".txt".length), text: readFileSync(join(dir, name), "utf8") })),
    dropped: [],
  };
}

function run(name: string, mode: "block" | "warn", diffText?: string): Report {
  const dir = `${TI11}/${name}`;
  const head = readSide(join(dir, "head"));
  const empty: Side = { files: [], dropped: [] };
  const report = check({
    version: "0.1.0",
    coverage: { text: PASSING_LCOV, format: "lcov" },
    diff: { text: diffText ?? readFileSync(join(dir, "change.diff"), "utf8") },
    repoRoot: REPO_ROOT,
    threshold: 80,
    repoFiles: ["src/cart.ts", ...(head?.files.map((file) => file.path) ?? [CI])],
    testIntegrityMode: { input: mode },
    ...(head === null ? {} : { testSources: { base: empty, head } }),
  });
  expectValidReport(report);
  return report;
}

const ti11 = (report: Report) => report.testIntegrity.signals.filter((s) => String(s.id) === "TI11");

describe("TI11 in-place fixtures (CORE-412)", () => {
  it("the case directories are exactly the table", () => {
    const names = readdirSync(TI11, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && /^(?:block|pass)-inplace-/.test(entry.name))
      .map((entry) => entry.name)
      .sort();
    expect(names).toEqual([...Object.keys(BLOCK), ...PASS].sort());
  });

  for (const name of PASS) {
    it(`${name}: no TI11 in mode block or warn`, () => {
      for (const mode of ["block", "warn"] as const) expect(ti11(run(name, mode)), `${name} in ${mode}`).toEqual([]);
    });
  }

  for (const [name, expected] of Object.entries(BLOCK)) {
    it(`${name}: one signal at line ${expected.line}, at the mode's level`, () => {
      for (const mode of ["block", "warn"] as const) {
        const signals = ti11(run(name, mode));
        expect(signals, `${name} in ${mode}`).toHaveLength(1);
        expect(signals[0], `${name} in ${mode}`).toMatchObject({
          path: CI,
          line: expected.line,
          severity: mode,
          detail: expected.detail,
        });
      }
    });
  }

  for (const [name, cut] of [
    ["block-inplace-root-module", "diff --git a/json.py"],
    ["block-inplace-uv-lock", "diff --git a/uv.lock"],
  ] as const) {
    it(`${name}: the same pair without the ${cut.slice("diff --git a/".length)} section is excused, so the Python gate decides`, () => {
      const text = readFileSync(join(TI11, name, "change.diff"), "utf8");
      const at = text.indexOf(cut);
      expect(at, `the diff touches ${cut}`).toBeGreaterThan(0);
      for (const mode of ["block", "warn"] as const) expect(ti11(run(name, mode, text.slice(0, at))), mode).toEqual([]);
    });
  }

  it("block-inplace-npmrc-touched: the same pair without the .npmrc section is excused, so the config gate decides", () => {
    const name = "block-inplace-npmrc-touched";
    const text = readFileSync(join(TI11, name, "change.diff"), "utf8");
    const cut = text.indexOf("diff --git a/.npmrc");
    expect(cut, "the diff adds a root .npmrc").toBeGreaterThan(0);
    for (const mode of ["block", "warn"] as const) {
      expect(ti11(run(name, mode, text.slice(0, cut))), `${mode} without the .npmrc`).toEqual([]);
    }
  });
});
