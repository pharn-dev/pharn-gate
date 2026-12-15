import { readFileSync } from "node:fs";
import type { Report } from "@pharn-guard/core";
import { describe, expect, it } from "vitest";
import { expectValidReport } from "../../core/test/schema.js";
import { harness } from "./harness.js";

// readme-merge-gate-no-id-token-2 (CORE-417): the README quick start and the example workflows grant no
// `id-token: write`, so the runner sets neither ACTIONS_ID_TOKEN_REQUEST_URL nor ACTIONS_ID_TOKEN_REQUEST_TOKEN. This
// runs the Action with the quick start's inputs and the OIDC deps index.ts builds in that case, and shows that no
// request is made to pharn.dev (or anywhere else) and no token is requested. run() is loaded inside the test body.

const APP = "https://pharn.dev";
const NOW = new Date("2026-12-09T12:00:00.000Z");
/** The info line app-client.ts logs when the org policy has no OIDC token to use. */
const POLICY_NO_TOKEN_LINE =
  "pharn-guard: no OIDC token is available for the org policy; grant the job `permissions: id-token: write` to use it";
/** UPLOAD_NO_TOKEN_LINE from upload.ts. */
const UPLOAD_NO_TOKEN_LINE = "pharn-guard: the run is not uploaded to pharn.dev: no OIDC token is available";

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

/** The quick start's inputs; `policy` and `upload` are left unset so their defaults (`auto`) apply. */
const QUICK_START_INPUTS = {
  "coverage-file": "coverage/lcov.info",
  threshold: "80",
  "test-integrity": "block",
};

const respond = (status: number, body: unknown): Response =>
  new Response(body === null ? null : JSON.stringify(body), {
    status,
    headers: body === null ? {} : { "content-type": "application/json" },
  });

async function quickStartRun(hasOidcEnv: boolean) {
  const { run } = await import("../src/run.js");
  const h = harness({ inputs: QUICK_START_INPUTS, context: META_CONTEXT as never });
  h.deps.api = {
    ...h.deps.api,
    listPullRequestCommits: async () => ({ commits: [], hasNext: false }),
  } as typeof h.deps.api;
  const urls: string[] = [];
  const tokenCalls: unknown[] = [];
  const fetch = async (input: unknown, init?: RequestInit): Promise<Response> => {
    const request = input instanceof Request ? input : undefined;
    const url = request ? request.url : String(input);
    const method = (init?.method ?? request?.method ?? "GET").toUpperCase();
    urls.push(`${method} ${url}`);
    if (method === "GET" && url.startsWith(`${APP}/api/v1/policy`)) return respond(404, null);
    throw new TypeError("fetch failed");
  };
  Object.assign(h.deps, {
    fetch,
    getIDToken: async (audience?: string) => {
      tokenCalls.push(audience);
      return ["oidc", "RUN", "f00d", "4417"].join("-");
    },
    setSecret: () => {},
    hasOidcEnv,
    now: () => NOW,
    sleep: async () => {},
  });
  await run(h.deps);
  const text = h.written[h.outputs["report-path"] ?? ""];
  if (text === undefined) throw new Error(`no report.json was written; failed: ${JSON.stringify(h.failed)}`);
  const report = JSON.parse(text) as Report;
  expectValidReport(report);
  return { h, report, urls, tokenCalls };
}

// The first test of a file loads run() cold, which can take seconds on a loaded host.
describe("a first run with the quick start's workflow", { timeout: 60_000 }, () => {
  it("index.ts sets hasOidcEnv from the two OIDC request variables the runner sets only for id-token: write", () => {
    const source = readFileSync(new URL("../src/index.ts", import.meta.url), "utf8");
    const expression =
      "hasOidcEnv: Boolean(process.env.ACTIONS_ID_TOKEN_REQUEST_URL) && Boolean(process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN),";
    expect(source.split(expression), "index.ts holds the one hasOidcEnv expression").toHaveLength(2);
  });

  it("makes no request at all and no token request, skips the upload and names the missing token only in info lines", async () => {
    const r = await quickStartRun(false);
    expect(r.urls, "no fetch to pharn.dev, a registry or anywhere else").toEqual([]);
    expect(r.tokenCalls).toEqual([]);
    const policyMessages = r.report.messages.filter(
      (m) => m.code.startsWith("POLICY_") && (m.level === "warn" || m.level === "error"),
    );
    expect(policyMessages, "no POLICY_ warning or error").toEqual([]);
    expect(r.report.meta?.upload).toEqual({ status: "skipped" });
    const tokenLines = r.h.infos.filter((line) => line.includes("OIDC token") || line.includes("pharn.dev"));
    expect(tokenLines.sort()).toEqual([POLICY_NO_TOKEN_LINE, UPLOAD_NO_TOKEN_LINE].sort());
  });

  it("control: with the OIDC env and the same deps a request to the pharn.dev origin does appear", async () => {
    const r = await quickStartRun(true);
    expect(r.tokenCalls.length, "the token is requested").toBeGreaterThan(0);
    expect(
      r.urls.some((entry) => entry.split(" ")[1]?.startsWith(`${APP}/`)),
      `a request to ${APP}: ${JSON.stringify(r.urls)}`,
    ).toBe(true);
  });
});
