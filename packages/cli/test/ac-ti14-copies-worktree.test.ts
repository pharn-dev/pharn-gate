import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import type { Report } from "@pharn-guard/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { expectValidReport } from "../../core/test/schema.js";
import { listDir, readFile, runGit, runGitBatch } from "../../node-io/src/index.js";
import { requiredDeps, type StreamedFake } from "../../node-io/test/required-deps.js";

// CORE-426 (ti14-parsed-config-3), AC-6 to AC-8: TI14 compares the config's committed copies at the merge base and at
// HEAD, so an edit that exists only in the working tree neither removes a finding nor adds one. Each case runs the CLI's
// main() with --base and the Action's run() over a real temporary git repository (the base commit on `main`, the pull
// request's commit on `feature`, then an uncommitted edit of the config) with real git. main() and run() are loaded
// inside each test body: this file is written before the build, so nothing the build changes may run while it loads.
//
// This repository's own CI runs test integrity in mode block over this file, so every padded line is built at run time
// with repeat(): no source line of this file is long.

const CONFIG = ".pharn/ci.yml";
const PAD = " ".repeat(400);
const LCOV = "SF:src/app.ts\nDA:1,1\nend_of_record\n";
const MESSAGE = "TEST_INTEGRITY_TI14";
const EXCLUSION_DETAIL =
  "A coverage exclusion was added to the check config, so changed files it matches leave diff coverage.";

interface Repo {
  dir: string;
  baseSha: string;
  headSha: string;
}

const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

/**
 * A repository whose `main` holds `base` and whose `feature` commits `change` over it; `worktree` is then written over
 * the checkout and never committed, beside the untracked coverage file.
 */
function repository(
  base: Record<string, string>,
  change: Record<string, string>,
  worktree: Record<string, string>,
): Repo {
  // realpath: on macOS tmpdir() is behind a symlink, while git reports physical paths.
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "pharn-guard-ti14-copies-worktree-")));
  dirs.push(dir);
  const sh = (...args: string[]) =>
    execFileSync("git", args, { cwd: dir, encoding: "utf8", env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1" } });
  const put = (path: string, text: string) => {
    mkdirSync(join(dir, dirname(path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  };
  sh("init", "-q", "-b", "main");
  sh("config", "user.email", "test@example.com");
  sh("config", "user.name", "test");
  sh("config", "commit.gpgsign", "false");
  for (const [path, text] of Object.entries({ "src/app.ts": "export const a = 1;\n", ...base })) put(path, text);
  sh("add", "-A");
  sh("commit", "-q", "-m", "base");
  const baseSha = sh("rev-parse", "HEAD").trim();
  sh("checkout", "-q", "-b", "feature");
  for (const [path, text] of Object.entries(change)) put(path, text);
  sh("add", "-A");
  sh("commit", "-q", "-m", "change");
  const headSha = sh("rev-parse", "HEAD").trim();
  // The edit nobody committed: it is not part of the change under review.
  for (const [path, text] of Object.entries(worktree)) put(path, text);
  // The coverage the pull request's test run wrote: untracked, as in CI.
  put("coverage/lcov.info", LCOV);
  return { dir, baseSha, headSha };
}

async function cliRun(repo: Repo): Promise<Report> {
  const { main } = await import("../src/main.js");
  const { nodeDeps } = await import("../src/nodeDeps.js");
  const deps = nodeDeps(repo.dir);
  let out = "";
  let err = "";
  deps.stdout = (text) => {
    out += text;
  };
  deps.stderr = (text) => {
    err += text;
  };
  const argv = ["check", "--base", repo.baseSha, "--format", "json", "--test-integrity", "block"];
  const code = await main([...argv, "--coverage", "coverage/lcov.info"], deps);
  if (out === "") throw new Error(`no report was printed (exit ${code}): ${err}`);
  const report = JSON.parse(out) as Report;
  expectValidReport(report);
  return report;
}

async function actionRun(repo: Repo): Promise<Report> {
  const { run } = await import("../../action/src/run.js");
  const inputs: Record<string, string> = {
    "coverage-file": "coverage/lcov.info",
    "test-integrity": "block",
    comment: "false",
    policy: "never",
    upload: "never",
  };
  const written = new Map<string, string>();
  const outputs: Record<string, string> = {};
  const failed: string[] = [];
  const deps = {
    ...requiredDeps((): StreamedFake => deps),
    getInput: (name: string) => inputs[name] ?? "",
    context: {
      eventName: "pull_request",
      sha: repo.headSha,
      repo: { owner: "octo", repo: "demo" },
      payload: { pull_request: { number: 7, base: { sha: repo.baseSha }, head: { sha: repo.headSha } } },
    },
    workspace: repo.dir,
    tempDir: join(repo.dir, ".tmp"),
    api: {
      compareDiff: async () => {
        throw new Error("no compare call was expected");
      },
      viewerLogin: async () => "github-actions[bot]",
      listComments: async () => [],
      createComment: async () => {},
      updateComment: async () => {},
    },
    git: (args: string[]) => runGit(repo.dir, args),
    gitBatch: (args: string[], input: string) => runGitBatch(repo.dir, args, input),
    indexPython: async () => ({ available: false, reason: "not-needed" }),
    readFile,
    listDir,
    writeFile: async (path: string, text: string) => {
      written.set(path, text);
    },
    resolvePath: (...segments: string[]) => resolve(...segments),
    info: () => {},
    warning: () => {},
    setOutput: (name: string, value: unknown) => {
      outputs[name] = String(value);
    },
    setFailed: (message: string) => {
      failed.push(message);
    },
    writeSummary: async () => {},
    now: () => new Date("2026-12-09T12:00:00.000Z"),
  };
  await run(deps as never);
  const text = written.get(outputs["report-path"] ?? "");
  if (text === undefined) throw new Error(`no report was written; failed: ${JSON.stringify(failed)}`);
  const report = JSON.parse(text) as Report;
  expectValidReport(report);
  return report;
}

/** The CLI's and the Action's reports for one repository, each labelled. */
async function reports(repo: Repo): Promise<Array<readonly [string, Report]>> {
  return [
    ["cli", await cliRun(repo)],
    ["action", await actionRun(repo)],
  ];
}

const ti14Of = (report: Report) => report.testIntegrity.signals.filter((s) => s.id === "TI14");
const messagesOf = (report: Report) => report.messages.filter((m) => m.code === MESSAGE);

let loweredThenRestored: Repo;
let exclusionThenDropped: Repo;
let exclusionOnlyInWorktree: Repo;

beforeAll(() => {
  // AC-6: AC-1's committed lowering of a padded base threshold 90 to 50, then 90 again in the working tree.
  loweredThenRestored = repository(
    { [CONFIG]: `coverage:\n  threshold:${PAD}90\n` },
    { [CONFIG]: "coverage:\n  threshold: 50\n" },
    { [CONFIG]: "coverage:\n  threshold: 90\n" },
  );
  // AC-7: the head commit appends src/legacy/** as line 4; the working tree drops it again.
  const excludeBase = "coverage:\n  exclude:\n    - dist/**\n";
  exclusionThenDropped = repository(
    { [CONFIG]: excludeBase },
    { [CONFIG]: `${excludeBase}    - src/legacy/**\n` },
    { [CONFIG]: excludeBase },
  );
  // AC-8: the head commit only appends a comment line; the working tree alone adds src/** to the exclusion list.
  exclusionOnlyInWorktree = repository(
    { [CONFIG]: "coverage:\n  threshold: 90\n  exclude:\n    - dist/**\n" },
    { [CONFIG]: "coverage:\n  threshold: 90\n  exclude:\n    - dist/**\n# kept as it is\n" },
    { [CONFIG]: "coverage:\n  threshold: 90\n  exclude:\n    - dist/**\n    - src/**\n# kept as it is\n" },
  );
}, 60_000);

describe("CORE-426: an uncommitted config edit does not change TI14, through the CLI and the Action", () => {
  it("AC-6: a committed lowering 90 to 50 restored only in the working tree still gives one TI14 at line 2", async () => {
    for (const [who, report] of await reports(loweredThenRestored)) {
      const ti14 = ti14Of(report);
      expect(ti14, `${who}: one TI14`).toHaveLength(1);
      expect(ti14[0]?.severity, `${who}: severity`).toBe("block");
      expect(ti14[0]?.path, `${who}: path`).toBe(CONFIG);
      expect(ti14[0]?.line, `${who}: line`).toBe(2);
      expect(ti14[0]?.detail, `${who}: detail`).toBe("Coverage threshold lowered from 90 to 50.");
    }
  }, 180_000);

  it("AC-7: a committed exclusion dropped only in the working tree still gives one TI14 at line 4", async () => {
    for (const [who, report] of await reports(exclusionThenDropped)) {
      const ti14 = ti14Of(report);
      expect(ti14, `${who}: one TI14`).toHaveLength(1);
      expect(ti14[0]?.severity, `${who}: severity`).toBe("block");
      expect(ti14[0]?.path, `${who}: path`).toBe(CONFIG);
      expect(ti14[0]?.line, `${who}: line`).toBe(4);
      expect(ti14[0]?.detail, `${who}: detail`).toBe(EXCLUSION_DETAIL);
    }
  }, 180_000);

  it("AC-8: an exclusion added only in the working tree beside a comment-only commit gives no TI14", async () => {
    for (const [who, report] of await reports(exclusionOnlyInWorktree)) {
      expect(ti14Of(report), `${who}: no TI14`).toHaveLength(0);
      expect(messagesOf(report), `${who}: no ${MESSAGE} message`).toHaveLength(0);
    }
  }, 180_000);
});
