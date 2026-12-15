import { describe, expect, it } from "vitest";
import type { Report } from "../src/report.js";
import { expectValidReport } from "./schema.js";
import type { TextCheckInput } from "./text-coverage.js";

// config-changed-info-level-2 (CORE-415), AC-1, AC-2 and AC-3: the level of CONFIG_CHANGED_IN_DIFF for an edit of the
// Pharn Guard config in use. check() is loaded inside each test body: the tests are written before the config rule and
// CheckInput.configCopies exist, so nothing the build adds may run while this file loads. Each diff is built from the
// two copies of the config in git's `--unified=0` form (the form the CLI and the Action ask git for), so it agrees with
// them line for line.

const REPO_ROOT = "/home/runner/work/demo/demo";
const CONFIG = ".pharn/ci.yml";
const CODE = "CONFIG_CHANGED_IN_DIFF";
const LCOV = "SF:src/a.ts\nDA:1,1\nend_of_record\n";
const REPO_FILES = [CONFIG, "package.json", "src/a.ts"];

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
/** The settings of C, as the CLI and the Action pass them when the check runs with C's merge-base copy. */
const C_SETTINGS = {
  threshold: 80,
  exclude: ["src/generated/**", "src/legacy/**"],
  testIntegrityMode: { config: "warn" as const },
};

const text = (lines: readonly string[]) => `${lines.join("\n")}\n`;

/** `lines` with the `nth` line equal to `from` replaced by `to` (no lines when `to` is empty); throws when absent. */
function replaceLine(lines: readonly string[], from: string, to: readonly string[], nth = 0): string[] {
  let seen = -1;
  const at = lines.findIndex((line) => line === from && ++seen === nth);
  if (at === -1) throw new Error(`not in the copy: ${from}`);
  return [...lines.slice(0, at), ...to, ...lines.slice(at + 1)];
}

/** `lines` with `added` inserted after the line equal to `anchor` (at the top when `anchor` is null). */
function insertAfter(lines: readonly string[], anchor: string | null, added: readonly string[]): string[] {
  const at = anchor === null ? -1 : lines.indexOf(anchor);
  if (anchor !== null && at === -1) throw new Error(`not in the copy: ${anchor}`);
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

/** The diff of a file the change adds. */
function addedDiff(path: string, head: readonly string[]): string {
  return text([
    `diff --git a/${path} b/${path}`,
    "new file mode 100644",
    "index 0000000..2222222",
    "--- /dev/null",
    `+++ b/${path}`,
    ...zeroContextHunks([], head),
  ]);
}

type Copies = { base: string; head: string };
/** The check input with the config's two copies (CheckInput.configCopies, added by the build). */
type Input = TextCheckInput & { configCopies?: Copies };

/** check() over `diff`, with `extra` on top of the coverage, the tracked files and the repo root. */
async function run(diff: string, extra: Partial<Input>): Promise<Report> {
  const { check } = await import("./text-coverage.js");
  const input: Input = {
    version: "0.12.0",
    coverage: { text: LCOV, format: "lcov" },
    diff: { text: diff },
    repoRoot: REPO_ROOT,
    threshold: null,
    repoFiles: REPO_FILES,
    ...extra,
  };
  const report = check(input);
  expectValidReport(report);
  return report;
}

/** check() with C's merge-base copy in use and both copies supplied, for a change that edits only C to `head`. */
function runEdit(head: readonly string[]): Promise<Report> {
  return run(modifiedDiff(CONFIG, C, head), {
    ...C_SETTINGS,
    configSource: "merge-base",
    configCopies: { base: text(C), head: text(head) },
  });
}

const configMessages = (report: Report) => report.messages.filter((m) => String(m.code) === CODE);

const THRESHOLD_90 = replaceLine(C, "  threshold: 80", ["  threshold: 90"]);
const LEGACY_REMOVED = replaceLine(C, '    - "src/legacy/**"', []);
const MODE_BLOCK = replaceLine(C, "  mode: warn", ["  mode: block"]);

describe("CONFIG_CHANGED_IN_DIFF is a note for a config edit that only tightens (CORE-415)", () => {
  it("AC-1: a raised threshold, a removed exclusion, the mode moved to block, all three, or a comment gives one info message that says the merge-base copy was used, and the verdict pass", async () => {
    const changes: Array<[string, string[]]> = [
      ["threshold 80 → 90", THRESHOLD_90],
      ["src/legacy/** removed from coverage.exclude", LEGACY_REMOVED],
      ["test_integrity.mode warn → block", MODE_BLOCK],
      [
        "all three edits",
        replaceLine(replaceLine(LEGACY_REMOVED, "  threshold: 80", ["  threshold: 90"]), "  mode: warn", [
          "  mode: block",
        ]),
      ],
      ["a comment line added", insertAfter(C, null, ["# Raised by the maintainers in review."])],
    ];
    for (const [label, head] of changes) {
      const report = await runEdit(head);
      expect(
        report.testIntegrity.signals.filter((s) => String(s.id) === "TI14"),
        `${label}: no TI14`,
      ).toEqual([]);
      const messages = configMessages(report);
      expect(messages, `${label}: one ${CODE}`).toHaveLength(1);
      expect(messages[0]?.level, `${label}: level`).toBe("info");
      expect(messages[0]?.text, `${label}: names the merge-base copy`).toContain("as it is at the merge base");
      expect(report.verdict, `${label}: verdict`).toBe("pass");
    }
  });

  it("AC-2: an exclusion removed alone is info; removed together with a loosening or with an edit outside the three tightenings it stays one warn message and the verdict warn", async () => {
    const control = configMessages(await runEdit(LEGACY_REMOVED));
    expect(
      control.map((m) => m.level),
      "src/legacy/** removed alone",
    ).toEqual(["info"]);

    const loosened: Array<[string, string[]]> = [
      ["threshold 80 → 70", replaceLine(LEGACY_REMOVED, "  threshold: 80", ["  threshold: 70"])],
      ["exclusion src/** added", insertAfter(LEGACY_REMOVED, '    - "src/generated/**"', ['    - "src/**"'])],
      ["test_integrity.mode warn → off", replaceLine(LEGACY_REMOVED, "  mode: warn", ["  mode: off"])],
      [
        "coverage.file → coverage/other.info",
        replaceLine(LEGACY_REMOVED, "  file: coverage/lcov.info", ["  file: coverage/other.info"]),
      ],
      ["setup.require: true added", [...LEGACY_REMOVED, "setup:", "  require: true"]],
    ];
    for (const [label, head] of loosened) {
      const report = await runEdit(head);
      const messages = configMessages(report);
      expect(messages, `src/legacy/** removed and ${label}: one ${CODE}`).toHaveLength(1);
      expect(messages[0]?.level, `src/legacy/** removed and ${label}: level`).toBe("warn");
      expect(report.verdict, `src/legacy/** removed and ${label}: verdict`).toBe("warn");
    }
  });

  it("AC-3: the raise is info only with the merge-base copy in use and both copies parsing; an unparseable or missing head copy, an added config or an unreadable base copy keep warn, and error under a threshold", async () => {
    const level = (report: Report) => {
      const messages = configMessages(report);
      expect(messages, `one ${CODE}`).toHaveLength(1);
      return messages[0]?.level;
    };
    const raise = modifiedDiff(CONFIG, C, THRESHOLD_90);
    const copies = { base: text(C), head: text(THRESHOLD_90) };

    // 1: the merge-base copy in use and both copies supplied.
    expect(level(await run(raise, { ...C_SETTINGS, configSource: "merge-base", configCopies: copies })), "1").toBe(
      "info",
    );

    // 2: the head copy also holds the top-level key `extra: 1`, so it does not parse.
    const unparseable = [...THRESHOLD_90, "extra: 1"];
    expect(
      level(
        await run(modifiedDiff(CONFIG, C, unparseable), {
          ...C_SETTINGS,
          configSource: "merge-base",
          configCopies: { base: text(C), head: text(unparseable) },
        }),
      ),
      "2: head copy with extra: 1",
    ).toBe("warn");

    // 3: no head copy supplied.
    expect(level(await run(raise, { ...C_SETTINGS, configSource: "merge-base" })), "3: no copies").toBe("warn");

    // 4: the merge base holds no config and the change adds C, with its head copy supplied.
    expect(
      level(
        await run(addedDiff(CONFIG, C), {
          configSource: "absent",
          testIntegrityMode: { input: "warn" },
          configCopies: { base: "", head: text(C) },
        }),
      ),
      "4: added config",
    ).toBe("warn");

    // 5 and 6: the merge-base copy could not be read, mode warn, with no threshold and with a threshold of 80.
    const unreadable = { configSource: "unreadable" as const, testIntegrityMode: { input: "warn" as const } };
    expect(
      level(await run(raise, { ...unreadable, threshold: null, configCopies: copies })),
      "5: unreadable, no threshold",
    ).toBe("warn");
    expect(level(await run(raise, { ...unreadable, threshold: 80, configCopies: copies })), "6: unreadable, 80").toBe(
      "error",
    );
  });
});
