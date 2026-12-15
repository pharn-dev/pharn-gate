import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import type { Report } from "@pharn-guard/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { expectValidReport } from "../../core/test/schema.js";
import { listDir, readFile, runGit, runGitBatch } from "../../node-io/src/index.js";
import { requiredDeps, type StreamedFake } from "../../node-io/test/required-deps.js";

// CORE-426 (ti14-parsed-config-3), AC-4 and AC-5: TI14 decides an added exclusion from the normalized
// `coverage.exclude` lists of the config's committed copies at the merge base and at HEAD, so an item added to
// `coverage.file` and a pattern that normalizes to one the base already has are not a new exclusion. Each case runs
// the CLI's main() with --base and the Action's run() over a real temporary git repository (the base commit on `main`,
// the pull request's commit on `feature`) with real git. main() and run() are loaded inside each test body: this file
// is written before the build, so nothing the build changes may run while it loads.

const CONFIG = ".pharn/ci.yml";
const LCOV = "SF:src/app.ts\nDA:1,1\nend_of_record\n";
const MESSAGE = "TEST_INTEGRITY_TI14";

interface Repo {
  dir: string;
  baseSha: string;
  headSha: string;
}

const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

/** A repository whose `main` holds `base` and whose `feature` writes `change` over it; the coverage stays untracked. */
function repository(base: Record<string, string>, change: Record<string, string>): Repo {
  // realpath: on macOS tmpdir() is behind a symlink, while git reports physical paths.
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "pharn-guard-ti14-copies-exclusion-")));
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
  // The coverage the pull request's test run wrote: untracked, as in CI.
  put("coverage/lcov.info", LCOV);
  return { dir, baseSha, headSha };
}

/** The CLI in mode block; `exclude` is passed as `--exclude` when given. */
async function cliRun(repo: Repo, exclude?: string): Promise<Report> {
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
  const extra = exclude === undefined ? [] : ["--exclude", exclude];
  const code = await main([...argv, "--coverage", "coverage/lcov.info", ...extra], deps);
  if (out === "") throw new Error(`no report was printed (exit ${code}): ${err}`);
  const report = JSON.parse(out) as Report;
  expectValidReport(report);
  return report;
}

/** The Action in mode block; `exclude` is passed as the `exclude` input when given. */
async function actionRun(repo: Repo, exclude?: string): Promise<Report> {
  const { run } = await import("../../action/src/run.js");
  const inputs: Record<string, string> = {
    "coverage-file": "coverage/lcov.info",
    "test-integrity": "block",
    comment: "false",
    policy: "never",
    upload: "never",
    ...(exclude === undefined ? {} : { exclude }),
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
async function reports(repo: Repo, exclude?: string): Promise<Array<readonly [string, Report]>> {
  return [
    ["cli", await cliRun(repo, exclude)],
    ["action", await actionRun(repo, exclude)],
  ];
}

const ti14Of = (report: Report) => report.testIntegrity.signals.filter((s) => s.id === "TI14");
const messagesOf = (report: Report) => report.messages.filter((m) => m.code === MESSAGE);

let fileItemEqualsExclusion: Repo;
let fileItemEqualsGivenPattern: Repo;
let dotSlashDuplicate: Repo;

beforeAll(() => {
  // AC-4, first: both commits exclude src/gen/**; the head appends src/gen/** to coverage.file.
  fileItemEqualsExclusion = repository(
    { [CONFIG]: "coverage:\n  file:\n    - coverage/lcov.info\n  exclude:\n    - src/gen/**\n" },
    { [CONFIG]: "coverage:\n  file:\n    - coverage/lcov.info\n    - src/gen/**\n  exclude:\n    - src/gen/**\n" },
  );
  // AC-4, second: no exclude list in either commit; the head appends src/gen/** to coverage.file, and the run is given
  // the exclusion pattern src/gen/**.
  fileItemEqualsGivenPattern = repository(
    { [CONFIG]: "coverage:\n  file:\n    - coverage/lcov.info\n" },
    { [CONFIG]: "coverage:\n  file:\n    - coverage/lcov.info\n    - src/gen/**\n" },
  );
  // AC-5: the base excludes dist/**; the head appends ./dist/** to the same list.
  dotSlashDuplicate = repository(
    { [CONFIG]: "coverage:\n  exclude:\n    - dist/**\n" },
    { [CONFIG]: "coverage:\n  exclude:\n    - dist/**\n    - ./dist/**\n" },
  );
}, 60_000);

describe("CORE-426: TI14 compares the committed exclusion lists, through the CLI and the Action", () => {
  it("AC-4: an item appended to coverage.file that equals an exclusion pattern gives no TI14", async () => {
    for (const [name, repo, exclude] of [
      ["equal to the committed exclusion", fileItemEqualsExclusion, undefined],
      ["equal to the given pattern", fileItemEqualsGivenPattern, "src/gen/**"],
    ] as const) {
      for (const [who, report] of await reports(repo, exclude)) {
        expect(ti14Of(report), `${name}, ${who}: no TI14`).toHaveLength(0);
        expect(messagesOf(report), `${name}, ${who}: no ${MESSAGE} message`).toHaveLength(0);
      }
    }
  }, 180_000);

  it("AC-5: ./dist/** appended beside dist/** gives no TI14", async () => {
    for (const [who, report] of await reports(dotSlashDuplicate)) {
      expect(ti14Of(report), `${who}: no TI14`).toHaveLength(0);
      expect(messagesOf(report), `${who}: no ${MESSAGE} message`).toHaveLength(0);
    }
  }, 180_000);
});
