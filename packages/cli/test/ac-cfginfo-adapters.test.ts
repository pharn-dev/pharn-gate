import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Report } from "@pharn-guard/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { expectValidReport } from "../../core/test/schema.js";

// config-changed-info-level-2 (CORE-415), AC-4: the CLI with --base and the Action with a local diff give check() what
// the two level rules read (the config's merge-base and head copies, and the workflow's), over real temporary git
// repositories with real git: the merge base on `main` holds config C and workflow W, and the pull request's commit on
// `feature` raises C's threshold and bumps W's node-version (H1), or only bumps W's node-version (H2). The Action reads
// H2 through the compare API: it runs in a depth-1 clone, where the base commit is not in the checkout. main(),
// nodeDeps(), run() and createNodeIo() are loaded inside each test body: the test is written before the adapters pass
// the config copies and before the level rules exist, so nothing the build changes may run while this file loads.

const CONFIG = ".pharn/ci.yml";
const CI = ".github/workflows/ci.yml";
const CODE = "CONFIG_CHANGED_IN_DIFF";
const LCOV = "SF:src/a.ts\nDA:1,1\nend_of_record\n";
const PACKAGE_JSON = `${JSON.stringify({ name: "demo", private: true, scripts: { test: "vitest run" } }, null, 2)}\n`;

const text = (lines: readonly string[]) => `${lines.join("\n")}\n`;

/** Config C of the SPEC's Data, with its threshold. */
const config = (threshold: number) =>
  text([
    "coverage:",
    "  file: coverage/lcov.info",
    `  threshold: ${threshold}`,
    "  exclude:",
    '    - "src/generated/**"',
    '    - "src/legacy/**"',
    "test_integrity:",
    "  mode: warn",
  ]);

/** Workflow W of the SPEC's Data, with its node-version. */
const workflow = (node: number) =>
  text([
    "name: CI",
    "on:",
    "  pull_request:",
    "permissions:",
    "  contents: read",
    "jobs:",
    "  lint:",
    "    runs-on: ubuntu-latest",
    "    timeout-minutes: 30",
    "    steps:",
    "      - uses: actions/checkout@v4",
    "      - run: npx biome check .",
    "  test:",
    "    runs-on: ubuntu-latest",
    "    timeout-minutes: 30",
    "    steps:",
    "      - uses: actions/checkout@v4",
    "      - uses: actions/setup-node@v4",
    "        with:",
    `          node-version: ${node}`,
    "      - run: npm ci",
    "      - run: npx vitest run",
    "      - uses: pharn-dev/pharn-guard@v0.12.0",
    "        with:",
    "          coverage-file: coverage/lcov.info",
    "          threshold: 80",
  ]);

const BASE = {
  "src/a.ts": "export const a = 1;\n",
  "package.json": PACKAGE_JSON,
  [CONFIG]: config(80),
  [CI]: workflow(22),
};
const H1 = { [CONFIG]: config(90), [CI]: workflow(24) };
const H2 = { [CI]: workflow(24) };

const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1" } });

function put(dir: string, files: Record<string, string>): void {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(join(dir, dirname(path)), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
}

interface Repository {
  /** The checkout the tool runs in, at the head commit of `feature`. */
  dir: string;
  baseSha: string;
  headSha: string;
  /** `git diff base...head` in the full repository: what the compare API returns. */
  diff: string;
}

/**
 * A repository whose `main` holds the base files and whose `feature` writes `change` over them. With `shallow`, the
 * checkout is a depth-1 `file://` clone of `feature` (a local clone without `file://` ignores `--depth`), so the base
 * commit is not in it. The coverage the pull request's test run wrote is put, untracked, into the checkout.
 */
function repository(change: Record<string, string>, shallow: boolean): Repository {
  // realpath: on macOS tmpdir() is behind a symlink, while git reports physical paths.
  const root = realpathSync(mkdtempSync(join(tmpdir(), "pharn-guard-cfginfo-")));
  dirs.push(root);
  const source = join(root, "source");
  mkdirSync(source);
  git(source, "init", "-q", "-b", "main");
  git(source, "config", "user.email", "test@example.com");
  git(source, "config", "user.name", "test");
  git(source, "config", "commit.gpgsign", "false");
  put(source, BASE);
  git(source, "add", "-A");
  git(source, "commit", "-q", "-m", "base");
  const baseSha = git(source, "rev-parse", "HEAD").trim();
  git(source, "checkout", "-q", "-b", "feature");
  put(source, change);
  git(source, "add", "-A");
  git(source, "commit", "-q", "-m", "change");
  const headSha = git(source, "rev-parse", "HEAD").trim();
  const diff = git(source, "diff", `${baseSha}...${headSha}`);
  let dir = source;
  if (shallow) {
    dir = join(root, "checkout");
    git(root, "clone", "-q", "--depth", "1", "--branch", "feature", `file://${source}`, dir);
    expect(() => git(dir, "cat-file", "-e", `${baseSha}^{commit}`), "the base commit is not in the checkout").toThrow();
  }
  put(dir, { "coverage/lcov.info": LCOV });
  return { dir, baseSha, headSha, diff };
}

async function cliRun(repo: Repository): Promise<Report> {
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
  const code = await main(["check", "--base", "main", "--format", "json", "--coverage", "coverage/lcov.info"], deps);
  if (out === "") throw new Error(`no report was printed (exit ${code}): ${err}`);
  return JSON.parse(out) as Report;
}

async function actionRun(repo: Repository): Promise<{ report: Report; compareCalls: string[] }> {
  const { run } = await import("../../action/src/run.js");
  const { createNodeIo } = await import("../../action/src/node-io.js");
  const io = createNodeIo(repo.dir);
  const inputs: Record<string, string> = {
    "coverage-file": "coverage/lcov.info",
    comment: "false",
    policy: "never",
    upload: "never",
  };
  const written = new Map<string, string>();
  const outputs: Record<string, string> = {};
  const failed: string[] = [];
  const compareCalls: string[] = [];
  const deps = {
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
      compareDiff: async (basehead: string) => {
        compareCalls.push(basehead);
        return repo.diff;
      },
      viewerLogin: async () => "github-actions[bot]",
      listComments: async () => [],
      createComment: async () => {},
      updateComment: async () => {},
      async getPullRequestSignoff(_pullNumber: number) {
        return { author: { login: "octo-author", type: "User" }, labels: [], commits: undefined };
      },
      async listIssueEvents(_issueNumber: number, _page: number) {
        return { events: [], hasNext: false };
      },
    },
    git: io.git,
    gitStream: io.gitStream,
    gitBatch: io.gitBatch,
    readFile: io.readFile,
    readFileStream: io.readFileStream,
    listDir: io.listDir,
    lstat: io.lstat,
    resolvePath: io.resolvePath,
    indexPython: async () => ({ available: false, reason: "not-needed" }),
    writeFile: async (path: string, body: string) => {
      written.set(path, body);
    },
    writeSummary: async () => {},
    info: () => {},
    warning: () => {},
    setOutput: (name: string, value: unknown) => {
      outputs[name] = String(value);
    },
    setFailed: (message: string) => {
      failed.push(message);
    },
    fetch: async () => new Response("{}", { status: 404 }),
    now: () => new Date("2026-12-08T12:00:00.000Z"),
  };
  await run(deps as never);
  const body = written.get(outputs["report-path"] ?? "");
  if (body === undefined) throw new Error(`no report was written; failed: ${JSON.stringify(failed)}`);
  return { report: JSON.parse(body) as Report, compareCalls };
}

const configMessages = (report: Report) => report.messages.filter((m) => String(m.code) === CODE);

let h1: Repository;
let h2Shallow: Repository;

beforeAll(() => {
  h1 = repository(H1, false);
  h2Shallow = repository(H2, true);
}, 60_000);

describe("the CLI with --base and the Action with a local diff give check() the copies the level rules read (CORE-415)", () => {
  it("AC-4: on H1 the CLI and the local-diff Action report one info message naming the config and the workflow; the Action on H2 through the compare API keeps warn", async () => {
    const cli = await cliRun(h1);
    const action = await actionRun(h1);
    expect(action.compareCalls, "H1: the Action read the local diff").toEqual([]);
    for (const [label, report] of [
      ["CLI on H1", cli],
      ["Action on H1, local diff", action.report],
    ] as const) {
      expectValidReport(report);
      const messages = configMessages(report);
      expect(messages, `${label}: one ${CODE}`).toHaveLength(1);
      expect(messages[0]?.text, `${label}: names the config`).toContain(CONFIG);
      expect(messages[0]?.text, `${label}: names the workflow`).toContain(CI);
      expect(messages[0]?.level, `${label}: level`).toBe("info");
    }

    const compare = await actionRun(h2Shallow);
    expect(compare.compareCalls.length, "H2: the Action read the compare API's diff").toBeGreaterThan(0);
    expectValidReport(compare.report);
    const messages = configMessages(compare.report);
    expect(messages, `Action on H2, compare API: one ${CODE}`).toHaveLength(1);
    expect(messages[0]?.level, "Action on H2, compare API: level").toBe("warn");
  }, 120_000);
});
