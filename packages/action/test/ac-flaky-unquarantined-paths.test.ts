import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import type { Report } from "@pharn-guard/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { expectValidReport } from "../../core/test/schema.js";
import { fixture, harness, WORKSPACE } from "./harness.js";

// flaky-unquarantined-failures (CORE-419), AC-3: fixtures/junit/failing.xml holds two failed tests, one of them on the
// quarantine list (fixtures/junit/quarantine-one.json, or the app's list). The CLI (`check --junit` with
// `--quarantine-file`, real Node deps over a temporary git repository) and the Action (`junit-paths`, a fake app's
// quarantine list, an upload) each write flaky.unquarantined with only the unlisted id, name it in the Flaky section's
// not-quarantined block, and the Action's uploaded report.json holds the same field. No real network.

const UNLISTED = "api.orders::cancels an order";
const LISTED = "api.users::creates a user";
const BLOCK = [
  "<details><summary>1 failed test not quarantined</summary>",
  "",
  `- \`${UNLISTED}\``,
  "",
  "</details>",
].join("\n");
const QUARANTINE_FILE = fileURLToPath(new URL("../../../fixtures/junit/quarantine-one.json", import.meta.url));

/** The report's flaky.unquarantined, read without assuming the key is declared on the report's type. */
function unquarantinedOf(report: Report): unknown {
  const flaky: { testCount: number; unquarantined?: unknown } | undefined = report.flaky;
  return flaky?.unquarantined;
}

/** The text of the Flaky section: from its heading up to the next heading or the end. */
function flakySection(md: string): string {
  const start = md.indexOf("### 🧫 Flaky");
  expect(start, "the markdown has a Flaky section").toBeGreaterThanOrEqual(0);
  const next = md.indexOf("\n### ", start + 1);
  return md.slice(start, next === -1 ? md.length : next);
}

function expectNamesUnlisted(md: string) {
  const section = flakySection(md);
  expect(section).toContain(BLOCK);
  const block = section.slice(section.indexOf(BLOCK), section.indexOf(BLOCK) + BLOCK.length);
  expect(block).not.toContain(LISTED);
}

// --- The CLI, with its real Node deps over a temporary git repository ---

let dir: string;

beforeAll(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "pharn-guard-flaky-unq-")));
  const sh = (...args: string[]) => execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim();
  sh("init", "-q", "-b", "main");
  sh("config", "user.email", "test@example.com");
  sh("config", "user.name", "test");
  sh("config", "commit.gpgsign", "false");
  mkdirSync(join(dir, "src"));
  writeFileSync(join(dir, "src/index.ts"), "export const a = 1;\n");
  sh("add", "-A");
  sh("commit", "-q", "-m", "base");
  sh("checkout", "-q", "-b", "feature");
  writeFileSync(join(dir, "src/index.ts"), "export const a = 1;\nexport const b = 2;\n");
  sh("add", "-A");
  sh("commit", "-q", "-m", "add b");
  mkdirSync(join(dir, "coverage"));
  writeFileSync(join(dir, "coverage/lcov.info"), `SF:${dir}/src/index.ts\nDA:1,1\nDA:2,1\nend_of_record\n`);
  mkdirSync(join(dir, "reports"));
  writeFileSync(join(dir, "reports/api.xml"), fixture("junit/failing.xml"));
});

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

async function cli(format: "json" | "md"): Promise<string> {
  const { main } = await import("../../cli/src/main.js");
  const { nodeDeps } = await import("../../cli/src/nodeDeps.js");
  const deps = nodeDeps(dir);
  let out = "";
  let err = "";
  deps.stdout = (text) => {
    out += text;
  };
  deps.stderr = (text) => {
    err += text;
  };
  const argv = ["check", "--base", "main", "--coverage", "coverage/lcov.info", "--junit", "reports/*.xml"];
  const code = await main([...argv, "--quarantine-file", QUARANTINE_FILE, "--format", format], deps as never);
  expect(code, err).not.toBe(2);
  return out;
}

// --- The Action, in the in-memory harness with a fake app (the junit-action.test.ts pattern) ---

const APP = "https://pharn.dev";
const TOKEN = ["oidc", "UNQ", "beef", "4190"].join("-");
const NOW = new Date("2026-12-09T12:00:00.000Z");
const SIGNED = `https://${["bkt-u4", "blob-store", "example"].join(".")}/o/acme/run.tgz?X-Sig=Q1w2`;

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

const ENVELOPE = {
  version: 7,
  etag: "sha256:a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90",
  updatedAt: "2026-12-09T10:00:00Z",
  policy: { version: 1 },
  quarantine: [LISTED],
  settings: { uploadJunit: true, redactMessages: true, messageMaxBytes: 2048 },
};

interface Call {
  url: string;
  method: string;
  body: unknown;
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

function fakeApp() {
  const calls: Call[] = [];
  const fetch = async (input: unknown, init?: RequestInit): Promise<Response> => {
    const call = { url: String(input), method: (init?.method ?? "GET").toUpperCase(), body: init?.body ?? null };
    calls.push(call);
    if (call.method === "PUT") return new Response(null, { status: 200 });
    const path = new URL(call.url).pathname;
    if (path === "/api/v1/policy") return json(200, ENVELOPE);
    if (path === "/api/v1/runs/upload-url") {
      return json(200, {
        uploadUrl: SIGNED,
        objectKey: "runs/acme/widgets/9-1.tar.gz",
        maxBytes: 31_457_280,
        expiresAt: "2026-12-09T12:15:00Z",
      });
    }
    if (path === "/api/v1/runs") return json(201, { url: `${APP}/acme/widgets/runs/9-1` });
    throw new TypeError("fetch failed");
  };
  return { fetch, calls };
}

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

/** A directory listing of the harness's files: each workspace path's directories and files. */
function listDirOf(files: Record<string, string>) {
  return async (path: string) => {
    const prefix = `${path.replace(/\/$/, "")}/`;
    const entries = new Map<string, "file" | "directory">();
    for (const file of Object.keys(files)) {
      if (!file.startsWith(prefix)) continue;
      const rest = file.slice(prefix.length);
      const slash = rest.indexOf("/");
      entries.set(slash === -1 ? rest : rest.slice(0, slash), slash === -1 ? "file" : "directory");
    }
    return entries.size === 0 ? null : [...entries].map(([name, kind]) => ({ name, kind }));
  };
}

describe("flaky.unquarantined through the CLI and the Action", { timeout: 120_000 }, () => {
  it("AC-3: the CLI's report and markdown, and the Action's report, job summary and uploaded report.json, hold only the unlisted failed test", async () => {
    // The CLI: check --junit with --quarantine-file, as JSON and as markdown.
    const cliReport = JSON.parse(await cli("json")) as Report;
    expectValidReport(cliReport);
    expect(unquarantinedOf(cliReport)).toEqual([UNLISTED]);
    expectNamesUnlisted(await cli("md"));

    // The Action: junit-paths, the app's quarantine list, and the upload.
    const { run } = await import("../src/run.js");
    const files = { [`${WORKSPACE}/reports/junit/api.xml`]: fixture("junit/failing.xml") };
    const h = harness({
      inputs: { policy: "auto", "junit-paths": "reports/**/*.xml" },
      files,
      context: META_CONTEXT as never,
    });
    h.deps.api = {
      ...h.deps.api,
      listPullRequestCommits: async () => ({ commits: [], hasNext: false }),
    } as typeof h.deps.api;
    const app = fakeApp();
    Object.assign(h.deps, {
      listDir: listDirOf({ [`${WORKSPACE}/coverage/lcov.info`]: fixture("golden/coverage.info"), ...files }),
      fetch: app.fetch,
      getIDToken: async () => TOKEN,
      setSecret: () => {},
      hasOidcEnv: true,
      now: () => NOW,
      sleep: async () => {},
    });
    await run(h.deps);
    const written = h.written[h.outputs["report-path"] ?? ""];
    expect(written, `the Action wrote no report; failed: ${JSON.stringify(h.failed)}`).toBeDefined();
    const actionReport = JSON.parse(written as string) as Report;
    expectValidReport(actionReport);
    expect(unquarantinedOf(actionReport)).toEqual([UNLISTED]);
    expectNamesUnlisted(h.summary[0] ?? "");

    const put = app.calls.find((c) => c.method === "PUT");
    expect(put, "the Action uploaded the run").toBeDefined();
    const entries = untar(gunzipSync(put?.body as Uint8Array));
    const uploaded = JSON.parse(entries.find((e) => e.name === "report.json")?.text ?? "") as Report;
    expect(unquarantinedOf(uploaded)).toEqual([UNLISTED]);
  });
});
