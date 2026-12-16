import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { INPUT_ALIASES, readInput } from "../src/run.js";

const actionYml = readFileSync(new URL("../../../action.yml", import.meta.url), "utf8");

/** Names declared under a top-level section (`inputs:` or `outputs:`) of action.yml. */
function declared(section: "inputs" | "outputs"): string[] {
  const lines = actionYml.split("\n");
  const start = lines.indexOf(`${section}:`);
  expect(start, `action.yml has an ${section}: section`).toBeGreaterThanOrEqual(0);
  const names: string[] = [];
  for (const line of lines.slice(start + 1)) {
    if (/^\S/.test(line)) break;
    const name = line.match(/^ {2}([a-z][a-z0-9-]*):\s*$/)?.[1];
    if (name) names.push(name);
  }
  return names;
}

/**
 * Every input and output Pharn Guard has shipped. Before 1.0 none is removed (docs/RELEASING.md); a
 * rename keeps the old name in INPUT_ALIASES and in action.yml. Add new names here, never delete one.
 */
const SHIPPED_INPUTS = [
  "coverage-file",
  "coverage-format",
  "threshold",
  "base-ref",
  "pr-number",
  "head-sha",
  "exclude",
  "coverage-root",
  "require-agent-setup",
  "expect-agent-setup",
  "comment",
  "fail-on-threshold",
  "config",
  "github-token",
  // Added by E2 (test integrity) and its accept label.
  "test-integrity",
  "accept-label",
  // Added by E3 item 20 (the org policy).
  "policy",
  "app-url",
  // Added by E3 item 21 (the run upload).
  "upload",
  // The current name of fail-on-threshold (review 2026-11-01, finding 27).
  "fail-on-verdict",
  // Added by A6 (flaky tests: JUnit results).
  "junit-paths",
  // Added by A13 (dependency safety).
  "dependencies",
  // Added by the D05 private-registry allow-list.
  "dependency-allowed-hosts",
  // Added by L3.5 (the swap check's report file, CORE-786).
  "swap-report",
];
// "run-url" was added by E3 item 21 (the run upload).
const SHIPPED_OUTPUTS = ["report-path", "verdict", "diff-coverage", "run-url"];

function deps(inputs: Record<string, string>) {
  const warnings: string[] = [];
  return {
    warnings,
    deps: { getInput: (name: string) => inputs[name] ?? "", warning: (m: string) => warnings.push(m) },
  };
}

const ALIASES = { "old-threshold": "threshold" };

describe("input aliases (F-19)", () => {
  it("reads the current name, trimmed, without a warning", () => {
    const h = deps({ threshold: " 80 " });
    expect(readInput(h.deps, "threshold", ALIASES)).toBe("80");
    expect(h.warnings).toEqual([]);
  });

  it("falls back to an old name with a deprecation warning naming both", () => {
    const h = deps({ "old-threshold": "75" });
    expect(readInput(h.deps, "threshold", ALIASES)).toBe("75");
    expect(h.warnings).toEqual(['input "old-threshold" is deprecated; rename it to "threshold"']);
  });

  it("prefers the current name when both are set, and warns that the old one is ignored", () => {
    const h = deps({ threshold: "80", "old-threshold": "75" });
    expect(readInput(h.deps, "threshold", ALIASES)).toBe("80");
    expect(h.warnings).toEqual([
      'input "old-threshold" is deprecated and ignored because "threshold" is also set; remove "old-threshold"',
    ]);
  });

  it("treats an empty or blank old name as not given", () => {
    const h = deps({ "old-threshold": "  " });
    expect(readInput(h.deps, "threshold", ALIASES)).toBe("");
    expect(h.warnings).toEqual([]);
  });

  it("uses INPUT_ALIASES by default, where fail-on-threshold is the old name of fail-on-verdict", () => {
    // The base test's assertions, kept: an alias of one input is never applied to another.
    const h = deps({ "old-threshold": "75" });
    expect(readInput(h.deps, "threshold")).toBe("");
    expect(h.warnings).toEqual([]);
    // INPUT_ALIASES is no longer empty: it holds the one rename so far, applied by default.
    expect(INPUT_ALIASES).toEqual({ "fail-on-threshold": "fail-on-verdict" });
    const renamed = deps({ "fail-on-threshold": "false" });
    expect(readInput(renamed.deps, "fail-on-verdict")).toBe("false");
    expect(renamed.warnings).toEqual(['input "fail-on-threshold" is deprecated; rename it to "fail-on-verdict"']);
  });

  it("keeps every alias declared in action.yml, old name and current name", () => {
    const inputs = declared("inputs");
    for (const [oldName, current] of Object.entries(INPUT_ALIASES)) {
      expect(inputs, `old input ${oldName} stays declared`).toContain(oldName);
      expect(inputs, `current input ${current} is declared`).toContain(current);
      // Neither has a default: one on the current name would make it always "set", and the old name always ignored.
      for (const name of [oldName, current]) {
        const block = actionYml.split(`\n  ${name}:\n`)[1]?.split(/\n {2}\S/)[0] ?? "";
        expect(block, `${name} is declared`).not.toBe("");
        expect(block, `${name} has no default`).not.toMatch(/^ {4}default:/m);
      }
    }
  });

  it("never removes a shipped input or output from action.yml", () => {
    expect(declared("inputs")).toEqual(expect.arrayContaining(SHIPPED_INPUTS));
    expect(declared("outputs")).toEqual(expect.arrayContaining(SHIPPED_OUTPUTS));
    // The other way round too: an input or output action.yml declares is shipped once released, so it must be listed
    // here, or a later change could drop it with no test noticing.
    expect(SHIPPED_INPUTS, "every declared input is in SHIPPED_INPUTS").toEqual(
      expect.arrayContaining(declared("inputs")),
    );
    expect(SHIPPED_OUTPUTS, "every declared output is in SHIPPED_OUTPUTS").toEqual(
      expect.arrayContaining(declared("outputs")),
    );
  });
});
