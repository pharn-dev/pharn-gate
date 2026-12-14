import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// CORE-426 (ti14-parsed-config-3), AC-9. The docs are read inside the test body: the build rewrites the passages after
// this test is written. Prose wraps across lines, so each passage is matched with its whitespace folded to single
// spaces.

const ROOT = new URL("../../../", import.meta.url);
const read = (path: string) => readFileSync(new URL(path, ROOT), "utf8");
const fold = (text: string) => text.replace(/\s+/g, " ").trim();

/** docs/LIMITS.md: the `### What TI14 misses` section, up to the next heading. */
function ti14Misses(): string {
  const all = read("docs/LIMITS.md").split("\n");
  const start = all.findIndex((line) => /^### What TI14 misses\b/.test(line));
  expect(start, "docs/LIMITS.md has `### What TI14 misses`").toBeGreaterThanOrEqual(0);
  const after = all.slice(start + 1);
  const end = after.findIndex((line) => /^#{1,6} /.test(line));
  return fold((end === -1 ? after : after.slice(0, end)).join("\n"));
}

/** docs/THREAT-MODEL.md: the table row that starts with `| C10 |`. */
function threatRowC10(): string {
  const rows = read("docs/THREAT-MODEL.md")
    .split("\n")
    .filter((line) => line.startsWith("| C10 |"));
  expect(rows, "docs/THREAT-MODEL.md has one `| C10 |` row").toHaveLength(1);
  return fold(rows[0] as string);
}

/**
 * CHANGELOG.md: the list items between `## [0.14.0]` and the next `## [` heading, each folded and paired with the
 * `### ` heading it sits under. An item starts at a line `- ` and runs through its indented continuation lines.
 */
function unreleasedItems(): Array<{ heading: string; text: string }> {
  const all = read("CHANGELOG.md").split("\n");
  const start = all.findIndex((line) => line.startsWith("## [0.14.0]"));
  expect(start, "CHANGELOG.md has `## [0.14.0]`").toBeGreaterThanOrEqual(0);
  const after = all.slice(start + 1);
  const end = after.findIndex((line) => line.startsWith("## ["));
  const section = end === -1 ? after : after.slice(0, end);
  const items: Array<{ heading: string; lines: string[] }> = [];
  let heading = "";
  let open = false;
  for (const line of section) {
    if (line.startsWith("### ")) {
      heading = line.slice(4).trim();
      open = false;
    } else if (line.startsWith("- ")) {
      items.push({ heading, lines: [line] });
      open = true;
    } else if (open && /^\s+\S/.test(line)) {
      items[items.length - 1]?.lines.push(line);
    } else {
      open = false;
    }
  }
  return items.map((item) => ({ heading: item.heading, text: fold(item.lines.join("\n")) }));
}

describe("CORE-426: the docs say TI14 compares the config's committed copies", () => {
  it("AC-9: LIMITS, THREAT-MODEL row C10 and the 0.14.0 CHANGELOG say what TI14 reads and when it falls back", () => {
    const limits = ti14Misses();
    for (const phrase of [
      "compares the config's committed copies at the merge base and at HEAD",
      "a copy at HEAD that cannot be read or does not parse",
      "an unreadable copy at the merge base",
      "a diff given to `check()` without the copies",
      "a config renamed onto or off the config path",
      "Only when it falls back to the diff lines",
      "a padded threshold line",
      "a list item that cannot be tied to its key",
      "an item of `coverage.file` read as an exclusion",
    ]) {
      expect(limits, `docs/LIMITS.md What TI14 misses: ${phrase}`).toContain(phrase);
    }

    const c10 = threatRowC10();
    for (const phrase of [
      "at the merge base and at HEAD",
      "never from the working tree",
      "the same bounds as the copy at the merge base",
    ]) {
      expect(c10, `docs/THREAT-MODEL.md C10: ${phrase}`).toContain(phrase);
    }

    // The headings of the 0.14.0 section, where the entry shipped; the line goes under one of them.
    const existing = ["Added", "Changed", "Fixed", "Security"];
    const lines = unreleasedItems().filter(
      (item) => existing.includes(item.heading) && item.text.includes("TI14") && item.text.includes("CORE-426"),
    );
    expect(lines.length, "CHANGELOG.md 0.14.0: a list line naming TI14 and CORE-426").toBeGreaterThanOrEqual(1);
  });
});
