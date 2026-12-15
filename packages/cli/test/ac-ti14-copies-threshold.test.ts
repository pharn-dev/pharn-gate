import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import type { Report } from "@pharn-guard/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { expectValidReport } from "../../core/test/schema.js";
import { listDir, readFile, runGit, runGitBatch } from "../../node-io/src/index.js";
import { requiredDeps, type StreamedFake } from "../../node-io/test/required-deps.js";

// CORE-426 (ti14-parsed-config-3), AC-1 to AC-3: TI14 decides a threshold change from the config's committed copies at
// the merge base and at HEAD, so a threshold line padded past the 400-character kept-line cap can no longer hide it.
// Each case runs the CLI's main() with --base and the Action's run() over a real temporary git repository (the base
// commit on `main`, the pull request's commit on `feature`) with real git. main() and run() are loaded inside each test
// body: this file is written before the build, so nothing the build changes may run while it loads.
//
// This repository's own CI runs test integrity in mode block over this file, so every padded line is built at run time
// with repeat(): no source line of this file is long.

const CONFIG = ".pharn/ci.yml";
const PAD = " ".repeat(400);
const LCOV = "SF:src/app.ts\nDA:1,1\nend_of_record\n";
const MESSAGE = "TEST_INTEGRITY_TI14";

/** A `threshold:` line whose number sits past the kept-line cap. */
const padded = (value: string) => `  threshold:${PAD}${value}`;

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
 * A repository whose `main` holds `base` and whose `feature` writes `change` over it (a `null` text deletes the file);
 * the working tree is clean apart from the untracked coverage file.
 */
function repository(base: Record<string, string>, change: Record<string, string | null>): Repo {
  // realpath: on macOS tmpdir() is behind a symlink, while git reports physical paths.
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "pharn-guard-ti14-copies-threshold-")));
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
  for (const [path, text] of Object.entries(change)) {
    if (text === null) rmSync(join(dir, path));
    else put(path, text);
  }
  sh("add", "-A");
  sh("commit", "-q", "-m", "change");
  const headSha = sh("rev-parse", "HEAD").trim();
  // The coverage the pull request's test run wrote: untracked, as in CI.
  put("coverage/lcov.info", LCOV);
  return { dir, baseSha, headSha };
}

async function cliRun(repo: Repo, mode: string): Promise<Report> {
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
  const argv = ["check", "--base", repo.baseSha, "--format", "json", "--test-integrity", mode];
  const code = await main([...argv, "--coverage", "coverage/lcov.info"], deps);
  if (out === "") throw new Error(`no report was printed (exit ${code}): ${err}`);
  const report = JSON.parse(out) as Report;
  expectValidReport(report);
  return report;
}

async function actionRun(repo: Repo, mode: string): Promise<Report> {
  const { run } = await import("../../action/src/run.js");
  const inputs: Record<string, string> = {
    "coverage-file": "coverage/lcov.info",
    "test-integrity": mode,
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

/** The CLI's and the Action's reports for one repository in one mode, each labelled. */
async function reports(repo: Repo, mode: string): Promise<Array<readonly [string, Report]>> {
  return [
    [`cli ${mode}`, await cliRun(repo, mode)],
    [`action ${mode}`, await actionRun(repo, mode)],
  ];
}

const ti14Of = (report: Report) => report.testIntegrity.signals.filter((s) => s.id === "TI14");
const messagesOf = (report: Report) => report.messages.filter((m) => m.code === MESSAGE);

let lowered: Repo;
let removedLine: Repo;
let deletedConfig: Repo;
let paddedHeadLowered: Repo;
let paddedHeadRaised: Repo;

beforeAll(() => {
  // AC-1: a padded base threshold of 90, lowered to a plain 50 on the same line.
  lowered = repository({ [CONFIG]: `coverage:\n${padded("90")}\n` }, { [CONFIG]: "coverage:\n  threshold: 50\n" });
  // AC-2: the same padded base threshold with an exclude list below it; the head removes only the threshold line, or
  // deletes the config.
  const paddedBase = `coverage:\n${padded("90")}\n  exclude:\n    - dist/**\n`;
  removedLine = repository({ [CONFIG]: paddedBase }, { [CONFIG]: "coverage:\n  exclude:\n    - dist/**\n" });
  deletedConfig = repository({ [CONFIG]: paddedBase }, { [CONFIG]: null });
  // AC-3: a plain base threshold of 80; the head pads line 2 to 50, or to 90.
  paddedHeadLowered = repository(
    { [CONFIG]: "coverage:\n  threshold: 80\n" },
    { [CONFIG]: `coverage:\n${padded("50")}\n` },
  );
  paddedHeadRaised = repository(
    { [CONFIG]: "coverage:\n  threshold: 80\n" },
    { [CONFIG]: `coverage:\n${padded("90")}\n` },
  );
}, 60_000);

describe("CORE-426: TI14 compares the committed copies of a padded threshold, through the CLI and the Action", () => {
  it("AC-1: a padded base threshold 90 lowered to 50 gives one TI14 at line 2 in block and in warn", async () => {
    for (const mode of ["block", "warn"]) {
      for (const [who, report] of await reports(lowered, mode)) {
        const ti14 = ti14Of(report);
        expect(ti14, `${who}: one TI14`).toHaveLength(1);
        expect(ti14[0]?.severity, `${who}: severity`).toBe(mode);
        expect(ti14[0]?.path, `${who}: path`).toBe(CONFIG);
        expect(ti14[0]?.line, `${who}: line`).toBe(2);
        expect(ti14[0]?.detail, `${who}: detail`).toBe("Coverage threshold lowered from 90 to 50.");
        expect(messagesOf(report), `${who}: one ${MESSAGE} message`).toHaveLength(1);
      }
    }
  }, 180_000);

  it("AC-2: a padded base threshold 90 removed, or its config deleted, gives one TI14 removed at line 2", async () => {
    for (const [name, repo] of [
      ["threshold line removed", removedLine],
      ["config deleted", deletedConfig],
    ] as const) {
      for (const [who, report] of await reports(repo, "block")) {
        const ti14 = ti14Of(report);
        expect(ti14, `${name}, ${who}: one TI14`).toHaveLength(1);
        expect(ti14[0]?.severity, `${name}, ${who}: severity`).toBe("block");
        expect(ti14[0]?.path, `${name}, ${who}: path`).toBe(CONFIG);
        expect(ti14[0]?.line, `${name}, ${who}: line`).toBe(2);
        expect(ti14[0]?.detail, `${name}, ${who}: detail`).toBe("Coverage threshold removed (it was 90).");
      }
    }
  }, 180_000);

  it("AC-3: base 80 to a padded head 50 is lowered at line 2, and to a padded head 90 gives no TI14", async () => {
    for (const [who, report] of await reports(paddedHeadLowered, "block")) {
      const ti14 = ti14Of(report);
      expect(ti14, `padded 50, ${who}: one TI14`).toHaveLength(1);
      expect(ti14[0]?.severity, `padded 50, ${who}: severity`).toBe("block");
      expect(ti14[0]?.line, `padded 50, ${who}: line`).toBe(2);
      expect(ti14[0]?.detail, `padded 50, ${who}: detail`).toBe("Coverage threshold lowered from 80 to 50.");
    }
    for (const [who, report] of await reports(paddedHeadRaised, "block")) {
      expect(ti14Of(report), `padded 90, ${who}: no TI14`).toHaveLength(0);
      expect(messagesOf(report), `padded 90, ${who}: no ${MESSAGE} message`).toHaveLength(0);
    }
  }, 180_000);
});
