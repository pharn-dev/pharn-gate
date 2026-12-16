import { readFileSync } from "node:fs";
import type { Report } from "@pharn-guard/core";
import { describe, expect, it } from "vitest";
import { expectValidReport } from "../../core/test/schema.js";
import { harness } from "./harness.js";

// CORE-448: a 429 from pharn.dev names its `code` in the job log when it is one of the app's two limits
// (`workspace_daily_budget_exhausted`, `run_scope_limit_reached`), with one more line that says what it means. The
// per-repository `rate_limited`, an unknown or a missing code keeps the old reason `<step>:rate-limited`. The comment and
// the report are unchanged (status `failed`), and the check is not affected. The Action runs against the in-memory
// harness with a fake fetch; no real network.

const ROOT = new URL("../../../", import.meta.url);
const read = (path: string) => readFileSync(new URL(path, ROOT), "utf8");

const APP = "https://pharn.dev";
/** A fake OIDC token, assembled at run time. */
const TOKEN = ["oidc", "REF", "f00d", "4430"].join("-");
const NOW = new Date("2026-11-29T12:00:00.000Z");
const SIGNED = `https://${["bkt-q7z", "blob-store", "example"].join(".")}/o/acme/zz91-run.tgz?X-Sig=Kp4r9Qe1`;
const UPLOAD_URL_OK = {
  uploadUrl: SIGNED,
  objectKey: "runs/acme/widgets/9-1.tar.gz",
  maxBytes: 10_485_760,
  expiresAt: "2026-11-29T12:15:00Z",
};

const META_CONTEXT = {
  eventName: "pull_request",
  sha: "merge000",
  workflow: "ci",
  job: "check",
  runId: 9,
  runAttempt: 1,
  actor: "octocat",
  payload: {
    repository: { full_name: "acme/widgets", id: 42 },
    pull_request: { number: 7, base: { sha: "a".repeat(40) }, head: { sha: "b".repeat(40) } },
  },
};

type Answer = () => Response;
interface Answers {
  uploadUrl?: Answer;
  runs?: Answer;
  policy?: Answer;
}

const json =
  (status: number, body: unknown): Answer =>
  () =>
    new Response(typeof body === "string" ? body : JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });

/** An answer read from fixtures/upload/responses/<name>: `{ status, headers, body }`. */
function fromFixture(name: string): Answer {
  const f = JSON.parse(read(`fixtures/upload/responses/${name}`)) as {
    status: number;
    headers?: Record<string, string>;
    body: string;
  };
  return () => new Response(f.body, { status: f.status, headers: f.headers ?? {} });
}

function fakeFetch(answers: Answers) {
  return async (input: unknown, init?: RequestInit): Promise<Response> => {
    const method = (init?.method ?? "GET").toUpperCase();
    if (method === "PUT") return new Response(null, { status: 200 });
    const url = new URL(String(input));
    if (url.origin !== APP) throw new TypeError("fetch failed");
    if (url.pathname === "/api/v1/policy") return (answers.policy ?? json(404, { code: "installation_not_found" }))();
    if (url.pathname === "/api/v1/runs/upload-url") return (answers.uploadUrl ?? json(200, UPLOAD_URL_OK))();
    if (url.pathname === "/api/v1/runs") return (answers.runs ?? json(201, { url: `${APP}/acme/runs/1` }))();
    throw new TypeError("fetch failed");
  };
}

async function uploadRun(answers: Answers, inputs: Record<string, string> = {}) {
  const { run } = await import("../src/run.js");
  const h = harness({
    inputs: { threshold: "50", policy: "never", ...inputs },
    context: META_CONTEXT as never,
  });
  h.deps.api = {
    ...h.deps.api,
    listPullRequestCommits: async () => ({ commits: [], hasNext: false }),
  } as typeof h.deps.api;
  Object.assign(h.deps, {
    fetch: fakeFetch(answers),
    getIDToken: async () => TOKEN,
    setSecret: () => {},
    hasOidcEnv: true,
    now: () => NOW,
    sleep: async () => {},
  });
  await run(h.deps);
  const text = h.written[h.outputs["report-path"] ?? ""];
  if (text === undefined) throw new Error(`no report.json was written; failed: ${JSON.stringify(h.failed)}`);
  const report = JSON.parse(text) as Report;
  expectValidReport(report);
  const comment = h.comments.at(-1)?.body ?? "";
  return { h, report, comment };
}

const failedLine = (warnings: readonly string[]) =>
  warnings.filter((w) => w.startsWith("pharn-guard: the run was not uploaded to pharn.dev (failed: "));

// The first test of a file loads run() cold, which can take seconds on a loaded host.
describe("an upload refused by a limit (CORE-448)", { timeout: 120_000 }, () => {
  it("names workspace_daily_budget_exhausted in the log and says what it means; the check and the comment are unaffected", async () => {
    const { h, report, comment } = await uploadRun({
      runs: fromFixture("runs-429-workspace-daily-budget-exhausted.json"),
    });

    expect(failedLine(h.warnings)).toEqual([
      "pharn-guard: the run was not uploaded to pharn.dev (failed: runs:workspace_daily_budget_exhausted, request id req-fixture-0429); the check is not affected",
    ]);
    expect(h.infos).toContain(
      "pharn-guard: pharn.dev refused the run with workspace_daily_budget_exhausted: the workspace stored its daily upload budget on pharn.dev; uploads resume after midnight UTC",
    );
    expect(report.meta?.upload).toEqual({ status: "failed" });
    expect(comment).not.toContain("The run was not uploaded to pharn.dev:");
    expect(h.failed).toEqual([]);
  });

  it("names run_scope_limit_reached in the log and says what it means", async () => {
    const { h } = await uploadRun({ runs: json(429, { code: "run_scope_limit_reached" }) });

    expect(failedLine(h.warnings)[0]).toContain("(failed: runs:run_scope_limit_reached");
    expect(h.infos).toContain(
      "pharn-guard: pharn.dev refused the run with run_scope_limit_reached: this workflow run already uploaded the most jobs pharn.dev records for one run",
    );
  });

  it("keeps the old reason, and explains nothing, for rate_limited, an unknown, a missing or an unreadable code", async () => {
    for (const answer of [
      json(429, { code: "rate_limited" }),
      json(429, { code: "something_new" }),
      json(429, {}),
      json(429, "not json"),
      () => new Response(null, { status: 429 }),
      () =>
        new Response(JSON.stringify({ code: "workspace_daily_budget_exhausted" }), {
          status: 429,
          headers: { "content-type": "text/plain" },
        }),
    ]) {
      const { h } = await uploadRun({ runs: answer });
      expect(failedLine(h.warnings)[0]).toContain("(failed: runs:rate-limited");
      expect(h.infos.some((i) => i.includes("refused the run with"))).toBe(false);
    }
  });

  it("names a limit code on the upload-url step too", async () => {
    const { h } = await uploadRun({ uploadUrl: json(429, { code: "workspace_daily_budget_exhausted" }) });
    expect(failedLine(h.warnings)[0]).toContain("(failed: upload-url:workspace_daily_budget_exhausted");
  });

  it("never puts other text from the answer into the log", async () => {
    const { h } = await uploadRun({
      runs: json(429, { code: "workspace_daily_budget_exhausted", detail: "SECRET-DETAIL-0429" }),
    });
    expect([...h.warnings, ...h.infos].join("\n")).not.toContain("SECRET-DETAIL-0429");
  });
});
