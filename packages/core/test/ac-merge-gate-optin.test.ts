import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// readme-merge-gate-no-id-token-2 (CORE-417), AC-1. The README, the example workflows and the two opt-in pages are read
// as text inside the test body, CRLF folded to LF; nothing the build adds is loaded while this file loads.

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const EXAMPLES = ["vitest", "jest", "pytest", "dotnet", "cargo"] as const;
const ID_TOKEN_KEY = /^\s*id-token:\s*write\b/;

const linesOf = (path: string) => readFileSync(`${ROOT}${path}`, "utf8").replace(/\r\n/g, "\n").split("\n");
const fold = (text: string) => text.replace(/\s+/g, " ").trim();

/** The lines of a section: from the line for which `start` holds up to, not including, the next `## ` heading. */
function sectionOf(lines: readonly string[], start: (line: string) => boolean, what: string): string[] {
  const at = lines.findIndex(start);
  expect(at, `${what}: the section heading`).toBeGreaterThanOrEqual(0);
  let end = at + 1;
  while (end < lines.length && !(lines[end] as string).startsWith("## ")) end++;
  return lines.slice(at, end);
}

/** The first `yaml` fence in some lines: its opening index, closing index and the lines between them. */
function firstYamlFence(lines: readonly string[], what: string): { open: number; close: number; body: string[] } {
  const open = lines.findIndex((line) => line.trim().startsWith("```yaml"));
  expect(open, `${what}: a yaml fence`).toBeGreaterThanOrEqual(0);
  const close = lines.findIndex((line, i) => i > open && line.trim().startsWith("```"));
  expect(close, `${what}: the yaml fence is closed`).toBeGreaterThan(open);
  return { open, close, body: lines.slice(open + 1, close) };
}

/** Every `yaml` fence in some lines, as the lines between its opening and closing lines. */
function yamlFences(lines: readonly string[]): string[][] {
  const fences: string[][] = [];
  let i = 0;
  while (i < lines.length) {
    if ((lines[i] as string).trim().startsWith("```yaml")) {
      let end = i + 1;
      while (end < lines.length && !(lines[end] as string).trim().startsWith("```")) end++;
      fences.push(lines.slice(i + 1, end));
      i = end + 1;
    } else {
      i++;
    }
  }
  return fences;
}

/** Whether a yaml fence is a complete workflow that grants `id-token: write` under its top-level `permissions:`. */
function isOptInWorkflow(body: readonly string[]): boolean {
  const hasOn = body.some((line) => /^on:/.test(line));
  const hasJobs = body.some((line) => /^jobs:/.test(line));
  const hasUses = body.some((line) => /uses: pharn-dev\/pharn-guard@/.test(line));
  const perms = body.findIndex((line) => /^permissions:\s*(#.*)?$/.test(line));
  let grants = false;
  if (perms !== -1) {
    for (const line of body.slice(perms + 1)) {
      if (line.trim() === "") continue;
      if (!/^\s/.test(line)) break;
      if (ID_TOKEN_KEY.test(line)) grants = true;
    }
  }
  return hasOn && hasJobs && hasUses && grants;
}

/** An example's header comment: its leading `#` lines, each without the `#` and its spaces, joined with spaces. */
function headerComment(lines: readonly string[]): string {
  const header: string[] = [];
  for (const line of lines) {
    if (!line.startsWith("#")) break;
    header.push(line.replace(/^#+\s*/, ""));
  }
  return fold(header.join(" "));
}

describe("a first run grants no id-token: write; the org policy and the upload are opt-in", () => {
  it("AC-1: no first-run snippet has an id-token: write line, the example headers and the README name the opt-in, and docs/policy.md and docs/upload.md each show a complete workflow granting it", () => {
    const readme = linesOf("README.md");
    const quickStart = sectionOf(readme, (line) => line.startsWith("## Quick start"), "README.md ## Quick start");
    const fence = firstYamlFence(quickStart, "README.md ## Quick start");

    // (1) No first-run snippet has an `id-token: write` key line (a comment that names it is allowed).
    const readmeKeys = fence.body.filter((line) => ID_TOKEN_KEY.test(line));
    expect(readmeKeys, "README.md quick start: id-token: write key lines").toEqual([]);
    for (const name of EXAMPLES) {
      const example = linesOf(`examples/workflows/${name}.yml`);
      const keys = example.filter((line) => ID_TOKEN_KEY.test(line));
      expect(keys, `examples/workflows/${name}.yml: id-token: write key lines`).toEqual([]);

      // (2) Its header comment says the org policy is opt-in, needs id-token: write and is described in docs/policy.md.
      const header = headerComment(example);
      expect(header, `examples/workflows/${name}.yml header names opt-in`).toContain("opt-in");
      expect(header, `examples/workflows/${name}.yml header names id-token: write`).toContain("id-token: write");
      expect(header, `examples/workflows/${name}.yml header names docs/policy.md`).toContain("docs/policy.md");
    }

    // (3) The first non-blank line after the bullet list that follows the fence: one physical line, linking both pages.
    const after = quickStart.slice(fence.close + 1);
    const firstBullet = after.findIndex((line) => line.startsWith("- "));
    expect(firstBullet, "README.md quick start: a bullet list after the fence").toBeGreaterThanOrEqual(0);
    let i = firstBullet;
    while (i < after.length) {
      const line = after[i] as string;
      if (line.startsWith("- ") || /^\s+\S/.test(line)) {
        i++;
        continue;
      }
      if (line.trim() === "") {
        let next = i + 1;
        while (next < after.length && (after[next] as string).trim() === "") next++;
        if (next < after.length && (after[next] as string).startsWith("- ")) {
          i = next;
          continue;
        }
      }
      break;
    }
    while (i < after.length && (after[i] as string).trim() === "") i++;
    expect(i, "README.md quick start: a line after the bullet list").toBeLessThan(after.length);
    const optIn = after[i] as string;
    const following = after[i + 1];
    expect(following === undefined || following.trim() === "", "the opt-in line is one physical line").toBe(true);
    expect(optIn).toContain("id-token: write");
    expect(optIn).toContain("](docs/policy.md)");
    expect(optIn).toContain("](docs/upload.md)");

    // (4) docs/policy.md and docs/upload.md each hold a complete workflow that grants id-token: write.
    for (const page of ["docs/policy.md", "docs/upload.md"]) {
      const fences = yamlFences(linesOf(page));
      expect(fences.some(isOptInWorkflow), `${page}: a complete yaml workflow granting id-token: write`).toBe(true);
    }
  });
});
