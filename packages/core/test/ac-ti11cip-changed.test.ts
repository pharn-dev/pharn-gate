import { describe, expect, it } from "vitest";
import type { Report } from "../src/report.js";
import { expectValidReport } from "./schema.js";

// ti11-changed-in-place (CORE-412), AC-6, AC-7, AC-8, AC-9 and AC-13: a test command replaced in place by one Pharn Guard
// cannot read as the same test run keeps failing at the mode's level, with the changed-command sentence. check() is
// loaded inside the test body: the tests are written before TI11 judges a test command changed in place, so nothing
// the build adds may run while this file loads.

const REPO_ROOT = "/home/runner/work/demo/demo";
const CI = ".github/workflows/ci.yml";
const PASSING_LCOV = "SF:src/cart.ts\nDA:1,1\nend_of_record\n";
const CHANGED = "A step's test command was changed to one Pharn Guard cannot read as the same test run.";
const REMOVED = "A step that runs tests was removed from a workflow.";
const CONTINUE_ON_ERROR = "continue-on-error: true was added in a workflow, so a failing step no longer fails the job.";
const IF_DISABLES = "An if: condition was added in a workflow that disables a step or job, or skips pull requests.";

type Mode = "block" | "warn";

/** Scripts S of the SPEC. */
const SCRIPTS_S = {
  test: "vitest run",
  "test:coverage": "vitest run --coverage",
  coverage: "vitest run --coverage",
};

const text = (lines: readonly string[]) => `${lines.join("\n")}\n`;

/** A workflow whose one job runs `steps` after the checkout step. */
function workflow(steps: readonly string[]): string[] {
  return [
    "name: CI",
    "on:",
    "  pull_request:",
    "jobs:",
    "  test:",
    "    runs-on: ubuntu-latest",
    "    steps:",
    "      - uses: actions/checkout@v4",
    ...steps,
    "      - uses: actions/upload-artifact@v4",
  ];
}

/** One changed block of the workflow and its head copy; `line` is the old-file line of the first removed line. */
type Change = { diff: string; head: string[]; line: number };

/** One hunk with three lines of context: the consecutive lines `removed` of `base` replaced by `added`. */
function change(base: readonly string[], removed: readonly string[], added: readonly string[]): Change {
  const at = base.indexOf(removed[0] as string);
  if (at === -1 || removed.some((line, i) => base[at + i] !== line)) {
    throw new Error(`not in the base: ${removed.join(" / ")}`);
  }
  const end = at + removed.length;
  const from = Math.max(0, at - 3);
  const to = Math.min(base.length, end + 3);
  const oldLength = to - from;
  const newLength = oldLength - removed.length + added.length;
  const diff = text([
    `diff --git a/${CI} b/${CI}`,
    "index 1111111..2222222 100644",
    `--- a/${CI}`,
    `+++ b/${CI}`,
    `@@ -${from + 1},${oldLength} +${from + 1},${newLength} @@`,
    ...base.slice(from, at).map((line) => ` ${line}`),
    ...removed.map((line) => `-${line}`),
    ...added.map((line) => `+${line}`),
    ...base.slice(end, to).map((line) => ` ${line}`),
  ]);
  return { diff, head: [...base.slice(0, at), ...added, ...base.slice(end)], line: at + 1 };
}

/** The one-line step `- run: from` replaced in place by `- run: to`. */
function inPlace(from: string, to: string): Change {
  return change(workflow([`      - run: ${from}`]), [`      - run: ${from}`], [`      - run: ${to}`]);
}

/** check() with scripts S and the workflow's head copy on the head side. */
async function run(c: Change, mode: Mode): Promise<Report> {
  const { check } = await import("./text-coverage.js");
  const report = check({
    version: "0.1.0",
    coverage: { text: PASSING_LCOV, format: "lcov" },
    diff: { text: c.diff },
    repoRoot: REPO_ROOT,
    threshold: 80,
    repoFiles: [CI, "package.json", "src/cart.ts"],
    testIntegrityMode: { input: mode },
    testSources: {
      base: { files: [], dropped: [] },
      head: {
        files: [
          { path: "package.json", text: `${JSON.stringify({ name: "demo", scripts: SCRIPTS_S }, null, 2)}\n` },
          { path: CI, text: text(c.head) },
        ],
        dropped: [],
      },
    },
  });
  expectValidReport(report);
  return report;
}

const ti11 = (report: Report) =>
  report.testIntegrity.signals
    .filter((s) => String(s.id) === "TI11")
    .map((s) => ({ path: s.path, severity: s.severity, line: s.line, detail: s.detail }));

const messages = (report: Report) => report.messages.filter((m) => String(m.code) === "TEST_INTEGRITY_TI11");

describe("TI11: a test command changed in place to one Pharn Guard cannot read as the same run (CORE-412)", () => {
  it("AC-6: a block that inserts a line before the new command gives the changed-command block; a removed line with no added line at its position keeps the removed-step block", async () => {
    const inserted = change(
      workflow(["      - run: npm test"]),
      ["      - run: npm test"],
      ["      - run: npm ci", "      - run: npx vitest run"],
    );
    expect(ti11(await run(inserted, "block")), "npm test → npm ci, npx vitest run").toEqual([
      { path: CI, severity: "block", line: inserted.line, detail: CHANGED },
    ]);

    const unpaired = change(
      workflow(["      - run: npm test", "      - run: pytest"]),
      ["      - run: npm test", "      - run: pytest"],
      ["      - run: npx vitest run"],
    );
    expect(ti11(await run(unpaired, "block")), "npm test, pytest → npx vitest run").toEqual([
      { path: CI, severity: "block", line: unpaired.line + 1, detail: REMOVED },
    ]);
  });

  it("AC-7: make test, tox, nox or a script file replacing a test command fails at the mode's level with the changed-command sentence", async () => {
    const pairs: Array<[string, string]> = [
      ["pytest", "make test"],
      ["pytest", "tox"],
      ["pytest", "nox"],
      ["pytest", "./scripts/test.sh"],
      ["npm test", "make test"],
    ];
    for (const [from, to] of pairs) {
      const c = inPlace(from, to);
      const block = await run(c, "block");
      expect(ti11(block), `block: ${from} → ${to}`).toEqual([
        { path: CI, severity: "block", line: c.line, detail: CHANGED },
      ]);
      expect(
        messages(block).map((m) => m.level),
        `block: ${from} → ${to}: one error message`,
      ).toEqual(["error"]);
      expect(block.testIntegrity.verdict, `block: ${from} → ${to}: verdict`).toBe("fail");

      const warn = await run(c, "warn");
      expect(ti11(warn), `warn: ${from} → ${to}`).toEqual([
        { path: CI, severity: "warn", line: c.line, detail: CHANGED },
      ]);
    }
  });

  it("AC-8: a filter, a positional file, || true or --passWithNoTests on the new command gives the changed-command block", async () => {
    const pairs: Array<[string, string]> = [
      ["npm test", "npx vitest run -t smoke"],
      ["pytest", "python -m pytest -k smoke"],
      ["npm test", "npx vitest run src/one.test.ts"],
      ["npx playwright test", "pnpm exec playwright test --grep smoke"],
      ["npm test", "npm test || true"],
      ["npm test", "npx vitest run --passWithNoTests"],
    ];
    for (const [from, to] of pairs) {
      const c = inPlace(from, to);
      expect(ti11(await run(c, "block")), `${from} → ${to}`).toEqual([
        { path: CI, severity: "block", line: c.line, detail: CHANGED },
      ]);
    }
  });

  it("AC-9: a respelling whose block also adds continue-on-error: true or a disabling if: gives the changed-command block beside the line's own warn", async () => {
    const cases: Array<[string, string]> = [
      ["        continue-on-error: true", CONTINUE_ON_ERROR],
      ["        if: false", IF_DISABLES],
    ];
    for (const [key, detail] of cases) {
      const c = change(
        workflow(["      - run: npm test"]),
        ["      - run: npm test"],
        ["      - run: npx vitest run", key],
      );
      const signals = ti11(await run(c, "block"));
      expect(signals, `${key.trim()}: two TI11 signals`).toHaveLength(2);
      expect(signals, key.trim()).toEqual(
        expect.arrayContaining([
          { path: CI, severity: "block", line: c.line, detail: CHANGED },
          { path: CI, severity: "warn", line: c.line + 1, detail },
        ]),
      );
    }
  });

  it("AC-13: a respelling that adds --coverage.exclude gives the changed-command signal at the mode's level", async () => {
    const c = inPlace("npm test", "npx vitest run --coverage --coverage.exclude=src");
    for (const mode of ["block", "warn"] as const) {
      expect(ti11(await run(c, mode)), mode).toEqual([{ path: CI, severity: mode, line: c.line, detail: CHANGED }]);
    }
  });
});
