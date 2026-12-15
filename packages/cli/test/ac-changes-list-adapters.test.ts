import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { expectValidReport } from "../../core/test/schema.js";

// changes-list (CORE-466), AC-8: the CLI with --base on a real temporary git repository, and the Action through the
// compare API (a pull request whose base commit is not in the checkout) and in PR-number mode, each write a report whose
// `changes` lists NOTES.md and src/math.js with the zero-context hunks. The compare API answers with the text
// `git diff --unified=0` gives for that change. main(), nodeDeps(), run() and the Action's harness are loaded inside the
// test body: the test is written before the build adds `changes`.

const BASE_MATH = text([
  "// Small math helpers.",
  "// Each one checks nothing yet.",
  "export function add(a, b) {",
  "  return a + b;",
  "}",
]);
const HEAD_MATH = text([
  "// Small math helpers.",
  "// Each one checks nothing yet.",
  "export function add(a, b) {",
  '  if (typeof a !== "number") {',
  '    throw new TypeError("a must be a number");',
  "  }",
  '  if (typeof b !== "number") {',
  '    throw new TypeError("b must be a number");',
  "  }",
  "  return a + b;",
  "}",
]);
const NOTES = text(["# Notes", "The math helpers check their arguments."]);
/** Lines 4, 5, 6 and 8 of the added 4 to 9 are coverable; line 6 alone has no hit. */
const LCOV = text([
  "TN:",
  "SF:src/math.js",
  "DA:3,1",
  "DA:4,1",
  "DA:5,1",
  "DA:6,0",
  "DA:8,1",
  "DA:10,1",
  "end_of_record",
]);

const EXPECTED = {
  files: [
    {
      path: "NOTES.md",
      status: "added",
      addedLines: [[1, 2]],
      hunks: [{ oldStart: 0, oldLines: 0, newStart: 1, newLines: 2 }],
    },
    {
      path: "src/math.js",
      status: "modified",
      addedLines: [[4, 9]],
      hunks: [{ oldStart: 3, oldLines: 0, newStart: 4, newLines: 6 }],
    },
  ],
};

function text(lines: readonly string[]): string {
  return `${lines.join("\n")}\n`;
}

const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

// Variables that point git at another repository: an inherited one (a git hook running this suite) would send the
// fixture commands and the CLI's own git calls there instead of the temporary repository.
const GIT_LOCATION_VARIABLES = [
  "GIT_DIR",
  "GIT_WORK_TREE",
  "GIT_INDEX_FILE",
  "GIT_OBJECT_DIRECTORY",
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  "GIT_COMMON_DIR",
] as const;

function repositoryEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_CONFIG_NOSYSTEM: "1" };
  for (const name of GIT_LOCATION_VARIABLES) delete env[name];
  return env;
}

/** Runs `body` with the git location variables removed from `process.env`, which the in-process CLI's git inherits. */
async function withoutGitLocation<T>(body: () => Promise<T>): Promise<T> {
  const saved = new Map<string, string>();
  for (const name of GIT_LOCATION_VARIABLES) {
    const value = process.env[name];
    if (value !== undefined) saved.set(name, value);
    delete process.env[name];
  }
  try {
    return await body();
  } finally {
    for (const [name, value] of saved) process.env[name] = value;
  }
}

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8", env: repositoryEnv() });

function put(dir: string, files: Record<string, string>): void {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(join(dir, dirname(path)), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
}

interface Repository {
  dir: string;
  baseSha: string;
  headSha: string;
  /** `git diff --unified=0 base head`: what the compare API answers in this test. */
  diff: string;
}

/** A repository whose `main` holds src/math.js and whose `feature` commit creates NOTES.md and grows src/math.js. */
function repository(): Repository {
  // realpath: on macOS tmpdir() is behind a symlink, while git reports physical paths.
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "pharn-guard-changes-")));
  dirs.push(dir);
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.email", "test@example.com");
  git(dir, "config", "user.name", "test");
  git(dir, "config", "commit.gpgsign", "false");
  put(dir, { "src/math.js": BASE_MATH });
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "base");
  const baseSha = git(dir, "rev-parse", "HEAD").trim();
  git(dir, "checkout", "-q", "-b", "feature");
  put(dir, { "src/math.js": HEAD_MATH, "NOTES.md": NOTES });
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "change");
  const headSha = git(dir, "rev-parse", "HEAD").trim();
  const diff = git(dir, "diff", "--unified=0", baseSha, headSha);
  // The coverage the change's test run wrote, untracked.
  put(dir, { "coverage/lcov.info": LCOV });
  return { dir, baseSha, headSha, diff };
}

async function cliReport(repo: Repository): Promise<unknown> {
  const { main } = await import("../src/main.js");
  const { nodeDeps } = await import("../src/nodeDeps.js");
  const deps = nodeDeps(repo.dir);
  let out = "";
  let err = "";
  deps.stdout = (chunk) => {
    out += chunk;
  };
  deps.stderr = (chunk) => {
    err += chunk;
  };
  const code = await withoutGitLocation(() =>
    main(["check", "--base", repo.baseSha, "--coverage", "coverage/lcov.info", "--format", "json"], deps),
  );
  if (out === "") throw new Error(`no report was printed (exit ${code}): ${err}`);
  return JSON.parse(out);
}

/** The Action through its test harness, with no local git history: the diff comes from the compare API. */
async function actionReport(repo: Repository, mode: "pull_request" | "pr-number"): Promise<unknown> {
  const { run } = await import("../../action/src/run.js");
  const { harness, WORKSPACE } = await import("../../action/test/harness.js");
  const context =
    mode === "pull_request"
      ? {
          eventName: "pull_request",
          sha: repo.headSha,
          repo: { owner: "octo", repo: "demo" },
          payload: { pull_request: { number: 7, base: { sha: repo.baseSha }, head: { sha: repo.headSha } } },
        }
      : {
          eventName: "workflow_run",
          sha: "4".repeat(40),
          ref: "refs/heads/main",
          repo: { owner: "octo", repo: "demo" },
          issue: { owner: "octo", repo: "demo" },
          payload: { workflow_run: { id: 99, event: "pull_request", head_sha: repo.headSha } },
        };
  const h = harness({
    context: context as never,
    localGit: false,
    lsFiles: ["NOTES.md", "src/math.js"],
    files: { [`${WORKSPACE}/coverage/lcov.info`]: LCOV },
    inputs: {
      comment: "false",
      policy: "never",
      upload: "never",
      "github-token": "test-token",
      ...(mode === "pr-number" ? { "pr-number": "7", "head-sha": repo.headSha } : {}),
    },
  });
  const compareCalls: string[] = [];
  h.deps.api = {
    ...h.deps.api,
    async compareDiff(basehead: string) {
      compareCalls.push(basehead);
      return repo.diff;
    },
    async getPullRequest(pullNumber: number) {
      if (pullNumber !== 7) throw new Error("Not Found");
      return { baseSha: repo.baseSha, headSha: repo.headSha };
    },
    async listTree(_sha: string) {
      return { paths: ["NOTES.md", "src/math.js"], truncated: false };
    },
    async getPullRequestSignoff(_pullNumber: number) {
      return { author: { login: "octo-author", type: "User" }, labels: [], commits: undefined };
    },
    async listIssueEvents(_issueNumber: number, _page: number) {
      return { events: [], hasNext: false };
    },
  } as typeof h.deps.api;
  await run(h.deps);
  expect(compareCalls.length, `${mode}: the Action read the compare API's diff`).toBeGreaterThan(0);
  const body = h.written[h.outputs["report-path"] ?? ""];
  if (body === undefined) throw new Error(`${mode}: no report was written; failed: ${JSON.stringify(h.failed)}`);
  return JSON.parse(body);
}

let repo: Repository;

beforeAll(() => {
  repo = repository();
}, 60_000);

describe("the CLI and the Action carry changes (CORE-466)", { timeout: 120_000 }, () => {
  it("AC-8: the CLI on a real repository and the Action through the compare API and in PR-number mode all report the same changes, and each report validates", async () => {
    expect(repo.diff, "the zero-context NOTES.md hunk").toContain("@@ -0,0 +1,2 @@");
    expect(repo.diff, "the zero-context src/math.js hunk").toContain("@@ -3,0 +4,6 @@");

    const reports: Array<[string, unknown]> = [
      ["CLI", await cliReport(repo)],
      ["Action, compare API", await actionReport(repo, "pull_request")],
      ["Action, PR-number mode", await actionReport(repo, "pr-number")],
    ];
    for (const [label, report] of reports) {
      expect((report as { changes?: unknown }).changes, `${label}: changes`).toStrictEqual(EXPECTED);
      expectValidReport(report);
    }
  });
});
