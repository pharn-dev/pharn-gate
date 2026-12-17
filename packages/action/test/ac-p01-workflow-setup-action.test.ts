import { readFileSync } from "node:fs";
import type { Report } from "@pharn-guard/core";
import { describe, expect, it } from "vitest";
import { expectValidReport } from "../../core/test/schema.js";
import { harness, PR_CONTEXT } from "./harness.js";

// CORE-1251. The workflow requires agent setup and expects gemini and cursor; the app policy requires setup and expects
// cursor, with P01 at warn (fixtures/policy-api/envelope-p01-warn-setup.json). The Action passes what the workflow
// required before the policy to check(), so P01's warn lowers only the policy's own requirement: the run still fails on
// the workflow's. run() is loaded inside the test body, against the in-memory harness with an injected policy fetch.

const ROOT = new URL("../../../", import.meta.url);
const read = (path: string) => readFileSync(new URL(path, ROOT), "utf8");
const SOURCES = ["README.md", "src/math.ts", "src/new.ts", "src/utils/new-name.ts"];
const FOUND = "No agent setup files (CLAUDE.md, AGENTS.md, .cursor/rules, ...) were found";
const SETUP_CODES = new Set(["NO_AGENT_SETUP_FILES", "AGENT_SETUP_EXPECTED_MISSING"]);

async function policyRun(lsFiles: string[]) {
  const { run } = await import("../src/run.js");
  const context = { ...PR_CONTEXT, payload: { ...PR_CONTEXT.payload, repository: { full_name: "acme/widgets" } } };
  const h = harness({
    inputs: {
      policy: "auto",
      upload: "never",
      "require-agent-setup": "true",
      "expect-agent-setup": "gemini\ncursor",
    },
    context: context as never,
    lsFiles,
  });
  Object.assign(h.deps, {
    fetch: async () =>
      new Response(read("fixtures/policy-api/envelope-p01-warn-setup.json"), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    getIDToken: async () => "tok-fake", // gitleaks:allow (a fake OIDC token)
    setSecret: () => {},
    hasOidcEnv: true,
    now: () => new Date("2026-12-16T12:00:00.000Z"),
    sleep: async () => {},
  });
  await run(h.deps);
  const text = h.written[h.outputs["report-path"] ?? ""];
  expect(text, "the Action wrote a report").toBeDefined();
  const report = JSON.parse(text as string) as Report;
  expectValidReport(report);
  return { h, report };
}

const setupMessages = (report: Report) =>
  report.messages
    .filter((m) => SETUP_CODES.has(m.code))
    .map(({ fix: _fix, ...message }) => message as Record<string, unknown>);
const expectedTools = [
  {
    level: "error",
    code: "AGENT_SETUP_EXPECTED_MISSING",
    text: "No agent setup file configures the expected tools: cursor, gemini.",
  },
  {
    level: "warn",
    code: "AGENT_SETUP_EXPECTED_MISSING",
    text: "No agent setup file configures the tool the org policy expects: cursor.",
    rule: "P01",
  },
];

describe("the Action keeps the workflow's setup requirement when the app policy runs P01 at warn (CORE-1251)", () => {
  it("an empty inventory fails on the workflow's requirement, and the policy's own findings stay warnings", async () => {
    const { h, report } = await policyRun(SOURCES);
    expect((report.policy?.violations ?? []).map((v) => `${v.id} ${v.severity} ${v.detail}`)).toEqual([
      "P01 warn no agent setup files found",
      "P01 warn no setup file for cursor",
    ]);
    expect(report.agentSetup.missing).toEqual(["cursor", "gemini"]);
    expect(setupMessages(report)).toEqual([
      { level: "error", code: "NO_AGENT_SETUP_FILES", text: `${FOUND}, and agent setup is required by config.` },
      {
        level: "warn",
        code: "NO_AGENT_SETUP_FILES",
        text: `${FOUND}, and agent setup is required by the org policy.`,
        rule: "P01",
      },
      ...expectedTools,
    ]);
    expect(report.verdict).toBe("fail");
    expect(h.failed).toHaveLength(1);
  });

  it("with only CLAUDE.md the missing gemini and cursor the workflow expects fail the run", async () => {
    const { h, report } = await policyRun(["CLAUDE.md", ...SOURCES]);
    expect(report.agentSetup.missing).toEqual(["cursor", "gemini"]);
    expect(setupMessages(report)).toEqual(expectedTools);
    expect(report.verdict).toBe("fail");
    expect(h.failed).toHaveLength(1);
  });
});
