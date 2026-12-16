import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { DiffFile } from "../../core/src/index.js";

// CORE-622. gatherSources reads the changed workflow files in a read of its own, with its own budget, and merges them
// into the test sources. Git is real (temporary repositories); every call of gitBatch is recorded. No commit tracks an
// agent config or instruction file, a `.gitattributes`, a `package.json` or a `.py` file, so only the test read and the
// workflow read can call gitBatch.

const CI = ".github/workflows/ci.yml";
const WORKFLOW_BASE =
  "name: CI\non:\n  pull_request:\njobs:\n  a:\n    runs-on: x\n    steps:\n      - run: pnpm test\n";
const WORKFLOW_HEAD = `${WORKFLOW_BASE}      - run: echo head\n`;
const TEST_COUNT = 200;
const testPath = (i: number) => `src/t${String(i).padStart(3, "0")}.test.ts`;

interface Repo {
  dir: string;
  baseId: string;
}

const dirs: string[] = [];

function repo(name: string, baseFiles: Record<string, string>, headFiles: Record<string, string>): Repo {
  // realpath: on macOS tmpdir() is behind a symlink, while git reports physical paths.
  const dir = realpathSync(mkdtempSync(join(tmpdir(), `pharn-guard-ti11-${name}-`)));
  dirs.push(dir);
  const sh = (...args: string[]) => execFileSync("git", args, { cwd: dir, encoding: "utf8" });
  const put = (files: Record<string, string>) => {
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), text);
    }
  };
  sh("init", "-q", "-b", "main");
  sh("config", "user.email", "test@example.com");
  sh("config", "user.name", "test");
  sh("config", "commit.gpgsign", "false");
  put(baseFiles);
  sh("add", "-A");
  sh("commit", "-q", "-m", "base");
  const baseId = sh("rev-parse", "HEAD").trim();
  sh("checkout", "-q", "-b", "feature");
  put(headFiles);
  sh("add", "-A");
  sh("commit", "-q", "-m", "feature");
  return { dir, baseId };
}

const modified = (path: string): DiffFile => ({ path, oldPath: path, status: "modified", addedLines: [1] });

async function gather(r: Repo, changed: readonly string[]) {
  const io = await import("../src/index.js");
  const calls: { args: string[]; input: string }[] = [];
  const deps = {
    git: (args: string[]) => io.runGit(r.dir, args),
    gitBatch: (args: string[], input: string) => {
      calls.push({ args, input });
      return io.runGitBatch(r.dir, args, input);
    },
  };
  const repoFiles = (await deps.git(["ls-files"])).split("\n").filter((line) => line !== "");
  const lines: string[] = [];
  const gathered = await io.gatherSources(deps, {
    diff: { parsed: changed.map(modified) },
    revisions: io.runRevisions(deps, r.baseId),
    checkout: "head",
    repoFiles,
    testIntegrityMode: { input: "block" },
    dependencySettings: { input: "never" },
    policy: undefined,
    log: (line) => lines.push(line),
    warn: (line) => lines.push(line),
  });
  return { gathered, calls, lines };
}

const batchChecks = (calls: readonly { args: string[] }[]) => calls.filter((c) => c.args.includes("--batch-check"));
const batchReads = (calls: readonly { args: string[] }[]) => calls.filter((c) => c.args.includes("--batch"));

let many: Repo;
let one: Repo;
let oneWorkflowChanged: Repo;

beforeAll(() => {
  const tests = (text: string) => Object.fromEntries(Array.from({ length: TEST_COUNT }, (_, i) => [testPath(i), text]));
  many = repo(
    "many",
    { ...tests("test('a', () => {});\n"), [CI]: WORKFLOW_BASE },
    { ...tests("test('b', () => {});\n"), [CI]: WORKFLOW_HEAD },
  );
  one = repo(
    "one",
    { "src/a.test.ts": "test('a', () => {});\n", [CI]: WORKFLOW_BASE },
    { "src/a.test.ts": "test('b', () => {});\n" },
  );
  oneWorkflowChanged = repo(
    "one-wf",
    { "src/a.test.ts": "test('a', () => {});\n", [CI]: WORKFLOW_BASE },
    { "src/a.test.ts": "test('b', () => {});\n", [CI]: WORKFLOW_HEAD },
  );
}, 120_000);

afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

describe("CORE-622: the workflow read", () => {
  it("has a budget of its own: 200 modified test files and a modified workflow are all read on both sides, none dropped", async () => {
    const changed = [...Array.from({ length: TEST_COUNT }, (_, i) => testPath(i)), CI];
    const { gathered } = await gather(many, changed);
    const sources = gathered.testSources;
    expect(sources).toBeDefined();
    for (const side of [sources?.base, sources?.head]) {
      expect(side !== undefined && "files" in side).toBe(true);
      if (side === undefined || !("files" in side)) continue;
      expect(side.dropped).toEqual([]);
      expect(side.files).toHaveLength(TEST_COUNT + 1);
      expect(side.files.some((file) => file.path === CI)).toBe(true);
    }
    const base = sources?.base;
    const workflowBase = base !== undefined && "files" in base ? base.files.find((f) => f.path === CI) : undefined;
    expect(workflowBase?.text).toBe(WORKFLOW_BASE);
    const head = sources?.head;
    const workflowHead = head !== undefined && "files" in head ? head.files.find((f) => f.path === CI) : undefined;
    expect(workflowHead?.text).toBe(WORKFLOW_HEAD);
  }, 60_000);

  it("makes no extra read when no workflow changes: exactly one batch-check and one batch read, none naming a workflow", async () => {
    const { gathered, calls } = await gather(one, ["src/a.test.ts"]);
    expect(batchChecks(calls)).toHaveLength(1);
    expect(batchReads(calls)).toHaveLength(1);
    expect(calls).toHaveLength(2);
    for (const call of calls) expect(call.input).not.toContain(".github/workflows/");
    const head = gathered.testSources?.head;
    expect(head !== undefined && "files" in head && head.files.map((f) => f.path)).toEqual(["src/a.test.ts"]);
  }, 60_000);

  it("makes one extra read when a workflow changes: two batch-checks and two batch reads, the workflow's two copies in files", async () => {
    const { gathered, calls } = await gather(oneWorkflowChanged, ["src/a.test.ts", CI]);
    expect(batchChecks(calls)).toHaveLength(2);
    expect(batchReads(calls)).toHaveLength(2);
    expect(calls).toHaveLength(4);
    for (const side of [gathered.testSources?.base, gathered.testSources?.head]) {
      expect(side !== undefined && "files" in side).toBe(true);
      if (side === undefined || !("files" in side)) continue;
      expect(side.files.map((f) => f.path)).toEqual([CI, "src/a.test.ts"]);
    }
  }, 60_000);
});
