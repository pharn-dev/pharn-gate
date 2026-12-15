import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Report } from "@pharn-guard/core";
import { afterAll, describe, expect, it } from "vitest";
import { expectValidReport } from "../../core/test/schema.js";

// CORE-408 on the Action's default depth-1 checkout: a real temporary repository (the base commit on `main`, the pull
// request's commit on `feature`) is cloned with `git clone --depth 1 file://…`, so the base commit is not in the
// checkout, the diff comes from the compare API (a fake that returns the source repository's base...head diff), and
// the config's copy at the merge base cannot be read. run() and createNodeIo() are loaded inside each test body. The
// new code is not in the MessageCode union while these tests are written, so codes are compared as plain strings.
// Inputs: fixtures/config-at-merge-base/.

const FIXTURES = new URL("../../../fixtures/config-at-merge-base/", import.meta.url);
const fixture = (path: string) => readFileSync(new URL(path, FIXTURES), "utf8");
const CONFIG = ".pharn/ci.yml";
const CODE: string = "CONFIG_BASE_UNREADABLE";
const LABEL = "pharn/accepted";
const AUTHOR = { login: "octo-author", type: "User" };
const REVIEWER = { login: "Reviewer-1", type: "User" };
const TEST_FILE = "src/a.test.ts";
const TEST_TEXT = [
  'import { expect, it } from "vitest";',
  'import { a1 } from "./a.js";',
  "",
  'it("reads a1", () => {',
  "  expect(a1).toBe(1);",
  "});",
  "",
].join("\n");

/** A file of the tree: its text, or null to delete it. */
type Entry = string | null;

const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1" } });

function put(dir: string, path: string, entry: Entry): void {
  const full = join(dir, path);
  if (entry === null) {
    unlinkSync(full);
    return;
  }
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, entry);
}

interface Shallow {
  /** The depth-1 clone of `feature`: the Action's workspace. */
  dir: string;
  baseSha: string;
  headSha: string;
  /** `git diff base...head` in the full source repository: what the compare API returns. */
  diff: string;
}

/**
 * A source repository whose `main` holds the base files plus two empty sources and whose `feature` adds the change,
 * and a depth-1 `file://` clone of `feature` (a local clone without `file://` ignores `--depth`). The coverage the pull
 * request's test run wrote is put, untracked, into the clone.
 */
function shallowRepository(base: Record<string, Entry>, change: Record<string, Entry>): Shallow {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "pharn-guard-core408-")));
  dirs.push(root);
  const source = join(root, "source");
  mkdirSync(source);
  git(source, "init", "-q", "-b", "main");
  git(source, "config", "user.email", "test@example.com");
  git(source, "config", "user.name", "test");
  git(source, "config", "commit.gpgsign", "false");
  for (const [path, entry] of Object.entries({ "src/a.ts": "", "src/b.ts": "", ...base })) put(source, path, entry);
  git(source, "add", "-A");
  git(source, "commit", "-q", "-m", "base");
  const baseSha = git(source, "rev-parse", "HEAD").trim();
  git(source, "checkout", "-q", "-b", "feature");
  for (const [path, entry] of Object.entries({
    "src/a.ts": "export const a1 = 1;\nexport const a2 = 2;\n",
    "src/b.ts": "export const b1 = 1;\nexport const b2 = 2;\n",
    ...change,
  }))
    put(source, path, entry);
  git(source, "add", "-A");
  git(source, "commit", "-q", "-m", "change");
  const headSha = git(source, "rev-parse", "HEAD").trim();
  const diff = git(source, "diff", `${baseSha}...${headSha}`);
  const dir = join(root, "checkout");
  git(root, "clone", "-q", "--depth", "1", "--branch", "feature", `file://${source}`, dir);
  // Control: the base commit is not in the checkout.
  expect(() => git(dir, "cat-file", "-e", `${baseSha}^{commit}`), "the base commit is not in the checkout").toThrow();
  put(dir, "coverage/lcov.info", fixture("coverage.info"));
  return { dir, baseSha, headSha, diff };
}

interface RunOptions {
  inputs?: Record<string, string>;
  /** The accept label's `labeled` event, made by this actor. */
  labelledBy?: { login: string; type: string };
}

async function actionRun(repo: Shallow, options: RunOptions = {}) {
  const { run } = await import("../src/run.js");
  const { createNodeIo } = await import("../src/node-io.js");
  const io = createNodeIo(repo.dir);
  const inputs: Record<string, string> = {
    "coverage-file": "coverage/lcov.info",
    comment: "false",
    policy: "never",
    upload: "never",
    ...options.inputs,
  };
  const written = new Map<string, string>();
  const outputs: Record<string, string> = {};
  const failed: string[] = [];
  const fetched: string[] = [];
  const compareCalls: string[] = [];
  const gitCalls: string[][] = [];
  const events =
    options.labelledBy === undefined
      ? []
      : [
          {
            id: 2001,
            event: "labeled",
            actor: options.labelledBy,
            label: { name: LABEL, color: "0e8a16" },
            created_at: "2026-11-28T10:00:00Z",
          },
        ];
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
        return {
          author: AUTHOR,
          labels: options.labelledBy === undefined ? [] : [{ name: LABEL, color: "0e8a16" }],
          commits: undefined,
        };
      },
      async listIssueEvents(_issueNumber: number, page: number) {
        return { events: page === 1 ? events : [], hasNext: false };
      },
    },
    git: (args: string[]) => {
      gitCalls.push(args);
      return io.git(args);
    },
    gitStream: (args: string[]) => {
      gitCalls.push(args);
      return io.gitStream(args);
    },
    gitBatch: io.gitBatch,
    readFile: io.readFile,
    readFileStream: io.readFileStream,
    listDir: io.listDir,
    lstat: io.lstat,
    resolvePath: io.resolvePath,
    indexPython: async () => ({ available: false, reason: "not-needed" }),
    writeFile: async (path: string, text: string) => {
      written.set(path, text);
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
    fetch: async (url: string) => {
      fetched.push(String(url));
      return new Response("{}", { status: 404 });
    },
    now: () => new Date("2026-11-28T12:00:00.000Z"),
  };
  await run(deps as never);
  const text = written.get(outputs["report-path"] ?? "");
  if (text === undefined) throw new Error(`no report was written; failed: ${JSON.stringify(failed)}`);
  const report = JSON.parse(text) as Report;
  expectValidReport(report);
  return { report, failed, fetched, compareCalls, gitCalls };
}

/** The report's messages with the given code, the code read as a plain string. */
const withCode = (report: Report, code: string) => report.messages.filter((m) => (m.code as string) === code);

/** The base config sets threshold 80; the pull request appends a comment line to it. */
const BASE_CONFIG = fixture("threshold-raised/base-ci.yml");
const COMMENTED_CONFIG = `${BASE_CONFIG}# a comment line\n`;

describe("CORE-408: the Action on a depth-1 checkout fails a change to the config whose base copy it cannot read", () => {
  it("AC-4: a comment line appended to .pharn/ci.yml (threshold 80 at the base), no threshold input: one CONFIG_BASE_UNREADABLE error naming the path and fetch-depth: 0, verdict fail, step failed, one compare call, no fetch", async () => {
    const repo = shallowRepository({ [CONFIG]: BASE_CONFIG }, { [CONFIG]: COMMENTED_CONFIG });
    const result = await actionRun(repo);
    // The diff came from the compare API, once, and no network fetch or git fetch was made.
    expect(result.compareCalls, "the compare API is called once").toEqual([`${repo.baseSha}...${repo.headSha}`]);
    expect(result.fetched, "no fetch").toEqual([]);
    expect(
      result.gitCalls.filter((args) => args.includes("fetch")),
      "no git fetch",
    ).toEqual([]);
    // Control: the change touches the config in use, and CONFIG_CHANGED_IN_DIFF says its base copy could not be read.
    const changed = withCode(result.report, "CONFIG_CHANGED_IN_DIFF");
    expect(changed, "CONFIG_CHANGED_IN_DIFF").toHaveLength(1);
    expect(changed[0]?.text, "the base copy is unreadable").toContain("could not be read at the merge base");
    const unreadable = withCode(result.report, CODE);
    expect(unreadable, `one ${CODE} message`).toHaveLength(1);
    expect(unreadable[0]?.level).toBe("error");
    expect(unreadable[0]?.text).toContain(".pharn/ci.yml");
    expect(unreadable[0]?.text).toContain("fetch-depth: 0");
    expect(result.report.verdict).toBe("fail");
    expect(result.failed, "the step is marked failed").toHaveLength(1);
  }, 60_000);

  it("AC-5: the delete variant fails with the error; a change that leaves the config alone is graded against 80 from the working tree; a config the change adds gets no error", async () => {
    // A change that leaves the config alone: the working tree's config is read and its threshold 80 applies.
    const untouched = await actionRun(shallowRepository({ [CONFIG]: BASE_CONFIG }, {}));
    expect(withCode(untouched.report, CODE), `untouched: no ${CODE}`).toEqual([]);
    expect(untouched.report.diffCoverage?.threshold, "untouched: threshold 80 from the working tree").toBe(80);
    // A config the change adds where the base has none: it runs on the inputs and defaults, with no error.
    const added = await actionRun(shallowRepository({}, { [CONFIG]: BASE_CONFIG }));
    expect(withCode(added.report, CODE), `added: no ${CODE}`).toEqual([]);
    // A change that deletes the config.
    const deleted = await actionRun(shallowRepository({ [CONFIG]: BASE_CONFIG }, { [CONFIG]: null }));
    expect(deleted.compareCalls, "deleted: the compare API is called once").toHaveLength(1);
    expect(
      withCode(deleted.report, CODE).map((m) => m.level),
      `deleted: one ${CODE} error`,
    ).toEqual(["error"]);
    expect(deleted.report.verdict, "deleted: verdict").toBe("fail");
  }, 90_000);

  it("AC-7: with a test file deleted too, mode block and the accept label from a reviewer who is not the author: TEST_INTEGRITY_ACCEPTED, CONFIG_BASE_UNREADABLE stays an error, verdict fail", async () => {
    const repo = shallowRepository(
      { [CONFIG]: BASE_CONFIG, [TEST_FILE]: TEST_TEXT },
      { [CONFIG]: COMMENTED_CONFIG, [TEST_FILE]: null },
    );
    const result = await actionRun(repo, { inputs: { "test-integrity": "block" }, labelledBy: REVIEWER });
    expect(withCode(result.report, "TEST_INTEGRITY_ACCEPTED"), "TEST_INTEGRITY_ACCEPTED").toHaveLength(1);
    expect(
      withCode(result.report, CODE).map((m) => m.level),
      `${CODE} stays an error`,
    ).toEqual(["error"]);
    expect(result.report.verdict).toBe("fail");
    expect(result.failed, "the step is marked failed").toHaveLength(1);
  }, 60_000);
});
