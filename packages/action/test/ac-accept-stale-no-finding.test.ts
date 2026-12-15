import { readFileSync } from "node:fs";
import type { Report } from "@pharn-guard/core";
import { describe, expect, it } from "vitest";
import { expectValidReport } from "../../core/test/schema.js";
import { harness } from "./harness.js";

// CORE-589: a `synchronize` run in test-integrity block looks at the accept label also with no block finding, and
// removes it when it is stale, so a stale label never survives to a later run; it asks nothing when the pull request
// does not carry the label. run() is loaded inside each test body, and the fixtures under fixtures/accept-label/ and
// fixtures/policy-api/ are read there too: the AC tests are written before that path exists, so nothing the build adds
// may run while the file loads. The app policy is served by the fake fetch, as in ac-policy3-accept-label.test.ts; the
// pull request is a human one (one commit by its author), so no agent-PR rule applies.

const ROOT = new URL("../../../", import.meta.url);
const read = (path: string) => readFileSync(new URL(path, ROOT), "utf8");
const acceptFixture = (name: string) => read(`fixtures/accept-label/${name}`);

const LABEL = "pharn/accepted";
const AUTHOR = { login: "octo-author", type: "User" };
const NOW = new Date("2026-10-26T12:00:00.000Z");
const TOKEN = "tok-SECRET-123"; // gitleaks:allow (a fake OIDC token)
const CARRIED = [{ name: LABEL, color: "0e8a16" }];
const OTHER = [{ name: "bug", color: "d73a4a" }];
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

interface SweepOptions {
  diff?: string;
  mode?: "block" | "warn";
  action?: string;
  updatedAt?: string;
  /** The payload's `pull_request.labels` (default: holds the label). */
  payloadLabels?: unknown;
  /** The labels the pull request read returns (default: holds the label). */
  prLabels?: unknown;
  /** An app policy whose `test_integrity.mode` is block. */
  policyBlock?: boolean;
}

/** One `pull_request` run for pull request 7 that Reviewer-1 labelled at noon; a push at 13:00 unless told. */
async function sweepRun(options: SweepOptions = {}) {
  const { run } = await import("../src/run.js");
  const diff = acceptFixture(options.diff ?? "no-signal.diff");
  const context = {
    eventName: "pull_request",
    sha: "merge000",
    payload: {
      action: options.action ?? "synchronize",
      repository: { full_name: "acme/widgets", id: 42 },
      pull_request: {
        number: 7,
        base: { sha: "a".repeat(40) },
        head: { sha: "b".repeat(40) },
        user: AUTHOR,
        labels: options.payloadLabels ?? CARRIED,
        commits: 1,
        updated_at: options.updatedAt ?? "2026-10-20T13:00:00Z",
      },
    },
  };
  const envelope = options.policyBlock
    ? {
        ...JSON.parse(read("fixtures/policy-api/envelope-valid.json")),
        policy: { version: 1, test_integrity: { mode: "block" } },
      }
    : undefined;
  const h = harness({
    inputs: {
      "test-integrity": options.mode ?? "block",
      upload: "never",
      policy: envelope === undefined ? "never" : "auto",
    },
    lsFiles: acceptFixture("files.txt").trim().split("\n"),
    context: context as never,
  });
  const signoffCalls: number[] = [];
  const eventCalls: Array<[number, number]> = [];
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
    async getPullRequestSignoff(pullNumber: number) {
      signoffCalls.push(pullNumber);
      return { author: AUTHOR, labels: options.prLabels ?? CARRIED, commits: 1 };
    },
    async listIssueEvents(issueNumber: number, page: number): Promise<Page> {
      eventCalls.push([issueNumber, page]);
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
  expectValidReport(report);
  return { h, report, signoffCalls, eventCalls, removeCalls, fetched };
}

type SweepRun = Awaited<ReturnType<typeof sweepRun>>;

/** The stale label was removed and nothing about it reached the report or failed the step. */
function expectSwept(name: string, { h, report, removeCalls }: SweepRun) {
  expect(report.testIntegrity.mode, name).toBe("block");
  expect(removeCalls, name).toEqual([[7, LABEL]]);
  expect(h.infos, name).toContain("accept label removed: stale");
  expect(h.failed, name).toEqual([]);
  const accepts = report.messages.filter((m) => m.code.startsWith("TEST_INTEGRITY_ACCEPT"));
  expect(accepts, name).toEqual([]);
  expect(report.testIntegrity.accepted ?? null, name).toBeNull();
}

/** Nothing was asked about the label: no pull request read, no events, no removal. */
function expectNothingAsked(name: string, { signoffCalls, eventCalls, removeCalls }: SweepRun) {
  expect(signoffCalls, name).toEqual([]);
  expect(eventCalls, name).toEqual([]);
  expect(removeCalls, name).toEqual([]);
}

describe("a synchronize run in test-integrity block with no block finding", () => {
  it("AC-11: (a) removes the stale label with the verdict of (b); (b) a payload without the label, (c) mode warn and (g) a labeled run ask nothing; (d) an earlier push removes nothing", async () => {
    const a = await sweepRun();
    const b = await sweepRun({ payloadLabels: OTHER });
    const c = await sweepRun({ mode: "warn" });
    const d = await sweepRun({ updatedAt: "2026-10-20T11:00:00Z" });
    const g = await sweepRun({ action: "labeled" });

    expectSwept("(a)", a);
    expect(a.report.verdict, "(a)").toBe(b.report.verdict);

    expectNothingAsked("(b)", b);
    expectNothingAsked("(c)", c);
    expectNothingAsked("(g)", g);
    for (const [name, r] of [
      ["(b)", b],
      ["(c)", c],
      ["(g)", g],
    ] as const) {
      expect(r.h.failed, name).toEqual([]);
      expect(r.report.testIntegrity.accepted ?? null, name).toBeNull();
    }

    expect(d.removeCalls, "(d)").toEqual([]);
    expect(d.report.verdict, "(d)").toBe(b.report.verdict);
    expect(d.h.failed, "(d)").toEqual([]);
  });

  it("AC-11: (f) mode block from an app policy over the input warn removes the stale label as (a) does; (e) block findings on a pull request without the label ask for no events and remove nothing", async () => {
    const f = await sweepRun({ mode: "warn", policyBlock: true });
    expect(f.fetched, "(f)").toHaveLength(1);
    expect(f.report.testIntegrity.source, "(f)").not.toBe("input");
    expectSwept("(f)", f);

    const e = await sweepRun({ diff: "block.diff", payloadLabels: OTHER, prLabels: OTHER });
    expect(e.eventCalls, "(e)").toEqual([]);
    expect(e.removeCalls, "(e)").toEqual([]);
    expect(e.report.testIntegrity.signals.length, "(e)").toBeGreaterThan(0);
    expect(
      e.report.testIntegrity.signals.every((s) => s.severity === "block"),
      "(e)",
    ).toBe(true);
    expect(e.h.failed, "(e)").toHaveLength(1);
  });
});
