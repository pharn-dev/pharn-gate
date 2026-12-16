import type { Report } from "@pharn-guard/core";
import { describe, expect, it } from "vitest";
import { expectValidReport } from "../../core/test/schema.js";
import { fixture, harness, WORKSPACE } from "./harness.js";

// CORE-470 (L3.3): the Action passes the incident ids it reads for `meta.fixes` to check() as `fixes`, so policy rule
// P15 judges a pull request that names an incident, and only such a one. The harness's golden diff changes source files
// and its git answers no object read, so P15 has something to judge either way. run() is loaded inside each test body.

const POLICY = JSON.stringify({ version: 1, policy: { rules: { P15: "block" } } });
const commit = (i: number, message: string) => ({
  sha: String(i).padStart(40, "0"),
  commit: { message },
  author: { login: "octocat" },
  committer: { login: "octocat" },
});
const context = (eventName: string) => ({
  eventName,
  sha: "c".repeat(40),
  workflow: "ci",
  job: "check",
  runId: 9,
  runAttempt: 1,
  actor: "octocat",
  payload: {
    repository: { full_name: "acme/widgets", id: 42 },
    pull_request: {
      number: 7,
      base: { sha: "a".repeat(40) },
      head: { sha: "b".repeat(40) },
      user: { login: "octocat", type: "User" },
      labels: [],
      commits: 1,
    },
  },
});

async function runAction(message: string, eventName = "pull_request") {
  const { run } = await import("../src/run.js");
  const h = harness({
    inputs: { threshold: "0", policy: "file:policy.json", upload: "never" },
    files: { [`${WORKSPACE}/policy.json`]: POLICY },
    lsFiles: [...fixture("golden/files.txt").trim().split("\n"), "policy.json"],
    context: context(eventName) as never,
  });
  // The harness reads files from a map; the policy file's own lstat answers from it too.
  const lstat = h.deps.lstat;
  h.deps.lstat = async (path) =>
    path === `${WORKSPACE}/policy.json` ? { kind: "file", size: POLICY.length } : lstat(path);
  h.deps.api = {
    ...h.deps.api,
    async listPullRequestCommits(_pullNumber: number, page: number) {
      return { commits: page === 1 ? [commit(1, message)] : [], hasNext: false };
    },
  } as typeof h.deps.api;
  await run(h.deps);
  const text = h.written[h.outputs["report-path"] ?? ""];
  if (text === undefined) throw new Error(`no report.json was written; failed: ${JSON.stringify(h.failed)}`);
  const report = JSON.parse(text) as Report;
  expectValidReport(report);
  return { h, report };
}

const p15 = (report: Report) => (report.policy?.violations ?? []).filter((v) => v.id === "P15");

describe("action: rule P15 reads the incidents the pull request names", { timeout: 120_000 }, () => {
  it("a pull request that names an incident is judged; the same one without the trailer is not", async () => {
    const fix = await runAction("Fix the cart total\n\nPharn-Incident: INC-ZQ15\n");
    expect(fix.report.meta?.fixes).toEqual(["INC-ZQ15"]);
    expect(p15(fix.report).length).toBeGreaterThan(0);
    // P15 ships at warn only: the policy's block applies as warn.
    expect(p15(fix.report).every((v) => v.severity === "warn")).toBe(true);
    expect(fix.report.messages.some((m) => m.code === "POLICY_P15" && m.level === "warn")).toBe(true);
    // The id is in meta.fixes only: not in a violation, a message, the comment or the summary.
    const { meta: _meta, ...rest } = fix.report;
    expect(JSON.stringify(rest)).not.toContain("INC-ZQ15");
    expect(fix.h.posted.join("\n")).not.toContain("INC-ZQ15");
    expect(fix.h.summary.join("\n")).not.toContain("INC-ZQ15");

    const plain = await runAction("Fix the cart total\n");
    expect(plain.report.meta?.fixes).toBeUndefined();
    expect(p15(plain.report)).toEqual([]);
    expect(plain.report.messages.some((m) => m.code === "POLICY_P15")).toBe(false);
  });
});
