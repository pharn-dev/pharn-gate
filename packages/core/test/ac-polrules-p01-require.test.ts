import { describe, expect, it } from "vitest";
import type { PolicyDocument } from "../src/policy/types.js";
import type { Report } from "../src/report.js";
import { fixture } from "./helpers.js";
import { expectValidReport } from "./schema.js";
import { withoutFix } from "./without-fix.js";

// E3 item 22 (policy rules), AC-1. check() is loaded inside the test body and fixtures/policy-rules/ is read there
// too: the AC test is written before the build adds the rules and the fixtures, so nothing the build adds may run
// while this file loads.

const REPO_ROOT = "/home/runner/work/demo/demo";
const ORG_TEXT =
  "No agent setup files (CLAUDE.md, AGENTS.md, .cursor/rules, ...) were found, and agent setup is required by the org policy.";

async function run(repoFiles: string[], document: PolicyDocument): Promise<Report> {
  const { check } = await import("./text-coverage.js");
  const report = check({
    version: "0.1.0",
    coverage: { text: fixture("golden/coverage.info"), format: "lcov" },
    diff: { text: fixture("diff/empty.diff") },
    repoRoot: REPO_ROOT,
    threshold: null,
    repoFiles,
    policy: { source: "app", version: 3, fetchedAt: "2026-10-26T12:00:00.000Z", document },
  });
  expectValidReport(report);
  return report;
}

const lines = (path: string) => fixture(path).trim().split("\n");

describe("org policy rule P01: setup.require", { timeout: 60_000 }, () => {
  it("AC-1: an app policy with setup.require and an empty inventory gives a P01 block violation and NO_AGENT_SETUP_FILES at error with the org-policy text; AGENTS.md tracked gives none", async () => {
    const document = JSON.parse(fixture("policy-rules/p01-violates/policy.json"));
    expect(document.setup?.require).toBe(true);

    const report = await run(lines("policy-rules/p01-violates/files.txt"), document);
    // fix-hints (H6): every message and finding now carries a `fix`; the pinned literals are unchanged, so they are read without it.
    expect(withoutFix(report.policy?.violations)).toContainEqual({
      id: "P01",
      severity: "block",
      path: null,
      line: null,
      detail: "no agent setup files found",
    });
    const noFiles = withoutFix(report.messages.filter((m) => m.code === "NO_AGENT_SETUP_FILES"));
    // CORE-1251: the message that reports the policy's own requirement is marked with the rule.
    expect(noFiles).toEqual([{ level: "error", code: "NO_AGENT_SETUP_FILES", text: ORG_TEXT, rule: "P01" }]);
    expect(report.verdict).toBe("fail");

    const complies = await run(["AGENTS.md", "package.json", "src/a.ts"], document);
    expect(complies.policy).toBeDefined();
    expect(complies.policy?.violations.filter((v) => v.id === "P01")).toEqual([]);
    expect(complies.messages.filter((m) => m.code === "NO_AGENT_SETUP_FILES")).toEqual([]);
  });
});
