import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// readme-merge-gate-no-id-token-2 (CORE-416), AC-2. README.md is read as text inside the test
// body, CRLF folded to LF; nothing the build adds is loaded while this file loads.

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const HEADLINE = "A merge gate for agent-written pull requests.";
const PARAGRAPH_PHRASES = [
  "fails the pull request",
  "new lines are not run by your tests",
  "deleted, skipped or loosened a test",
  "reviewer who is not the author",
  "accept label",
  "No LLM",
  "no account",
  "nothing leaves your CI by default",
  "lcov or Cobertura",
] as const;
const MORE_CHECKS_WORDS = [
  "secrets",
  "stale",
  "prompt-injection",
  "flaky",
  "dependency",
  "org policy",
  "upload",
  "agent setup",
] as const;

const read = (path: string) => readFileSync(`${ROOT}${path}`, "utf8").replace(/\r\n/g, "\n");
const fold = (text: string) => text.replace(/\s+/g, " ").trim();

/** The lines of the section whose heading line is `heading`, up to, not including, the next `## ` heading. */
function sectionOf(lines: readonly string[], heading: (line: string) => boolean, what: string): string[] {
  const at = lines.findIndex(heading);
  expect(at, `${what}: the section heading`).toBeGreaterThanOrEqual(0);
  let end = at + 1;
  while (end < lines.length && !(lines[end] as string).startsWith("## ")) end++;
  return lines.slice(at, end);
}

describe("the README leads with the merge gate", () => {
  it("AC-2: the README headline and paragraph name what fails the pull request, the accept-label sign-off and that nothing leaves CI, the status is one line under the quick start, and the checks are Diff coverage, Test integrity and More checks", () => {
    const readmeText = read("README.md");
    const readme = readmeText.split("\n");

    // (1) The first non-blank line after `# Pharn Gate` is the headline.
    const title = readme.findIndex((line) => /^#\s+Pharn Gate\s*$/.test(line));
    expect(title, "README.md: the `# Pharn Gate` title").toBeGreaterThanOrEqual(0);
    let at = title + 1;
    while (at < readme.length && (readme[at] as string).trim() === "") at++;
    expect(readme[at], "README.md: the headline").toBe(`**${HEADLINE}**`);

    // (2) The paragraph under the headline: its consecutive non-blank lines, joined with spaces.
    at++;
    while (at < readme.length && (readme[at] as string).trim() === "") at++;
    const paragraphLines: string[] = [];
    while (at < readme.length && (readme[at] as string).trim() !== "") {
      paragraphLines.push(readme[at] as string);
      at++;
    }
    const paragraph = fold(paragraphLines.join(" "));
    for (const phrase of PARAGRAPH_PHRASES) {
      expect(paragraph, `the headline paragraph says "${phrase}"`).toContain(phrase);
    }
    const sentences = paragraph.split(/(?<=[.!?])\s+/);
    const signOff = sentences.filter((sentence) => sentence.includes("accept label"));
    expect(signOff.length, "a sentence of the paragraph names the accept label").toBeGreaterThan(0);
    for (const sentence of signOff) {
      expect(sentence, "the accept-label sentence is scoped to test integrity").toContain("test-integrity");
    }

    // (3) No status blockquote; one status line below the quick start fence.
    expect(
      readme.filter((line) => line.startsWith("> **Status:**")),
      "README.md: status blockquote lines",
    ).toEqual([]);
    const quickStart = sectionOf(readme, (line) => line.startsWith("## Quick start"), "README.md ## Quick start");
    const open = quickStart.findIndex((line) => line.trim().startsWith("```yaml"));
    expect(open, "README.md quick start: a yaml fence").toBeGreaterThanOrEqual(0);
    const close = quickStart.findIndex((line, i) => i > open && line.trim().startsWith("```"));
    expect(close, "README.md quick start: the yaml fence is closed").toBeGreaterThan(open);
    const preOne = quickStart.slice(close + 1).filter((line) => line.trim() !== "" && line.includes("pre-1.0"));
    expect(preOne, "README.md quick start: lines naming pre-1.0 after the fence").toHaveLength(1);
    const status = preOne[0] as string;
    expect(status).toMatch(/latest release is `v\d+\.\d+\.\d+`/);
    expect(status).toContain("](docs/RELEASING.md#inputs-outputs-and-message-codes)");

    // (4) What it checks: Diff coverage and Test integrity; then More checks, one line with a link per other check.
    const checks = sectionOf(readme, (line) => line === "## What it checks", "README.md ## What it checks");
    const subheadings = checks.filter((line) => line.startsWith("### "));
    expect(subheadings, "README.md: the ### headings of ## What it checks").toEqual([
      "### Diff coverage",
      "### Test integrity",
    ]);
    const afterChecks = readme.indexOf("## What it checks") + checks.length;
    expect(readme[afterChecks], "README.md: the heading after ## What it checks").toBe("## More checks");

    const more = sectionOf(readme, (line) => line === "## More checks", "README.md ## More checks");
    const body = more.slice(1);
    expect(
      body.filter((line) => line.startsWith("### ")),
      "README.md ## More checks: ### headings",
    ).toEqual([]);
    expect(
      body.filter((line) => /^\s+\S/.test(line)),
      "README.md ## More checks: indented continuation lines",
    ).toEqual([]);
    const items = body.filter((line) => line.startsWith("- "));
    expect(items, "README.md ## More checks: list items").toHaveLength(8);
    body.forEach((line, i) => {
      if (!line.startsWith("- ")) return;
      const next = body[i + 1];
      expect(
        next === undefined || next.trim() === "" || next.startsWith("- "),
        `the More checks item "${line}" is one physical line`,
      ).toBe(true);
    });
    for (const item of items) expect(item, `the More checks item "${item}" has a link`).toContain("](");
    const together = items.join("\n").toLowerCase();
    for (const word of MORE_CHECKS_WORDS) {
      expect(together, `the More checks items name "${word}"`).toContain(word);
    }
  });
});
