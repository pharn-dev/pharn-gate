import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import type { Report } from "@pharn-guard/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { expectValidReport } from "../../core/test/schema.js";
import { listDir, readFile, runGit, runGitBatch } from "../../node-io/src/index.js";
import { requiredDeps, type StreamedFake } from "../../node-io/test/required-deps.js";

// CORE-426 (ti11-parsed-workflow-2), AC-14 and AC-15: TI11 decides a changed workflow from its committed copies at the
// merge base and at HEAD, read from git objects. A workflow renamed out of `.github/workflows/` (to another directory
// or into a subdirectory, which GitHub does not run) or deleted is judged from its merge-base copy, and an edit that
// exists only in the working tree changes nothing. Each case runs the CLI's main() with --base and the Action's run()
// over a real temporary git repository (the base commit on `main`, the pull request's commit on `feature`) with real
// git. main() and run() are loaded inside each test body: this file is written before the build.
//
// This repository's own CI runs test integrity in mode block over this file, so every padded line is built at run time
// with repeat(): no source line of this file is long.

const CI = ".github/workflows/ci.yml";
const LCOV = "SF:src/app.ts\nDA:1,1\nend_of_record\n";

const REMOVED_STEP = "A step that runs tests was removed from a workflow.";
const REMOVED_TRIGGER = "The pull_request trigger was removed from a workflow, so it no longer runs on pull requests.";

/** The plain workflow: twelve lines, the `pull_request` trigger on line 3 and the test command on line 10. */
const PLAIN = [
  "name: CI",
  "on:",
  "  pull_request:",
  "jobs:",
  "  test:",
  "    runs-on: ubuntu-latest",
  "    steps:",
  "      - uses: actions/checkout@v4",
  "      - name: Test",
  "        run: npx vitest run",
  "      - name: Lint",
  "        run: npm run lint",
];
/** The padded workflow: the plain workflow with its test command past the 400-character kept-line cap. */
const PADDED = PLAIN.map((line, i) => (i === 9 ? `        run:${" ".repeat(420)}npx vitest run` : line));
/** The padded workflow without its Test step (lines 9 and 10). */
const PADDED_WITHOUT_TEST = [...PADDED.slice(0, 8), ...PADDED.slice(10)];

const text = (lines: readonly string[]) => `${lines.join("\n")}\n`;

interface Repo {
  dir: string;
  baseSha: string;
  headSha: string;
}

interface Tree {
  put: (path: string, text: string) => void;
  remove: (path: string) => void;
  move: (from: string, to: string) => void;
}

const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

/**
 * A repository whose `main` holds `base` and whose `feature` commits what `change` does to the tree; `worktree` is then
 * written over the checkout and never committed, beside the untracked coverage file.
 */
function repository(
  base: Record<string, string>,
  change: (tree: Tree) => void,
  worktree: Record<string, string> = {},
): Repo {
  // realpath: on macOS tmpdir() is behind a symlink, while git reports physical paths.
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "pharn-guard-ti11pw-repos-")));
  dirs.push(dir);
  const sh = (...args: string[]) =>
    execFileSync("git", args, { cwd: dir, encoding: "utf8", env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1" } });
  const put = (path: string, text: string) => {
    mkdirSync(join(dir, dirname(path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  };
  const tree: Tree = {
    put,
    remove: (path) => {
      sh("rm", "-q", path);
    },
    move: (from, to) => {
      mkdirSync(join(dir, dirname(to)), { recursive: true });
      sh("mv", from, to);
    },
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
  change(tree);
  sh("add", "-A");
  sh("commit", "-q", "-m", "change");
  const headSha = sh("rev-parse", "HEAD").trim();
  // The edit nobody committed: it is not part of the change under review.
  for (const [path, text] of Object.entries(worktree)) put(path, text);
  // The coverage the pull request's test run wrote: untracked, as in CI.
  put("coverage/lcov.info", LCOV);
  return { dir, baseSha, headSha };
}

async function cliRun(repo: Repo): Promise<{ report: Report; code: number }> {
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
  const argv = ["check", "--format", "json", "--test-integrity", "block", "--base", repo.baseSha];
  const code = await main([...argv, "--coverage", "coverage/lcov.info"], deps);
  if (out === "") throw new Error(`no report was printed (exit ${code}): ${err}`);
  const report = JSON.parse(out) as Report;
  expectValidReport(report);
  return { report, code };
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
    now: () => new Date("2026-12-10T12:00:00.000Z"),
  };
  await run(deps as never);
  const textOut = written.get(outputs["report-path"] ?? "");
  if (textOut === undefined) throw new Error(`no report was written; failed: ${JSON.stringify(failed)}`);
  const report = JSON.parse(textOut) as Report;
  expectValidReport(report);
  return report;
}

const ti11 = (report: Report) => report.testIntegrity.signals.filter((s) => String(s.id) === "TI11");

let renamedOut: Repo;
let renamedNested: Repo;
let deleted: Repo;
let worktreeRestored: Repo;

beforeAll(() => {
  // AC-14: the plain workflow renamed, with no edit, to another directory and into a subdirectory of the folder; the
  // padded workflow deleted.
  renamedOut = repository({ [CI]: text(PLAIN) }, (tree) => tree.move(CI, "docs/old-ci.yml"));
  renamedNested = repository({ [CI]: text(PLAIN) }, (tree) => tree.move(CI, ".github/workflows/old/ci.yml"));
  deleted = repository({ [CI]: text(PADDED) }, (tree) => tree.remove(CI));
  // AC-15: the padded workflow loses its Test step in the commit, and the working tree holds the base text again.
  worktreeRestored = repository({ [CI]: text(PADDED) }, (tree) => tree.put(CI, text(PADDED_WITHOUT_TEST)), {
    [CI]: text(PADDED),
  });
}, 60_000);

describe("CORE-426 TI11 parsed copies: committed copies through the CLI and the Action", () => {
  it("AC-14: a workflow renamed out of the folder or deleted gives a removed trigger at line 3 and a removed step at line 10", async () => {
    for (const [name, repo, path] of [
      ["renamed to docs/old-ci.yml", renamedOut, "docs/old-ci.yml"],
      ["renamed to .github/workflows/old/ci.yml", renamedNested, ".github/workflows/old/ci.yml"],
      ["padded workflow deleted", deleted, CI],
    ] as const) {
      const reports: Array<readonly [string, Report]> = [
        [`${name}, cli`, (await cliRun(repo)).report],
        [`${name}, action`, await actionRun(repo)],
      ];
      for (const [who, report] of reports) {
        const signals = [...ti11(report)].sort((a, b) => (a.line ?? 0) - (b.line ?? 0));
        expect(signals, who).toHaveLength(2);
        expect(signals[0], who).toMatchObject({ path, line: 3, severity: "block", detail: REMOVED_TRIGGER });
        expect(signals[1], who).toMatchObject({ path, line: 10, severity: "block", detail: REMOVED_STEP });
      }
    }
  }, 180_000);

  it("AC-15: a committed removal of a padded test step is found whatever the working tree holds, and the CLI exits 1", async () => {
    const cli = await cliRun(worktreeRestored);
    const action = await actionRun(worktreeRestored);
    for (const [who, report] of [
      ["cli", cli.report],
      ["action", action],
    ] as const) {
      const signals = ti11(report);
      expect(signals, who).toHaveLength(1);
      expect(signals[0], who).toMatchObject({ path: CI, line: 10, severity: "block", detail: REMOVED_STEP });
    }
    expect(cli.code).toBe(1);
  }, 180_000);
});
