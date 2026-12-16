import { describe, expect, it } from "vitest";
import type { Report } from "../src/report.js";
import { expectValidReport } from "./schema.js";

// ti11-changed-in-place (CORE-412), AC-3, AC-4, AC-5 and AC-14: a test command respelled in place through a launcher,
// `python -m pytest` or added report flags. check() is loaded inside the test body: the tests are written before TI11
// judges a test command changed in place, so nothing the build adds may run while this file loads.

const REPO_ROOT = "/home/runner/work/demo/demo";
const CI = ".github/workflows/ci.yml";
const PASSING_LCOV = "SF:src/cart.ts\nDA:1,1\nend_of_record\n";
const CHANGED = "A step's test command was changed to one Pharn Guard cannot read as the same test run.";

/** Scripts S of the SPEC. */
const SCRIPTS_S = {
  test: "vitest run",
  "test:coverage": "vitest run --coverage",
  coverage: "vitest run --coverage",
};

const text = (lines: readonly string[]) => `${lines.join("\n")}\n`;

/** A workflow whose one job runs `step` after the checkout step. */
function workflow(step: string): string[] {
  return [
    "name: CI",
    "on:",
    "  pull_request:",
    "jobs:",
    "  test:",
    "    runs-on: ubuntu-latest",
    "    steps:",
    "      - uses: actions/checkout@v4",
    step,
    "      - uses: actions/upload-artifact@v4",
  ];
}

/** One changed block of the workflow and its head copy; `line` is the old-file line of the removed command. */
type Change = { diff: string; head: string[]; line: number };

/** The one-line step `- run: from` replaced in place by `- run: to`, in one hunk with three lines of context. */
function inPlace(from: string, to: string): Change {
  const base = workflow(`      - run: ${from}`);
  const at = base.indexOf(`      - run: ${from}`);
  const head = [...base.slice(0, at), `      - run: ${to}`, ...base.slice(at + 1)];
  const diff = text([
    `diff --git a/${CI} b/${CI}`,
    "index 1111111..2222222 100644",
    `--- a/${CI}`,
    `+++ b/${CI}`,
    `@@ -${at - 2},5 +${at - 2},5 @@`,
    ...base.slice(at - 3, at).map((line) => ` ${line}`),
    `-${base[at]}`,
    `+${head[at]}`,
    ` ${base[at + 1]}`,
  ]);
  return { diff, head, line: at + 1 };
}

/** check() in mode block; with `withSources`, the head side holds scripts S and the workflow's head copy. */
async function run(c: Change, withSources: boolean): Promise<Report> {
  const { check } = await import("./text-coverage.js");
  const report = check({
    version: "0.1.0",
    coverage: { text: PASSING_LCOV, format: "lcov" },
    diff: { text: c.diff },
    repoRoot: REPO_ROOT,
    threshold: 80,
    repoFiles: withSources ? [CI, "package.json", "src/cart.ts"] : [CI, "src/cart.ts"],
    testIntegrityMode: { input: "block" },
    ...(withSources
      ? {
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
        }
      : {}),
  });
  expectValidReport(report);
  return report;
}

const ti11 = (report: Report) =>
  report.testIntegrity.signals
    .filter((s) => String(s.id) === "TI11")
    .map((s) => ({ path: s.path, severity: s.severity, line: s.line, detail: s.detail }));

describe("TI11: a test command respelled in place (CORE-412)", () => {
  it("AC-3: pytest respelled as python -m pytest, uv run pytest or poetry run pytest gives no TI11 with no test sources", async () => {
    const pairs: Array<[string, string]> = [
      ["pytest --cov=src --cov-report=xml", "python -m pytest --cov=src --cov-report=xml"],
      ["pytest", "python -m pytest"],
      ["pytest", "uv run pytest"],
      ["pytest", "poetry run pytest"],
    ];
    for (const [from, to] of pairs) {
      expect(ti11(await run(inPlace(from, to), false)), `${from} → ${to}`).toEqual([]);
    }
  });

  it("AC-4: a respelling that gains one listed report flag gives no TI11", async () => {
    const pairs: Array<[string, string]> = [
      ["pytest", "python -m pytest --cov"],
      ["pytest", "python -m pytest --cov=src"],
      ["pytest", "python -m pytest --cov-report=xml"],
      ["pytest", "python -m pytest --junitxml=out.xml"],
      ["npm test", "npx vitest run --coverage"],
      ["npm test", "npx vitest run --coverage.reporter=lcov"],
      ["npm test", "npx vitest run --reporter=junit"],
    ];
    for (const [from, to] of pairs) {
      expect(ti11(await run(inPlace(from, to), true)), `${from} → ${to}`).toEqual([]);
    }
  });

  it("AC-5: a respelling that keeps the same arguments in the same order gives no TI11", async () => {
    const pairs: Array<[string, string]> = [
      ["pytest tests/unit -x", "python -m pytest tests/unit -x"],
      ["pytest -x tests/unit", "poetry run pytest -x tests/unit"],
    ];
    for (const [from, to] of pairs) {
      expect(ti11(await run(inPlace(from, to), false)), `${from} → ${to}`).toEqual([]);
    }
  });

  it("AC-14: a respelling that drops a report flag or a threshold, or changes a report flag's value, gives the changed-command block", async () => {
    const pairs: Array<[string, string]> = [
      ["pytest --cov", "python -m pytest"],
      ["pytest --cov-fail-under=80", "python -m pytest"],
      ["pytest --cov --cov-report=xml", "python -m pytest --cov=pkg --cov-report=xml"],
      ["pytest --cov=src", "python -m pytest --cov=tests"],
    ];
    for (const [from, to] of pairs) {
      const c = inPlace(from, to);
      expect(ti11(await run(c, false)), `${from} → ${to}`).toEqual([
        { path: CI, severity: "block", line: c.line, detail: CHANGED },
      ]);
    }
  });
});
