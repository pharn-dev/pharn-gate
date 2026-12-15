import { readFileSync } from "node:fs";
import type { Report } from "@pharn-guard/core";
import { describe, expect, it } from "vitest";
import { expectValidReport } from "../../core/test/schema.js";
import { harness } from "./harness.js";

// CORE-589: on a `synchronize` run, a push time or an event time that cannot be read ignores the accept label as
// `unreadable` and never removes it; a label the author applied stays `author`. run() is loaded inside each test body,
// and the fixtures under fixtures/accept-label/ are read there too: the AC tests are written before the push rule
// exists, so nothing the build adds may run while the file loads. The pull request is a human one (one commit by its
// author).

const ROOT = new URL("../../../", import.meta.url);
const read = (path: string) => readFileSync(new URL(path, ROOT), "utf8");
const acceptFixture = (name: string) => read(`fixtures/accept-label/${name}`);

const LABEL = "pharn/accepted";
const AUTHOR = { login: "octo-author", type: "User" };
const PUSHED_AT = "2026-10-20T13:00:00Z";
const NOT_SET = Symbol("not set");
type Page = { events: unknown; hasNext: boolean };

interface Case {
  /** The payload's `pull_request.updated_at`; NOT_SET leaves it out. */
  updatedAt: unknown;
  /** The newest labeling event's `created_at`; NOT_SET leaves it out. */
  labelledAt?: unknown;
  /** Who applied the label (default Reviewer-1). */
  labelledBy?: string;
  /** One more event, `head_ref_force_pushed` with no `created_at`. */
  forcePushWithoutTime?: boolean;
}

function eventsFor(c: Case): unknown[] {
  const labelled: Record<string, unknown> = {
    id: 1002,
    event: "labeled",
    actor: { login: c.labelledBy ?? "Reviewer-1", type: "User" },
    label: { name: LABEL, color: "0e8a16" },
  };
  const labelledAt = "labelledAt" in c ? c.labelledAt : "2026-10-20T12:00:00Z";
  if (labelledAt !== NOT_SET) labelled.created_at = labelledAt;
  const list: unknown[] = [
    {
      id: 1001,
      event: "labeled",
      actor: { login: AUTHOR.login, type: "User" },
      label: { name: "bug", color: "d73a4a" },
      created_at: "2026-10-20T09:00:00Z",
    },
    labelled,
  ];
  if (c.forcePushWithoutTime) list.push({ id: 1003, event: "head_ref_force_pushed", actor: AUTHOR });
  return list;
}

/** The first run of AC-5 (pull request 7, `synchronize`, block findings), changed as the case says. */
async function failClosedRun(c: Case) {
  const { run } = await import("../src/run.js");
  const diff = acceptFixture("block.diff");
  const labels = [{ name: LABEL, color: "0e8a16" }];
  const list = eventsFor(c);
  const pullRequest: Record<string, unknown> = {
    number: 7,
    base: { sha: "a".repeat(40) },
    head: { sha: "b".repeat(40) },
    user: AUTHOR,
    labels,
    commits: 1,
  };
  if (c.updatedAt !== NOT_SET) pullRequest.updated_at = c.updatedAt;
  const context = {
    eventName: "pull_request",
    sha: "merge000",
    payload: { action: "synchronize", pull_request: pullRequest },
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
  return { h, report, removeCalls };
}

/** Ignored for `reason`: every block stands, the step fails, one ignored message, nothing accepted, nothing removed. */
async function expectIgnored(name: string, c: Case, reason: "unreadable" | "author", says: RegExp) {
  const { h, report, removeCalls } = await failClosedRun(c);
  expect(report.testIntegrity.signals.length, name).toBeGreaterThan(0);
  expect(
    report.testIntegrity.signals.every((s) => s.severity === "block"),
    name,
  ).toBe(true);
  expect(h.failed, name).toHaveLength(1);
  const ignored = report.messages.filter((m) => m.code === "TEST_INTEGRITY_ACCEPT_IGNORED");
  expect(ignored, name).toHaveLength(1);
  expect(ignored[0]?.text, name).toMatch(says);
  expect(report.testIntegrity.accepted ?? null, name).toBeNull();
  expect(h.infos, name).toContain(`accept label ignored: ${reason}`);
  expect(removeCalls, name).toEqual([]);
  expect(
    h.infos.filter((line) => line.startsWith("accept label removed")),
    name,
  ).toEqual([]);
  expectValidReport(report);
}

const NOT_READ = /could not be read/i;

describe("a synchronize run that cannot read a time the push rule needs fails closed", () => {
  it("AC-9: (a) a payload with no `pull_request.updated_at` ignores the label as unreadable and removes nothing", async () => {
    await expectIgnored("(a)", { updatedAt: NOT_SET }, "unreadable", NOT_READ);
  });

  it("AC-9: (b) `updated_at` `soon` ignores the label as unreadable and removes nothing", async () => {
    await expectIgnored("(b)", { updatedAt: "soon" }, "unreadable", NOT_READ);
  });

  it("AC-9: (c) `updated_at` the number 0 ignores the label as unreadable and removes nothing", async () => {
    await expectIgnored("(c)", { updatedAt: 0 }, "unreadable", NOT_READ);
  });

  it("AC-9: (d) a newest labeling event with no `created_at` ignores the label as unreadable and removes nothing", async () => {
    await expectIgnored("(d)", { updatedAt: PUSHED_AT, labelledAt: NOT_SET }, "unreadable", NOT_READ);
  });

  it("AC-9: (e) a newest labeling event whose `created_at` is `yesterday` ignores the label as unreadable and removes nothing", async () => {
    await expectIgnored("(e)", { updatedAt: PUSHED_AT, labelledAt: "yesterday" }, "unreadable", NOT_READ);
  });

  it("AC-9: (f) a force-push event with no `created_at` ignores the label as unreadable, and (g) a label the author applied stays `author`; neither removes it", async () => {
    await expectIgnored("(f)", { updatedAt: PUSHED_AT, forcePushWithoutTime: true }, "unreadable", NOT_READ);
    await expectIgnored("(g)", { updatedAt: PUSHED_AT, labelledBy: AUTHOR.login }, "author", /author/i);
  });
});
