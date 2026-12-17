import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Report } from "@pharn-guard/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sideFiles } from "../../core/test/dependencies-helpers.js";
import { expectValidReport } from "../../core/test/schema.js";
import { runGit, runGitBatch } from "../../node-io/src/io.js";
import { harness, PR_CONTEXT } from "./harness.js";

// CORE-1248 in the Action: a real temporary repository commits fixtures/dependencies/lookups-private-transitive as a base
// and a head commit. The change declares directly `corp-utils` (npm) and `corp-pyutils` (PyPI), which the lockfiles
// already install, unchanged, from the private host npm.corp.example, and adds the public `left-pad` and `idna`. The
// registry is a fake that records every request and answers 404 to all of them: only the public names may be asked.

const CASE = new URL("../../../fixtures/dependencies/lookups-private-transitive/", import.meta.url).pathname;
const HOST = "npm.corp.example";

let dir: string;
let baseSha: string;
let headSha: string;

function commitSide(side: "base" | "head", date: string) {
  for (const file of sideFiles(`${CASE}${side}`)) {
    mkdirSync(dirname(join(dir, file.path)), { recursive: true });
    writeFileSync(join(dir, file.path), file.text);
  }
  const env = { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date };
  execFileSync("git", ["add", "-A"], { cwd: dir });
  execFileSync("git", ["commit", "-q", "-m", side], { cwd: dir, env });
  return execFileSync("git", ["rev-parse", "HEAD"], { cwd: dir, encoding: "utf8" }).trim();
}

beforeAll(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "pharn-guard-deps-private-")));
  const sh = (...args: string[]) => execFileSync("git", args, { cwd: dir, encoding: "utf8" });
  sh("init", "-q", "-b", "main");
  sh("config", "user.email", "test@example.com");
  sh("config", "user.name", "test");
  sh("config", "commit.gpgsign", "false");
  baseSha = commitSide("base", "2026-11-01T00:00:00Z");
  headSha = commitSide("head", "2026-11-08T00:00:00Z");
});

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

async function actionRun(inputs: Record<string, string>) {
  const { run } = await import("../src/run.js");
  const h = harness({
    context: {
      ...PR_CONTEXT,
      sha: headSha,
      payload: { pull_request: { number: 7, base: { sha: baseSha }, head: { sha: headSha } } },
    } as never,
    inputs: { policy: "never", upload: "never", comment: "false", dependencies: "lookup", ...inputs },
  });
  const calls: string[] = [];
  Object.assign(h.deps, {
    git: (args: string[]) => runGit(dir, args),
    gitBatch: (args: string[], input: string) => runGitBatch(dir, args, input),
    fetch: async (url: string) => {
      calls.push(url);
      return new Response(JSON.stringify({ error: "Not found" }), { status: 404 });
    },
  });
  await run(h.deps);
  const text = h.written[h.outputs["report-path"] ?? ""];
  if (text === undefined) throw new Error(`no report was written; failed: ${JSON.stringify(h.failed)}`);
  const report = JSON.parse(text) as Report;
  expectValidReport(report);
  return { h, report, calls, text };
}

describe("action: a private transitive package that becomes a direct dependency (CORE-1248)", {
  timeout: 120_000,
}, () => {
  for (const [label, inputs] of [
    ["with the private host allowed", { "dependency-allowed-hosts": HOST }],
    ["without an allow-list", {}],
  ] as const) {
    it(`never sends the private names to a public registry, ${label}`, async () => {
      const { h, report, calls, text } = await actionRun(inputs);
      expect([...calls].sort()).toEqual(["https://pypi.org/pypi/idna/json", "https://registry.npmjs.org/left-pad"]);
      expect(calls.some((url) => url.includes("corp") || url.includes(HOST))).toBe(false);
      expect(report.dependencies?.lookups).toBe("done");
      expect(report.dependencies?.signals.map((s) => [s.id, s.name])).toEqual([
        ["D01", "left-pad"],
        ["D01", "idna"],
      ]);
      expect(text).not.toContain(HOST);
      expect(text).not.toContain("corp-utils");
      expect(text).not.toContain("corp-pyutils");
      expect(h.infos).toContain(
        "pharn-guard: looking up 2 added packages in the public registries (registry.npmjs.org, api.npmjs.org, pypi.org); only package names are sent",
      );
    });
  }
});
