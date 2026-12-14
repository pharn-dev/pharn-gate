import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// CORE-426 (ti11-parsed-workflow-2), AC-20 and AC-21: docs/LIMITS.md ("What TI11 misses"), residual 14 of
// docs/THREAT-MODEL.md and the 0.14.0 section of CHANGELOG.md say that TI11 decides from the parsed copies of a
// changed workflow, and name what it still misses. Each text is whitespace-folded and lower-cased before the phrases
// are looked up.

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const read = (path: string) => readFileSync(`${ROOT}${path}`, "utf8");
const fold = (s: string) => s.replace(/\s+/g, " ").trim().toLowerCase();

/** The lines from the first one `start` matches up to, not including, the next one `end` matches. */
function section(textOf: string, start: (line: string) => boolean, end: (line: string) => boolean): string[] {
  const lines = textOf.split("\n");
  const from = lines.findIndex(start);
  if (from === -1) return [];
  const rest = lines.slice(from + 1);
  const to = rest.findIndex(end);
  return [lines[from] as string, ...(to === -1 ? rest : rest.slice(0, to))];
}

/** The bullets of a section: a line starting `- ` with the indented lines that continue it. */
function bullets(lines: readonly string[]): string[] {
  const out: string[] = [];
  let current: string[] | null = null;
  for (const line of lines) {
    if (line.startsWith("- ")) {
      if (current !== null) out.push(current.join("\n"));
      current = [line];
    } else if (current !== null && /^\s+\S/.test(line)) {
      current.push(line);
    } else if (current !== null) {
      out.push(current.join("\n"));
      current = null;
    }
  }
  if (current !== null) out.push(current.join("\n"));
  return out;
}

const LIMITS_HOLDS = [
  "compares the triggers, jobs and steps of each changed workflow's committed copies at the merge base and at `HEAD`",
  "matches a step inside its job by id, then name, then `run` text, then place",
  "reads the diff lines only for a workflow with an unknown copy",
  "no copy read",
  "compare-API diff",
  "`pr-number` mode",
  "shallow checkout",
  "a copy past a size cap",
  "a binary file",
  "a shape the reader refuses",
  "a workflow with an unknown copy keeps every miss of the line reading",
  "a workflow renamed out of `.github/workflows/` with no edit whose merge-base copy is unknown gives no finding",
  "command text inside a step's script (a heredoc) still counts as a test command",
  "folded over several lines in a `>` block",
  "continued with a backslash at the end of a line",
  "text under a step's `with:` is not read, so a test command an action runs from an input is not seen",
  "`continue-on-error`, `if` and `timeout-minutes` are read only as a job's or a step's own key",
  "a step with no counterpart by id, name or `run` text is paired with the step at its place in the job",
  "a step moved into a job that does not run on pull requests still counts as moved",
  "removing one of `pull_request` and `pull_request_target` is a finding even where the other stays or is added, in every spelling of `on:`",
  "a respelled test command is a finding where its step or its job gains `continue-on-error: true`, a disabling `if:` or a timeout of 0 or 1",
  "a job whose id changes has no counterpart, so such a key it already had is reported as added",
];

const LIMITS_LACKS = [
  "- **No context lines.**",
  "- **Matrix by one-line list.**",
  "- **Kept text is capped**",
  "a block list loses no entry here",
  "A test command removed from one place and added anywhere in the workflow files of the same diff counts as moved",
];

const THREAT_HOLDS = [
  "decides from the parsed copies of a changed workflow at the merge base and at `HEAD`",
  "read from git objects and never from the working tree",
  "the merge-base copy of a workflow the change deletes or renames out of the folder is read too",
  "under the caps of the existing workflow read",
  "the `run` text of a parsed copy is read whole",
  "no longer cut at 400 characters",
  "a copy the reader cannot follow sends that file to the diff-line reading",
  "a matching line elsewhere in the diff excuses a removed step only for a workflow with an unknown copy",
];

describe("CORE-426 TI11 parsed copies: the docs", () => {
  it("AC-20: docs/LIMITS.md 'What TI11 misses' describes the parsed copies and scopes the line reading to an unknown copy", () => {
    const lines = section(
      read("docs/LIMITS.md"),
      (line) => line.startsWith("### What TI11 misses"),
      (line) => line.startsWith("## ") || line.startsWith("### "),
    );
    expect(lines.length, "the section exists").toBeGreaterThan(1);
    const body = fold(lines.join("\n"));
    for (const phrase of LIMITS_HOLDS) expect(body, `holds: ${phrase}`).toContain(fold(phrase));
    for (const phrase of LIMITS_LACKS) expect(body, `lacks: ${phrase}`).not.toContain(fold(phrase));
    const all = bullets(lines);
    const triggers = all.filter((b) => b.startsWith("- **Triggers by token.**"));
    expect(triggers, "one 'Triggers by token' bullet").toHaveLength(1);
    expect(fold(triggers[0] ?? ""), "the 'Triggers by token' bullet is scoped to an unknown copy").toContain(
      "unknown copy",
    );
    for (const bullet of all.filter((b) => fold(b).includes("unchanged lines before it in the hunk"))) {
      expect(fold(bullet), `the hunk-position bullet is scoped to an unknown copy: ${bullet.slice(0, 60)}`).toContain(
        "unknown copy",
      );
    }
  });

  it("AC-21: residual 14 of docs/THREAT-MODEL.md describes the parsed copies, and CHANGELOG.md names TI11 and CORE-426", () => {
    const residual = section(
      read("docs/THREAT-MODEL.md"),
      (line) => line.startsWith("14. "),
      (line) => line.startsWith("15. "),
    );
    expect(residual.length, "residual 14 exists").toBeGreaterThan(0);
    const body = fold(residual.join("\n"));
    for (const phrase of THREAT_HOLDS) expect(body, `holds: ${phrase}`).toContain(fold(phrase));
    expect(body).not.toContain(fold("elsewhere in the diff to excuse a removed step"));

    const unreleased = section(
      read("CHANGELOG.md"),
      (line) => line.startsWith("## [0.14.0]"),
      (line) => line.startsWith("## ["),
    );
    const entries: string[] = [];
    let heading = "";
    let block: string[] = [];
    const flush = () => {
      if (["### Added", "### Changed", "### Fixed", "### Security"].includes(heading)) entries.push(...bullets(block));
      block = [];
    };
    for (const line of unreleased.slice(1)) {
      if (line.startsWith("### ")) {
        flush();
        heading = line.trim();
      } else {
        block.push(line);
      }
    }
    flush();
    const named = entries.filter((entry) => entry.includes("TI11") && entry.includes("CORE-426"));
    expect(named, "one 0.14.0 entry names TI11 and CORE-426").not.toHaveLength(0);
  });
});
