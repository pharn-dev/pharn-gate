import { readFileSync } from "node:fs";
import type { Report } from "@pharn-guard/core";
import { describe, expect, it } from "vitest";
import { expectValidReport } from "../../core/test/schema.js";
import { harness, PR_CONTEXT } from "./harness.js";

// CORE-1253. The app policy runs P01 at warn (fixtures/policy-api/envelope-p01-warn-expect.json: expects cursor;
// envelope-p01-warn-setup.json: requires setup and expects cursor) and the workflow requires agent setup. The run fails on
// the workflow's requirement, and both the PR comment and the job summary show that error in Messages next to the P01
// warning in the Policy section; a P01 message whose finding the Policy section lists is not repeated in Messages.
// run() is loaded inside the test body, against the in-memory harness with an injected policy fetch.

const ROOT = new URL("../../../", import.meta.url);
const read = (path: string) => readFileSync(new URL(path, ROOT), "utf8");
const SOURCES = ["README.md", "src/math.ts", "src/new.ts", "src/utils/new-name.ts"];
const FOUND = "No agent setup files (CLAUDE.md, AGENTS.md, .cursor/rules, ...) were found";
const CONFIG_ERROR = `- ❌ \`NO_AGENT_SETUP_FILES\` ${FOUND}, and agent setup is required by config.`;

async function policyRun(envelope: string, inputs: Record<string, string>, lsFiles: string[]) {
  const { run } = await import("../src/run.js");
  const context = { ...PR_CONTEXT, payload: { ...PR_CONTEXT.payload, repository: { full_name: "acme/widgets" } } };
  const h = harness({
    inputs: { policy: "auto", upload: "never", ...inputs },
    context: context as never,
    lsFiles,
  });
  Object.assign(h.deps, {
    fetch: async () =>
      new Response(read(`fixtures/policy-api/${envelope}`), {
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
  const comment = h.posted.at(-1);
  const summary = h.summary.at(-1);
  expect(comment, "the Action posted a comment").toBeDefined();
  expect(summary, "the Action wrote a job summary").toBeDefined();
  return { h, report, rendered: { comment: comment as string, summary: summary as string } };
}

/** The lines of a section, from its heading to the next heading or rule (exclusive); empty when it is absent. */
function section(md: string, heading: string): string[] {
  const lines = md.split("\n");
  const at = lines.findIndex((l) => l.startsWith(heading));
  if (at === -1) return [];
  const next = lines.findIndex((l, i) => i > at && (l.startsWith("### ") || l === "---"));
  return lines.slice(at, next === -1 ? undefined : next);
}
const messages = (md: string) => section(md, "### 💬 Messages");
const p01Lines = (md: string) => section(md, "### 📜 Policy").filter((l) => l.includes("**P01**"));
const count = (lines: readonly string[], text: string) => lines.filter((l) => l.includes(text)).length;
const setupLevels = (report: Report) =>
  report.messages
    .filter((m) => m.code === "NO_AGENT_SETUP_FILES" || m.code === "AGENT_SETUP_EXPECTED_MISSING")
    .map((m) => `${m.code} ${m.level}${m.rule === undefined ? "" : ` ${m.rule}`}`);

describe("the PR comment and the job summary show the setup error next to a P01 warning (CORE-1253)", () => {
  it("AC-1: no setup file, the workflow requires setup, the policy expects cursor at P01 warn", async () => {
    const { h, report, rendered } = await policyRun(
      "envelope-p01-warn-expect.json",
      { "require-agent-setup": "true" },
      SOURCES,
    );
    expect(setupLevels(report)).toEqual(["NO_AGENT_SETUP_FILES error", "AGENT_SETUP_EXPECTED_MISSING warn P01"]);
    expect(report.verdict).toBe("fail");
    expect(h.failed).toHaveLength(1);
    for (const [where, md] of Object.entries(rendered)) {
      expect(messages(md), where).toContain(CONFIG_ERROR);
      expect(p01Lines(md), where).toEqual(["- ⚠️ **P01** — no setup file for cursor"]);
      expect(count(messages(md), "the org policy expects"), where).toBe(0);
    }
  });

  it("AC-2: the workflow also expects gemini, which P01 does not cover: its error stays in Messages", async () => {
    const { h, report, rendered } = await policyRun(
      "envelope-p01-warn-expect.json",
      { "require-agent-setup": "true", "expect-agent-setup": "gemini" },
      ["CLAUDE.md", ...SOURCES],
    );
    expect(setupLevels(report)).toEqual([
      "AGENT_SETUP_EXPECTED_MISSING error",
      "AGENT_SETUP_EXPECTED_MISSING warn P01",
    ]);
    expect(report.verdict).toBe("fail");
    expect(h.failed).toHaveLength(1);
    for (const [where, md] of Object.entries(rendered)) {
      expect(messages(md), where).toContain(
        "- ❌ `AGENT_SETUP_EXPECTED_MISSING` No agent setup file configures the expected tool: gemini.",
      );
      expect(p01Lines(md), where).toEqual(["- ⚠️ **P01** — no setup file for cursor"]);
      expect(count(messages(md), "the org policy expects"), where).toBe(0);
    }
  });

  it("AC-3: both sources require setup and cursor: each code shows once in Messages, each P01 finding once in Policy", async () => {
    const { h, report, rendered } = await policyRun(
      "envelope-p01-warn-setup.json",
      { "require-agent-setup": "true", "expect-agent-setup": "gemini\ncursor" },
      SOURCES,
    );
    // report.json keeps all four messages, their levels and codes.
    expect(setupLevels(report)).toEqual([
      "NO_AGENT_SETUP_FILES error",
      "NO_AGENT_SETUP_FILES warn P01",
      "AGENT_SETUP_EXPECTED_MISSING error",
      "AGENT_SETUP_EXPECTED_MISSING warn P01",
    ]);
    expect(report.verdict).toBe("fail");
    expect(h.failed).toHaveLength(1);
    for (const [where, md] of Object.entries(rendered)) {
      expect(messages(md), where).toContain(CONFIG_ERROR);
      expect(messages(md), where).toContain(
        "- ❌ `AGENT_SETUP_EXPECTED_MISSING` No agent setup file configures the expected tools: cursor, gemini.",
      );
      expect(count(messages(md), "`NO_AGENT_SETUP_FILES`"), where).toBe(1);
      expect(count(messages(md), "`AGENT_SETUP_EXPECTED_MISSING`"), where).toBe(1);
      // Neither P01 message repeats its Policy line (the expected-tools hint names the org policy, so match the texts).
      expect(count(messages(md), "required by the org policy"), where).toBe(0);
      expect(count(messages(md), "the org policy expects"), where).toBe(0);
      expect(p01Lines(md), where).toEqual([
        "- ⚠️ **P01** — no agent setup files found",
        "- ⚠️ **P01** — no setup file for cursor",
      ]);
    }
  });
});
