import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// text-truncated-tail-scan-3 (F7, CORE-400 follow-up), AC-13. The docs are read inside the test body: the build
// rewrites the passages after this test is written. Prose wraps across lines, so each passage is matched with its
// whitespace folded to single spaces.

const ROOT = new URL("../../../", import.meta.url);
const read = (path: string) => readFileSync(new URL(path, ROOT), "utf8");
const fold = (text: string) => text.replace(/\s+/g, " ").trim();

/** docs/LIMITS.md: the `- **The diff.**` list item under `## 8. Size limits`, up to the next `- **` item or heading. */
function limitsDiffItem(): string {
  const all = read("docs/LIMITS.md").split("\n");
  const section = all.findIndex((line) => /^## 8\. Size limits\b/.test(line));
  expect(section, "docs/LIMITS.md has `## 8. Size limits`").toBeGreaterThanOrEqual(0);
  const rest = all.slice(section + 1);
  const sectionEnd = rest.findIndex((line) => /^## /.test(line));
  const body = sectionEnd === -1 ? rest : rest.slice(0, sectionEnd);
  const start = body.findIndex((line) => line.startsWith("- **The diff.**"));
  expect(start, "section 8 has a `- **The diff.**` item").toBeGreaterThanOrEqual(0);
  const after = body.slice(start + 1);
  const end = after.findIndex((line) => line.startsWith("- **") || /^#{1,6} /.test(line));
  return fold([body[start] as string, ...(end === -1 ? after : after.slice(0, end))].join("\n"));
}

/** docs/output.md: the one table row that starts with the `TEST_INTEGRITY_TEXT_TRUNCATED` code cell. */
function outputRow(): string {
  const rows = read("docs/output.md")
    .split("\n")
    .filter((line) => line.startsWith("| `TEST_INTEGRITY_TEXT_TRUNCATED` |"));
  expect(rows, "docs/output.md has one TEST_INTEGRITY_TEXT_TRUNCATED row").toHaveLength(1);
  return fold(rows[0] as string);
}

/** docs/checks/test-integrity.md: the blank-line-delimited paragraph that holds "5000 changed lines". */
function integrityParagraph(): string {
  const paragraphs = read("docs/checks/test-integrity.md")
    .split(/\n[ \t]*\n/)
    .map(fold)
    .filter((paragraph) => paragraph.includes("5000 changed lines"));
  expect(paragraphs.length, 'docs/checks/test-integrity.md has a paragraph holding "5000 changed lines"').toBe(1);
  return paragraphs[0] as string;
}

/** The phrases that name the four cases in which a long added line still marks its file. */
const FOUR_CASES: [string, string][] = [
  ["case 1: a marker across character 400", "across character 400"],
  ["case 2: a line longer than the scan bound", "longer than 64 KiB"],
  ["case 3: the CORE-406 rule for a command or config file", "a space, a tab or a carriage return"],
  ["case 3: a workflow", "workflow"],
  ["case 3: a package.json", "`package.json`"],
  ["case 3: a pytest config file", "pytest config file"],
  ["case 3: the Pharn Guard config", "Pharn Guard config"],
  ["case 4: a JS/TS test file", "JS/TS test file"],
  ["case 4: the matcher-definition call", "`expect.extend(`"],
];

describe("F7: the docs describe the tail scan and the four cases", () => {
  it("AC-13: LIMITS.md section 8, the output.md row, the test-integrity.md paragraph and THREAT-MODEL.md state the tail scan", () => {
    const diff = limitsDiffItem();
    for (const phrase of [
      "past character 400",
      "read once",
      "up to 64 KiB",
      "line-reading signals",
      "a quote or a bracket still open at character 400",
      "is not seen and gives no message",
      "inline snapshot",
    ]) {
      expect(diff, `LIMITS.md section 8 \`The diff.\`: ${phrase}`).toContain(phrase);
    }
    for (const [label, phrase] of FOUR_CASES) {
      expect(diff, `LIMITS.md section 8 \`The diff.\`: ${label}`).toContain(phrase);
    }
    expect(diff, "LIMITS.md section 8 no longer holds the old minified-line sentence").not.toContain(
      "a minified or generated line over 400 characters in a test file is therefore an error in mode",
    );

    for (const [where, passage] of [
      ["output.md TEST_INTEGRITY_TEXT_TRUNCATED row", outputRow()],
      ["test-integrity.md paragraph", integrityParagraph()],
    ] as const) {
      expect(passage, `${where}: a long added line marks the file only in the four cases`).toMatch(/\bonly\b/);
      expect(passage, `${where}: past character 400`).toContain("past character 400");
      for (const [label, phrase] of FOUR_CASES) expect(passage, `${where}: ${label}`).toContain(phrase);
    }

    const threats = fold(read("docs/THREAT-MODEL.md"));
    for (const phrase of [
      "past character 400",
      "one linear scan bounded at 64 KiB per line",
      "none of that text reaches a report",
    ]) {
      expect(threats, `THREAT-MODEL.md: ${phrase}`).toContain(phrase);
    }
  });
});
