import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// ti11-changed-in-place (CORE-412), AC-16 and AC-17. The documents are read inside the test body, with line breaks
// taken as spaces and runs of white space collapsed to one.

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const CHANGED = "A step's test command was changed to one Pharn Guard cannot read as the same test run.";

const lines = (path: string) => readFileSync(`${ROOT}${path}`, "utf8").split("\n");
const flat = (part: readonly string[]) => part.join(" ").replace(/\s+/g, " ");

/** The lines from the line equal to `heading` up to (without) the next line starting `next`. */
function section(all: readonly string[], label: string, heading: string, next: string): string[] {
  const start = all.findIndex((line) => line.trim() === heading);
  if (start === -1) throw new Error(`${label}: no heading ${heading}`);
  const rest = all.slice(start + 1);
  const end = rest.findIndex((line) => line.startsWith(next));
  return end === -1 ? rest : rest.slice(0, end);
}

/** The list items of `part`: a line starting `- ` with the indented lines under it, joined with spaces. */
function items(part: readonly string[]): string[] {
  const out: string[][] = [];
  let current: string[] | null = null;
  for (const line of part) {
    if (line.startsWith("- ")) {
      current = [line];
      out.push(current);
    } else if (current !== null && /^\s+\S/.test(line)) {
      current.push(line);
    } else if (line.trim() !== "") {
      current = null;
    }
  }
  return out.map(flat);
}

describe("TI11: the documents name the changed-command finding (CORE-412)", () => {
  it("AC-16: docs/LIMITS.md, What TI11 misses, names the changed-command sentence, make test, tox, working-directory and the compare API", () => {
    const misses = flat(section(lines("docs/LIMITS.md"), "docs/LIMITS.md", "### What TI11 misses", "### "));
    for (const needle of [CHANGED, "make test", "tox", "working-directory"]) {
      expect(misses, `What TI11 misses: ${needle}`).toContain(needle);
    }
    expect(
      misses.includes("compare API") || misses.includes("compare-API"),
      "What TI11 misses: compare API or compare-API",
    ).toBe(true);
  });

  it("AC-17: docs/checks/test-integrity.md holds the changed-command sentence and CHANGELOG.md 0.13.0, Changed, has a CORE-412 TI11 entry", () => {
    expect(flat(lines("docs/checks/test-integrity.md")), "docs/checks/test-integrity.md").toContain(CHANGED);

    const unreleased = section(lines("CHANGELOG.md"), "CHANGELOG.md", "## [0.13.0] - 2026-12-09", "## ");
    const changed = section(unreleased, "CHANGELOG.md [0.13.0]", "### Changed", "### ");
    const entries = items(changed).filter((entry) => entry.includes("CORE-412") && entry.includes("TI11"));
    expect(entries.length, "a Changed entry naming CORE-412 and TI11").toBeGreaterThan(0);
  });
});
