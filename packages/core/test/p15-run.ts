import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import type { InputErrorText, RawInputs } from "../src/inputs.js";
import { resolveInputs } from "../src/inputs.js";
import type { PolicyFileBase } from "../src/policy/agents.js";
import { applyPolicy } from "../src/policy/apply.js";
import type { ResolvedPolicy } from "../src/policy/resolved.js";
import type { PolicyDocument } from "../src/policy/types.js";
import type { Message, Report, ReportPolicyViolation } from "../src/report.js";
import { FIXTURES, fixture } from "./helpers.js";
import { expectValidReport } from "./schema.js";
import { check, type TextCheckInput } from "./text-coverage.js";

// Policy rule P15 (a fix pull request must change a test that exercises what it changes): one check() run of a case
// under fixtures/policy-rules/p15/, with a policy and the incident ids the pull request names, its report validated
// against schema/report.v2.json. Each case is a diff (change.diff), the tracked files (files.txt) and the touched test
// files' text at the merge base and at HEAD (base/ and head/, each file stored as <path>.txt). Shared by ac-p15-*.

export const REPO_ROOT = "/home/runner/work/demo/demo";
export const POLICY_PATH = ".pharn/policy.json";

function sideFiles(dir: string): Array<{ path: string; text: string }> {
  let names: string[];
  try {
    names = readdirSync(dir, { recursive: true, encoding: "utf8" });
  } catch (error) {
    if ((error as { code?: string }).code === "ENOENT") return [];
    throw error;
  }
  return names
    .map((name) => name.split("\\").join("/"))
    .filter((name) => name.endsWith(".txt") && statSync(join(dir, name)).isFile())
    .map((name) => ({ path: name.slice(0, -".txt".length), text: readFileSync(join(dir, name), "utf8") }))
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

/** A policy document read from fixtures/policy-rules/p15/. */
export const p15Policy = (name: string): PolicyDocument =>
  JSON.parse(fixture(`policy-rules/p15/${name}`)) as PolicyDocument;

/** An app policy with the given document. */
export const appPolicy = (document: PolicyDocument): ResolvedPolicy => ({
  source: "app",
  version: 3,
  fetchedAt: "2026-12-16T12:00:00.000Z",
  document,
});
/** A `file:` policy at POLICY_PATH with the given document. */
export const filePolicy = (document: PolicyDocument): ResolvedPolicy => ({
  source: "file",
  version: null,
  path: POLICY_PATH,
  document,
});

export interface P15Run {
  /** A case directory under fixtures/policy-rules/p15/. */
  case: string;
  /** The policy before `applyPolicy`; absent runs with no policy. */
  policy?: ResolvedPolicy;
  /** The `file:` policy's merge-base copy, united by `applyPolicy` as the adapters do. */
  base?: PolicyFileBase;
  /** The incident ids the pull request names; absent names none. */
  fixes?: string[];
  /** Extra check() input. */
  extra?: Partial<TextCheckInput>;
}

const TEXT: InputErrorText = {
  coverageFormat: () => "unsupported coverage format",
  threshold: "threshold",
  exclude: "exclude",
  coverageRoot: "coverage root",
  noCoverageFile: "no coverage file",
};

/** The check() input of a run, with the policy applied as the CLI and the Action apply it. */
export function p15Input(options: P15Run): TextCheckInput {
  const root = `${FIXTURES}policy-rules/p15/${options.case}/`;
  const input: TextCheckInput = {
    version: "0.1.0",
    coverage: { missingFile: "coverage/lcov.info" },
    diff: { text: fixture(`policy-rules/p15/${options.case}/change.diff`) },
    repoRoot: REPO_ROOT,
    threshold: null,
    repoFiles: fixture(`policy-rules/p15/${options.case}/files.txt`).trim().split("\n"),
    testSources: {
      base: { files: sideFiles(`${root}base`), dropped: [] },
      head: { files: sideFiles(`${root}head`), dropped: [] },
    },
    ...(options.fixes === undefined ? {} : { fixes: options.fixes }),
    ...options.extra,
  };
  if (options.policy === undefined) return input;
  const raw: RawInputs = { coverageFile: "coverage/lcov.info" };
  const resolved = resolveInputs({}, raw, TEXT);
  if (!resolved.ok) throw new Error("resolveInputs failed");
  const application = applyPolicy({ config: {}, raw, resolved: resolved.inputs }, options.policy, options.base);
  return {
    ...input,
    policy: application.policy ?? options.policy,
    policyIgnored: application.ignored,
    ...(options.base === undefined ? {} : { policyFileBase: options.base }),
  };
}

export function runP15(options: P15Run): Report {
  const report = check(p15Input(options));
  expectValidReport(report);
  return report;
}

/** The P15 violations of a report, without their fix hints. */
export const p15 = (report: Report): Array<Omit<ReportPolicyViolation, "fix">> =>
  (report.policy?.violations ?? []).filter((v) => v.id === "P15").map(({ fix: _fix, ...violation }) => violation);
/** The POLICY_P15 messages of a report. */
export const p15Messages = (report: Report): Message[] => report.messages.filter((m) => m.code === "POLICY_P15");
/** The settings POLICY_OVERRIDE_IGNORED names. */
export const ignoredText = (report: Report): string =>
  report.messages
    .filter((m) => m.code === "POLICY_OVERRIDE_IGNORED")
    .map((m) => m.text)
    .join("\n");
