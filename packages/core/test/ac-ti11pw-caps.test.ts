import { describe, expect, it } from "vitest";
import type { Report } from "../src/report.js";
import type { TestSourceSide } from "../src/testSources.js";
import { expectValidReport } from "./schema.js";

// CORE-426 (ti11-parsed-workflow-2), AC-1, AC-2, AC-3 and AC-11: TI11 decides a changed workflow from its parsed copies
// at the merge base and at HEAD, so text the diff reader cuts (a line past 400 characters, a file past 5000 lines) no
// longer hides a finding. check() is loaded inside each test body: this file is written before the build.
//
// This repository's own CI runs test integrity in mode block over this file, so every padded line is built at run time
// with repeat(): no source line of this file is long.

const REPO_ROOT = "/home/runner/work/demo/demo";
const LCOV = "SF:src/cart.ts\nDA:1,1\nend_of_record\n";
const CI = ".github/workflows/ci.yml";
const E2E = ".github/workflows/e2e.yml";
const PAD = " ".repeat(420);

const REMOVED_STEP = "A step that runs tests was removed from a workflow.";
const CHANGED_COMMAND = "A step's test command was changed to one Pharn Guard cannot read as the same test run.";
const CONTINUE = "continue-on-error: true was added in a workflow, so a failing step no longer fails the job.";
const CONDITION = "An if: condition was added in a workflow that disables a step or job, or skips pull requests.";
const TIMEOUT = "A timeout of 0 or 1 minutes was added in a workflow, so a test run may be cut off.";

/** The plain workflow: twelve lines, the test command on line 10. */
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
/** The padded workflow: the plain workflow with its test command past the 400-character kept-line cap. */
const PADDED = PLAIN.map((line, i) => (i === 9 ? `        run:${PAD}npx vitest run` : line));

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

/** The diff that adds a file holding `lines`. */
function added(path: string, lines: readonly string[]): string {
  const header = [`diff --git a/${path} b/${path}`, "new file mode 100644", "index 0000000..2222222", "--- /dev/null"];
  const body = [`+++ b/${path}`, `@@ -0,0 +1,${lines.length} @@`, ...lines.map((line) => `+${line}`)];
  return `${[...header, ...body].join("\n")}\n`;
}

const text = (lines: readonly string[]) => `${lines.join("\n")}\n`;

/** One side of the test sources holding `files`, each path once, sorted in code-unit order. */
const side = (files: Record<string, string>): TestSourceSide => ({
  files: Object.keys(files)
    .sort()
    .map((path) => ({ path, text: files[path] as string })),
  dropped: [],
});

async function run(input: {
  diff: string;
  base: TestSourceSide;
  head: TestSourceSide;
  repoFiles: string[];
  mode?: "block" | "warn";
}): Promise<Report> {
  const { check } = await import("./text-coverage.js");
  const report = check({
    version: "0.1.0",
    coverage: { text: LCOV, format: "lcov" },
    diff: { text: input.diff },
    repoRoot: REPO_ROOT,
    threshold: 80,
    repoFiles: ["src/cart.ts", ...input.repoFiles],
    testIntegrityMode: { input: input.mode ?? "block" },
    testSources: { base: input.base, head: input.head },
  });
  expectValidReport(report);
  return report;
}

const ti11 = (report: Report) => report.testIntegrity.signals.filter((s) => String(s.id) === "TI11");
const messagesOf = (report: Report, code: string) => report.messages.filter((m) => String(m.code) === code);

describe("CORE-426 TI11 parsed copies: text the diff reader cuts no longer hides a finding", () => {
  it("AC-1: a test step padded past 400 characters and removed gives one removed-step TI11 at line 10 in block and warn", async () => {
    const { head, diff } = modified(CI, PADDED, [{ start: 9, del: 2 }]);
    for (const [mode, level] of [
      ["block", "error"],
      ["warn", "warn"],
    ] as const) {
      const report = await run({
        diff,
        base: side({ [CI]: text(PADDED) }),
        head: side({ [CI]: text(head) }),
        repoFiles: [CI],
        mode,
      });
      const signals = ti11(report);
      expect(signals, `mode ${mode}`).toHaveLength(1);
      expect(signals[0], `mode ${mode}`).toMatchObject({ path: CI, line: 10, severity: mode, detail: REMOVED_STEP });
      const messages = messagesOf(report, "TEST_INTEGRITY_TI11");
      expect(messages, `mode ${mode}`).toHaveLength(1);
      expect(messages[0]?.level, `mode ${mode}`).toBe(level);
    }
  });

  it("AC-2: `|| true` padded past character 400 of the head command gives one changed-command TI11 at line 10", async () => {
    const respelled = `        run: npx vitest run${PAD}|| true`;
    const { head, diff } = modified(CI, PLAIN, [{ start: 10, del: 1, add: [respelled] }]);
    const report = await run({
      diff,
      base: side({ [CI]: text(PLAIN) }),
      head: side({ [CI]: text(head) }),
      repoFiles: [CI],
    });
    const signals = ti11(report);
    expect(signals).toHaveLength(1);
    expect(signals[0]).toMatchObject({ path: CI, line: 10, severity: "block", detail: CHANGED_COMMAND });
    expect(messagesOf(report, "TEST_INTEGRITY_TEXT_TRUNCATED")).toHaveLength(1);
  });

  it("AC-3: a test step removed past the 5000-line cap gives one removed-step TI11 at base line 5011", async () => {
    const before = Array.from({ length: 5001 }, (_, i) => `# c${i + 1}`);
    const after = Array.from({ length: 5001 }, (_, i) => `# d${i + 1}`);
    const base = [...before, ...PLAIN];
    const { head, diff } = modified(CI, base, [
      { start: 1, del: 5001, add: after },
      { start: 5010, del: 2 },
    ]);
    expect(head).toEqual([...after, ...PLAIN.slice(0, 8), ...PLAIN.slice(10)]);
    const report = await run({
      diff,
      base: side({ [CI]: text(base) }),
      head: side({ [CI]: text(head) }),
      repoFiles: [CI],
    });
    const signals = ti11(report);
    expect(signals).toHaveLength(1);
    expect(signals[0]).toMatchObject({ path: CI, line: 5011, severity: "block", detail: REMOVED_STEP });
    expect(messagesOf(report, "TEST_INTEGRITY_TEXT_TRUNCATED")).toHaveLength(1);
  });

  it("AC-11: a padded continue-on-error, if: false or timeout-minutes 1 added in a step gives one warn TI11 at line 11", async () => {
    const lines = [
      `        continue-on-error:${PAD}true`,
      `        if:${PAD}false`,
      `        timeout-minutes:${PAD}1`,
    ] as const;
    const details = [CONTINUE, CONDITION, TIMEOUT] as const;
    const cases: Array<{ name: string; path: string; diff: string; base: TestSourceSide; head: TestSourceSide }> = [];
    lines.forEach((line, i) => {
      const { head, diff } = modified(CI, PLAIN, [{ start: 11, del: 0, add: [line] }]);
      cases.push({
        name: `modified, ${details[i]}`,
        path: CI,
        diff,
        base: side({ [CI]: text(PLAIN) }),
        head: side({ [CI]: text(head) }),
      });
    });
    const e2e = applyEdits(PLAIN, [{ start: 11, del: 0, add: [lines[0]] }]).head;
    cases.push({
      name: "added e2e.yml",
      path: E2E,
      diff: added(E2E, e2e),
      base: side({}),
      head: side({ [E2E]: text(e2e) }),
    });
    const expected = [CONTINUE, CONDITION, TIMEOUT, CONTINUE];
    for (const [i, c] of cases.entries()) {
      const report = await run({ diff: c.diff, base: c.base, head: c.head, repoFiles: [c.path] });
      const signals = ti11(report);
      expect(signals, c.name).toHaveLength(1);
      expect(signals[0], c.name).toMatchObject({ path: c.path, line: 11, severity: "warn", detail: expected[i] });
      expect(messagesOf(report, "TEST_INTEGRITY_TEXT_TRUNCATED"), c.name).toHaveLength(1);
    }
  });
});
