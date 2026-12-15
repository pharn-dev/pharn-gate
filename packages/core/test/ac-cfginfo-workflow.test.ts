import { describe, expect, it } from "vitest";
import type { Report } from "../src/report.js";
import type { TestSources } from "../src/testSources.js";
import { expectValidReport } from "./schema.js";
import type { TextCheckInput } from "./text-coverage.js";

// config-changed-info-level-2 (CORE-415), AC-5, AC-6, AC-7 and AC-8: the level of CONFIG_CHANGED_IN_DIFF for an edit of
// a workflow file, with the workflow's merge-base and head copies in the test sources. check() is loaded inside each
// test body: the tests are written before the workflow rule exists, so nothing the build adds may run while this file
// loads. Each diff is built from the two copies in git's `--unified=0` form (the form the CLI and the Action ask git
// for), so it agrees with them line for line.

const REPO_ROOT = "/home/runner/work/demo/demo";
const CI = ".github/workflows/ci.yml";
const CODE = "CONFIG_CHANGED_IN_DIFF";
const LCOV = "SF:src/a.ts\nDA:1,1\nend_of_record\n";
const PACKAGE_JSON = `${JSON.stringify({ name: "demo", private: true, scripts: { test: "vitest run" } }, null, 2)}\n`;

type Mode = "warn" | "block";

/**
 * Workflow W of the SPEC's Data, with its test step's command `test` (`npx vitest run` in W, `pytest` in P, `npm test`
 * in N) and the `uses:` value of its pharn-guard step (`./` in L).
 */
function workflow(test = "npx vitest run", pharnGate = "pharn-dev/pharn-guard@v0.12.0"): string[] {
  return [
    "name: CI",
    "on:",
    "  pull_request:",
    "permissions:",
    "  contents: read",
    "jobs:",
    "  lint:",
    "    runs-on: ubuntu-latest",
    "    timeout-minutes: 30",
    "    steps:",
    "      - uses: actions/checkout@v4",
    "      - run: npx biome check .",
    "  test:",
    "    runs-on: ubuntu-latest",
    "    timeout-minutes: 30",
    "    steps:",
    "      - uses: actions/checkout@v4",
    "      - uses: actions/setup-node@v4",
    "        with:",
    "          node-version: 22",
    "      - run: npm ci",
    `      - run: ${test}`,
    `      - uses: ${pharnGate}`,
    "        with:",
    "          coverage-file: coverage/lcov.info",
    "          threshold: 80",
  ];
}

const W = workflow();
const P = workflow("pytest");
const N = workflow("npm test");
const L = workflow("npx vitest run", "./");

const text = (lines: readonly string[]) => `${lines.join("\n")}\n`;

/** `lines` with the `nth` line equal to `from` replaced by `to` (no lines when `to` is empty); throws when absent. */
function replaceLine(lines: readonly string[], from: string, to: readonly string[], nth = 0): string[] {
  let seen = -1;
  const at = lines.findIndex((line) => line === from && ++seen === nth);
  if (at === -1) throw new Error(`not in the copy: ${from}`);
  return [...lines.slice(0, at), ...to, ...lines.slice(at + 1)];
}

/** `lines` with `added` inserted after the `nth` line equal to `anchor`; throws when absent. */
function insertAfter(lines: readonly string[], anchor: string, added: readonly string[], nth = 0): string[] {
  let seen = -1;
  const at = lines.findIndex((line) => line === anchor && ++seen === nth);
  if (at === -1) throw new Error(`not in the copy: ${anchor}`);
  return [...lines.slice(0, at + 1), ...added, ...lines.slice(at + 1)];
}

type Op = { kind: " " | "-" | "+"; line: string };

/** A shortest edit script from `a` to `b`, by the longest common subsequence. */
function editScript(a: readonly string[], b: readonly string[]): Op[] {
  const lcs = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  const at = (i: number, j: number) => lcs[i]?.[j] ?? 0;
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      const row = lcs[i] as number[];
      row[j] = a[i] === b[j] ? at(i + 1, j + 1) + 1 : Math.max(at(i + 1, j), at(i, j + 1));
    }
  }
  const ops: Op[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      ops.push({ kind: " ", line: a[i] as string });
      i++;
      j++;
    } else if (j < b.length && (i === a.length || at(i, j + 1) >= at(i + 1, j))) {
      ops.push({ kind: "+", line: b[j] as string });
      j++;
    } else {
      ops.push({ kind: "-", line: a[i] as string });
      i++;
    }
  }
  return ops;
}

/** The hunks of `git diff --unified=0` from `base` to `head`: no context, removed lines before added ones. */
function zeroContextHunks(base: readonly string[], head: readonly string[]): string[] {
  const range = (start: number, count: number) => (count === 1 ? `${start}` : `${start},${count}`);
  const out: string[] = [];
  const ops = editScript(base, head);
  let oldLine = 0;
  let newLine = 0;
  let k = 0;
  while (k < ops.length) {
    if (ops[k]?.kind === " ") {
      oldLine++;
      newLine++;
      k++;
      continue;
    }
    const removed: string[] = [];
    const added: string[] = [];
    while (k < ops.length && ops[k]?.kind !== " ") {
      const op = ops[k] as Op;
      (op.kind === "-" ? removed : added).push(op.line);
      k++;
    }
    const oldStart = removed.length === 0 ? oldLine : oldLine + 1;
    const newStart = added.length === 0 ? newLine : newLine + 1;
    out.push(`@@ -${range(oldStart, removed.length)} +${range(newStart, added.length)} @@`);
    out.push(...removed.map((line) => `-${line}`), ...added.map((line) => `+${line}`));
    oldLine += removed.length;
    newLine += added.length;
  }
  return out;
}

/** The diff of a file modified in place. */
function modifiedDiff(path: string, base: readonly string[], head: readonly string[]): string {
  return text([
    `diff --git a/${path} b/${path}`,
    "index 1111111..2222222 100644",
    `--- a/${path}`,
    `+++ b/${path}`,
    ...zeroContextHunks(base, head),
  ]);
}

/** Both copies of the root package.json and of the workflow, as the CLI and the Action gather them. */
function sources(base: readonly string[], head: readonly string[]): TestSources {
  return {
    base: {
      files: [
        { path: "package.json", text: PACKAGE_JSON },
        { path: CI, text: text(base) },
      ],
      dropped: [],
    },
    head: {
      files: [
        { path: "package.json", text: PACKAGE_JSON },
        { path: CI, text: text(head) },
      ],
      dropped: [],
    },
  };
}

/** check() over a change that edits only the workflow `base` to `head`, with both copies supplied. */
async function run(base: readonly string[], head: readonly string[], mode: Mode): Promise<Report> {
  const { check } = await import("./text-coverage.js");
  const input: TextCheckInput = {
    version: "0.12.0",
    coverage: { text: LCOV, format: "lcov" },
    diff: { text: modifiedDiff(CI, base, head) },
    repoRoot: REPO_ROOT,
    threshold: 80,
    repoFiles: [CI, "package.json", "src/a.ts"],
    testIntegrityMode: { input: mode },
    testSources: sources(base, head),
  };
  const report = check(input);
  expectValidReport(report);
  return report;
}

const configMessages = (report: Report) => report.messages.filter((m) => String(m.code) === CODE);
const signalIds = (report: Report, id?: string) =>
  report.testIntegrity.signals.map((s) => String(s.id)).filter((s) => id === undefined || s === id);

/** One edit: a label, the workflow at the merge base, and the copy the change leaves. */
type Edit = [label: string, base: string[], head: string[]];

const NODE_24 = replaceLine(W, "          node-version: 22", ["          node-version: 24"]);
/** The workflow `base` with its test step's command `from` replaced in place by `to`. */
const testCommand = (base: string[], from: string, to: string): string[] =>
  replaceLine(base, `      - run: ${from}`, [`      - run: ${to}`]);

/** Asserts that the report holds exactly one CONFIG_CHANGED_IN_DIFF message, at `level`. */
function expectOneMessage(report: Report, level: string, label: string): void {
  const messages = configMessages(report);
  expect(messages, `${label}: one ${CODE}`).toHaveLength(1);
  expect(messages[0]?.level, `${label}: level`).toBe(level);
}

describe("CONFIG_CHANGED_IN_DIFF is a note for a workflow edit outside the guarded places (CORE-415)", () => {
  it("AC-5: node-version in the setup step, a job's timeout on lint and a step added to lint give one info message naming the workflow and the verdict pass, in mode warn and block", async () => {
    const edits: Edit[] = [
      ["node-version 22 → 24 in job test", W, NODE_24],
      [
        "timeout-minutes 30 → 20 on job lint",
        W,
        replaceLine(W, "    timeout-minutes: 30", ["    timeout-minutes: 20"], 0),
      ],
      [
        "a step added to job lint",
        W,
        insertAfter(W, "      - run: npx biome check .", ["      - run: npx tsc --noEmit"]),
      ],
    ];
    for (const mode of ["warn", "block"] as const) {
      for (const [name, base, head] of edits) {
        const label = `${mode}: ${name}`;
        const report = await run(base, head, mode);
        expect(signalIds(report), `${label}: no test-integrity signal`).toEqual([]);
        expectOneMessage(report, "info", label);
        expect(configMessages(report)[0]?.text, `${label}: names the workflow`).toContain(CI);
        expect(report.verdict, `${label}: verdict`).toBe("pass");
      }
    }
  });

  it("AC-6: each report flag of the list appended to the test command in place gives no TI11, one info message and the verdict pass in mode block", async () => {
    const edits: Edit[] = [
      ...["--coverage", "--coverage.reporter=lcov", "--reporter=junit", "--coverage --coverage.reporter=lcov"].map(
        (flags): Edit => [`W: ${flags}`, W, testCommand(W, "npx vitest run", `npx vitest run ${flags}`)],
      ),
      ...["--cov", "--cov=src", "--cov-report=xml", "--junitxml=out.xml"].map(
        (flags): Edit => [`P: ${flags}`, P, testCommand(P, "pytest", `pytest ${flags}`)],
      ),
    ];
    for (const [label, base, head] of edits) {
      const report = await run(base, head, "block");
      expect(signalIds(report, "TI11"), `${label}: no TI11`).toEqual([]);
      expectOneMessage(report, "info", label);
      expect(report.verdict, `${label}: verdict`).toBe("pass");
    }
  });

  it("AC-7: --coverage appended is info; another appended word, a changed launcher, a -- separator or an env: key on the test step keeps one warn message and the verdict warn", async () => {
    const control = await run(W, testCommand(W, "npx vitest run", "npx vitest run --coverage"), "warn");
    expectOneMessage(control, "info", "W: --coverage");

    const vitest = (to: string): Edit => [`W: ${to}`, W, testCommand(W, "npx vitest run", to)];
    const pytest = (to: string): Edit => [`P: ${to}`, P, testCommand(P, "pytest", to)];
    const edits: Edit[] = [
      vitest("npx vitest run --coverage.exclude=src/**"),
      vitest("npx vitest run --coverage.provider=v8"),
      vitest("npx vitest run --coverage.reporter="),
      vitest("npx vitest run -t smoke"),
      vitest("pnpm exec vitest run --coverage"),
      pytest("pytest --cov-branch"),
      pytest("pytest --cov-fail-under=0"),
      pytest("pytest -v"),
      ["N: npm test -- --coverage", N, testCommand(N, "npm test", "npm test -- --coverage")],
      [
        "W: env: added to the test step",
        W,
        insertAfter(W, "      - run: npx vitest run", ["        env:", '          CI: "true"']),
      ],
    ];
    for (const [label, base, head] of edits) {
      const report = await run(base, head, "warn");
      expectOneMessage(report, "warn", label);
      expect(report.verdict, `${label}: verdict`).toBe("warn");
    }
  });

  it("AC-8: node-version alone is info; permissions, a trigger, a line of the pharn-guard step, a job line of the test job, a changed run: step in the test job or a workflow-level key keeps one warn message and the verdict warn", async () => {
    const control = await run(W, NODE_24, "warn");
    expectOneMessage(control, "info", "W: node-version 22 → 24");

    const edits: Edit[] = [
      ["W: top-level contents: read → write", W, replaceLine(W, "  contents: read", ["  contents: write"])],
      [
        "W: permissions added to job lint",
        W,
        insertAfter(W, "    timeout-minutes: 30", ["    permissions:", "      contents: read"], 0),
      ],
      ["W: push added under on:", W, insertAfter(W, "  pull_request:", ["  push:"])],
      [
        "W: Pharn Guard input threshold 80 → 10",
        W,
        replaceLine(W, "          threshold: 80", ["          threshold: 10"]),
      ],
      [
        "W: Pharn Guard ref v0.12.0 → v0.13.0",
        W,
        replaceLine(W, "      - uses: pharn-dev/pharn-guard@v0.12.0", ["      - uses: pharn-dev/pharn-guard@v0.13.0"]),
      ],
      [
        "W: Pharn Guard input coverage-file removed",
        W,
        replaceLine(W, "          coverage-file: coverage/lcov.info", []),
      ],
      [
        "W: timeout-minutes 30 → 20 on job test",
        W,
        replaceLine(W, "    timeout-minutes: 30", ["    timeout-minutes: 20"], 1),
      ],
      // The owner's decision on PR 337 (G1-1): in a job that runs tests, only a setup action's `with:` values or ref
      // may change; the install command was `info` in the pinned SPEC and is `warn` now.
      ["W: npm ci → npm ci --ignore-scripts in job test", W, testCommand(W, "npm ci", "npm ci --ignore-scripts")],
      ["W: workflow-level env: added", W, insertAfter(W, "  contents: read", ["env:", '  FORCE_COLOR: "1"'])],
      [
        "L: uses: ./ input threshold 80 → 90",
        L,
        replaceLine(L, "          threshold: 80", ["          threshold: 90"]),
      ],
    ];
    for (const [label, base, head] of edits) {
      const report = await run(base, head, "warn");
      expectOneMessage(report, "warn", label);
      expect(report.verdict, `${label}: verdict`).toBe("warn");
    }
  });
});

// CORE-1218: the repository is now pharn-dev/pharn-guard, so a workflow may name the Action by its new name. A step that
// uses it is the pharn-guard step, as `pharn-dev/pharn-guard@…` is: in a job that runs no tests, an edit of its inputs
// keeps the warning, where the same edit of another action's step is a note.
describe("the pharn-guard step under the repository's new name pharn-guard (CORE-1218)", () => {
  /** W with a job `gate` that runs no tests and holds a checkout and a step that uses `uses`, with a `threshold:` input. */
  const withGateJob = (uses: string): string[] => [
    ...W,
    "  gate:",
    "    runs-on: ubuntu-latest",
    "    steps:",
    "      - uses: actions/checkout@v4",
    `      - uses: ${uses}`,
    "        with:",
    "          threshold: 80",
  ];
  const lowered = (base: string[]) => replaceLine(base, "          threshold: 80", ["          threshold: 10"], 1);

  it("an input edit of a pharn-dev/pharn-guard step in a job without tests keeps one warn message, as for pharn-dev/pharn-guard, and the same edit of another action's step is a note", async () => {
    for (const uses of ["pharn-dev/pharn-guard@v0.15.0", "pharn-dev/pharn-gate@v0.14.1"]) {
      const base = withGateJob(uses);
      const report = await run(base, lowered(base), "warn");
      expectOneMessage(report, "warn", uses);
      expect(report.verdict, `${uses}: verdict`).toBe("warn");
    }
    const other = withGateJob("pharn-dev/other-action@v1");
    const control = await run(other, lowered(other), "warn");
    expectOneMessage(control, "info", "pharn-dev/other-action@v1");
    expect(control.verdict, "pharn-dev/other-action@v1: verdict").toBe("pass");
  });
});
