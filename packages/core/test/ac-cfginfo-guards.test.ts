import { describe, expect, it } from "vitest";
import type { Report } from "../src/report.js";
import type { TestSourceFile, TestSources } from "../src/testSources.js";
import { expectValidReport } from "./schema.js";
import type { TextCheckInput } from "./text-coverage.js";

// config-changed-info-level-2 (CORE-415), AC-9, AC-10 and AC-11: a workflow edit outside the guarded places stays a
// warning when the report holds a TI10 or TI11 finding, when its copies were not read in full, when the run did not
// read it in place, and when another file the one message names does not meet its rule. check() is loaded inside each
// test body: the tests are written before the level rules and CheckInput.configCopies exist, so nothing the build adds
// may run while this file loads. Each diff is built from the copies in git's `--unified=0` form (the form the CLI and
// the Action ask git for), so it agrees with them line for line.

const REPO_ROOT = "/home/runner/work/demo/demo";
const CONFIG = ".pharn/ci.yml";
const CI = ".github/workflows/ci.yml";
const RELEASE = ".github/workflows/release.yml";
const BUILD = ".github/workflows/build.yml";
const NOTES = ".github/workflows/notes.md";
const CODE = "CONFIG_CHANGED_IN_DIFF";
const LCOV = "SF:src/a.ts\nDA:1,1\nend_of_record\n";

type Mode = "warn" | "block" | "off";

/** The root package.json with the `test` script `test`. */
const packageJson = (test: string) =>
  `${JSON.stringify({ name: "demo", private: true, scripts: { test } }, null, 2)}`.split("\n");
const PACKAGE = packageJson("vitest run");

/** Config C of the SPEC's Data. */
const C = [
  "coverage:",
  "  file: coverage/lcov.info",
  "  threshold: 80",
  "  exclude:",
  '    - "src/generated/**"',
  '    - "src/legacy/**"',
  "test_integrity:",
  "  mode: warn",
];

/** Workflow W of the SPEC's Data. */
const W = [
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
  "      - run: npx vitest run",
  "      - uses: pharn-dev/pharn-guard@v0.12.0",
  "        with:",
  "          coverage-file: coverage/lcov.info",
  "          threshold: 80",
];

const text = (lines: readonly string[]) => `${lines.join("\n")}\n`;

/** `lines` with the `nth` line equal to `from` replaced by `to`; throws when absent. */
function replaceLine(lines: readonly string[], from: string, to: readonly string[], nth = 0): string[] {
  let seen = -1;
  const at = lines.findIndex((line) => line === from && ++seen === nth);
  if (at === -1) throw new Error(`not in the copy: ${from}`);
  return [...lines.slice(0, at), ...to, ...lines.slice(at + 1)];
}

/** `lines` with `added` inserted after the line equal to `anchor`; throws when absent. */
function insertAfter(lines: readonly string[], anchor: string, added: readonly string[]): string[] {
  const at = lines.indexOf(anchor);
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

/**
 * One changed file: its path at the merge base (`from`, null when the change adds it), its path at the head, and its
 * two copies (`base` empty when added).
 */
interface Changed {
  from: string | null;
  to: string;
  base: readonly string[];
  head: readonly string[];
}

const modified = (path: string, base: readonly string[], head: readonly string[]): Changed => ({
  from: path,
  to: path,
  base,
  head,
});

/** The diff git gives for one changed file: modified in place, added, or renamed with an edit. */
function fileDiff(file: Changed): string {
  const { from, to } = file;
  const header =
    from === null
      ? [`diff --git a/${to} b/${to}`, "new file mode 100644", "index 0000000..2222222", "--- /dev/null"]
      : from === to
        ? [`diff --git a/${to} b/${to}`, "index 1111111..2222222 100644", `--- a/${to}`]
        : [
            `diff --git a/${from} b/${to}`,
            "similarity index 96%",
            `rename from ${from}`,
            `rename to ${to}`,
            "index 1111111..2222222 100644",
            `--- a/${from}`,
          ];
  return text([...header, `+++ b/${to}`, ...zeroContextHunks(file.base, file.head)]);
}

/** Every changed file's copies on its side, and the unchanged package.json on both sides when no change edits it. */
function sources(files: readonly Changed[]): TestSources {
  const touchesPackage = files.some((file) => file.to === "package.json");
  const unchanged: TestSourceFile[] = touchesPackage ? [] : [{ path: "package.json", text: text(PACKAGE) }];
  return {
    base: {
      files: [...unchanged, ...files.flatMap((f) => (f.from === null ? [] : [{ path: f.from, text: text(f.base) }]))],
      dropped: [],
    },
    head: { files: [...unchanged, ...files.map((f) => ({ path: f.to, text: text(f.head) }))], dropped: [] },
  };
}

type Copies = { base: string; head: string };
/** The check input with the config's two copies (CheckInput.configCopies, added by the build). */
type Input = TextCheckInput & { configCopies?: Copies };

interface RunOptions {
  mode: Mode;
  /** The test sources; default: every changed file's copies. `null` supplies none. */
  testSources?: TestSources | null;
  /** The settings of C's merge-base copy are in use (the mode is then C's `test_integrity.mode`). */
  settingsOfC?: boolean;
  /** C's two copies, when the change edits C (the check then ran with C's merge-base copy). */
  config?: Copies;
}

/** check() over a change that edits `files`. */
async function run(files: readonly Changed[], options: RunOptions): Promise<Report> {
  const { check } = await import("./text-coverage.js");
  const testSources = options.testSources === undefined ? sources(files) : options.testSources;
  const repoFiles = [...new Set([CONFIG, "package.json", "src/a.ts", ...files.map((f) => f.to)])].sort();
  const input: Input = {
    version: "0.12.0",
    coverage: { text: LCOV, format: "lcov" },
    diff: { text: files.map(fileDiff).join("") },
    repoRoot: REPO_ROOT,
    threshold: 80,
    repoFiles,
    testIntegrityMode: options.settingsOfC === true ? { config: options.mode } : { input: options.mode },
    ...(options.settingsOfC === true ? { exclude: ["src/generated/**", "src/legacy/**"] } : {}),
    ...(testSources === null ? {} : { testSources }),
    ...(options.config === undefined ? {} : { configSource: "merge-base" as const, configCopies: options.config }),
  };
  const report = check(input);
  expectValidReport(report);
  return report;
}

const configMessages = (report: Report) => report.messages.filter((m) => String(m.code) === CODE);
const signalIds = (report: Report) => report.testIntegrity.signals.map((s) => String(s.id));

/** The level of the one CONFIG_CHANGED_IN_DIFF message the report holds. */
function levelOf(report: Report, label: string): string | undefined {
  const messages = configMessages(report);
  expect(messages, `${label}: one ${CODE}`).toHaveLength(1);
  return messages[0]?.level;
}

const NODE_24 = replaceLine(W, "          node-version: 22", ["          node-version: 24"]);
const NODE_EDIT = modified(CI, W, NODE_24);

describe("CONFIG_CHANGED_IN_DIFF stays a warning where the workflow rule cannot read the edit as harmless (CORE-415)", () => {
  it("AC-9: node-version alone is info with no signal; with continue-on-error on the lint step (TI11) or a test script that ignores failures (TI10) the message stays warn", async () => {
    const plain = await run([NODE_EDIT], { mode: "warn" });
    expect(signalIds(plain), "node-version alone: no test-integrity signal").toEqual([]);
    expect(levelOf(plain, "node-version alone"), "node-version alone").toBe("info");

    const continueOnError = insertAfter(NODE_24, "      - run: npx biome check .", ["        continue-on-error: true"]);
    const ti11 = await run([modified(CI, W, continueOnError)], { mode: "warn" });
    expect(signalIds(ti11), "continue-on-error: a TI11 signal").toContain("TI11");
    expect(levelOf(ti11, "continue-on-error"), "continue-on-error").toBe("warn");

    const ti10 = await run([NODE_EDIT, modified("package.json", PACKAGE, packageJson("vitest run || true"))], {
      mode: "warn",
    });
    expect(signalIds(ti10), "vitest run || true: a TI10 signal").toContain("TI10");
    expect(levelOf(ti10, "vitest run || true"), "vitest run || true").toBe("warn");
  });

  it("AC-10: the node-version edit is info only with both copies read in place in a mode that runs the signals; no copies, an unavailable base side, a dropped head copy, mode off, an added or renamed workflow and a non-workflow file keep warn", async () => {
    const both = sources([NODE_EDIT]);
    const head = both.head as { files: TestSourceFile[] };
    const cases: Array<[string, Changed[], RunOptions, string]> = [
      ["1: modified, both copies, mode warn", [NODE_EDIT], { mode: "warn" }, "info"],
      ["2: no copy of any workflow", [NODE_EDIT], { mode: "warn", testSources: null }, "warn"],
      [
        "3: the merge-base side unavailable",
        [NODE_EDIT],
        { mode: "warn", testSources: { base: { unavailable: "git cat-file failed" }, head: both.head } },
        "warn",
      ],
      [
        "4: the head copy dropped as too large",
        [NODE_EDIT],
        {
          mode: "warn",
          testSources: {
            base: both.base,
            head: {
              files: head.files.filter((f) => f.path !== CI),
              dropped: [{ path: CI, reason: "too-large" }],
            },
          },
        },
        "warn",
      ],
      ["5: both copies, mode off", [NODE_EDIT], { mode: "off" }, "warn"],
      ["6: a workflow with W's content added", [{ from: null, to: CI, base: [], head: W }], { mode: "warn" }, "warn"],
      [
        "7: renamed to build.yml with the edit",
        [{ from: CI, to: BUILD, base: W, head: NODE_24 }],
        { mode: "warn" },
        "warn",
      ],
      [
        "8: a line added to notes.md in the workflows folder",
        [modified(NOTES, ["# Workflows"], ["# Workflows", "The CI workflow runs the tests."])],
        { mode: "warn" },
        "warn",
      ],
    ];
    for (const [label, files, options, expected] of cases) {
      expect(levelOf(await run(files, options), label), label).toBe(expected);
    }
  });

  it("AC-11: one message names the config and the workflow; it is info with the verdict pass only when both edits meet their rules", async () => {
    const raised = replaceLine(C, "  threshold: 80", ["  threshold: 90"]);
    const raise = { file: modified(CONFIG, C, raised), copies: { base: text(C), head: text(raised) } };
    const widened = insertAfter(C, '    - "src/legacy/**"', ['    - "src/**"']);
    const widen = { file: modified(CONFIG, C, widened), copies: { base: text(C), head: text(widened) } };
    const contentsWrite = modified(CI, W, replaceLine(W, "  contents: read", ["  contents: write"]));
    const pushTrigger = modified(RELEASE, W, insertAfter(W, "  pull_request:", ["  push:"]));

    const changes: Array<[string, Changed[], Copies | undefined, string[], string]> = [
      ["1: threshold raised, node-version", [raise.file, NODE_EDIT], raise.copies, [CONFIG, CI], "info"],
      ["2: threshold raised, contents: write", [raise.file, contentsWrite], raise.copies, [CONFIG, CI], "warn"],
      ["3: exclusion src/** added, node-version", [widen.file, NODE_EDIT], widen.copies, [CONFIG, CI], "warn"],
      ["4: node-version, push: in a second workflow", [NODE_EDIT, pushTrigger], undefined, [CI, RELEASE], "warn"],
    ];
    for (const [label, files, config, named, expected] of changes) {
      const options: RunOptions = { mode: "warn", settingsOfC: true, ...(config === undefined ? {} : { config }) };
      const report = await run(files, options);
      expect(levelOf(report, label), label).toBe(expected);
      for (const path of named) expect(configMessages(report)[0]?.text, `${label}: names ${path}`).toContain(path);
      if (expected === "info") expect(report.verdict, `${label}: verdict`).toBe("pass");
    }
  });
});
