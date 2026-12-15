import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { gitDiffArgs, parseUnifiedDiff } from "@pharn-guard/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { TestSources } from "../../core/src/testSources.js";
import { type GatherSourcesOptions, gatherSources } from "../src/gatherSources.js";
import { runGit, runGitBatch, runRevisions } from "../src/index.js";

// CORE-426: gatherSources() reads the JS/TS and Python source files a change adds, modifies or renames at the merge base
// and at HEAD, for TI13, in a read of its own (`sourceCopies`). The tests run real git on temporary repositories.

type Repo = { dir: string; baseSha: string; headSha: string };

const repos: string[] = [];

function sh(dir: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim();
}

function put(dir: string, path: string, text: string): void {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), text);
}

function makeRepo(name: string, base: (dir: string) => void, head: (dir: string) => void): Repo {
  // realpath: on macOS tmpdir() is behind a symlink, while git reports physical paths.
  const dir = realpathSync(mkdtempSync(join(tmpdir(), `pharn-guard-copies-${name}-`)));
  repos.push(dir);
  sh(dir, "init", "-q", "-b", "main");
  sh(dir, "config", "user.email", "test@example.com");
  sh(dir, "config", "user.name", "test");
  sh(dir, "config", "commit.gpgsign", "false");
  base(dir);
  sh(dir, "add", "-A");
  sh(dir, "commit", "-q", "-m", "base");
  const baseSha = sh(dir, "rev-parse", "HEAD");
  head(dir);
  sh(dir, "add", "-A");
  sh(dir, "commit", "-q", "-m", "head");
  return { dir, baseSha, headSha: sh(dir, "rev-parse", "HEAD") };
}

const OLD = "export function f() {\n  return 1;\n}\n";
const NEW = "export function f() {\n  return 2;\n}\n";

let changed: Repo;
let renamed: Repo;
let testOnly: Repo;
let docOnly: Repo;

beforeAll(() => {
  changed = makeRepo(
    "changed",
    (dir) => {
      put(dir, "src/a.ts", OLD);
      put(dir, "src/gone.ts", OLD);
    },
    (dir) => {
      put(dir, "src/a.ts", NEW);
      put(dir, "src/added.py", "x = 1\n");
      rmSync(join(dir, "src/gone.ts"));
    },
  );
  renamed = makeRepo(
    "renamed",
    (dir) => put(dir, "src/old.ts", `${OLD}// a line that keeps the files similar\n// and another\n`),
    (dir) => {
      rmSync(join(dir, "src/old.ts"));
      put(dir, "src/new.ts", `${NEW}// a line that keeps the files similar\n// and another\n`);
    },
  );
  testOnly = makeRepo(
    "test-only",
    (dir) => put(dir, "src/a.test.ts", "it('a', () => {});\n"),
    (dir) => put(dir, "src/a.test.ts", "it('a', () => {});\nit('b', () => {});\n"),
  );
  docOnly = makeRepo(
    "doc-only",
    (dir) => put(dir, "README.md", "# a\n"),
    (dir) => put(dir, "README.md", "# a\nb\n"),
  );
}, 120_000);

afterAll(() => {
  for (const dir of repos) rmSync(dir, { recursive: true, force: true });
});

/** gatherSources() on the head commit's local diff of `repo`, as the CLI runs it, with the batch inputs it sent. */
async function gather(repo: Repo, over: Partial<GatherSourcesOptions> = {}) {
  const inputs: string[] = [];
  const deps = {
    git: (args: string[]) => runGit(repo.dir, args),
    gitBatch: (args: string[], input: string) => {
      inputs.push(input);
      return runGitBatch(repo.dir, args, input);
    },
  };
  const parsed = parseUnifiedDiff(await deps.git(gitDiffArgs(repo.baseSha, repo.headSha)));
  const lines: string[] = [];
  const gathered = await gatherSources(deps, {
    diff: { parsed },
    revisions: runRevisions(deps, repo.baseSha),
    checkout: "head",
    repoFiles: sh(repo.dir, "ls-files").split("\n").sort(),
    testIntegrityMode: { input: "block" },
    dependencySettings: undefined,
    policy: undefined,
    log: (line) => lines.push(line),
    warn: (line) => lines.push(`warn ${line}`),
    ...over,
  });
  return { gathered, inputs, lines };
}

const side = (sources: TestSources | undefined, which: "base" | "head") => {
  const found = sources?.[which];
  return found !== undefined && "files" in found ? found.files : [];
};

describe("CORE-426: gatherSources() reads the changed source files for TI13", () => {
  it("reads a modified file at both sides and an added file at HEAD, and no deleted file", async () => {
    const { gathered } = await gather(changed);
    expect(side(gathered.sourceCopies, "base").map((f) => [f.path, f.text])).toEqual([["src/a.ts", OLD]]);
    expect(side(gathered.sourceCopies, "head").map((f) => [f.path, f.text])).toEqual([
      ["src/a.ts", NEW],
      ["src/added.py", "x = 1\n"],
    ]);
  }, 60_000);

  it("reads a renamed file at its old path at the merge base", async () => {
    const { gathered } = await gather(renamed);
    expect(side(gathered.sourceCopies, "base").map((f) => f.path)).toEqual(["src/old.ts"]);
    expect(side(gathered.sourceCopies, "head").map((f) => f.path)).toEqual(["src/new.ts"]);
  }, 60_000);

  it("leaves sourceCopies absent, and sends no batch input naming a source path, when only a test file or a .md file changes", async () => {
    for (const repo of [testOnly, docOnly]) {
      const { gathered, inputs } = await gather(repo);
      expect(gathered).not.toHaveProperty("sourceCopies");
      expect(inputs.some((input) => /\.(ts|py):?/.test(input) && !input.includes(".test.ts"))).toBe(false);
    }
  }, 60_000);

  it("leaves sourceCopies absent in mode off and for a compare-API diff", async () => {
    const off = await gather(changed, { testIntegrityMode: { input: "off" } });
    expect(off.gathered).not.toHaveProperty("sourceCopies");
    const text = await runGit(changed.dir, gitDiffArgs(changed.baseSha, changed.headSha));
    const api = await gather(changed, { diff: { text }, revisions: undefined, checkout: "unknown" });
    expect(api.gathered).not.toHaveProperty("sourceCopies");
  }, 60_000);

  it("says nothing about TI13 when the base does not resolve", async () => {
    const { gathered, lines } = await gather(changed, {
      revisions: runRevisions(
        { git: (args: string[]) => runGit(changed.dir, args) },
        "0000000000000000000000000000000000000000",
      ),
    });
    expect(gathered).not.toHaveProperty("sourceCopies");
    expect(lines.filter((line) => line.includes("TI13"))).toEqual([]);
  }, 60_000);
});
