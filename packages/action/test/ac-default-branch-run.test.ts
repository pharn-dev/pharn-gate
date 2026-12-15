import { gunzipSync } from "node:zlib";
import { buildUploadBundle, buildUploadMeta, type Report, VERSION } from "@pharn-guard/core";
import { describe, expect, it } from "vitest";
import { expectValidReport } from "../../core/test/schema.js";
import type { ActionContext, GitHubApi } from "../src/run.js";
import { harness } from "./harness.js";

// CORE-463 (L1.2): the contract of a run on the default branch, a `push` event, as a whole. run() is loaded inside each
// test body, like the other AC tests. The Action runs against the in-memory harness (a local git diff of the golden
// fixtures) with comments on, a GitHub API that records every call and answers none, and injected app deps: a fake
// fetch that records every request and answers the three upload calls, a fake OIDC token and a fixed clock. No network.
// Decisions (CORE-462): a `fail` verdict fails the step on push too (D1); a push with no previous commit reports
// DIFF_UNAVAILABLE and uploads the whole report (D3).

const APP = "https://pharn.dev";
/** A fake OIDC token, assembled at run time. */
const TOKEN = ["oidc", "PSH", "f00d", "4463"].join("-");
const NOW = new Date("2026-12-07T12:00:00.000Z");
const SIGNED = `https://${["bkt-q7z", "blob-store", "example"].join(".")}/o/acme/push-run.tgz?X-Sig=Kp4r9Qe1`;
const RUN_URL = `${APP}/acme/widgets/runs/9-1`;
const BEFORE = "a".repeat(40);
const PUSHED = "c".repeat(40);

const PUSH: ActionContext = {
  eventName: "push",
  sha: PUSHED,
  workflow: "ci",
  job: "check",
  runId: 9,
  runAttempt: 1,
  actor: "octocat",
  payload: { repository: { full_name: "acme/widgets", id: 42 }, before: BEFORE },
};
/** The first push of a branch, or a force push GitHub reports with a zero `before`. */
const FIRST_PUSH: ActionContext = { ...PUSH, payload: { ...PUSH.payload, before: "0".repeat(40) } };

/** A GitHub API whose every call is recorded by name and rejects: a push run has no pull request to read or comment on. */
function recordingApi(calls: string[]): GitHubApi {
  return new Proxy({} as GitHubApi, {
    get: (_target, name) =>
      typeof name !== "string" || name === "then"
        ? undefined
        : async () => {
            calls.push(name);
            throw new Error(`no GitHub API call is expected on push (${name})`);
          },
  });
}

interface FetchCall {
  method: string;
  url: string;
  body: unknown;
}

/** A fake app and storage that record every request and answer the upload-url, PUT and runs calls with success. */
function fakeApp() {
  const calls: FetchCall[] = [];
  const fetch = async (input: unknown, init?: RequestInit): Promise<Response> => {
    const url = input instanceof Request ? input.url : String(input);
    const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
    calls.push({ method, url, body: init?.body ?? null });
    if (method === "PUT" && url === SIGNED) return new Response(null, { status: 200 });
    const answer = (status: number, body: unknown) =>
      new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    if (method === "POST" && url === `${APP}/api/v1/runs/upload-url`) {
      const objectKey = "runs/acme/widgets/9-1.tar.gz";
      return answer(200, { uploadUrl: SIGNED, objectKey, maxBytes: 10_485_760, expiresAt: "2026-12-07T12:15:00Z" });
    }
    if (method === "POST" && url === `${APP}/api/v1/runs`) return answer(201, { url: RUN_URL });
    throw new TypeError("fetch failed");
  };
  return { fetch, calls };
}

async function pushRun(options: { context?: ActionContext; inputs?: Record<string, string> } = {}) {
  const { run } = await import("../src/run.js");
  const h = harness({
    context: options.context ?? PUSH,
    inputs: { threshold: "50", policy: "never", comment: "true", ...options.inputs },
  });
  const apiCalls: string[] = [];
  h.deps.api = recordingApi(apiCalls);
  const app = fakeApp();
  Object.assign(h.deps, {
    fetch: app.fetch,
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
  return { h, report, apiCalls, calls: app.calls };
}

/** `METHOD url` of every request, in order. */
const requests = (calls: FetchCall[]) => calls.map((c) => `${c.method} ${c.url}`);
const UPLOAD_REQUESTS = [`POST ${APP}/api/v1/runs/upload-url`, `PUT ${SIGNED}`, `POST ${APP}/api/v1/runs`];

/** The entries of a ustar archive: name and UTF-8 contents, in order, up to the first zero block. */
function untar(bytes: Uint8Array): Array<{ name: string; text: string }> {
  const entries: Array<{ name: string; text: string }> = [];
  let at = 0;
  while (at + 512 <= bytes.length) {
    const header = bytes.subarray(at, at + 512);
    if (header.every((b) => b === 0)) break;
    const name = Buffer.from(header.subarray(0, 100)).toString("latin1").replace(/\0+$/, "");
    const size = Number.parseInt(Buffer.from(header.subarray(124, 135)).toString("latin1"), 8);
    entries.push({ name, text: Buffer.from(bytes.subarray(at + 512, at + 512 + size)).toString("utf8") });
    at += 512 + Math.ceil(size / 512) * 512;
  }
  return entries;
}

/** The report.json text of the one PUT of a run. */
function uploadedReportText(calls: FetchCall[]): string {
  const puts = calls.filter((c) => c.method === "PUT");
  expect(puts).toHaveLength(1);
  const entry = untar(gunzipSync(puts[0]?.body as Uint8Array)).find((e) => e.name === "report.json");
  expect(entry, "report.json is in the bundle").toBeDefined();
  return entry?.text ?? "";
}

/** The JSON body of the runs request. */
function runsBody(calls: FetchCall[]): Record<string, unknown> {
  const runs = calls.find((c) => c.method === "POST" && c.url === `${APP}/api/v1/runs`);
  return JSON.parse(String(runs?.body)) as Record<string, unknown>;
}

const codes = (report: Report) => report.messages.map((m) => `${m.level} ${m.code}`);

// The first test of a file loads run() cold, which can take seconds on a loaded host.
describe("a run on the default branch (push)", { timeout: 120_000 }, () => {
  it("AC-1: a push run records meta.event push, prNumber null, the pushed commit as headSha and before as baseSha, and diffs against before", async () => {
    const { h, report } = await pushRun();
    expect(report.meta).toMatchObject({ event: "push", prNumber: null, headSha: PUSHED, baseSha: BEFORE });
    expect(h.gitCalls.find((a) => a[0] === "diff")?.at(-1)).toBe(`${BEFORE}...HEAD`);
    expect(report.verdict).toBe("pass");
    expect(h.failed).toEqual([]);
  });

  it("AC-2: with an OIDC token a push run makes the three upload calls, tells the app the push and its commits, and records meta.upload ok", async () => {
    const { h, report, calls } = await pushRun();
    expect(requests(calls)).toEqual(UPLOAD_REQUESTS);
    expect(runsBody(calls)).toMatchObject({ event: "push", prNumber: null, headSha: PUSHED, baseSha: BEFORE });
    expect(report.meta?.upload).toEqual({ status: "ok", runUrl: RUN_URL });
    expect(h.outputs["run-url"]).toBe(RUN_URL);
  });

  it("AC-3: a push run with comments on makes no GitHub API call: no comment, no accept-label read, no commits list", async () => {
    const { h, apiCalls } = await pushRun({ inputs: { "test-integrity": "block" } });
    expect(apiCalls).toEqual([]);
    expect(h.posted).toEqual([]);
    expect(h.summary).toHaveLength(1);
  });

  it("AC-4: a push run whose verdict is fail fails the step with the default fail-on-verdict", async () => {
    const { h, report } = await pushRun({ inputs: { threshold: "100" } });
    expect(report.verdict).toBe("fail");
    expect(codes(report)).toContain("error DIFF_COVERAGE_BELOW_THRESHOLD");
    expect(h.outputs.verdict).toBe("fail");
    expect(h.failed).toHaveLength(1);
    expect(h.failed[0]).toMatch(/^pharn-guard: /);
  });

  it("AC-5: with fail-on-verdict false, what the documented expression gives on push, the same fail report does not fail the step", async () => {
    const failing = await pushRun({ inputs: { threshold: "100" } });
    const reporting = await pushRun({ inputs: { threshold: "100", "fail-on-verdict": "false" } });
    expect(reporting.report).toEqual(failing.report);
    expect(reporting.h.outputs.verdict).toBe("fail");
    expect(reporting.h.failed).toEqual([]);
    expect(requests(reporting.calls)).toEqual(UPLOAD_REQUESTS);
  });

  it("AC-6: a push with no previous commit reports DIFF_UNAVAILABLE with meta.baseSha null, fails the step with a threshold, and uploads the whole schema-valid report", async () => {
    const { h, report, apiCalls, calls } = await pushRun({ context: FIRST_PUSH });
    expect(report.meta).toMatchObject({ event: "push", prNumber: null, headSha: PUSHED, baseSha: null });
    expect(codes(report)).toContain("error DIFF_UNAVAILABLE");
    expect(report.verdict).toBe("fail");
    expect(h.failed).toHaveLength(1);
    expect(h.gitCalls.filter((a) => a[0] === "diff")).toEqual([]);
    expect(apiCalls).toEqual([]);

    expect(requests(calls)).toEqual(UPLOAD_REQUESTS);
    expect(runsBody(calls)).toMatchObject({ event: "push", prNumber: null, headSha: PUSHED, baseSha: null });
    const text = uploadedReportText(calls);
    const meta = buildUploadMeta(report, { version: VERSION, createdAt: NOW.toISOString(), commentUrl: null });
    expect(meta, "the report carries run metadata").not.toBeNull();
    expect(text).toBe(buildUploadBundle(report, meta as NonNullable<typeof meta>).reportJson);
    const uploaded = JSON.parse(text) as Report;
    expectValidReport(uploaded);
    expect(codes(uploaded)).toContain("error DIFF_UNAVAILABLE");
    expect(uploaded.meta?.baseSha).toBeNull();
    expect(report.meta?.upload).toEqual({ status: "ok", runUrl: RUN_URL });
  });
});
