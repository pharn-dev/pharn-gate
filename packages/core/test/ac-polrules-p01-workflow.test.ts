import { describe, expect, it } from "vitest";
import type { InputErrorText, RawInputs } from "../src/inputs.js";
import type { ResolvedPolicy } from "../src/policy/resolved.js";
import type { PolicyDocument, PolicySeverity } from "../src/policy/types.js";
import type { Report } from "../src/report.js";
import { fixture } from "./helpers.js";
import { expectValidReport } from "./schema.js";

// CORE-1251. The workflow (the inputs, or `.pharn/ci.yml`) requires agent setup and expects Gemini; the app policy expects
// Cursor and runs P01 at warn. P01's level is the level of the policy's own requirement only: it never lowers what the
// workflow requires. The run goes through resolveInputs, applyPolicy and check() the way the Action and the CLI call them.
// The fixtures are under fixtures/policy-rules/p01-workflow-setup/: four app policies (expect cursor; require and
// expect cursor; require only, each with P01 at warn; require and expect cursor with P01 at info), a ci.yml that
// requires setup and expects gemini, and four inventories (only CLAUDE.md; CLAUDE.md and AGENTS.md, which configures
// cursor; CLAUDE.md and GEMINI.md; no setup file).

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
const SETUP_CODES = new Set(["NO_AGENT_SETUP_FILES", "AGENT_SETUP_EXPECTED_MISSING"]);

const appPolicy = (name: string): ResolvedPolicy => ({
  source: "app",
  version: 4,
  fetchedAt: "2026-12-16T12:00:00.000Z",
  document: JSON.parse(fixture(`${DIR}/${name}`)),
});
const files = (name: string) => fixture(`${DIR}/${name}`).trim().split("\n");

/** The workflow's own settings: as Action inputs, or as `.pharn/ci.yml`. */
type Workflow = { raw: RawInputs; ciYml: boolean };
const INPUTS: Workflow = { raw: { requireAgentSetup: true, expectAgentSetup: ["gemini"] }, ciYml: false };
const CI_YML: Workflow = { raw: {}, ciYml: true };

async function run(workflow: Workflow, policy: ResolvedPolicy, repoFiles: string[]): Promise<Report> {
  const core = { ...(await import("@pharn-guard/core")), check: (await import("./text-coverage.js")).check };
  const config = workflow.ciYml ? core.parseConfig(fixture(`${DIR}/ci.yml`)) : {};
  const raw: RawInputs = { coverageFile: "coverage/lcov.info", ...workflow.raw };
  const resolved = core.resolveInputs(config, raw, TEXT);
  if (!resolved.ok) throw new Error("resolveInputs failed");
  const application = core.applyPolicy({ config, raw, resolved: resolved.inputs }, policy);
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

/** The agent setup messages without their fix hints, in report order. */
const setupMessages = (report: Report) =>
  report.messages
    .filter((m) => SETUP_CODES.has(m.code))
    .map(({ fix: _fix, ...message }) => message as Record<string, unknown>);
const p01 = (report: Report) =>
  (report.policy?.violations ?? []).filter((v) => v.id === "P01").map((v) => `${v.severity} ${v.detail}`);

const settingsTools = (level: string, tools: string) => ({
  level,
  code: "AGENT_SETUP_EXPECTED_MISSING",
  text: `No agent setup file configures the expected tool${tools.includes(",") ? "s" : ""}: ${tools}.`,
});
const policyTools = (level: string, tools: string) => ({
  level,
  code: "AGENT_SETUP_EXPECTED_MISSING",
  text: `No agent setup file configures the tool${tools.includes(",") ? "s" : ""} the org policy expects: ${tools}.`,
  rule: "P01",
});
const configNoFiles = {
  level: "error",
  code: "NO_AGENT_SETUP_FILES",
  text: `${FOUND}, and agent setup is required by config.`,
};
const policyNoFiles = (level: string) => ({
  level,
  code: "NO_AGENT_SETUP_FILES",
  text: `${FOUND}, and agent setup is required by the org policy.`,
  rule: "P01",
});

describe("P01 below block keeps the workflow's own setup requirement (CORE-1251)", { timeout: 60_000 }, () => {
  for (const [name, workflow] of [
    ["the inputs", INPUTS],
    [".pharn/ci.yml", CI_YML],
  ] as const) {
    it(`AC-1 (${name}): with Gemini missing both inventories fail, and the missing list names every expected tool`, async () => {
      const policy = appPolicy("policy-expect.json");

      const claude = await run(workflow, policy, files("files-claude.txt"));
      expect(p01(claude)).toEqual(["warn no setup file for cursor"]);
      expect(claude.agentSetup.missing).toEqual(["cursor", "gemini"]);
      expect(setupMessages(claude)).toEqual([settingsTools("error", "gemini"), policyTools("warn", "cursor")]);
      expect(claude.verdict).toBe("fail");

      // AGENTS.md configures cursor: the policy's requirement is met, the workflow's unchanged one is not.
      const agents = await run(workflow, policy, files("files-claude-agents.txt"));
      expect(p01(agents)).toEqual([]);
      expect(agents.agentSetup.missing).toEqual(["gemini"]);
      expect(setupMessages(agents)).toEqual([settingsTools("error", "gemini")]);
      expect(agents.verdict).toBe("fail");
    });

    it(`AC-2 (${name}): with the workflow's requirements met and only the policy's Cursor missing, P01 stays a warning`, async () => {
      const policy = appPolicy("policy-expect.json");
      const gemini = await run(workflow, policy, files("files-claude-gemini.txt"));
      expect(p01(gemini)).toEqual(["warn no setup file for cursor"]);
      expect(gemini.agentSetup.missing).toEqual(["cursor"]);
      expect(setupMessages(gemini)).toEqual([policyTools("warn", "cursor")]);
      expect(gemini.verdict).toBe("warn");

      // Control: with AGENTS.md as well, nothing is missing and the run passes.
      const all = await run(workflow, policy, [...files("files-claude-gemini.txt"), "AGENTS.md"]);
      expect(all.agentSetup.missing).toEqual([]);
      expect(setupMessages(all)).toEqual([]);
      expect(all.messages.filter((m) => m.level !== "info").map((m) => m.code)).toEqual([]);
      expect(all.verdict).toBe("pass");
    });

    it(`empty inventory (${name}): the workflow's requirement still fails the run whatever the policy requires`, async () => {
      // The policy requires setup and expects cursor, at warn.
      const both = await run(workflow, appPolicy("policy-require-expect.json"), files("files-none.txt"));
      expect(p01(both)).toEqual(["warn no agent setup files found", "warn no setup file for cursor"]);
      expect(both.agentSetup.missing).toEqual(["cursor", "gemini"]);
      expect(setupMessages(both)).toEqual([
        configNoFiles,
        policyNoFiles("warn"),
        settingsTools("error", "gemini"),
        policyTools("warn", "cursor"),
      ]);
      expect(both.verdict).toBe("fail");

      // The policy only expects cursor: no P01 no-files finding, so the config's message is the only one.
      const expectOnly = await run(workflow, appPolicy("policy-expect.json"), files("files-none.txt"));
      expect(p01(expectOnly)).toEqual(["warn no setup file for cursor"]);
      expect(setupMessages(expectOnly)).toEqual([
        configNoFiles,
        settingsTools("error", "gemini"),
        policyTools("warn", "cursor"),
      ]);
      expect(expectOnly.verdict).toBe("fail");

      // The policy only requires setup, at warn.
      const requireOnly = await run(workflow, appPolicy("policy-require.json"), files("files-none.txt"));
      expect(p01(requireOnly)).toEqual(["warn no agent setup files found"]);
      expect(requireOnly.agentSetup.missing).toEqual(["gemini"]);
      expect(setupMessages(requireOnly)).toEqual([
        configNoFiles,
        policyNoFiles("warn"),
        settingsTools("error", "gemini"),
      ]);
      expect(requireOnly.verdict).toBe("fail");
    });
  }

  it("the workflow requiring only setup (no expected tool) still fails an empty inventory under P01 at warn", async () => {
    const workflow: Workflow = { raw: { requireAgentSetup: true }, ciYml: false };
    const report = await run(workflow, appPolicy("policy-require.json"), files("files-none.txt"));
    expect(setupMessages(report)).toEqual([configNoFiles, policyNoFiles("warn")]);
    expect(report.verdict).toBe("fail");
  });

  it("P01 never lowers a tool both sides expect, and still raises one only the policy makes stricter", async () => {
    const document = (P01: PolicySeverity): PolicyDocument => ({
      version: 1,
      setup: { expect: ["cursor"] },
      policy: { rules: { P01 } },
    });
    const app = (P01: PolicySeverity): ResolvedPolicy => ({ source: "app", version: 4, document: document(P01) });
    const claude = files("files-claude.txt");

    // The workflow expects cursor without requiring setup (warn); P01 at info keeps the workflow's warn.
    const info = await run({ raw: { expectAgentSetup: ["cursor"] }, ciYml: false }, app("info"), claude);
    expect(setupMessages(info)).toEqual([settingsTools("warn", "cursor"), policyTools("info", "cursor")]);
    expect(info.verdict).toBe("warn");

    // The workflow requires setup and expects cursor (error); P01 at warn keeps the error.
    const required = { raw: { requireAgentSetup: true, expectAgentSetup: ["cursor"] }, ciYml: false };
    const warn = await run(required, app("warn"), claude);
    expect(setupMessages(warn)).toEqual([settingsTools("error", "cursor"), policyTools("warn", "cursor")]);
    expect(warn.verdict).toBe("fail");

    // The workflow expects cursor at warn; P01 at its default (block) raises it, and its message is the only one.
    const block = await run({ raw: { expectAgentSetup: ["cursor"] }, ciYml: false }, app("block"), claude);
    expect(setupMessages(block)).toEqual([policyTools("error", "cursor")]);
    expect(block.verdict).toBe("fail");
  });

  it("the policy's setup.require makes a tool the workflow expects an error, whatever P01's level", async () => {
    // The policy requires setup and expects cursor. applyPolicy folds its require into the run's settings, so a
    // missing tool the workflow expects without requiring setup is an error with P01 at warn or info too, as it already
    // was when P01 flagged no tool. Before CORE-1251 a P01 finding put every missing tool at P01's level, so these runs
    // warned (CHANGELOG). The policy's own tool keeps P01's level in its own message.
    const policy = appPolicy("policy-require-expect.json");
    const expectCursor: Workflow = { raw: { expectAgentSetup: ["cursor"] }, ciYml: false };
    const expectGemini: Workflow = { raw: { expectAgentSetup: ["gemini"] }, ciYml: false };
    const claude = files("files-claude.txt");

    // Both expect cursor.
    const both = await run(expectCursor, policy, claude);
    expect(p01(both)).toEqual(["warn no setup file for cursor"]);
    expect(both.agentSetup.missing).toEqual(["cursor"]);
    expect(setupMessages(both)).toEqual([settingsTools("error", "cursor"), policyTools("warn", "cursor")]);
    expect(both.verdict).toBe("fail");

    // The same with P01 at info.
    const info = await run(expectCursor, appPolicy("policy-require-expect-info.json"), claude);
    expect(p01(info)).toEqual(["info no setup file for cursor"]);
    expect(setupMessages(info)).toEqual([settingsTools("error", "cursor"), policyTools("info", "cursor")]);
    expect(info.verdict).toBe("fail");

    // The workflow expects gemini, the policy cursor.
    const apart = await run(expectGemini, policy, claude);
    expect(p01(apart)).toEqual(["warn no setup file for cursor"]);
    expect(apart.agentSetup.missing).toEqual(["cursor", "gemini"]);
    expect(setupMessages(apart)).toEqual([settingsTools("error", "gemini"), policyTools("warn", "cursor")]);
    expect(apart.verdict).toBe("fail");

    // AGENTS.md configures cursor: no P01 finding, and gemini stays the same error, as before CORE-1251.
    const agents = await run(expectGemini, policy, files("files-claude-agents.txt"));
    expect(p01(agents)).toEqual([]);
    expect(agents.agentSetup.missing).toEqual(["gemini"]);
    expect(setupMessages(agents)).toEqual([settingsTools("error", "gemini")]);
    expect(agents.verdict).toBe("fail");
  });

  it("a direct caller that does not say what the workflow required gets the settings level for every tool P01 does not flag", async () => {
    const { check } = await import("./text-coverage.js");
    const report = check({
      version: "0.1.0",
      coverage: { text: fixture("golden/coverage.info"), format: "lcov" },
      diff: { text: fixture("diff/empty.diff") },
      repoRoot: REPO_ROOT,
      threshold: null,
      repoFiles: files("files-claude.txt"),
      requireAgentSetup: true,
      expectAgentSetup: ["gemini", "cursor"],
      policy: appPolicy("policy-expect.json"),
    });
    expectValidReport(report);
    expect(setupMessages(report)).toEqual([settingsTools("error", "gemini"), policyTools("warn", "cursor")]);
    expect(report.verdict).toBe("fail");
  });

  it("applyPolicy reports the setup the layers required before the policy, never the policy's additions", async () => {
    const { applyPolicy, resolveInputs, parseConfig } = await import("@pharn-guard/core");
    const config = parseConfig(fixture(`${DIR}/ci.yml`));
    const raw: RawInputs = { coverageFile: "coverage/lcov.info", expectAgentSetup: ["codex"] };
    const resolved = resolveInputs(config, raw, TEXT);
    if (!resolved.ok) throw new Error("resolveInputs failed");
    const before = { require: true, expect: ["gemini", "codex"] };
    const document: PolicyDocument = { version: 1, setup: { require: true, expect: ["cursor"] } };
    const policies: ResolvedPolicy[] = [
      { source: "app", version: 4, document },
      { source: "file", version: null, path: "policy/org.json", document },
      { source: "none", version: null, document: null },
    ];
    for (const policy of policies) {
      const application = applyPolicy({ config, raw, resolved: resolved.inputs }, policy);
      expect(application.agentSetupBeforePolicy, policy.source).toEqual(before);
    }

    // With nothing required by the layers: require false, expect empty, whatever the policy adds.
    const bare = resolveInputs({}, { coverageFile: "coverage/lcov.info" }, TEXT);
    if (!bare.ok) throw new Error("resolveInputs failed");
    const application = applyPolicy({ config: {}, raw: {}, resolved: bare.inputs }, policies[0] as ResolvedPolicy);
    expect(application.inputs.requireAgentSetup).toBe(true);
    expect(application.agentSetupBeforePolicy).toEqual({ require: false, expect: [] });
  });
});
