import { describe, expect, it } from "vitest";
import type { InputErrorText, RawInputs } from "../src/inputs.js";
import type { ResolvedPolicy } from "../src/policy/resolved.js";
import type { Report } from "../src/report.js";
import { fixture } from "./helpers.js";
import { expectValidReport } from "./schema.js";

// CORE-1253. The Messages section of the comment leaves out a setup message only when the Policy section already shows
// it: a message marked `rule: "P01"` whose P01 findings the Policy section lists at the message's level. The run's own
// setup messages (no `rule`) always show, so the error that fails a run is never hidden behind a P01 warning. The run
// goes through resolveInputs, applyPolicy, check() and renderMarkdown() the way the Action and the CLI call them, with the
// fixtures under fixtures/policy-rules/p01-workflow-setup/ (ci-require.yml: setup required; policy-expect-block.json: an
// app policy expecting cursor at P01's default block).

const REPO_ROOT = "/home/runner/work/demo/demo";
const DIR = "policy-rules/p01-workflow-setup";
const TEXT: InputErrorText = {
  coverageFormat: () => "unsupported coverage format",
  threshold: "threshold",
  exclude: "exclude",
  coverageRoot: "coverage root",
  noCoverageFile: "no coverage file",
};
const FOUND = "No agent setup files (CLAUDE.md, AGENTS.md, .cursor/rules, ...) were found";
const CONFIG_ERROR = `- ❌ \`NO_AGENT_SETUP_FILES\` ${FOUND}, and agent setup is required by config.`;
const POLICY_EXPECTS = "the org policy expects";
const POLICY_REQUIRES = "required by the org policy";

const appPolicy = (name: string): ResolvedPolicy => ({
  source: "app",
  version: 4,
  fetchedAt: "2026-12-16T12:00:00.000Z",
  document: JSON.parse(fixture(`${DIR}/${name}`)),
});
const files = (name: string) => fixture(`${DIR}/${name}`).trim().split("\n");

async function run(raw: RawInputs, ciYml: string | null, policy: ResolvedPolicy, repoFiles: string[]): Promise<Report> {
  const core = { ...(await import("@pharn-guard/core")), check: (await import("./text-coverage.js")).check };
  const config = ciYml === null ? {} : core.parseConfig(fixture(`${DIR}/${ciYml}`));
  const allRaw: RawInputs = { coverageFile: "coverage/lcov.info", ...raw };
  const resolved = core.resolveInputs(config, allRaw, TEXT);
  if (!resolved.ok) throw new Error("resolveInputs failed");
  const application = core.applyPolicy({ config, raw: allRaw, resolved: resolved.inputs }, policy);
  const report = core.check({
    version: "0.1.0",
    coverage: { text: fixture("golden/coverage.info"), format: "lcov" },
    diff: { text: fixture("diff/empty.diff") },
    repoRoot: REPO_ROOT,
    threshold: null,
    repoFiles,
    requireAgentSetup: application.inputs.requireAgentSetup,
    expectAgentSetup: application.inputs.expectAgentSetup,
    agentSetupBeforePolicy: application.agentSetupBeforePolicy,
    policy: application.policy,
    policyIgnored: application.ignored,
  });
  expectValidReport(report);
  return report;
}

async function render(report: Report, maxRows?: number): Promise<string> {
  const { renderMarkdown } = await import("@pharn-guard/core");
  const before = JSON.stringify(report);
  const md = renderMarkdown(report, maxRows === undefined ? {} : { maxRows });
  // Rendering never changes the report: report.json keeps every message, level and code.
  expect(JSON.stringify(report)).toBe(before);
  return md;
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
const policy = (md: string) => section(md, "### 📜 Policy");
const p01Lines = (md: string) => policy(md).filter((l) => l.includes("**P01**"));
const count = (lines: readonly string[], text: string) => lines.filter((l) => l.includes(text)).length;

describe("the comment shows the run's own setup error next to a P01 warning (CORE-1253)", { timeout: 60_000 }, () => {
  for (const [name, raw, ciYml] of [
    ["the input", { requireAgentSetup: true }, null],
    [".pharn/ci.yml", {}, "ci-require.yml"],
  ] as const) {
    it(`AC-1 (${name}): no setup file, setup required by the workflow, P01 warn for cursor: Messages shows the error`, async () => {
      const report = await run(raw, ciYml, appPolicy("policy-expect.json"), files("files-none.txt"));
      expect(report.verdict).toBe("fail");
      expect(report.messages.filter((m) => m.code === "NO_AGENT_SETUP_FILES").map((m) => [m.level, m.rule])).toEqual([
        ["error", undefined],
      ]);
      expect(
        report.messages.filter((m) => m.code === "AGENT_SETUP_EXPECTED_MISSING").map((m) => [m.level, m.rule]),
      ).toEqual([["warn", "P01"]]);

      const md = await render(report);
      expect(messages(md)).toContain(CONFIG_ERROR);
      expect(p01Lines(md)).toEqual(["- ⚠️ **P01** — no setup file for cursor"]);
      // The P01 warning is shown once, in the Policy section.
      expect(count(messages(md), POLICY_EXPECTS)).toBe(0);
    });
  }
});

describe("an independent setup requirement stays visible when P01 covers another (CORE-1253)", {
  timeout: 60_000,
}, () => {
  it("AC-2: the workflow expects gemini at error, the policy expects cursor at P01 warn", async () => {
    const report = await run(
      { requireAgentSetup: true, expectAgentSetup: ["gemini"] },
      null,
      appPolicy("policy-expect.json"),
      files("files-claude.txt"),
    );
    expect(report.verdict).toBe("fail");
    const md = await render(report);
    expect(messages(md)).toContain(
      "- ❌ `AGENT_SETUP_EXPECTED_MISSING` No agent setup file configures the expected tool: gemini.",
    );
    expect(p01Lines(md)).toEqual(["- ⚠️ **P01** — no setup file for cursor"]);
    expect(count(messages(md), POLICY_EXPECTS)).toBe(0);
  });

  it("AC-2: the workflow expects gemini at warn, the policy expects cursor at P01 block", async () => {
    const report = await run(
      { expectAgentSetup: ["gemini"] },
      null,
      appPolicy("policy-expect-block.json"),
      files("files-claude.txt"),
    );
    expect(report.verdict).toBe("fail");
    const md = await render(report);
    expect(messages(md)).toContain(
      "- ⚠️ `AGENT_SETUP_EXPECTED_MISSING` No agent setup file configures the expected tool: gemini.",
    );
    expect(p01Lines(md)).toEqual(["- ❌ **P01** — no setup file for cursor"]);
    expect(count(messages(md), POLICY_EXPECTS)).toBe(0);
  });

  it("AC-2: the policy requires setup at P01 warn, the workflow requires it and expects gemini", async () => {
    const report = await run(
      { requireAgentSetup: true, expectAgentSetup: ["gemini"] },
      null,
      appPolicy("policy-require.json"),
      files("files-none.txt"),
    );
    expect(report.verdict).toBe("fail");
    const md = await render(report);
    expect(messages(md)).toContain(CONFIG_ERROR);
    expect(messages(md)).toContain(
      "- ❌ `AGENT_SETUP_EXPECTED_MISSING` No agent setup file configures the expected tool: gemini.",
    );
    expect(p01Lines(md)).toEqual(["- ⚠️ **P01** — no agent setup files found"]);
    expect(count(messages(md), POLICY_REQUIRES)).toBe(0);
  });
});

describe("a P01 message is left out of Messages only when the Policy section lists its finding (CORE-1253)", {
  timeout: 60_000,
}, () => {
  const policyOnly = () => run({}, null, appPolicy("policy-require-expect.json"), files("files-none.txt"));

  it("AC-3: both P01 findings listed: neither P01 message repeats in Messages", async () => {
    const report = await policyOnly();
    expect(report.messages.filter((m) => m.rule === "P01").map((m) => m.code)).toEqual([
      "NO_AGENT_SETUP_FILES",
      "AGENT_SETUP_EXPECTED_MISSING",
    ]);
    const md = await render(report);
    expect(p01Lines(md)).toEqual([
      "- ⚠️ **P01** — no agent setup files found",
      "- ⚠️ **P01** — no setup file for cursor",
    ]);
    expect(count(messages(md), POLICY_REQUIRES)).toBe(0);
    expect(count(messages(md), POLICY_EXPECTS)).toBe(0);
  });

  it("AC-3: a P01 finding cut to fit the comment keeps its message", async () => {
    const report = await policyOnly();
    const one = await render(report, 1);
    expect(p01Lines(one)).toEqual(["- ⚠️ **P01** — no agent setup files found"]);
    expect(count(messages(one), POLICY_REQUIRES)).toBe(0);
    expect(count(messages(one), POLICY_EXPECTS)).toBe(1);

    const none = await render(report, 0);
    expect(p01Lines(none)).toEqual([]);
    expect(count(messages(none), POLICY_REQUIRES)).toBe(1);
    expect(count(messages(none), POLICY_EXPECTS)).toBe(1);
  });

  it("AC-3: a hand-built report whose P01 finding and message disagree shows the message", async () => {
    const base = await policyOnly();
    const variants: Array<[string, (r: Report) => void]> = [
      [
        "the finding at block, the message at warn",
        (r) => {
          for (const v of r.policy?.violations ?? [])
            if (v.detail === "no agent setup files found") v.severity = "block";
        },
      ],
      [
        "the message at error, the finding at warn",
        (r) => {
          for (const m of r.messages) if (m.rule === "P01" && m.code === "NO_AGENT_SETUP_FILES") m.level = "error";
        },
      ],
      [
        "no P01 finding for the message",
        (r) => {
          if (r.policy !== undefined) {
            r.policy.violations = r.policy.violations.filter((v) => v.detail !== "no agent setup files found");
          }
        },
      ],
    ];
    for (const [label, change] of variants) {
      const report = structuredClone(base);
      change(report);
      expectValidReport(report);
      const md = await render(report);
      expect(count(messages(md), POLICY_REQUIRES), label).toBe(1);
      // The other P01 message still matches its listed finding.
      expect(count(messages(md), POLICY_EXPECTS), label).toBe(0);
    }
  });
});
