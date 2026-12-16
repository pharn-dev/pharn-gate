import { readFileSync } from "node:fs";
import type { Report } from "@pharn-guard/core";
import { describe, expect, it } from "vitest";
import { expectValidReport } from "../../core/test/schema.js";
import { harness } from "./harness.js";

// CORE-443: a 403 from pharn.dev names its `code` in the job log and, for the three refusals the app stores
// (`repo_not_enabled`, `repo_over_plan_limit`, `installation_suspended`), explains it in the comment's footer with a link
// to the workspace's repository list, or pharn.dev when the answer names none. An unknown or missing code keeps the old
// reason `<step>:repo_not_in_installation`. The Action runs against the in-memory harness with a fake fetch; no real
// network.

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
const HINT = "Install the Pharn GitHub App for org policy, history and flaky detection.";
const REPOS = `${APP}/acme-team/repos`;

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
describe("a refused upload (CORE-443)", { timeout: 120_000 }, () => {
  it("names repo_not_enabled in the log and explains it in the comment's footer with the workspace's repository list", async () => {
    const { h, report, comment } = await uploadRun({ runs: fromFixture("runs-403-repo-not-enabled.json") });

    expect(failedLine(h.warnings)).toEqual([
      "pharn-guard: the run was not uploaded to pharn.dev (failed: runs:repo_not_enabled, request id req-fixture-0403); the check is not affected",
    ]);
    expect(h.infos).toContain(
      `pharn-guard: pharn.dev refused the run with repo_not_enabled: this repository is not checked by Pharn; turn it on at ${REPOS}`,
    );
    expect(comment).toContain(
      `The run was not uploaded to pharn.dev: this repository is not checked by Pharn (\`repo_not_enabled\`). [Turn it on in the workspace's repository list](${REPOS}).`,
    );
    expect(comment).not.toContain(HINT);
    // The report carries the status only; the check is not affected.
    expect(report.meta?.upload).toEqual({ status: "failed" });
    expect(h.failed).toEqual([]);
  });

  it("names repo_over_plan_limit and installation_suspended, and links pharn.dev when the answer names no list", async () => {
    const over = await uploadRun({ runs: json(403, { code: "repo_over_plan_limit", url: REPOS }) });
    expect(failedLine(over.h.warnings)[0]).toContain("(failed: runs:repo_over_plan_limit");
    expect(over.comment).toContain(
      `this repository is over the workspace plan's repository limit (\`repo_over_plan_limit\`). [Open the workspace's repository list](${REPOS}).`,
    );

    const suspended = await uploadRun({ uploadUrl: fromFixture("upload-url-403-installation-suspended.json") });
    expect(failedLine(suspended.h.warnings)[0]).toContain("(failed: upload-url:installation_suspended");
    expect(suspended.h.infos).toContain(
      `pharn-guard: pharn.dev refused the run with installation_suspended: the Pharn GitHub App installation is suspended; see ${APP}/`,
    );
    expect(suspended.comment).toContain(
      `the Pharn GitHub App installation is suspended (\`installation_suspended\`). [Open pharn.dev](${APP}/).`,
    );
  });

  it("a suspended installation is not told to install the App, though the policy request answered 404", async () => {
    const { comment } = await uploadRun(
      {
        policy: json(404, { code: "installation_not_found" }),
        uploadUrl: json(403, { code: "installation_suspended", url: REPOS }),
      },
      { policy: "auto" },
    );
    expect(comment).toContain("(`installation_suspended`)");
    expect(comment).not.toContain(HINT);
  });

  it("never links a url that is not the app's repository list", async () => {
    for (const url of [
      "https://evil.example/acme-team/repos",
      `${APP}/acme-team/repos?x=1`,
      `${APP}/acme-team/repos#top`,
      `${APP}/acme-team/settings`,
      `${APP}/a b/repos`,
      `http://pharn.dev/acme-team/repos`,
      `${APP}/acme)[x](https://evil.example/repos`,
      7,
    ]) {
      const { h, comment } = await uploadRun({ runs: json(403, { code: "repo_not_enabled", url }) });
      expect(comment, String(url)).toContain(`(\`repo_not_enabled\`). [Open pharn.dev](${APP}/).`);
      expect(h.infos.join("\n")).not.toContain("evil.example");
    }
  });

  it("keeps the old reason, and explains nothing, for an unknown or missing code", async () => {
    for (const answer of [
      json(403, { code: "something_new" }),
      json(403, {}),
      json(403, "not json"),
      () => new Response(null, { status: 403 }),
    ]) {
      const { h, comment } = await uploadRun({ runs: answer });
      expect(failedLine(h.warnings)[0]).toContain("(failed: runs:repo_not_in_installation");
      expect(h.infos.some((i) => i.includes("refused the run with"))).toBe(false);
      expect(comment).not.toContain("The run was not uploaded to pharn.dev:");
    }
  });

  it("names the other known 403 codes in the reason without a footer line", async () => {
    const { h, comment } = await uploadRun({ runs: json(403, { code: "object_key_mismatch" }) });
    expect(failedLine(h.warnings)[0]).toContain("(failed: runs:object_key_mismatch");
    expect(comment).not.toContain("The run was not uploaded to pharn.dev:");
  });
});
