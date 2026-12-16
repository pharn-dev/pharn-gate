import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import type { Report } from "@pharn-guard/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { expectValidReport } from "../../core/test/schema.js";
import { listDir, readFile, runGit, runGitBatch } from "../../node-io/src/index.js";
import { requiredDeps, type StreamedFake } from "../../node-io/test/required-deps.js";

// CORE-426: the two places the committed copies differ from the diff lines on purpose. An emptied `threshold:` is a
// removed threshold, on the line it had at the merge base (the diff lines say "a value this check cannot compare"). In
// one change that appends a `coverage.file` item equal to an exclusion and a real new exclusion, the finding sits on the
// new exclusion's line, not on the `coverage.file` item. Each case runs the CLI's main() with --base and the Action's
// run() over a real temporary repository. main() and run() are loaded inside each test body.

const CONFIG = ".pharn/ci.yml";
const LCOV = "SF:src/app.ts\nDA:1,1\nend_of_record\n";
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

/** A repository whose `main` holds `base` and whose `feature` commits `change` over it. */
function repository(base: Record<string, string>, change: Record<string, string>): Repo {
  // realpath: on macOS tmpdir() is behind a symlink, while git reports physical paths.
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "pharn-guard-ti14-changes-")));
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
  put("coverage/lcov.info", LCOV);
  return { dir, baseSha, headSha };
}

async function cliRun(repo: Repo, extra: string[] = []): Promise<Report> {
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
  const code = await main([...argv, "--coverage", "coverage/lcov.info", ...extra], deps);
  if (out === "") throw new Error(`no report was printed (exit ${code}): ${err}`);
  const report = JSON.parse(out) as Report;
  expectValidReport(report);
  return report;
}

async function actionRun(repo: Repo, extraInputs: Record<string, string> = {}): Promise<Report> {
  const { run } = await import("../../action/src/run.js");
  const inputs: Record<string, string> = {
    "coverage-file": "coverage/lcov.info",
    "test-integrity": "block",
    comment: "false",
    policy: "never",
    upload: "never",
    ...extraInputs,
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

const ti14Of = (report: Report) => report.testIntegrity.signals.filter((s) => s.id === "TI14");

let emptied: Repo;
let mixed: Repo;

beforeAll(() => {
  emptied = repository({ [CONFIG]: "coverage:\n  threshold: 90\n" }, { [CONFIG]: "coverage:\n  threshold:\n" });
  // The base lists coverage.file and excludes src/gen/**; the head appends src/gen/** to coverage.file (line 4) and
  // src/legacy/** to coverage.exclude (line 7).
  mixed = repository(
    { [CONFIG]: "coverage:\n  file:\n    - coverage/lcov.info\n  exclude:\n    - src/gen/**\n" },
    {
      [CONFIG]:
        "coverage:\n  file:\n    - coverage/lcov.info\n    - src/gen/**\n  exclude:\n    - src/gen/**\n    - src/legacy/**\n",
    },
  );
}, 60_000);

describe("CORE-426: where the committed copies differ from the diff lines", () => {
  it("an emptied threshold is one removed-threshold finding on line 2, the line it had at the merge base", async () => {
    for (const [who, report] of [
      ["cli", await cliRun(emptied)],
      ["action", await actionRun(emptied)],
    ] as const) {
      const ti14 = ti14Of(report);
      expect(ti14, `${who}: one TI14`).toHaveLength(1);
      expect(ti14[0]?.severity, `${who}: severity`).toBe("block");
      expect(ti14[0]?.path, `${who}: path`).toBe(CONFIG);
      expect(ti14[0]?.line, `${who}: line`).toBe(2);
      expect(ti14[0]?.detail, `${who}: detail`).toBe("Coverage threshold removed (it was 90).");
    }
  });

  it("a coverage.file item equal to an exclusion and a real new exclusion give one finding, on the new exclusion's line", async () => {
    for (const [who, report] of [
      ["cli", await cliRun(mixed)],
      ["action", await actionRun(mixed)],
    ] as const) {
      const ti14 = ti14Of(report);
      expect(ti14, `${who}: one TI14`).toHaveLength(1);
      expect(ti14[0]?.severity, `${who}: severity`).toBe("block");
      expect(ti14[0]?.line, `${who}: line`).toBe(7);
      expect(ti14[0]?.detail, `${who}: detail`).toBe(EXCLUSION_DETAIL);
    }
  });
});
