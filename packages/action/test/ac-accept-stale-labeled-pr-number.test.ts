import { readFileSync } from "node:fs";
import type { Report } from "@pharn-guard/core";
import { describe, expect, it } from "vitest";
import { expectValidReport } from "../../core/test/schema.js";
import { harness } from "./harness.js";

// CORE-589: a run the accept label itself started (payload `action` `labeled`) and a `pr-number` run know no push time;
// only a force push after the sign-off makes the label stale there. run() is loaded inside each test body, and the
// fixtures under fixtures/accept-label/ are read there too: the AC tests are written before the force-push rule exists,
// so nothing the build adds may run while the file loads. The pull request is a human one (one commit by its author).

const ROOT = new URL("../../../", import.meta.url);
const read = (path: string) => readFileSync(new URL(path, ROOT), "utf8");
const acceptFixture = (name: string) => read(`fixtures/accept-label/${name}`);

const LABEL = "pharn/accepted";
const AUTHOR = { login: "octo-author", type: "User" };
const BASE_SHA = "1111111111111111111111111111111111111111";
const HEAD_SHA = "2222222222222222222222222222222222222222";
type Page = { events: unknown; hasNext: boolean };
type Kind = "labeled" | "pr-number";

/** An earlier `bug` label by the author, the accept label applied by Reviewer-1 at noon, and a force push if given. */
function events(forcePushedAt?: string): unknown[] {
  const list: unknown[] = [
    {
      id: 1001,
      event: "labeled",
      actor: { login: AUTHOR.login, type: "User" },
      label: { name: "bug", color: "d73a4a" },
      created_at: "2026-10-20T09:00:00Z",
    },
    {
      id: 1002,
      event: "labeled",
      actor: { login: "Reviewer-1", type: "User" },
      label: { name: LABEL, color: "0e8a16" },
      created_at: "2026-10-20T12:00:00Z",
    },
  ];
  if (forcePushedAt !== undefined) {
    list.push({ id: 1003, event: "head_ref_force_pushed", actor: AUTHOR, created_at: forcePushedAt });
  }
  return list;
}

function contextFor(kind: Kind) {
  if (kind === "labeled") {
    return {
      eventName: "pull_request",
      sha: "merge000",
      payload: {
        action: "labeled",
        label: { name: LABEL },
        pull_request: {
          number: 7,
          base: { sha: BASE_SHA },
          head: { sha: HEAD_SHA },
          user: AUTHOR,
          labels: [{ name: LABEL, color: "0e8a16" }],
          commits: 1,
          updated_at: "2026-10-20T12:00:05Z",
        },
      },
    };
  }
  return {
    eventName: "workflow_run",
    sha: "4444444444444444444444444444444444444444",
    ref: "refs/heads/main",
    repo: { owner: "octo", repo: "demo" },
    issue: { owner: "octo", repo: "demo" },
    payload: { workflow_run: { id: 99, event: "pull_request", head_sha: HEAD_SHA } },
  };
}

/** One Action run: pull request 7 on a `labeled` pull_request run, pull request 42 in pr-number mode. */
async function labelRun(kind: Kind, forcePushedAt?: string) {
  const { run } = await import("../src/run.js");
  const diff = acceptFixture("block.diff");
  const files = acceptFixture("files.txt").trim().split("\n");
  const list = events(forcePushedAt);
  const prNumberInputs = { "pr-number": "42", "head-sha": HEAD_SHA, "github-token": "test-token" };
  const h = harness({
    inputs: { "test-integrity": "block", ...(kind === "pr-number" ? prNumberInputs : {}) },
    lsFiles: files,
    context: contextFor(kind) as never,
  });
  const removeCalls: Array<[number, string]> = [];
  const git = h.deps.git;
  h.deps.git = async (args) => (args[0] === "diff" ? diff : git(args));
  h.deps.api = {
    ...h.deps.api,
    async compareDiff(basehead: string) {
      h.apiCalls.push(`compare ${basehead}`);
      return diff;
    },
    async getPullRequest(pullNumber: number) {
      h.apiCalls.push(`pull ${pullNumber}`);
      return { baseSha: BASE_SHA, headSha: HEAD_SHA };
    },
    async listTree(sha: string) {
      h.apiCalls.push(`tree ${sha}`);
      return { paths: files, truncated: false };
    },
    async getPullRequestSignoff(_pullNumber: number) {
      return { author: AUTHOR, labels: [{ name: LABEL, color: "0e8a16" }], commits: 1 };
    },
    async listIssueEvents(_issueNumber: number, page: number): Promise<Page> {
      return { events: list.slice((page - 1) * 100, page * 100), hasNext: list.length > page * 100 };
    },
    async listPullRequestCommits(_pullNumber: number, page: number) {
      const commit = {
        sha: "1".repeat(40),
        commit: { message: "Refactor the parser\n" },
        author: { login: AUTHOR.login },
        committer: { login: AUTHOR.login },
      };
      return { commits: page === 1 ? [commit] : [], hasNext: false };
    },
    async removeLabel(issueNumber: number, name: string) {
      removeCalls.push([issueNumber, name]);
    },
  } as typeof h.deps.api;
  await run(h.deps);
  const text = h.written[h.outputs["report-path"] ?? ""];
  if (text === undefined) throw new Error(`no report was written; failed: ${JSON.stringify(h.failed)}`);
  const report = JSON.parse(text) as Report;
  expectValidReport(report);
  return { h, report, removeCalls };
}

type LabelRun = Awaited<ReturnType<typeof labelRun>>;

function expectHonoured(name: string, { h, report, removeCalls }: LabelRun) {
  expect(report.testIntegrity.signals.length, name).toBeGreaterThan(0);
  expect(
    report.testIntegrity.signals.every((s) => s.severity === "warn"),
    name,
  ).toBe(true);
  expect(report.testIntegrity.accepted, name).toEqual({ label: LABEL, by: "Reviewer-1" });
  expect(h.failed, name).toEqual([]);
  expect(removeCalls, name).toEqual([]);
}

function expectStale(name: string, pullNumber: number, { h, report, removeCalls }: LabelRun) {
  expect(report.testIntegrity.signals.length, name).toBeGreaterThan(0);
  expect(
    report.testIntegrity.signals.every((s) => s.severity === "block"),
    name,
  ).toBe(true);
  expect(h.failed, name).toHaveLength(1);
  const ignored = report.messages.filter((m) => m.code === "TEST_INTEGRITY_ACCEPT_IGNORED");
  expect(ignored, name).toHaveLength(1);
  expect(report.testIntegrity.accepted ?? null, name).toBeNull();
  expect(h.infos, name).toContain("accept label ignored: stale");
  expect(removeCalls, name).toEqual([[pullNumber, LABEL]]);
}

describe("the accept label on runs that know no push time", () => {
  it("AC-8: a run the label started honours it, and the same run with a later force push ignores it as stale and removes it", async () => {
    const labeled = await labelRun("labeled");
    const forcePushed = await labelRun("labeled", "2026-10-20T12:30:00Z");
    expectHonoured("(a) labeled run", labeled);
    expectStale("(b) labeled run, force push at 12:30", 7, forcePushed);
  });

  it("AC-8: a pr-number run on workflow_run ignores the label after a later force push and removes it, and honours it after an earlier one", async () => {
    const later = await labelRun("pr-number", "2026-10-20T12:30:00Z");
    const earlier = await labelRun("pr-number", "2026-10-20T11:30:00Z");
    expectHonoured("(d) pr-number run, force push at 11:30", earlier);
    expectStale("(c) pr-number run, force push at 12:30", 42, later);
  });
});
