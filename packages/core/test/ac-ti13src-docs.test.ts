import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// CORE-426 step 4 (TI13 from the source copies), AC-15 to AC-17. The docs are read inside each test body: the build
// rewrites the passages after this test is written. Prose wraps across lines, so each passage is matched with its
// whitespace folded to single spaces.

const ROOT = new URL("../../../", import.meta.url);
const read = (path: string) => readFileSync(new URL(path, ROOT), "utf8");
const fold = (text: string) => text.replace(/\s+/g, " ").trim();

/** The list items of `lines`: a line starting `- ` with its indented continuation lines, each folded. */
function listItems(lines: readonly string[]): string[] {
  const items: string[][] = [];
  let open = false;
  for (const line of lines) {
    if (line.startsWith("- ")) {
      items.push([line]);
      open = true;
    } else if (open && /^\s+\S/.test(line)) {
      items[items.length - 1]?.push(line);
    } else {
      open = false;
    }
  }
  return items.map((item) => fold(item.join("\n")));
}

/** docs/LIMITS.md: the lines of `### What TI13 misses`, up to the next line starting `#`. */
function ti13MissesLines(): string[] {
  const all = read("docs/LIMITS.md").split("\n");
  const start = all.findIndex((line) => /^### What TI13 misses\b/.test(line));
  expect(start, "docs/LIMITS.md has `### What TI13 misses`").toBeGreaterThanOrEqual(0);
  const after = all.slice(start + 1);
  const end = after.findIndex((line) => line.startsWith("#"));
  return end === -1 ? after : after.slice(0, end);
}

/** docs/LIMITS.md: the opening paragraph of `## 8. Size limits`, up to its first line starting `- `, folded. */
function sizeLimitsOpening(): string {
  const all = read("docs/LIMITS.md").split("\n");
  const start = all.findIndex((line) => /^## 8\. Size limits\b/.test(line));
  expect(start, "docs/LIMITS.md has `## 8. Size limits`").toBeGreaterThanOrEqual(0);
  const after = all.slice(start + 1);
  const end = after.findIndex((line) => line.startsWith("- "));
  return fold((end === -1 ? after : after.slice(0, end)).join("\n"));
}

/** docs/THREAT-MODEL.md: the `| C` rows of the section 2 table, from the row starting `| C1 ` to the table's end. */
function threatCRows(): string[] {
  const all = read("docs/THREAT-MODEL.md").split("\n");
  const start = all.findIndex((line) => line.startsWith("| C1 "));
  expect(start, "docs/THREAT-MODEL.md has a `| C1 ` row").toBeGreaterThanOrEqual(0);
  const after = all.slice(start);
  const end = after.findIndex((line) => !line.startsWith("|"));
  return (end === -1 ? after : after.slice(0, end)).filter((line) => line.startsWith("| C"));
}

/** docs/THREAT-MODEL.md: residual 16, from the line starting `16. ` to the line starting `17. `, folded. */
function residual16(): string {
  const all = read("docs/THREAT-MODEL.md").split("\n");
  const start = all.findIndex((line) => line.startsWith("16. "));
  expect(start, "docs/THREAT-MODEL.md has residual 16").toBeGreaterThanOrEqual(0);
  const end = all.findIndex((line, i) => i > start && line.startsWith("17. "));
  expect(end, "docs/THREAT-MODEL.md has residual 17 after 16").toBeGreaterThan(start);
  return fold(all.slice(start, end).join("\n"));
}

/** CHANGELOG.md: the entries of `## [0.14.0]` under `### Added`, `### Changed`, `### Fixed` and `### Security`. */
function unreleasedEntries(): string[] {
  const all = read("CHANGELOG.md").split("\n");
  const start = all.findIndex((line) => line.startsWith("## [0.14.0]"));
  expect(start, "CHANGELOG.md has `## [0.14.0]`").toBeGreaterThanOrEqual(0);
  const after = all.slice(start + 1);
  const end = after.findIndex((line) => line.startsWith("## "));
  const section = end === -1 ? after : after.slice(0, end);
  const headings = new Set(["### Added", "### Changed", "### Fixed", "### Security"]);
  const entries: string[] = [];
  let lines: string[] = [];
  let kept = false;
  const flush = () => {
    if (kept) entries.push(...listItems(lines));
    lines = [];
  };
  for (const line of section) {
    if (line.startsWith("### ")) {
      flush();
      kept = headings.has(line.trim());
    } else {
      lines.push(line);
    }
  }
  flush();
  return entries;
}

describe("CORE-426: the docs say what TI13 reads from the source copies", () => {
  it("AC-15: docs/LIMITS.md's TI13 section names the copies and their residuals, and section 8 names both source reads", () => {
    const lines = ti13MissesLines();
    const section = fold(lines.join("\n"));
    const lower = section.toLowerCase();
    for (const phrase of [
      "per family and per reach",
      "merge base",
      "whose base or head copy is unknown",
      "inside a string",
      "later line of a block comment",
      "two hints on one line count as one",
      "removed elsewhere in the same file",
      "narrowed from a whole file or a range to one line",
      "moved to another file",
      "did not come from local git",
    ]) {
      expect(lower, `What TI13 misses holds "${phrase}"`).toContain(phrase);
    }
    expect(lower, "What TI13 misses lacks the old kept-text opener").not.toContain("**kept text is capped**");
    for (const item of listItems(lines).filter((text) => text.includes("5000"))) {
      expect(item.toLowerCase(), `a bullet naming 5000 also names unknown: ${item}`).toContain("unknown");
    }
    expect(section).toContain("A diff that reaches `check()` already parsed without kept text yields no TI13.");

    const opening = sizeLimitsOpening();
    expect(opening, "section 8 states no count of the capped reads").not.toContain("Four reads");
    for (const phrase of [
      "TI12",
      "TI13",
      "changed Python source files at `HEAD`",
      "changed JS/TS and Python source files at the merge base and at `HEAD`",
      "workflow",
      "manifest",
    ]) {
      expect(opening, `section 8's opening paragraph holds "${phrase}"`).toContain(phrase);
    }
  });

  it("AC-16: docs/THREAT-MODEL.md has one surface row for the TI13 read, and residual 16 says TI13 decides from the copies", () => {
    const rows = threatCRows();
    expect(
      rows.some((row) => row.startsWith("| C2 ")),
      "the table has the C2 row",
    ).toBe(true);
    expect(
      rows.some((row) => row.startsWith("| C11 ")),
      "the table has the C11 row",
    ).toBe(true);
    const ti13Rows = rows.filter((row) => row.includes("TI13"));
    expect(ti13Rows, "exactly one row of the table names TI13").toHaveLength(1);
    const row = fold(ti13Rows[0] as string).toLowerCase();
    for (const phrase of [
      "merge base",
      "HEAD",
      "CLI and Action",
      "local diff only",
      "file count",
      "bytes per file",
      "bytes in all",
      "line by line",
      "linear",
      "never parsed or run",
      "none of it reaches the report",
    ]) {
      expect(row, `the TI13 row holds "${phrase}"`).toContain(phrase.toLowerCase());
    }

    const residual = residual16().toLowerCase();
    expect(residual).toContain("ti13 decides from");
    expect(residual).toContain("kept diff lines only for a file whose copy is unknown");
  });

  it("AC-17: CHANGELOG.md's 0.14.0 section has one entry naming TI13, the source files at the merge base and HEAD, and CORE-426", () => {
    const entries = unreleasedEntries().filter((text) => text.includes("TI13") && text.includes("CORE-426"));
    expect(entries, "exactly one 0.14.0 entry names TI13 and CORE-426").toHaveLength(1);
    const entry = entries[0] as string;
    for (const phrase of ["merge base", "HEAD", "source files"]) {
      expect(entry, `the entry holds "${phrase}"`).toContain(phrase);
    }
  });
});
