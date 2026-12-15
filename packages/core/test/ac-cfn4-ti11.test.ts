import { describe, expect, it } from "vitest";
import { type FixtureReport, runDiff, runFixture, signalsOf } from "./ac-e1-fix-shared.js";
import { fixture } from "./helpers.js";

// ti-coverage-flag-narrowing-4 (N1.11, CORE-400), AC-11 to AC-14: TI11 reports a narrowed coverage scope on a workflow
// test command that switched coverage on, keeps the widened, reordered and removed forms, and leaves every other edit
// to the removed-step rule. check() is loaded inside each test body (through runDiff and runFixture).

const CI = ".github/workflows/ci.yml";
const WORKFLOW_COVERAGE =
  "A test command in a workflow now narrows what coverage measures, so changed code can be missing from the coverage report.";
// CORE-412: a test command changed in place (an added line at its position) gets the changed-command sentence.
const TEST_STEP = "A step's test command was changed to one Pharn Guard cannot read as the same test run.";
type Mode = "block" | "warn";

/** A modified workflow whose line 14 changes from `from` to `to`. */
function stepChange(from: string, to: string): string {
  return `${[
    `diff --git a/${CI} b/${CI}`,
    "index 1111111..2222222 100644",
    `--- a/${CI}`,
    `+++ b/${CI}`,
    "@@ -14 +14 @@",
    `-      - run: ${from}`,
    `+      - run: ${to}`,
  ].join("\n")}\n`;
}

/** The old-file line of the first hunk of a diff, read from the `@@ -N` header. */
function removedLine(diff: string): number {
  const header = /^@@ -(\d+)/m.exec(diff);
  if (header === null) throw new Error("the diff has no hunk");
  return Number(header[1]);
}

const ti11 = (report: FixtureReport) =>
  signalsOf(report, "TI11").map((s) => ({ path: s.path, line: s.line, severity: s.severity, detail: s.detail }));
const ti11Short = (report: FixtureReport) =>
  signalsOf(report, "TI11").map((s) => ({ severity: s.severity, detail: s.detail }));

describe("TI11: a narrowed coverage scope on a workflow test command (N1.11)", () => {
  it("AC-11: the two narrowed fixtures give one TI11 with the workflow coverage sentence at the removed step's line, at the mode's level, and none in mode off", async () => {
    const fixtures: Array<[string, string, string]> = [
      ["TI11/block-cov-source-narrowed.diff", "pytest --cov --cov-report=xml", "pytest --cov=pkg --cov-report=xml"],
      [
        "TI11/block-coverage-include-narrowed.diff",
        "pnpm exec vitest run --coverage",
        "pnpm exec vitest run --coverage --coverage.include=src/other.ts",
      ],
    ];
    for (const [name, from, to] of fixtures) {
      const text = fixture(`test-integrity/${name}`);
      expect(text, `${name}: modifies the workflow`).toContain(`+++ b/${CI}`);
      expect(text, `${name}: removed step`).toContain(`\n-      - run: ${from}\n`);
      expect(text, `${name}: added step`).toContain(`\n+      - run: ${to}\n`);
      const line = removedLine(text);

      const block = await runFixture(name, "block");
      expect(block.verdict, `${name}: block verdict`).toBe("fail");
      expect(ti11(block), `${name}: block`).toEqual([{ path: CI, line, severity: "block", detail: WORKFLOW_COVERAGE }]);

      const warn = await runFixture(name, "warn");
      expect(ti11(warn), `${name}: warn`).toEqual([{ path: CI, line, severity: "warn", detail: WORKFLOW_COVERAGE }]);

      const off = await runFixture(name, "off");
      expect(ti11(off), `${name}: off`).toEqual([]);
    }
  }, 120_000);

  it("AC-12: a narrowed include, exclude, all-off word, --cov source or --cov-config on a command read with certainty gives one block TI11 with the workflow coverage sentence", async () => {
    const pairs: Array<[string, string]> = [
      ["vitest run --coverage --coverage.include=src", "vitest run --coverage --coverage.include=src/other.ts"],
      ["vitest run --coverage", "vitest run --coverage --coverage.exclude=src/cart.ts"],
      ["jest --coverage", "jest --coverage --collectCoverageFrom=src/other.ts"],
      ["jest --coverage", "jest --coverage --coveragePathIgnorePatterns=src/cart"],
      ["pytest --cov=src", "pytest --cov=src/billing"],
      ["pytest --cov=src --cov=lib", "pytest --cov=src"],
      ["pytest --cov=src", "pytest --cov=src --cov-config=.cov.ini"],
      ["pytest --cov=src --cov-config=a.ini", "pytest --cov=src --cov-config=b.ini"],
      ["pytest --cov=src --cov-config=a.ini", "pytest --cov=src"],
      ["npx vitest run --coverage", "pnpm exec vitest run --coverage --coverage.include=src/other.ts"],
      ["pnpm test -- --coverage", "pnpm test -- --coverage --coverage.include=src/other.ts"],
      ["vitest run --coverage", "vitest run --coverage --coverage.all=false"],
      ["vitest run --coverage", "vitest run --coverage --coverage.include=src/other.ts --reporter=dot"],
      ["vitest run --coverage --coverage.all=false", "vitest run --coverage --no-coverage.all"],
      [
        "pytest --cov=src --cov-config=a.ini --cov-config=b.ini",
        "pytest --cov=src --cov-config=b.ini --cov-config=a.ini",
      ],
      ["python -m pytest --cov=src tests", "python -m pytest --cov=src/billing tests"],
    ];
    for (const [from, to] of pairs) {
      expect(ti11Short(await runDiff(stepChange(from, to), "block")), `${from} → ${to}`).toEqual([
        { severity: "block", detail: WORKFLOW_COVERAGE },
      ]);
    }
  }, 120_000);

  it("AC-13: a widened, reordered or removed scope flag, a bare --cov and the report flags today's rule keeps give no TI11 in either mode", async () => {
    const fixtures: Array<[string, string, string]> = [
      [
        "TI11/pass-coverage-include-widened.diff",
        "npx vitest run --coverage --coverage.include=src/a.ts",
        "npx vitest run --coverage --coverage.include=src/a.ts --coverage.include=src/b.ts",
      ],
      [
        "TI11/pass-coverage-flags-reordered.diff",
        "npx vitest run --coverage --coverage.include=src/a.ts --coverage.include=src/b.ts",
        "npx vitest run --coverage.include=src/b.ts --coverage --coverage.include=src/a.ts",
      ],
    ];
    const pairs: Array<[string, string]> = [
      ["vitest run --coverage --coverage.exclude=dist", "vitest run --coverage"],
      ["vitest run --coverage --coverage.include=src", "vitest run --coverage"],
      ["vitest run --coverage --coverage.all=false", "vitest run --coverage"],
      ["pytest --cov=pkg", "pytest --cov"],
      [
        "jest --coverage --collectCoverageFrom=src/a.ts",
        "jest --coverage --collectCoverageFrom=src/a.ts --coverageReporters=lcov",
      ],
      ["vitest run --coverage", "vitest run --coverage --cov=pkg"],
      ["pytest --cov=src tests", "pytest --cov=src --cov=lib tests"],
    ];
    for (const [name, from, to] of fixtures) {
      const text = fixture(`test-integrity/${name}`);
      expect(text, `${name}: removed step`).toContain(`\n-      - run: ${from}\n`);
      expect(text, `${name}: added step`).toContain(`\n+      - run: ${to}\n`);
    }
    for (const mode of ["block", "warn"] as const satisfies readonly Mode[]) {
      for (const [name] of fixtures) {
        expect(ti11Short(await runFixture(name, mode)), `${mode}: ${name}`).toEqual([]);
      }
      for (const [from, to] of pairs) {
        expect(ti11Short(await runDiff(stepChange(from, to), mode)), `${mode}: ${from} → ${to}`).toEqual([]);
      }
    }
  }, 120_000);

  it("AC-14: a command not read with certainty, a switch dropped or a first adoption keeps the removed-step signal at the mode's level; a * in the include flag's own word is a widening", async () => {
    const base = "vitest run --coverage --coverage.include=src/a.ts";
    const widened: [string, string] = [base, `${base} --coverage.include=src/*`];
    const lost: Array<[string, string]> = [
      [base, `${base} --coverage.include src/*`],
      [base, `${base} --coverage.include=!src/cart.ts`],
      [base, `${base} --coverage.include='src/**'`],
      ["pytest --cov=src", "pytest --cov=src --cov="],
      [
        "vitest run --coverage --coverage.include=src",
        "vitest run --coverage --coverage.include=src --coverage.include=",
      ],
      ["pytest --cov=src --cov-config=a.ini", "pytest --cov-config=a.ini"],
      ["pytest --cov --cov-report=xml", "pytest --cov-report=xml"],
      ["vitest run --coverage --coverage.include=src", "vitest run --coverage.include=src"],
      ["pytest --cov src", "pytest --cov src --cov lib"],
      [
        "vitest run --reporter dot --coverage --coverage.include=src/a.ts",
        "vitest run --reporter --coverage.include=src/b.ts dot --coverage --coverage.include=src/a.ts",
      ],
      ["vitest run --coverage -- --coverage.include=src foo", "vitest run --coverage --coverage.include=src -- foo"],
      ["vitest run", "vitest run --coverage --coverage.include=src/core"],
      ["jest --coverage --coveragePathIgnorePatterns=dist src/a.test.ts", "jest --coverage src/a.test.ts"],
      ["pytest --cov=src", "pytest --cov=src --coverage.include=x"],
      ["pytest --cov=src tests", "pytest --cov tests"],
    ];
    expect(lost).toHaveLength(15);
    for (const mode of ["block", "warn"] as const satisfies readonly Mode[]) {
      expect(ti11Short(await runDiff(stepChange(...widened), mode)), `${mode}: ${widened[1]}`).toEqual([]);
      for (const [from, to] of lost) {
        expect(ti11Short(await runDiff(stepChange(from, to), mode)), `${mode}: ${from} → ${to}`).toEqual([
          { severity: mode, detail: TEST_STEP },
        ]);
      }
    }
  }, 120_000);
});
