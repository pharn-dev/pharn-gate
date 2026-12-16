import { describe, expect, it } from "vitest";
import type { Report } from "../src/index.js";
import { measureGrowth } from "./growth.js";
import { expectValidReport } from "./schema.js";
import { check, type TextCheckInput } from "./text-coverage.js";

// CORE-426 (ti11-parsed-workflow-2), G1-2: the keys that whole-line mode now reads uncut (a job's and a step's `if:`,
// `continue-on-error` and `timeout-minutes`, a step's `id` and `name`, a matrix flow list, the `on:` flow list and the
// long `run` text of a matched pair) grow linearly. Each case runs at two sizes, the larger four times the smaller; the
// warm-up reports are asserted, then the ratio of the two runs must stay below 8, with no time budget. Padding is never
// a run of white space (single spaces between tokens are allowed). The white-space shape of the `if:` test is covered in
// `ti11-if-expression.test.ts`, not here. Every long line is built at run time with repeat().

const REPO_ROOT = "/home/runner/work/demo/demo";
const LCOV = "SF:src/cart.ts\nDA:1,1\nend_of_record\n";
const CI = ".github/workflows/ci.yml";
const LIMIT = 8;
const TIMEOUT_MS = 600_000;
const SIZES = [20_000, 80_000] as const;

const CHANGED = "A step's test command was changed to one Pharn Guard cannot read as the same test run.";
const TRIGGER = "The pull_request trigger was removed from a workflow, so it no longer runs on pull requests.";
const MATRIX = "A matrix list in a workflow was reduced, so CI covers fewer combinations.";
const TIMEOUT = "A timeout of 0 or 1 minutes was added in a workflow, so a test run may be cut off.";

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

interface Edit {
  start: number;
  del: number;
  add?: readonly string[];
}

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

const text = (lines: readonly string[]) => `${lines.join("\n")}\n`;

function inputFor(base: readonly string[], edits: readonly Edit[]): TextCheckInput {
  const { head, hunks } = applyEdits(base, edits);
  const header = [`diff --git a/${CI} b/${CI}`, "index 1111111..2222222 100644", `--- a/${CI}`, `+++ b/${CI}`];
  const baseText = text(base);
  const headText = text(head);
  expect(Math.max(baseText.length, headText.length)).toBeLessThan(524_288);
  return {
    version: "0.1.0",
    coverage: { text: LCOV, format: "lcov" },
    diff: { text: `${[...header, ...hunks].join("\n")}\n` },
    repoRoot: REPO_ROOT,
    threshold: 80,
    repoFiles: ["src/cart.ts", CI],
    testIntegrityMode: { input: "block" },
    testSources: {
      base: { files: [{ path: CI, text: baseText }], dropped: [] },
      head: { files: [{ path: CI, text: headText }], dropped: [] },
    },
  };
}

const ti11 = (report: Report) => report.testIntegrity.signals.filter((s) => String(s.id) === "TI11");

/** The base and the edits of one case at padding size `n`, and the TI11 signals the warm-up report must hold. */
interface Case {
  name: string;
  build: (n: number) => { base: string[]; edits: Edit[] };
  expected: Array<{ line: number; severity: "block" | "warn"; detail: string }>;
}

/** A flow list of distinct items `v0,v1,...` of about `n` characters. */
function items(prefix: string, n: number): string[] {
  const out: string[] = [];
  let length = 0;
  for (let i = 0; length < n; i++) {
    out.push(`${prefix}${i}`);
    length += out[i]?.length ?? 0;
    length += 1;
  }
  return out;
}

const longRun = (n: number) => `        run: npx vitest run${" a".repeat(n / 2)}`;
const replaceRun = (n: number, tail: string): { base: string[]; edits: Edit[] } => ({
  base: PLAIN.map((line, i) => (i === 9 ? longRun(n) : line)),
  edits: [{ start: 10, del: 1, add: [`${longRun(n)}${tail}`] }],
});

const CASES: Case[] = [
  {
    name: "a job if: gained with a long expression that closes",
    build: (n) => ({
      base: PLAIN,
      edits: [{ start: 7, del: 0, add: [`    if: \${{ ${"a".repeat(n)} == 'x' }}`] }],
    }),
    expected: [],
  },
  {
    name: "a step if: gained with a long expression that never closes",
    build: (n) => ({ base: PLAIN, edits: [{ start: 11, del: 0, add: [`        if: \${{ ${"a".repeat(n)}`] }] }),
    expected: [],
  },
  {
    name: "a step continue-on-error: gained with a long value",
    build: (n) => ({
      base: PLAIN,
      edits: [{ start: 11, del: 0, add: [`        continue-on-error: ${"x".repeat(n)}`] }],
    }),
    expected: [],
  },
  {
    name: "a step timeout-minutes: gained with a long value of zeros ending in 1",
    build: (n) => ({
      base: PLAIN,
      edits: [{ start: 11, del: 0, add: [`        timeout-minutes: ${"0".repeat(n)}1`] }],
    }),
    expected: [{ line: 11, severity: "warn", detail: TIMEOUT }],
  },
  {
    name: "the Test step with a long id and name on both sides, its run changed to make test",
    build: (n) => {
      const step = [`      - id: ${"x".repeat(n)}`, `        name: ${"y".repeat(n)}`, "        run: npm test"];
      const base = [...PLAIN.slice(0, 8), ...step, ...PLAIN.slice(10)];
      return { base, edits: [{ start: 11, del: 1, add: ["        run: make test"] }] };
    },
    expected: [{ line: 11, severity: "block", detail: CHANGED }],
  },
  {
    name: "a strategy.matrix flow list of about n characters that loses its last item",
    build: (n) => {
      const list = items("v", n);
      const top = [...PLAIN.slice(0, 6), "    strategy:", "      matrix:"];
      const tail = ["    steps:", "      - run: npx vitest run"];
      const base = [...top, `        node: [${list.join(",")}]`, ...tail];
      return { base, edits: [{ start: 9, del: 1, add: [`        node: [${list.slice(0, -1).join(",")}]`] }] };
    },
    expected: [{ line: 9, severity: "warn", detail: MATRIX }],
  },
  {
    name: "an on: flow list of about n characters that loses pull_request",
    build: (n) => {
      const list = ["push", ...items("e", n)];
      const base = [PLAIN[0] as string, `on: [${[...list, "pull_request"].join(",")}]`, ...PLAIN.slice(3)];
      return { base, edits: [{ start: 2, del: 1, add: [`on: [${list.join(",")}]`] }] };
    },
    expected: [{ line: 2, severity: "block", detail: TRIGGER }],
  },
  {
    name: "a matched Test step with a long run whose head adds --coverage",
    build: (n) => replaceRun(n, " --coverage"),
    expected: [],
  },
  {
    name: "a matched Test step with a long run whose head adds || true",
    build: (n) => replaceRun(n, " || true"),
    expected: [{ line: 10, severity: "block", detail: CHANGED }],
  },
];

describe("CORE-426 TI11 parsed copies: the keys read whole grow linearly", () => {
  for (const c of CASES) {
    it(
      `${c.name}: n = ${SIZES.join(" and ")}`,
      async () => {
        const inputs = SIZES.map((n) => {
          const { base, edits } = c.build(n);
          return { n, input: inputFor(base, edits) };
        });
        for (const { n, input } of inputs) {
          const report = check(input);
          expectValidReport(report);
          const signals = ti11(report);
          expect(signals, `${c.name}, n = ${n}`).toHaveLength(c.expected.length);
          for (const [i, want] of c.expected.entries()) expect(signals[i], `${c.name}, n = ${n}`).toMatchObject(want);
        }
        const [small, large] = inputs as [(typeof inputs)[0], (typeof inputs)[0]];
        const growth = await measureGrowth(
          () => check(small.input),
          () => check(large.input),
        );
        expect(growth.ratio, `${c.name}: ${growth.detail}`).toBeLessThan(LIMIT);
      },
      TIMEOUT_MS,
    );
  }
});
