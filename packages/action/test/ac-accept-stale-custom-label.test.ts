import { readFileSync } from "node:fs";
import type { Report } from "@pharn-guard/core";
import { describe, expect, it } from "vitest";
import { expectValidReport } from "../../core/test/schema.js";
import { harness } from "./harness.js";

// CORE-589: the removal of a stale accept label names the configured label, never the spelling GitHub returns. run() is
// loaded inside each test body, and the fixtures under fixtures/accept-label/ and fixtures/policy-api/ are read there
// too: the AC tests are written before the removal exists, so nothing the build adds may run while the file loads. The
// app policy is served by the fake fetch, as in ac-policy3-accept-label.test.ts; the pull request is a human one (one
// commit by its author), so no agent-PR rule applies.

const ROOT = new URL("../../../", import.meta.url);
const read = (path: string) => readFileSync(new URL(path, ROOT), "utf8");
const acceptFixture = (name: string) => read(`fixtures/accept-label/${name}`);

const CONFIGURED = "team/tests-ok";
const GITHUB_SPELLING = "Team/Tests-OK";
const AUTHOR = { login: "octo-author", type: "User" };
const NOW = new Date("2026-10-26T12:00:00.000Z");
const TOKEN = "tok-SECRET-123"; // gitleaks:allow (a fake OIDC token)
type Page = { events: unknown; hasNext: boolean };

/** An earlier `bug` label by the author, then the label, spelled as GitHub returns it, applied by Reviewer-1 at noon. */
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
    label: { name: GITHUB_SPELLING, color: "0e8a16" },
    created_at: "2026-10-20T12:00:00Z",
  },
];

/** The first run of AC-5 (a push at 13:00), with these inputs and, when given, an app policy envelope. */
async function staleRun(inputs: Record<string, string>, envelope?: unknown) {
  const { run } = await import("../src/run.js");
  const diff = acceptFixture("block.diff");
  const labels = [{ name: GITHUB_SPELLING, color: "0e8a16" }];
  const context = {
    eventName: "pull_request",
    sha: "merge000",
    payload: {
      action: "synchronize",
      repository: { full_name: "acme/widgets", id: 42 },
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
    inputs: { "test-integrity": "block", upload: "never", ...inputs },
    lsFiles: acceptFixture("files.txt").trim().split("\n"),
    context: context as never,
  });
  const removeCalls: Array<[number, string]> = [];
  const fetched: string[] = [];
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
  Object.assign(h.deps, {
    fetch: async (input: unknown) => {
      fetched.push(String(input instanceof Request ? input.url : input));
      if (envelope === undefined) throw new Error("no fetch was expected");
      return new Response(JSON.stringify(envelope), { status: 200, headers: { "content-type": "application/json" } });
    },
    getIDToken: async () => TOKEN,
    setSecret: () => {},
    hasOidcEnv: envelope !== undefined,
    now: () => NOW,
    sleep: async () => {},
  });
  await run(h.deps);
  const text = h.written[h.outputs["report-path"] ?? ""];
  if (text === undefined) throw new Error(`no report was written; failed: ${JSON.stringify(h.failed)}`);
  const report = JSON.parse(text) as Report;
  return { h, report, removeCalls, fetched };
}

describe("the removal names the configured accept label", () => {
  it("AC-6: a stale label configured as team/tests-ok, through the input or an app policy, is removed as team/tests-ok while GitHub spells it Team/Tests-OK", async () => {
    const document = { version: 1, test_integrity: { accept_label: CONFIGURED } };
    const envelope = { ...JSON.parse(read("fixtures/policy-api/envelope-valid.json")), policy: document };
    const runs = {
      input: await staleRun({ "accept-label": CONFIGURED, policy: "never" }),
      "app policy": await staleRun({ "accept-label": "pharn/accepted", policy: "auto" }, envelope),
    };
    expect(runs["app policy"].fetched).toHaveLength(1);

    for (const [name, { h, report, removeCalls }] of Object.entries(runs)) {
      // Ignored as stale: every block signal stays a block and the step fails.
      const ignored = report.messages.filter((m) => m.code === "TEST_INTEGRITY_ACCEPT_IGNORED");
      expect(ignored, name).toHaveLength(1);
      expect(ignored[0]?.text, name).toMatch(/commits were pushed after the label was applied/i);
      expect(report.testIntegrity.signals.length, name).toBeGreaterThan(0);
      expect(
        report.testIntegrity.signals.every((s) => s.severity === "block"),
        name,
      ).toBe(true);
      expect(report.testIntegrity.accepted ?? null, name).toBeNull();
      expect(h.failed, name).toHaveLength(1);

      // Exactly one removal, for pull request 7, naming the configured label and never GitHub's spelling.
      expect(removeCalls, name).toEqual([[7, CONFIGURED]]);
      expect(removeCalls.map(([, label]) => label).includes(GITHUB_SPELLING), name).toBe(false);
      expectValidReport(report);
    }
  });
});
