import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { DiffFile, PythonIndexRun, PythonSourceFile } from "../../core/src/index.js";

// CORE-643. gatherSources reads the changed Python source files at HEAD, in a read of their own, only when a Python test
// file is indexed, and gives them to the indexer as its second argument only when at least one was read. Git is real
// (temporary repositories); the indexer is a recording fake, so no interpreter runs.

interface Repo {
  dir: string;
  baseId: string;
}

const dirs: string[] = [];

function repo(name: string, baseFiles: Record<string, string>, headFiles: Record<string, string>): Repo {
  // realpath: on macOS tmpdir() is behind a symlink, while git reports physical paths.
  const dir = realpathSync(mkdtempSync(join(tmpdir(), `pharn-guard-pysrc-${name}-`)));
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
const NO_RUN: PythonIndexRun = { available: false, reason: "python-failed", detail: "fake" };

async function gather(r: Repo, changed: readonly string[]) {
  const io = await import("../src/index.js");
  const gitBatchCalls: string[][] = [];
  const gitBatchInputs: string[] = [];
  const indexerCalls: { files: PythonSourceFile[]; changed: readonly PythonSourceFile[] | undefined; arity: number }[] =
    [];
  const deps = {
    git: (args: string[]) => io.runGit(r.dir, args),
    gitBatch: (args: string[], input: string) => {
      gitBatchCalls.push(args);
      gitBatchInputs.push(input);
      return io.runGitBatch(r.dir, args, input);
    },
    indexPython: async (...args: [readonly PythonSourceFile[], (readonly PythonSourceFile[])?]) => {
      indexerCalls.push({ files: [...args[0]], changed: args[1], arity: args.length });
      return NO_RUN;
    },
  };
  const repoFiles = (await deps.git(["ls-files"])).split("\n").filter((line) => line !== "");
  const gathered = await io.gatherSources(deps, {
    diff: { parsed: changed.map(modified) },
    revisions: io.runRevisions(deps, r.baseId),
    checkout: "head",
    repoFiles,
    testIntegrityMode: { input: "block" },
    dependencySettings: { input: "never" },
    policy: undefined,
    log: () => {},
    warn: () => {},
  });
  return { gathered, gitBatchCalls, gitBatchInputs, indexerCalls };
}

let withBoth: Repo;
let testOnly: Repo;
let sourceOnly: Repo;

beforeAll(() => {
  withBoth = repo(
    "both",
    { "tests/test_a.py": "def test_a():\n    assert 1\n", "pkg/mod.py": "def f():\n    return 1\n" },
    { "tests/test_a.py": "def test_a():\n    assert 2\n", "pkg/mod.py": "def f():\n    return 2\n" },
  );
  testOnly = repo(
    "test-only",
    { "tests/test_a.py": "def test_a():\n    assert 1\n", "pkg/mod.py": "def f():\n    return 1\n" },
    { "tests/test_a.py": "def test_a():\n    assert 2\n", "pkg/mod.py": "def f():\n    return 1\n" },
  );
  sourceOnly = repo(
    "source-only",
    { "src/a.test.ts": "test('a', () => {});\n", "pkg/mod.py": "def f():\n    return 1\n" },
    { "src/a.test.ts": "test('a', () => {});\n", "pkg/mod.py": "def f():\n    return 2\n" },
  );
}, 120_000);

afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

describe("CORE-643: the changed Python source files reach the indexer", () => {
  it("gives the HEAD text of a changed .py source file as the indexer's second argument, beside a .py test file", async () => {
    const { indexerCalls } = await gather(withBoth, ["tests/test_a.py", "pkg/mod.py"]);
    expect(indexerCalls).toHaveLength(1);
    expect(indexerCalls[0]?.arity).toBe(2);
    expect(indexerCalls[0]?.files.map((file) => file.path)).toEqual(["tests/test_a.py", "tests/test_a.py"]);
    expect(indexerCalls[0]?.changed).toEqual([{ path: "pkg/mod.py", text: "def f():\n    return 2\n" }]);
  });

  it("calls the indexer with one argument when no changed .py source file exists, and makes today's git calls", async () => {
    const { indexerCalls, gitBatchCalls } = await gather(testOnly, ["tests/test_a.py"]);
    expect(indexerCalls).toHaveLength(1);
    expect(indexerCalls[0]?.arity).toBe(1);
    // the test read's two batch calls per side (check, then read); the source read makes no call when nothing is selected
    const withSource = await gather(withBoth, ["tests/test_a.py", "pkg/mod.py"]);
    expect(withSource.gitBatchCalls.length).toBeGreaterThan(gitBatchCalls.length);
  });

  it("neither reads a source nor calls the indexer for a changed .py source file and no .py test file", async () => {
    const { indexerCalls, gitBatchCalls, gitBatchInputs, gathered } = await gather(sourceOnly, [
      "src/a.test.ts",
      "pkg/mod.py",
    ]);
    expect(indexerCalls).toEqual([]);
    expect(gathered.pythonTestIndex).toBeUndefined();
    const control = await gather(sourceOnly, ["src/a.test.ts"]);
    // The two extra calls are TI13's read of the changed source file (CORE-426): its check and its read. The TI12 source
    // read stays absent.
    expect(gitBatchCalls.length).toBe(control.gitBatchCalls.length + 2);
    const singleLine = gitBatchInputs.filter(
      (input) => input.split("\n").filter((line) => line !== "").length === 1 && input.includes(":pkg/mod.py"),
    );
    expect(singleLine, "no batch input asks for pkg/mod.py at HEAD alone").toEqual([]);
  });
});
