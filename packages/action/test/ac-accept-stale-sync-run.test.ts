import { readFileSync } from "node:fs";
import type { Report } from "@pharn-guard/core";
import { describe, expect, it } from "vitest";
import { expectValidReport } from "../../core/test/schema.js";
import { harness } from "./harness.js";

// CORE-589: on a `synchronize` run the accept label counts only when it was applied after the push, and the Action
// removes a stale label. run() is loaded inside each test body, and the fixtures under fixtures/accept-label/ are read
// there too: the AC tests are written before the push rule exists, so nothing the build adds may run while the file
// loads. The fake GitHub API serves the pull request's author and labels (getPullRequestSignoff), its issue events in
// pages (listIssueEvents), its commits (listPullRequestCommits, one human commit, so it is no agent PR), and records
// every label removal (removeLabel).

const ROOT = new URL("../../../", import.meta.url);
const read = (path: string) => readFileSync(new URL(path, ROOT), "utf8");
const acceptFixture = (name: string) => read(`fixtures/accept-label/${name}`);

const LABEL = "pharn/accepted";
const AUTHOR = { login: "octo-author", type: "User" };
const LABELLED_AT = "2026-10-20T12:00:00Z";
type Page = { events: unknown; hasNext: boolean };

/** An earlier `bug` label by the author, then the accept label applied by Reviewer-1 at noon. */
const EVENTS: unknown[] = [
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
    created_at: LABELLED_AT,
  },
];

/** One `pull_request` run for pull request 7 whose payload has `action` `synchronize` and this `updated_at`. */
async function syncRun(updatedAt: string) {
  const { run } = await import("../src/run.js");
  const diff = acceptFixture("block.diff");
  const labels = [{ name: LABEL, color: "0e8a16" }];
  const context = {
    eventName: "pull_request",
    sha: "merge000",
    payload: {
      action: "synchronize",
      pull_request: {
        number: 7,
        base: { sha: "a".repeat(40) },
        head: { sha: "b".repeat(40) },
        user: AUTHOR,
        labels,
        commits: 1,
        updated_at: updatedAt,
      },
    },
  };
  const h = harness({
    inputs: { "test-integrity": "block" },
    lsFiles: acceptFixture("files.txt").trim().split("\n"),
    context: context as never,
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
    async getPullRequestSignoff(_pullNumber: number) {
      return { author: AUTHOR, labels, commits: 1 };
    },
    async listIssueEvents(_issueNumber: number, page: number): Promise<Page> {
      return { events: EVENTS.slice((page - 1) * 100, page * 100), hasNext: EVENTS.length > page * 100 };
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
  return { h, report, removeCalls };
}

const codes = (report: Report, code: string) => report.messages.filter((m) => m.code === code);
const severities = (report: Report) => report.testIntegrity.signals.map((s) => s.severity);

describe("the accept label on a synchronize run", () => {
  it("AC-5: a push at or after the labeling event ignores the label as stale and removes it; a re-run after a later sign-off honours it", async () => {
    for (const updatedAt of ["2026-10-20T13:00:00Z", "2026-10-20T12:00:00Z"]) {
      const { h, report, removeCalls } = await syncRun(updatedAt);

      // Every block signal stays a block and the step fails.
      expect(severities(report).length, updatedAt).toBeGreaterThan(0);
      expect(
        severities(report).every((s) => s === "block"),
        updatedAt,
      ).toBe(true);
      expect(report.verdict, updatedAt).toBe("fail");
      expect(h.failed, updatedAt).toHaveLength(1);

      // One ignored message that says commits were pushed after the label and names no login; nothing accepted.
      const ignored = codes(report, "TEST_INTEGRITY_ACCEPT_IGNORED");
      expect(ignored, updatedAt).toHaveLength(1);
      expect(ignored[0]?.level, updatedAt).toBe("warn");
      expect(ignored[0]?.text, updatedAt).toMatch(/commits were pushed after the label was applied/i);
      expect(ignored[0]?.text, updatedAt).not.toContain("Reviewer-1");
      expect(ignored[0]?.text.toLowerCase(), updatedAt).not.toContain("octo-author");
      expect(codes(report, "TEST_INTEGRITY_ACCEPTED"), updatedAt).toEqual([]);
      expect(report.testIntegrity.accepted ?? null, updatedAt).toBeNull();

      // The two info lines, and exactly one removal of the default label from pull request 7.
      expect(h.infos, updatedAt).toContain("accept label ignored: stale");
      expect(h.infos, updatedAt).toContain("accept label removed: stale");
      expect(removeCalls, updatedAt).toEqual([[7, LABEL]]);
      expectValidReport(report);
    }

    // A re-run of the push's job after a later sign-off: the label is newer than the push and counts.
    const rerun = await syncRun("2026-10-20T11:00:00Z");
    expect(severities(rerun.report).length).toBeGreaterThan(0);
    expect(severities(rerun.report).every((s) => s === "warn")).toBe(true);
    expect(rerun.report.testIntegrity.accepted).toEqual({ label: LABEL, by: "Reviewer-1" });
    expect(rerun.h.failed).toEqual([]);
    expect(rerun.removeCalls).toEqual([]);
    expectValidReport(rerun.report);
  });
});
