import { readFileSync } from "node:fs";
import { Ajv2020 } from "ajv/dist/2020.js";
import { describe, expect, it } from "vitest";
import type { InputErrorText, RawInputs } from "../src/inputs.js";
import type { PolicyApplication } from "../src/policy/apply.js";
import type { ResolvedPolicy } from "../src/policy/resolved.js";
import type { Report } from "../src/report.js";
import { fixture } from "./helpers.js";
import { expectValidReport } from "./schema.js";

// CORE-410: examples/policy-strict.json is the documented strict policy the README quick start and
// docs/checks/test-integrity.md link to. It must stay a valid policy v1 document, the real parser must accept it, and
// applied as a `file:` policy it must raise TI06, TI07, TI12 and TI17 (and PI02, PI03) to block. The fixture under
// fixtures/policy-strict/ weakens one matcher (TI06 only): without the policy, mode block warns; with it, the check fails.

const ROOT = new URL("../../../", import.meta.url);
const EXAMPLE_PATH = "examples/policy-strict.json";
const RAISED_TI = ["TI06", "TI07", "TI12", "TI17"] as const;
const RAISED_PI = ["PI02", "PI03"] as const;
const REPO_ROOT = "/home/runner/work/demo/demo";
const DIR = "policy-strict";
const TEXT: InputErrorText = {
  coverageFormat: () => "unsupported coverage format",
  threshold: "threshold",
  exclude: "exclude",
  coverageRoot: "coverage root",
  noCoverageFile: "no coverage file",
};

function readRepo(path: string): string {
  return readFileSync(new URL(path, ROOT), "utf8");
}

async function strictPolicy(): Promise<ResolvedPolicy> {
  const { parsePolicyJson } = await import("../src/policy/parse.js");
  const parsed = parsePolicyJson(readRepo(EXAMPLE_PATH));
  expect(parsed.ok, JSON.stringify(parsed.ok ? [] : parsed.errors)).toBe(true);
  if (!parsed.ok) throw new Error("the strict example policy did not parse");
  return { source: "file", version: null, path: EXAMPLE_PATH, document: parsed.policy };
}

/** check() on the fixture in mode block, with the policy (if any) applied through applyPolicy(). */
async function run(policy: ResolvedPolicy | undefined): Promise<{ report: Report; application: PolicyApplication }> {
  const core = { ...(await import("@pharn-guard/core")), check: (await import("./text-coverage.js")).check };
  const raw: RawInputs = { coverageFile: "coverage/lcov.info", testIntegrity: "block" };
  const resolved = core.resolveInputs({}, raw, TEXT);
  expect(resolved.ok).toBe(true);
  // Narrows the type only: the expect above has already failed the test when resolveInputs did not succeed.
  if (!resolved.ok) throw new Error("resolveInputs failed");
  const application: PolicyApplication =
    policy === undefined
      ? { inputs: resolved.inputs, ignored: [] }
      : core.applyPolicy({ config: {}, raw, resolved: resolved.inputs }, policy);
  const report = core.check({
    version: "0.1.0",
    coverage: { text: fixture(`${DIR}/coverage.info`), format: "lcov" },
    diff: { text: fixture(`${DIR}/pr.diff`) },
    repoRoot: REPO_ROOT,
    threshold: application.inputs.threshold ?? null,
    repoFiles: fixture(`${DIR}/files.txt`).trim().split("\n"),
    testSources: JSON.parse(fixture(`${DIR}/sources.json`)),
    ...(application.inputs.testIntegrityMode === undefined
      ? {}
      : { testIntegrityMode: application.inputs.testIntegrityMode }),
    ...(policy === undefined
      ? {}
      : { policy, policyIgnored: application.ignored, signalOverrides: application.signalOverrides }),
  });
  expectValidReport(report);
  return { report, application };
}

const severities = (report: Report, id: string) =>
  report.testIntegrity.signals.filter((s) => s.id === id).map((s) => s.severity);

describe("examples/policy-strict.json", () => {
  it("validates against schema/policy.v1.json", () => {
    const schema = JSON.parse(readRepo("schema/policy.v1.json")) as object;
    const validate = new Ajv2020({ strict: true, allErrors: true }).compile(schema);
    const valid = validate(JSON.parse(readRepo(EXAMPLE_PATH)));
    expect(validate.errors ?? []).toEqual([]);
    expect(valid).toBe(true);
  });

  it("the policy parser reads TI06, TI07, TI12 and TI17 (and PI02, PI03) at block, in mode block", async () => {
    const policy = await strictPolicy();
    expect(policy.document?.test_integrity?.mode).toBe("block");
    for (const id of RAISED_TI) expect(policy.document?.test_integrity?.signals?.[id], id).toBe("block");
    for (const id of RAISED_PI) expect(policy.document?.injection?.signals?.[id], id).toBe("block");

    const { injectionSettingsOf } = await import("../src/injection/policy.js");
    const injection = injectionSettingsOf(policy);
    for (const id of RAISED_PI) expect(injection.severities[id], id).toBe("block");
    expect(injection.ignored).toEqual([]);
  });

  it("applied as a file: policy, it raises the four signals to block and turns a TI06 warning into a failed check", async () => {
    const without = await run(undefined);
    expect(severities(without.report, "TI06")).toEqual(["warn"]);
    expect(without.report.verdict).not.toBe("fail");

    const policy = await strictPolicy();
    const strict = await run(policy);
    expect(strict.application.ignored).toEqual([]);
    expect(strict.application.signalOverrides?.kind).toBe("raise");
    for (const id of RAISED_TI) expect(strict.application.signalOverrides?.severities[id], id).toBe("block");
    expect(strict.report.testIntegrity.mode).toBe("block");
    expect(severities(strict.report, "TI06")).toEqual(["block"]);
    expect(strict.report.testIntegrity.verdict).toBe("fail");
    expect(strict.report.verdict).toBe("fail");
  });
});
