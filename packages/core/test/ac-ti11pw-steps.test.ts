import { describe, expect, it } from "vitest";
import type { Report } from "../src/report.js";
import type { TestSourceSide } from "../src/testSources.js";
import { expectValidReport } from "./schema.js";

// CORE-426 (ti11-parsed-workflow-2), AC-4, AC-5, AC-6, AC-7 and AC-17: TI11 matches a step across the merge-base and
// HEAD copies of a workflow by id, then name, then `run` text, then place, so "the step's command changed" is judged
// apart from "the step is gone", and only a step's `run` text counts as a test command. check() is loaded inside each
// test body: this file is written before the build.

const REPO_ROOT = "/home/runner/work/demo/demo";
const LCOV = "SF:src/cart.ts\nDA:1,1\nend_of_record\n";
const CI = ".github/workflows/ci.yml";
const ROOT_SCRIPT = `${JSON.stringify({ scripts: { test: "vitest run" } })}\n`;

const REMOVED_STEP = "A step that runs tests was removed from a workflow.";
const CHANGED_COMMAND = "A step's test command was changed to one Pharn Guard cannot read as the same test run.";

/** The plain workflow: twelve lines, the Test step on lines 9 and 10. */
const PLAIN = [
  "name: CI",
  "on:",
  "  pull_request:",
  "jobs:",
  "  test:",
  "    runs-on: ubuntu-latest",
  "    steps:",
  "      - uses: actions/checkout@v4",
  "      - name: Test",
  "        run: npx vitest run",
  "      - name: Lint",
  "        run: npm run lint",
];

/** The plain workflow with its Test step (lines 9 and 10) replaced by `step`. */
const withTestStep = (step: readonly string[]) => [...PLAIN.slice(0, 8), ...step, ...PLAIN.slice(10)];

/** One edit of a base text: its lines [start, start + del) become `add` (1-based; `del` 0 inserts before `start`). */
interface Edit {
  start: number;
  del: number;
  add?: readonly string[];
}

/** The head text the edits give, and the zero-context hunks of the diff between the two texts. */
function applyEdits(base: readonly string[], edits: readonly Edit[]): { head: string[]; hunks: string[] } {
  const head: string[] = [];
  const hunks: string[] = [];
  let next = 1;
  for (const { start, del, add = [] } of edits) {
    while (next < start) head.push(base[next++ - 1] as string);
    const oldStart = del === 0 ? start - 1 : start;
    const newStart = add.length === 0 ? head.length : head.length + 1;
    hunks.push(`@@ -${oldStart},${del} +${newStart},${add.length} @@`);
    for (let i = 0; i < del; i++) hunks.push(`-${base[start - 1 + i]}`);
    for (const line of add) hunks.push(`+${line}`);
    for (const line of add) head.push(line);
    next = start + del;
  }
  while (next <= base.length) head.push(base[next++ - 1] as string);
  return { head, hunks };
}

/** A modified workflow: its head text and the diff that turns the base text into it. */
function modified(path: string, base: readonly string[], edits: readonly Edit[]): { head: string[]; diff: string } {
  const { head, hunks } = applyEdits(base, edits);
  const lines = [`diff --git a/${path} b/${path}`, "index 1111111..2222222 100644", `--- a/${path}`, `+++ b/${path}`];
  return { head, diff: `${[...lines, ...hunks].join("\n")}\n` };
}

const text = (lines: readonly string[]) => `${lines.join("\n")}\n`;

/** One side of the test sources holding `files`, each path once, sorted in code-unit order. */
const side = (files: Record<string, string>): TestSourceSide => ({
  files: Object.keys(files)
    .sort()
    .map((path) => ({ path, text: files[path] as string })),
  dropped: [],
});

/** check() in mode block over one modified workflow, with both copies (and the root script at HEAD when asked). */
async function runModified(
  base: readonly string[],
  edits: readonly Edit[],
  options: { rootScript?: boolean } = {},
): Promise<{ report: Report; head: string[] }> {
  const { check } = await import("./text-coverage.js");
  const { head, diff } = modified(CI, base, edits);
  const script: Record<string, string> = options.rootScript === true ? { "package.json": ROOT_SCRIPT } : {};
  const report = check({
    version: "0.1.0",
    coverage: { text: LCOV, format: "lcov" },
    diff: { text: diff },
    repoRoot: REPO_ROOT,
    threshold: 80,
    repoFiles: ["src/cart.ts", CI, ...Object.keys(script)],
    testIntegrityMode: { input: "block" },
    testSources: { base: side({ [CI]: text(base) }), head: side({ [CI]: text(head), ...script }) },
  });
  expectValidReport(report);
  return { report, head };
}

const ti11 = (report: Report) => report.testIntegrity.signals.filter((s) => String(s.id) === "TI11");
const ti11Messages = (report: Report) => report.messages.filter((m) => String(m.code) === "TEST_INTEGRITY_TI11");

describe("CORE-426 TI11 parsed copies: steps matched across the two copies", () => {
  it("AC-4: a step respelled to the same test run, matched by name, by name with its run key moved, or by id, gives no TI11", async () => {
    const cases: Array<{ name: string; base: string[]; edits: Edit[]; head: string[] }> = [
      {
        name: "id added before the new command",
        base: withTestStep(["      - name: Test", "        run: npm test"]),
        edits: [{ start: 10, del: 1, add: ["        id: unit", "        run: npx vitest run --coverage"] }],
        head: withTestStep(["      - name: Test", "        id: unit", "        run: npx vitest run --coverage"]),
      },
      {
        name: "run key moved below env",
        base: withTestStep(["      - name: Test", "        run: npm test", "        env:", "          A: b"]),
        edits: [
          { start: 10, del: 1 },
          { start: 13, del: 0, add: ["        run: npx vitest run --coverage"] },
        ],
        head: withTestStep([
          "      - name: Test",
          "        env:",
          "          A: b",
          "        run: npx vitest run --coverage",
        ]),
      },
      {
        name: "matched by id, renamed and given a timeout of 10",
        base: withTestStep(["      - id: unit", "        name: Test", "        run: npm test"]),
        edits: [
          {
            start: 10,
            del: 2,
            add: ["        name: Unit tests", "        timeout-minutes: 10", "        run: npx vitest run --coverage"],
          },
        ],
        head: withTestStep([
          "      - id: unit",
          "        name: Unit tests",
          "        timeout-minutes: 10",
          "        run: npx vitest run --coverage",
        ]),
      },
    ];
    for (const c of cases) {
      const { report, head } = await runModified(c.base, c.edits, { rootScript: true });
      expect(head, c.name).toEqual(c.head);
      expect(ti11(report), c.name).toEqual([]);
      expect(ti11Messages(report), c.name).toEqual([]);
    }
  });

  it("AC-5: a step matched by name whose command becomes `make test` gives one changed-command TI11 at line 10", async () => {
    const base = withTestStep(["      - name: Test", "        run: npm test", "        env:", "          A: b"]);
    const { report, head } = await runModified(base, [
      { start: 10, del: 1 },
      { start: 13, del: 0, add: ["        run: make test"] },
    ]);
    expect(head).toEqual(
      withTestStep(["      - name: Test", "        env:", "          A: b", "        run: make test"]),
    );
    const signals = ti11(report);
    expect(signals).toHaveLength(1);
    expect(signals[0]).toMatchObject({ path: CI, line: 10, severity: "block", detail: CHANGED_COMMAND });
  });

  it("AC-6: a removed test step is not excused by the command added in a block of text under env:", async () => {
    const { report, head } = await runModified(PLAIN, [
      { start: 4, del: 0, add: ["env:", "  NOTE: |", "    npx vitest run"] },
      { start: 9, del: 2 },
    ]);
    expect(head).toEqual([
      ...PLAIN.slice(0, 3),
      "env:",
      "  NOTE: |",
      "    npx vitest run",
      ...PLAIN.slice(3, 8),
      ...PLAIN.slice(10),
    ]);
    const signals = ti11(report);
    expect(signals).toHaveLength(1);
    expect(signals[0]).toMatchObject({ path: CI, line: 10, severity: "block", detail: REMOVED_STEP });
  });

  it("AC-7: a removed `pytest` entry of a package list under with: gives no TI11", async () => {
    const install = [
      "      - uses: example/pip-install@v1",
      "        with:",
      "          packages: |",
      "            pytest",
      "            requests",
    ];
    const base = [...PLAIN.slice(0, 8), ...install, ...PLAIN.slice(8)];
    const { report, head } = await runModified(base, [{ start: 12, del: 1 }]);
    expect(head).toEqual(base.filter((_, i) => i !== 11));
    expect(ti11(report)).toEqual([]);
    expect(ti11Messages(report)).toEqual([]);
  });

  it("AC-17: a moved Setup step leaves the unnamed test step paired by place, and its respelling gives no TI11", async () => {
    const top = PLAIN.slice(0, 7);
    const setup = ["      - name: Setup", "        run: echo setup"];
    const lint = ["      - name: Lint", "        run: npm run lint"];
    const base = [
      ...top,
      ...setup,
      "      - uses: actions/checkout@v4",
      "      - run: npm test",
      "        env:",
      "          A: b",
      ...lint,
    ];
    const respelled = ["      - env:", "          A: b", "        run: npx vitest run --coverage"];
    const { report, head } = await runModified(
      base,
      [
        { start: 8, del: 2 },
        { start: 11, del: 3, add: respelled },
        { start: 16, del: 0, add: setup },
      ],
      { rootScript: true },
    );
    expect(head).toEqual([...top, "      - uses: actions/checkout@v4", ...respelled, ...lint, ...setup]);
    expect(ti11(report)).toEqual([]);
    expect(ti11Messages(report)).toEqual([]);
  });
});
