import { readFileSync } from "node:fs";
import type { Report } from "@pharn-guard/core";
import { describe, expect, it } from "vitest";
import { expectValidReport } from "../../core/test/schema.js";
import { harness } from "./harness.js";

// CORE-589: a removal of the stale accept label that fails is one fixed info line and never fails the step. run() is
// loaded inside each test body, and the fixtures under fixtures/accept-label/ are read there too: the AC tests are
// written before the removal exists, so nothing the build adds may run while the file loads. The pull request is a
// human one (one commit by its author); each failing removal is compared with the same run whose removal succeeds.

const ROOT = new URL("../../../", import.meta.url);
const read = (path: string) => readFileSync(new URL(path, ROOT), "utf8");
const acceptFixture = (name: string) => read(`fixtures/accept-label/${name}`);

const LABEL = "pharn/accepted";
const AUTHOR = { login: "octo-author", type: "User" };
const NOT_REMOVED = "accept label not removed: the request failed";
const FORBIDDEN = "Resource not accessible by integration";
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
    created_at: "2026-10-20T12:00:00Z",
  },
];

const httpError = (status: number, message: string) => Object.assign(new Error(message), { status });

/**
 * A `synchronize` run for pull request 7 with a push at 13:00, the label carried by the payload and the pull request:
 * `block.diff` is the first run of AC-5, `no-signal.diff` run (a) of AC-11. `removeError` makes the removal reject.
 */
async function removalRun(diffName: "block.diff" | "no-signal.diff", removeError?: unknown) {
  const { run } = await import("../src/run.js");
  const diff = acceptFixture(diffName);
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
        updated_at: "2026-10-20T13:00:00Z",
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
      if (removeError !== undefined) throw removeError;
    },
  } as typeof h.deps.api;
  await run(h.deps);
  const text = h.written[h.outputs["report-path"] ?? ""];
  if (text === undefined) throw new Error(`no report was written; failed: ${JSON.stringify(h.failed)}`);
  const report = JSON.parse(text) as Report;
  expectValidReport(report);
  return { h, report, removeCalls };
}

type RemovalRun = Awaited<ReturnType<typeof removalRun>>;

/** One removal, one fixed info line about its failure, no success line, nothing of the error, no warning about it. */
function expectFailedRemoval(name: string, failing: RemovalRun, succeeding: RemovalRun) {
  expect(failing.removeCalls, name).toEqual([[7, LABEL]]);
  expect(
    failing.h.infos.filter((line) => line === NOT_REMOVED),
    name,
  ).toHaveLength(1);
  expect(failing.h.infos, name).not.toContain("accept label removed: stale");
  for (const line of failing.h.infos.filter((l) => l.startsWith("accept label"))) {
    expect(line, name).not.toContain(FORBIDDEN);
    expect(line, name).not.toMatch(/\b40[34]\b/);
  }
  for (const line of [...failing.h.infos, ...failing.h.warnings, ...failing.h.failed]) {
    expect(line, name).not.toContain(FORBIDDEN);
    expect(line, name).not.toContain("fetch failed");
  }
  // No warning and no error about the removal: the same warnings and step result as the run whose removal succeeded.
  expect(failing.h.warnings, name).toEqual(succeeding.h.warnings);
  expect(failing.h.failed, name).toEqual(succeeding.h.failed);
}

describe("a removal of the stale accept label that fails", () => {
  it("AC-10: a 403, a 404 and a network error on a run with block findings log one fixed info line, keep the stale verdict and fail the step once", async () => {
    const succeeding = await removalRun("block.diff");
    const errors: Array<[string, unknown]> = [
      ["403", httpError(403, FORBIDDEN)],
      ["404", httpError(404, "Not Found")],
      ["network", new TypeError("fetch failed")],
    ];
    for (const [name, error] of errors) {
      const failing = await removalRun("block.diff", error);
      expectFailedRemoval(name, failing, succeeding);

      // The run ends as the first run of AC-5: ignored as stale, every block signal a block, the step failed once.
      const ignored = failing.report.messages.filter((m) => m.code === "TEST_INTEGRITY_ACCEPT_IGNORED");
      expect(ignored, name).toHaveLength(1);
      expect(ignored[0]?.text, name).toMatch(/commits were pushed after the label was applied/i);
      expect(failing.report.testIntegrity.signals.length, name).toBeGreaterThan(0);
      expect(
        failing.report.testIntegrity.signals.every((s) => s.severity === "block"),
        name,
      ).toBe(true);
      expect(failing.h.infos, name).toContain("accept label ignored: stale");
      expect(failing.h.failed, name).toHaveLength(1);
      expect(failing.report, name).toEqual(succeeding.report);
    }
  });

  it("AC-10: a 403 on a run with no block finding logs the same line, does not fail the step and writes the report of AC-11 run (a)", async () => {
    const succeeding = await removalRun("no-signal.diff");
    const failing = await removalRun("no-signal.diff", httpError(403, FORBIDDEN));
    expectFailedRemoval("403, no finding", failing, succeeding);
    expect(failing.h.failed).toEqual([]);
    expect(failing.report).toEqual(succeeding.report);
  });
});
