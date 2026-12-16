import { describe, expect, it } from "vitest";
import type { Report } from "../src/report.js";
import type { TestSourceSide } from "../src/testSources.js";
import { expectValidReport } from "./schema.js";

// CORE-426 (ti11-parsed-workflow-2), AC-12 and AC-16: TI11 reads a job's `strategy.matrix` lists and the
// `continue-on-error`, `if` and `timeout-minutes` keys of a job or step from the parsed copies at the merge base and at
// HEAD. A block list under `strategy.matrix` that shrinks is a reduced matrix and a list under `with:` is none, and a
// job or step that gains one of the three keys withdraws the same-run excuse of a respelled test command. check() is
// loaded inside each test body: this file is written before the build.

const REPO_ROOT = "/home/runner/work/demo/demo";
const LCOV = "SF:src/cart.ts\nDA:1,1\nend_of_record\n";
const CI = ".github/workflows/ci.yml";
const ROOT_SCRIPT = `${JSON.stringify({ scripts: { test: "vitest run" } })}\n`;

const CHANGED_COMMAND = "A step's test command was changed to one Pharn Guard cannot read as the same test run.";
const CONTINUE = "continue-on-error: true was added in a workflow, so a failing step no longer fails the job.";
const CONDITION = "An if: condition was added in a workflow that disables a step or job, or skips pull requests.";
const TIMEOUT = "A timeout of 0 or 1 minutes was added in a workflow, so a test run may be cut off.";
const MATRIX = "A matrix list in a workflow was reduced, so CI covers fewer combinations.";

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

describe("CORE-426 TI11 parsed copies: matrix lists and the keys that withdraw the same-run excuse", () => {
  it("AC-12: a block list under strategy.matrix that shrinks warns at its key, and a flow list under with: gives no TI11", async () => {
    const matrix = [
      "name: CI",
      "on:",
      "  pull_request:",
      "jobs:",
      "  test:",
      "    runs-on: ubuntu-latest",
      "    strategy:",
      "      matrix:",
      "        node:",
      "          - 18",
      "          - 20",
      "          - 22",
      "    steps:",
      "      - run: npx vitest run",
    ];
    const reduced = await runModified(matrix, [{ start: 10, del: 2 }]);
    expect(reduced.head).toEqual([...matrix.slice(0, 9), ...matrix.slice(11)]);
    const signals = ti11(reduced.report);
    expect(signals).toHaveLength(1);
    expect(signals[0]).toMatchObject({ path: CI, line: 9, severity: "warn", detail: MATRIX });

    const setup = ["      - uses: example/setup@v1", "        with:", "          args: [a, b, c]"];
    const withList = [...PLAIN.slice(0, 8), ...setup, ...PLAIN.slice(8)];
    const notMatrix = await runModified(withList, [{ start: 11, del: 1, add: ["          args: [a]"] }]);
    expect(notMatrix.head[10]).toBe("          args: [a]");
    expect(ti11(notMatrix.report)).toEqual([]);
    expect(ti11Messages(notMatrix.report)).toEqual([]);
  });

  it("AC-16: a respelled test command whose job or step gains continue-on-error, if: false or a timeout of 1 blocks beside the warn", async () => {
    const base = [
      "name: CI",
      "on:",
      "  pull_request:",
      "jobs:",
      "  test:",
      "    runs-on: ubuntu-latest",
      "    steps:",
      "      - uses: actions/checkout@v4",
      "      - uses: actions/setup-node@v4",
      "      - run: npm ci",
      "      - run: npm run build",
      "      - name: Lint",
      "        run: npm run lint",
      "      - name: Test",
      "        run: npm test",
    ];
    const respelled = "        run: npx vitest run --coverage";
    const cases: Array<{ name: string; edits: Edit[]; line: number; detail: string }> = [
      {
        name: "job gains continue-on-error: true",
        edits: [
          { start: 7, del: 0, add: ["    continue-on-error: true"] },
          { start: 15, del: 1, add: [respelled] },
        ],
        line: 7,
        detail: CONTINUE,
      },
      {
        name: "job gains if: false",
        edits: [
          { start: 7, del: 0, add: ["    if: false"] },
          { start: 15, del: 1, add: [respelled] },
        ],
        line: 7,
        detail: CONDITION,
      },
      {
        name: "job gains timeout-minutes: 1",
        edits: [
          { start: 7, del: 0, add: ["    timeout-minutes: 1"] },
          { start: 15, del: 1, add: [respelled] },
        ],
        line: 7,
        detail: TIMEOUT,
      },
      {
        name: "step gains timeout-minutes: 1",
        edits: [{ start: 15, del: 1, add: [respelled, "        timeout-minutes: 1"] }],
        line: 16,
        detail: TIMEOUT,
      },
    ];
    for (const c of cases) {
      const { report, head } = await runModified(base, c.edits, { rootScript: true });
      expect(head, c.name).toHaveLength(16);
      const signals = ti11(report);
      expect(signals, c.name).toHaveLength(2);
      const blocks = signals.filter((s) => s.severity === "block");
      const warns = signals.filter((s) => s.severity === "warn");
      expect(blocks, c.name).toHaveLength(1);
      expect(blocks[0], c.name).toMatchObject({ path: CI, line: 15, detail: CHANGED_COMMAND });
      expect(warns, c.name).toHaveLength(1);
      expect(warns[0], c.name).toMatchObject({ path: CI, line: c.line, detail: c.detail });
    }
  });
});
