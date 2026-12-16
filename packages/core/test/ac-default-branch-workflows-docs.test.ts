import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// CORE-464 (L1.3): every workflow Pharn Guard publishes for users to copy (the README quick start and the five
// examples/workflows/) runs on a push to the default branch as well as on pull requests. Its concurrency group falls
// back to the commit SHA, so every push and merge-queue entry has a group of its own (GitHub keeps one waiting run per
// group and replaces it when a newer one queues), and it cancels only pull request runs, so a newer merge never cancels
// or replaces the run that records what the one before it landed. Pharn Guard's own CI uses the same cancel line. The
// files are read inside the test body, so a missing file is a failed test, and the YAML is read as text, line by line:
// the checks are about the lines a user copies.

const repoFile = (path: string) => new URL(`../../../${path}`, import.meta.url);
const read = (path: string) => readFileSync(repoFile(path), "utf8").replace(/\r\n/g, "\n");

const EXAMPLES = ["vitest.yml", "jest.yml", "pytest.yml", "dotnet.yml", "cargo.yml"].map(
  (n) => `examples/workflows/${n}`,
);

// The GitHub expressions are joined from parts, so they are not read as JS template placeholders.
const CANCEL = ["cancel-in-progress: ", "$", "{{ github.event_name == 'pull_request' }}"].join("");
const GROUP = ["group: pharn-guard-", "$", "{{ github.event.pull_request.number || github.sha }}"].join("");
const REPORT_ONLY = ["fail-on-verdict: ", "$", "{{ github.event_name != 'push' }}"].join("");
// The comment above concurrency:, byte for byte the pharn.dev quick start's.
const COMMENT =
  "# One run per pull request at a time (a newer push cancels the older run); every push to the default branch and every merge-queue entry gets its own group, so its run is never cancelled or replaced.";
const TRIGGER = [
  "  pull_request:",
  "  push:",
  "    branches: [main] # your default branch: its runs record what landed",
];

const indentOf = (line: string) => line.length - line.trimStart().length;

/** The lines of the yaml fence under `## Quick start` in README.md. */
function quickStartFence(): string[] {
  const lines = read("README.md").split("\n");
  const section = lines.findIndex((line) => line.startsWith("## Quick start"));
  expect(section, "README.md: a ## Quick start section").toBeGreaterThanOrEqual(0);
  const open = lines.findIndex((line, i) => i > section && line.startsWith("```yaml"));
  expect(open, "README.md: a yaml fence under ## Quick start").toBeGreaterThan(section);
  const close = lines.findIndex((line, i) => i > open && line.startsWith("```"));
  expect(close, "README.md: the quick start yaml fence is closed").toBeGreaterThan(open);
  return lines.slice(open + 1, close);
}

/** Every published workflow: its name and its lines. */
function publishedWorkflows(): { name: string; lines: string[] }[] {
  return [
    { name: "README.md quick start", lines: quickStartFence() },
    ...EXAMPLES.map((path) => ({ name: path, lines: read(path).split("\n") })),
  ];
}

/** The index of the top-level `<key>:` line and the non-blank indented lines of its block. */
function topLevelBlock(lines: string[], key: string): { at: number; block: string[] } {
  const at = lines.findIndex((line) => line === `${key}:` || line.startsWith(`${key}: `));
  expect(at, `top-level ${key}:`).toBeGreaterThanOrEqual(0);
  const block: string[] = [];
  for (const line of lines.slice(at + 1)) {
    if (line.trim() === "") continue;
    if (indentOf(line) === 0) break;
    block.push(line);
  }
  return { at, block };
}

describe("published workflows: a run on the default branch", () => {
  it("AC-1: the README quick start and every example trigger on pull_request and on push to main, in the same lines as pharn.dev's quick start", () => {
    for (const { name, lines } of publishedWorkflows()) {
      const on = topLevelBlock(lines, "on");
      expect(lines[on.at], `${name}: on: is a block, not one event`).toBe("on:");
      expect(on.block, `${name}: on:`).toEqual(TRIGGER);
    }
  });

  it("AC-2: every published workflow groups by pull request number with a github.sha fallback, cancels only pull request runs, says a push or merge-queue run is never cancelled or replaced, and uses the cancel line of Pharn Guard's own CI", () => {
    for (const { name, lines } of publishedWorkflows()) {
      const concurrency = topLevelBlock(lines, "concurrency");
      expect(
        concurrency.block.map((line) => line.trim()),
        `${name}: concurrency`,
      ).toEqual([GROUP, CANCEL]);
      expect(
        lines.some((line) => /cancel-in-progress:\s*true\b/.test(line) || /\|\|\s*github\.ref\b/.test(line)),
        `${name}: no unconditional cancel and no github.ref fallback`,
      ).toBe(false);
      expect(lines[concurrency.at - 1], `${name}: the comment above concurrency:`).toBe(COMMENT);
      expect(lines[concurrency.at - 2] ?? "", `${name}: one comment line above concurrency:`).not.toMatch(/^#/);
    }
    const ci = topLevelBlock(read(".github/workflows/ci.yml").split("\n"), "concurrency");
    expect(
      ci.block.map((line) => line.trim()),
      ".github/workflows/ci.yml: the same cancel line",
    ).toContain(CANCEL);
  });

  it("AC-3: docs/action.md has a Runs on the default branch section with the expression that makes a push run report only", () => {
    const lines = read("docs/action.md").split("\n");
    const start = lines.indexOf("## Runs on the default branch");
    expect(start, "docs/action.md: ## Runs on the default branch").toBeGreaterThanOrEqual(0);
    const rest = lines.slice(start + 1);
    const end = rest.findIndex((line) => line.startsWith("## "));
    const section = (end === -1 ? rest : rest.slice(0, end)).join("\n");
    expect(section, "the fail-on-verdict expression").toContain(REPORT_ONLY);
    expect(section, "the group line").toContain(GROUP.replace("group: ", ""));
    expect(section, "the upload's event").toContain("`meta.event: push`");
    expect(section, "the upload's pull request number").toContain("`meta.prNumber: null`");
  });
});
