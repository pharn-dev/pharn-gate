import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import type { Report } from "@pharn-guard/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { expectValidReport } from "../../core/test/schema.js";
import { listDir, readFile, runGit, runGitBatch } from "../../node-io/src/index.js";
import { requiredDeps, type StreamedFake } from "../../node-io/test/required-deps.js";

// CORE-406, through the CLI's main() with --base and the Action's run(), each over a real temporary git repository (the
// base commit on `main`, the pull request's commit on `feature`) with real git. main() and run() are loaded inside each
// test body: these tests are written before the build marks a file cut at a long line and before TI14 compares the
// config's two copies, so nothing the build changes may run while this file loads.
//
// This repository's own CI runs test integrity in mode block over this file, so every marker a signal detects is built
// here from parts, and every long line is built at run time with repeat(): no source line of this file is long.

const CONFIG = ".pharn/ci.yml";
const PAD = " ".repeat(420);
const CODE = "TEST_INTEGRITY_TEXT_TRUNCATED";
const TI14_DETAIL =
  "A coverage exclusion was added to the check config, so changed files it matches leave diff coverage.";
const FOCUS = ["it", ".on", "ly(", '"runs", () => {});'].join("");
const OR_TRUE = ["|", "| tr", "ue"].join("");
const V8_START = ["/* v8 ", "ignore ", "start */"].join("");
const ALL = ['"*', '*"]'].join("");
const LCOV = "SF:src/app.ts\nDA:1,1\nend_of_record\n";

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
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "pharn-guard-core406-cli-")));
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

const WORKFLOW_BASE = "name: ci\non: push\njobs:\n  test:\n    runs-on: ubuntu-latest\n    steps:\n";

let configRepo: Repo;
let cutRepo: Repo;

beforeAll(() => {
  // AC-6: the base excludes dist/**; the change pads the list's second item past character 400.
  configRepo = repository(
    { [CONFIG]: 'coverage:\n  exclude: ["dist/**"]\n' },
    { [CONFIG]: `coverage:\n  exclude: ["dist/**",${PAD}${ALL}\n` },
  );
  // AC-7: three files, each modified by one added line whose marker sits past character 400.
  cutRepo = repository(
    {
      "src/focus.test.ts": "export const base = 1;\n",
      ".github/workflows/ci.yml": WORKFLOW_BASE,
    },
    {
      "src/focus.test.ts": `export const base = 1;\n${PAD}${FOCUS}\n`,
      ".github/workflows/ci.yml": `${WORKFLOW_BASE}      - run: npm test${PAD}${OR_TRUE}\n`,
      "src/app.ts": `export const a = 1;\n{${PAD}${V8_START}\n`,
    },
  );
}, 60_000);

async function cliRun(repo: Repo): Promise<{ code: number; report: Report }> {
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
  const argv = ["check", "--base", "main", "--format", "json", "--test-integrity", "block"];
  const code = await main([...argv, "--coverage", "coverage/lcov.info"], deps);
  if (out === "") throw new Error(`no report was printed (exit ${code}): ${err}`);
  const report = JSON.parse(out) as Report;
  expectValidReport(report);
  return { code, report };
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
    now: () => new Date("2026-11-29T12:00:00.000Z"),
  };
  await run(deps as never);
  const text = written.get(outputs["report-path"] ?? "");
  if (text === undefined) throw new Error(`no report was written; failed: ${JSON.stringify(failed)}`);
  const report = JSON.parse(text) as Report;
  expectValidReport(report);
  return report;
}

describe("CORE-406: a long-line cut through the CLI and the Action over a real repository", () => {
  it('AC-6: a one-line exclusion list whose "**" sits past character 400 gives one TI14 for .pharn/ci.yml in the CLI and the Action', async () => {
    const cli = await cliRun(configRepo);
    const action = await actionRun(configRepo);
    for (const [who, report] of [
      ["cli", cli.report],
      ["action", action],
    ] as const) {
      const ti14 = report.testIntegrity.signals.filter((s) => s.id === "TI14");
      expect(ti14, `${who}: one TI14`).toHaveLength(1);
      expect(ti14[0]?.path, `${who}: TI14 path`).toBe(CONFIG);
      expect(ti14[0]?.detail, `${who}: TI14 detail`).toBe(TI14_DETAIL);
      expect(ti14[0]?.severity, `${who}: TI14 severity`).toBe("block");
    }
  }, 60_000);

  it("AC-7: three files padded past character 400 make the CLI exit 1 with one error naming all three", async () => {
    const { code, report } = await cliRun(cutRepo);
    expect(code).toBe(1);
    const messages = report.messages.filter((m) => m.code === CODE);
    expect(messages).toHaveLength(1);
    expect(messages[0]?.level).toBe("error");
    const text = messages[0]?.text ?? "";
    for (const path of ["src/focus.test.ts", ".github/workflows/ci.yml", "src/app.ts"]) {
      expect(text, path).toContain(`\`${path}\``);
    }
  }, 60_000);
});
