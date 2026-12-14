import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// CORE-426 step 2 (TI04 from the test index), AC-13 to AC-15: docs/LIMITS.md, residual 15 of docs/THREAT-MODEL.md and
// the CHANGELOG say that TI04 decides from the JS/TS test index, and name what stays missed.

const read = (path: string) => readFileSync(new URL(`../../../${path}`, import.meta.url), "utf8");
const collapse = (text: string) => text.replace(/\s+/g, " ").trim();

/** The lines from the first line `start` matches (inclusive) to the next line `end` matches (exclusive). */
function between(lines: readonly string[], start: (line: string) => boolean, end: (line: string) => boolean): string[] {
  const from = lines.findIndex(start);
  if (from === -1) return [];
  const rest = lines.slice(from + 1);
  const to = rest.findIndex(end);
  return [lines[from] as string, ...(to === -1 ? rest : rest.slice(0, to))];
}

function expectPhrases(text: string, phrases: readonly string[]): void {
  const lower = text.toLowerCase();
  const missing = phrases.filter((p) => !lower.includes(p.toLowerCase()));
  expect(missing).toEqual([]);
}

describe("CORE-426: the docs say TI04 decides from the test index", () => {
  it("AC-13: docs/LIMITS.md says TI04 compares the indexed focus by kind and own name, names the residuals, and limits the TI03 alias-declaration miss to an unknown index", () => {
    const lines = read("docs/LIMITS.md").split("\n");
    const ti04 = between(
      lines,
      (l) => l.trim() === "### What TI04 misses",
      (l) => l.startsWith("###"),
    );
    expect(ti04.length).toBeGreaterThan(1);
    const section = collapse(ti04.join("\n"));
    expectPhrases(section, [
      "test index",
      "merge base",
      "kind",
      "own name",
      "unknown",
      "TSX",
      "eval",
      "new Function",
      "HTML-like comment",
      "same kind and name",
    ]);
    expect(section).not.toContain("TI04 reads the added and removed lines of JS/TS test files the same way.");

    const ti03 = between(
      lines,
      (l) => l.trim() === "### What TI03 misses",
      (l) => l.startsWith("###"),
    );
    expect(ti03.length).toBeGreaterThan(1);
    const bullet = between(
      ti03,
      (l) => l.startsWith("- **Forms at the start of a line.**"),
      (l) => l.startsWith("- **"),
    );
    expect(bullet.length).toBeGreaterThan(0);
    expectPhrases(collapse(bullet.join("\n")), ["TI04 reads call lines only", "unknown"]);
  });

  it("AC-14: residual 15 of docs/THREAT-MODEL.md says TI04 decides from the test index with the kept lines as the fallback, and names what the index does not read", () => {
    const lines = read("docs/THREAT-MODEL.md").split("\n");
    const residual = between(
      lines,
      (l) => l.startsWith("15. **TI03 and TI04"),
      (l) => l.startsWith("16. "),
    );
    expect(residual.length).toBeGreaterThan(0);
    expectPhrases(collapse(residual.join("\n")), [
      "test index",
      "merge base",
      "fallback",
      "TSX",
      "eval",
      "new Function",
      "HTML-like comment",
      "unknown",
    ]);
  });

  it("AC-15: CHANGELOG.md holds exactly one 0.14.0 entry under Added, Changed or Security naming TI04, the test index and CORE-426", () => {
    const lines = read("CHANGELOG.md").split("\n");
    const unreleased = between(
      lines,
      (l) => l.startsWith("## [0.14.0]"),
      (l) => l.startsWith("## "),
    );
    expect(unreleased.length).toBeGreaterThan(0);
    // Each entry is a line starting `- ` under one of the three headings, with its indented continuation lines.
    const entries: string[][] = [];
    let heading = "";
    let open = false;
    for (const line of unreleased.slice(1)) {
      if (line.startsWith("### ")) {
        heading = line.trim();
        open = false;
      } else if (!["### Added", "### Changed", "### Security"].includes(heading)) {
        open = false;
      } else if (line.startsWith("- ")) {
        entries.push([line]);
        open = true;
      } else if (open && /^\s+\S/.test(line)) {
        entries[entries.length - 1]?.push(line);
      } else {
        open = false;
      }
    }
    const matching = entries
      .map((e) => e.join("\n"))
      .filter((e) => e.includes("TI04") && e.toLowerCase().includes("test index") && e.includes("CORE-426"));
    expect(matching).toHaveLength(1);
  });
});
