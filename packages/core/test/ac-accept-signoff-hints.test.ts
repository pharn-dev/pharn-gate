import { describe, expect, it } from "vitest";
import type { Message, Report, TestIntegritySignal } from "../src/report.js";
import { fixture } from "./helpers.js";

// check() and renderMarkdown() are loaded inside the test body: the AC tests are written before the accept label
// exists, so nothing the build adds may run while the file loads.

const REPO_ROOT = "/home/runner/work/demo/demo";
const HEADING = "### 🔍 Test integrity";
const IDS = ["TI01", "TI03", "TI04", "TI10", "TI11", "TI13", "TI14"] as const;
const NAMING = ["TI03", "TI10", "TI13"] as const;
const CUSTOM = "team/tests-ok";
const HOSTILE = "a`b <!-- @x |";

/** The TI01, TI04, TI11 and TI14 hints as renderMarkdown() gave them at the base commit a1089fd. */
// CORE-140: each hint is its code's fix.hint now, on purpose. CORE-414: the label lowers these four block findings too,
// so their block hints now end with the accept-label clause, as the TI03, TI10 and TI13 hints do.
const UNCHANGED: Record<string, string> = {
  TI01: "  - Hint: Restore the deleted test file, or move its tests to a test file that still runs them.",
  TI04: "  - Hint: Remove the focused-run marker (.only, fit or fdescribe) so every test in the file runs again.",
  TI11: "  - Hint: Revert the workflow change so CI runs the tests on pull requests as before.",
  TI14: "  - Hint: Revert the change to the coverage settings of the Pharn Guard config so the gate measures the same files as before.",
};
const CLAUSE_LEAD = "; a reviewer who is not the PR author can record that sign-off by applying the accept label ";

/** The words the existing render tests look for in each hint. */
const KEPT_WORDS: Record<string, RegExp[]> = {
  TI03: [/review/i, /skip/i, /fail/i, /\bCI\b/, /accept/i, /label/i],
  TI10: [/accept label/i, /review/i, /sign-?off/i],
  TI13: [/accept label/i, /review/i, /sign-?off/i],
};

/** A report with one block signal and one error message for each of the seven ids, and `acceptLabel` when given. */
async function reportWith(acceptLabel: string | undefined) {
  const { check } = await import("./text-coverage.js");
  const base = check({
    version: "0.1.0",
    coverage: { text: fixture("golden/coverage.info"), format: "lcov" },
    diff: { text: fixture("golden/pr.diff") },
    repoRoot: REPO_ROOT,
    threshold: 80,
    repoFiles: fixture("golden/files.txt").trim().split("\n"),
    testIntegrityMode: { input: "block" },
  });
  const signals = IDS.map(
    (id, i): TestIntegritySignal => ({
      id,
      severity: "block",
      path: `src/f${i}.test.ts`,
      line: i + 1,
      detail: `detail-${id}`,
    }),
  );
  const messages = IDS.map((id): Message => ({ level: "error", code: `TEST_INTEGRITY_${id}`, text: `text-${id}` }));
  const report: Report = {
    ...base,
    verdict: "fail",
    messages: [...base.messages, ...messages],
    testIntegrity: {
      ...base.testIntegrity,
      verdict: "fail",
      signals,
      ...(acceptLabel === undefined ? {} : { acceptLabel }),
    },
  };
  return report;
}

/** The lines of the Test integrity section: from its heading to the line before the next `### ` heading. */
function section(markdown: string): string[] {
  const lines = markdown.split("\n");
  const start = lines.indexOf(HEADING);
  if (start === -1) throw new Error("no Test integrity heading");
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => line.startsWith("### "));
  return [HEADING, ...(end === -1 ? rest : rest.slice(0, end))];
}

/** The hint line under the finding of `id` and the one under its message code. */
function hintsOf(markdown: string, id: string): string[] {
  const lines = section(markdown);
  const finding = lines.findIndex((line) => line.includes(`**${id}**`));
  expect(finding, `finding ${id}`).toBeGreaterThan(-1);
  // The comment-layout change leaves a signal's message out of the Messages section on purpose: its finding and hint
  // are listed above, so the hint under the finding is the only one in the comment.
  expect(markdown, `message ${id}`).not.toContain(`\`TEST_INTEGRITY_${id}\``);
  const hints = [lines[finding + 1] ?? ""];
  for (const hint of hints) expect(hint.startsWith("  - Hint: "), `hint ${id}`).toBe(true);
  return hints;
}

/** True when `label` occurs once in `line`, as the whole content of one CommonMark code span. */
function inOneCodeSpan(line: string, label: string): boolean {
  const at = line.indexOf(label);
  if (at === -1 || line.indexOf(label, at + 1) !== -1) return false;
  const open = /(`+)( ?)$/.exec(line.slice(0, at));
  const close = /^( ?)(`+)/.exec(line.slice(at + label.length));
  if (open === null || close === null) return false;
  const fence = open[1] as string;
  if (fence !== close[2] || open[2] !== close[1]) return false;
  // A backtick run inside of the fence's own length would close the span early.
  return (label.match(/`+/g) ?? []).every((run) => run.length !== fence.length);
}

describe("the TI03, TI10 and TI13 hints name the accept label", () => {
  it("AC-9: the hints name the configured label, or pharn/accepted, keep their words, and hostile labels stay in one code span", async () => {
    const { renderMarkdown } = await import("@pharn-guard/core");
    const custom = renderMarkdown(await reportWith(CUSTOM));
    const plain = renderMarkdown(await reportWith(undefined));

    for (const id of NAMING) {
      for (const hint of hintsOf(custom, id)) {
        expect(hint, id).toContain(`\`${CUSTOM}\``);
        expect(hint, id).not.toContain("pharn/accepted");
      }
      for (const hint of hintsOf(plain, id)) expect(hint, id).toContain("`pharn/accepted`");
      for (const hint of [...hintsOf(custom, id), ...hintsOf(plain, id)]) {
        expect(hint, id).toMatch(/not the PR author/i);
        expect(hint, id).not.toMatch(/ships/i);
        expect(hint, id).not.toContain("accept-label");
        for (const word of KEPT_WORDS[id] ?? []) expect(hint, `${id} ${word}`).toMatch(word);
      }
    }
    // The TI03 hint leads with the fix, as the other block hints do, then the accept label (review 2026-11-01, A4-F5).
    for (const hint of [...hintsOf(custom, "TI03"), ...hintsOf(plain, "TI03")]) {
      expect(hint.startsWith("  - Hint: Remove the skip"), hint).toBe(true);
    }

    // A label holding a backtick, an HTML comment opener, an at-mention and a pipe: every line holding it is one
    // line with the label inside a single code span.
    const hostile = renderMarkdown(await reportWith(HOSTILE));
    const holding = hostile.split("\n").filter((line) => line.includes("a`b"));
    expect(holding.length).toBeGreaterThanOrEqual(NAMING.length);
    for (const line of holding) expect(inOneCodeSpan(line, HOSTILE), line).toBe(true);
    for (const id of NAMING)
      for (const hint of hintsOf(hostile, id)) expect(inOneCodeSpan(hint, HOSTILE), id).toBe(true);

    // The TI01, TI04, TI11 and TI14 block hints are the text they were, then the accept-label clause naming the
    // report's label in one code span (CORE-414).
    const spans: [string, string][] = [
      [custom, `\`${CUSTOM}\``],
      [plain, "`pharn/accepted`"],
      [hostile, `\`\`${HOSTILE}\`\``],
    ];
    for (const [markdown, span] of spans) {
      for (const [id, text] of Object.entries(UNCHANGED)) {
        expect(text).not.toMatch(/accept/i);
        expect(hintsOf(markdown, id), id).toEqual([`${text.slice(0, -1)}${CLAUSE_LEAD}${span}.`]);
      }
    }
    for (const id of Object.keys(UNCHANGED))
      for (const hint of hintsOf(hostile, id)) expect(inOneCodeSpan(hint, HOSTILE), id).toBe(true);
  });
});
