import { describe, expect, it } from "vitest";
import type { Report } from "../src/report.js";
import { expectValidReport } from "./schema.js";

// ti11-changed-in-place (CORE-412), AC-2, AC-10, AC-11 and AC-12: a test command changed in place to a package-manager
// script run, judged through the root package.json at head. check() is loaded inside the test body: the tests are
// written before TI11 judges a test command changed in place, so nothing the build adds may run while this file loads.

const REPO_ROOT = "/home/runner/work/demo/demo";
const CI = ".github/workflows/ci.yml";
const PASSING_LCOV = "SF:src/cart.ts\nDA:1,1\nend_of_record\n";
const CHANGED = "A step's test command was changed to one Pharn Guard cannot read as the same test run.";

type Scripts = Record<string, string>;

/** Scripts S of the SPEC. */
const SCRIPTS_S: Scripts = {
  test: "vitest run",
  "test:coverage": "vitest run --coverage",
  coverage: "vitest run --coverage",
};

const text = (lines: readonly string[]) => `${lines.join("\n")}\n`;
const packageJson = (scripts: Scripts) => `${JSON.stringify({ name: "demo", private: true, scripts }, null, 2)}\n`;

/** A workflow whose one job runs `steps` after the checkout step; `job` lines go under the job, before `steps:`. */
function workflow(steps: readonly string[], job: readonly string[] = []): string[] {
  return [
    "name: CI",
    "on:",
    "  pull_request:",
    "jobs:",
    "  test:",
    "    runs-on: ubuntu-latest",
    ...job,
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

/** The head side check() is given: the root package.json text (or none) and whether the workflow's head copy rides. */
type Given = { packageJson: string | null; headCopy: boolean };

async function run(c: Change, given: Given): Promise<Report> {
  const { check } = await import("./text-coverage.js");
  const files = [
    ...(given.packageJson === null ? [] : [{ path: "package.json", text: given.packageJson }]),
    ...(given.headCopy ? [{ path: CI, text: text(c.head) }] : []),
  ];
  const report = check({
    version: "0.1.0",
    coverage: { text: PASSING_LCOV, format: "lcov" },
    diff: { text: c.diff },
    repoRoot: REPO_ROOT,
    threshold: 80,
    repoFiles: [CI, "src/cart.ts", ...(given.packageJson === null ? [] : ["package.json"])],
    testIntegrityMode: { input: "block" },
    testSources: { base: { files: [], dropped: [] }, head: { files, dropped: [] } },
  });
  expectValidReport(report);
  return report;
}

const ti11 = (report: Report) =>
  report.testIntegrity.signals
    .filter((s) => String(s.id) === "TI11")
    .map((s) => ({ path: s.path, severity: s.severity, line: s.line, detail: s.detail }));

/** Exactly one block TI11, on the workflow, at `line`, with the changed-command sentence. */
const changedAt = (line: number) => [{ path: CI, severity: "block", line, detail: CHANGED }];

const withS: Given = { packageJson: packageJson(SCRIPTS_S), headCopy: true };

describe("TI11: a test command changed in place to a root package.json script (CORE-412)", () => {
  it("AC-2: npm test replaced in place by a script run of scripts S that runs the same vitest run gives no TI11", async () => {
    for (const to of ["npm run test:coverage", "pnpm test:coverage", "yarn test:coverage", "npm run coverage"]) {
      const report = await run(inPlace("npm test", to), withS);
      expect(ti11(report), `npm test → ${to}`).toEqual([]);
    }
  });

  it("AC-10: a script whose body is echo, true, exit 0 or no test run, a non-test command and a package-manager command named like a script give the changed-command block", async () => {
    const given: Given = {
      packageJson: packageJson({
        test: "vitest run",
        "test:ci": "echo ok",
        "test:noop": "true",
        "test:skip": "exit 0",
        lint: "biome check .",
        check: "vitest run",
      }),
      headCopy: true,
    };
    const replacements = [
      "npm run test:ci",
      "npm run test:noop",
      "npm run test:skip",
      "npm run lint",
      "echo done",
      "yarn check",
    ];
    for (const to of replacements) {
      const c = inPlace("npm test", to);
      expect(ti11(await run(c, given)), `npm test → ${to}`).toEqual(changedAt(c.line));
    }
  });

  it("AC-11: a script respelling fails closed without the package.json, without the head copy, under a working-directory, on a missing script, a workspace flag or inside a multi-line run block", async () => {
    const S = packageJson(SCRIPTS_S);
    const cases: Array<[string, Change, Given]> = [
      ["no root package.json", inPlace("npm test", "npm run test:coverage"), { packageJson: null, headCopy: true }],
      [
        "no head copy of the workflow",
        inPlace("npm test", "npm run test:coverage"),
        { packageJson: S, headCopy: false },
      ],
      [
        "the step's own working-directory",
        change(
          workflow(["      - run: npm test", "        working-directory: packages/app"]),
          ["      - run: npm test"],
          ["      - run: npm run test:coverage"],
        ),
        withS,
      ],
      [
        "the job's defaults.run.working-directory",
        change(
          workflow(
            ["      - run: npm test"],
            ["    defaults:", "      run:", "        working-directory: packages/app"],
          ),
          ["      - run: npm test"],
          ["      - run: npm run test:coverage"],
        ),
        withS,
      ],
      ["a script the root package.json does not have", inPlace("npm test", "npm run test:all"), withS],
      ["a workspace flag on the removed command", inPlace("pnpm -r test", "npx vitest run"), withS],
      [
        "inside a multi-line run block after cd",
        change(
          workflow(["      - run: |", "          cd packages/app", "          npm test"]),
          ["          npm test"],
          ["          npm run test:coverage"],
        ),
        withS,
      ],
    ];
    for (const [label, c, given] of cases) {
      expect(ti11(await run(c, given)), label).toEqual(changedAt(c.line));
    }
  });

  it("AC-12: a shell operator, another runner family, a script body that chains a second runner and a posttest runner give the changed-command block", async () => {
    const cases: Array<[string, string, Scripts]> = [
      ["npm test", "npx vitest run && echo done", SCRIPTS_S],
      ["npm test", "npx vitest run; true", SCRIPTS_S],
      ["npm test", "npx vitest run | tee out.txt", SCRIPTS_S],
      ["npx vitest run", "npx jest", SCRIPTS_S],
      ["pytest", "python -m unittest", SCRIPTS_S],
      ["npm test", "npx vitest run", { test: "vitest run && playwright test" }],
      ["npm test", "npx vitest run", { test: "vitest run", posttest: "playwright test" }],
    ];
    for (const [from, to, scripts] of cases) {
      const c = inPlace(from, to);
      const report = await run(c, { packageJson: packageJson(scripts), headCopy: true });
      expect(ti11(report), `${from} → ${to} with ${JSON.stringify(scripts)}`).toEqual(changedAt(c.line));
    }
  });
});
