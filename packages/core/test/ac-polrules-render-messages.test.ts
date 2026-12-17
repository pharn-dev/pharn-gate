import { describe, expect, it } from "vitest";
import { renderMarkdown } from "../src/render/markdown.js";
import type { MessageCode, Report } from "../src/report.js";
import { fixture } from "./helpers.js";
import { expectValidReport } from "./schema.js";
import { check } from "./text-coverage.js";

// CORE-1253 review. The Messages section of the comment leaves out an org policy rule's message (`POLICY_P08`,
// `POLICY_P09`, ...) only while the Policy section lists a finding of that rule, as it does for the test-integrity and
// dependency signals. The Policy section lists at most 20 findings, blocks first, and none at `maxRows: 0`, the last
// size the Action re-renders a comment that is too large at; a rule whose findings were all cut keeps its message and
// hint. fixtures/policy-rules/render-messages/policy.json forbids `gen/*.tmp` (P08, block) and lists a forbidden
// permission, so each agent settings file fixtures/policy-rules/p09-violates/pr.diff edits is a P09 warning (the
// settings files are not read).

const DIR = "policy-rules/render-messages";
const P08_LINE =
  "- ❌ `POLICY_P08` This repository tracks 1 file that matches a forbidden file pattern of the org policy: ";
const P09_LINE = "- ⚠️ `POLICY_P09` This change edits 3 files that the org policy guards: ";

function run(files: string): Report {
  const report = check({
    version: "0.1.0",
    coverage: { text: fixture("golden/coverage.info"), format: "lcov" },
    diff: { text: fixture("policy-rules/p09-violates/pr.diff") },
    repoRoot: "/home/runner/work/demo/demo",
    threshold: null,
    repoFiles: fixture(`${DIR}/${files}`).trim().split("\n"),
    policy: {
      source: "app",
      version: 3,
      fetchedAt: "2026-12-17T12:00:00.000Z",
      document: JSON.parse(fixture(`${DIR}/policy.json`)),
    },
  });
  expectValidReport(report);
  return report;
}

function render(report: Report, maxRows?: number): string {
  const before = JSON.stringify(report);
  const md = renderMarkdown(report, maxRows === undefined ? {} : { maxRows });
  // Rendering never changes the report: report.json keeps every message, level and code.
  expect(JSON.stringify(report)).toBe(before);
  return md;
}

/** The lines of a section, from its heading to the next heading or rule (exclusive); empty when it is absent. */
function section(md: string, heading: string): string[] {
  const lines = md.split("\n");
  const at = lines.findIndex((l) => l.startsWith(heading));
  if (at === -1) return [];
  const next = lines.findIndex((l, i) => i > at && (l.startsWith("### ") || l === "---"));
  return lines.slice(at, next === -1 ? undefined : next);
}
const messages = (md: string) => section(md, "### 💬 Messages");
const policy = (md: string) => section(md, "### 📜 Policy");
/** The Policy section's finding lines of a rule. */
const findingLines = (md: string, id: string) => policy(md).filter((l) => l.includes(`**${id}**`));
/** The Messages lines that show a code. */
const codeLines = (md: string, code: MessageCode) => messages(md).filter((l) => l.includes(`\`${code}\``));
function hintOf(report: Report, code: MessageCode): string {
  const hint = report.messages.find((m) => m.code === code)?.fix?.hint;
  expect(hint, `${code} has a fix hint`).toBeDefined();
  return hint as string;
}
/** The line under the Messages line that starts with `start` (the line must be there). */
function lineUnder(md: string, start: string): string | undefined {
  const lines = messages(md);
  const at = lines.findIndex((l) => l.startsWith(start));
  expect(at, start).toBeGreaterThanOrEqual(0);
  return lines[at + 1];
}

describe("a policy rule's message shows in Messages when the Policy section lists none of its findings (CORE-1253)", {
  timeout: 60_000,
}, () => {
  it("every finding listed: neither POLICY_P08 nor POLICY_P09 repeats in Messages", () => {
    const report = run("files-one.txt");
    expect(report.verdict).toBe("fail");
    expect((report.policy?.violations ?? []).map((v) => `${v.id} ${v.severity}`)).toEqual([
      "P08 block",
      "P09 warn",
      "P09 warn",
      "P09 warn",
    ]);
    expect(report.messages.filter((m) => /^POLICY_P\d\d$/.test(m.code)).map((m) => `${m.code} ${m.level}`)).toEqual([
      "POLICY_P08 error",
      "POLICY_P09 warn",
    ]);
    const md = render(report);
    expect(findingLines(md, "P08")).toHaveLength(1);
    expect(findingLines(md, "P09")).toHaveLength(3);
    expect(md).not.toContain("`POLICY_P08`");
    expect(md).not.toContain("`POLICY_P09`");
  });

  it("maxRows 0, the Action's last size fallback: no finding is listed, so Messages shows both rule messages with their hints", () => {
    const report = run("files-one.txt");
    const md = render(report, 0);
    expect(findingLines(md, "P08")).toEqual([]);
    expect(findingLines(md, "P09")).toEqual([]);
    expect(policy(md)).toContain("- _…and 4 more violations in report.json._");
    expect(lineUnder(md, P08_LINE)).toBe(`  - Hint: ${hintOf(report, "POLICY_P08")}`);
    expect(lineUnder(md, P09_LINE)).toBe(`  - Hint: ${hintOf(report, "POLICY_P09")}`);
    expect(codeLines(md, "POLICY_P08")).toHaveLength(1);
    expect(codeLines(md, "POLICY_P09")).toHaveLength(1);
  });

  it("maxRows 1: only the P08 block is listed, so Messages shows POLICY_P09 and not POLICY_P08", () => {
    const report = run("files-one.txt");
    const md = render(report, 1);
    expect(findingLines(md, "P08")).toHaveLength(1);
    expect(findingLines(md, "P09")).toEqual([]);
    expect(policy(md)).toContain("- _…and 3 more violations in report.json._");
    expect(md).not.toContain("`POLICY_P08`");
    expect(lineUnder(md, P09_LINE)).toBe(`  - Hint: ${hintOf(report, "POLICY_P09")}`);
  });

  it("past the 20 the section lists: 20 P08 blocks fill it, the P09 warnings after them are counted, and POLICY_P09 shows in Messages", () => {
    const report = run("files-twenty.txt");
    expect(report.verdict).toBe("fail");
    const violations = report.policy?.violations ?? [];
    expect(violations).toHaveLength(23);
    expect(violations.filter((v) => v.id === "P08" && v.severity === "block")).toHaveLength(20);
    expect(violations.filter((v) => v.id === "P09" && v.severity === "warn")).toHaveLength(3);
    const md = render(report);
    expect(findingLines(md, "P08")).toHaveLength(20);
    expect(findingLines(md, "P09")).toEqual([]);
    expect(policy(md)).toContain("- _…and 3 more violations in report.json._");
    expect(md).not.toContain("`POLICY_P08`");
    expect(lineUnder(md, P09_LINE)).toBe(`  - Hint: ${hintOf(report, "POLICY_P09")}`);
    expect(codeLines(md, "POLICY_P09")).toHaveLength(1);
  });
});
