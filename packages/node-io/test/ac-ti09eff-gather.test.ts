import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { type DiffFile, gitDiffArgs, parseUnifiedDiff } from "@pharn-guard/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Report } from "../../core/src/report.js";
import type { TestSources } from "../../core/src/testSources.js";
import { fixture } from "../../core/test/helpers.js";
import { expectValidReport } from "../../core/test/schema.js";

// CORE-614 (N1.9). When the diff touches one of the five root coverage.py files (.coveragerc, .coveragerc.toml,
// setup.cfg, tox.ini, pyproject.toml), node-io's gatherSources() reads every one of them that exists on a side, at the
// merge base and at HEAD, and reads them before the modified test files so the 200-file cap cannot drop one. The tests
// run real git on temporary repositories. gatherSources and check() are loaded inside the test body: the AC test is
// written before node-io reads the untouched root files, so nothing that depends on it may run while the file loads.

const TEST_FILES = 199;

type Repo = { dir: string; baseSha: string; headSha: string };

const repos: string[] = [];

function sh(dir: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim();
}

function put(dir: string, path: string, text: string): void {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), text);
}

/** A temporary repository with a base commit and a head commit, each written by its callback. */
function makeRepo(name: string, base: (dir: string) => void, head: (dir: string) => void): Repo {
  // realpath: on macOS tmpdir() is behind a symlink, while git reports physical paths.
  const dir = realpathSync(mkdtempSync(join(tmpdir(), `pharn-guard-ti09eff-${name}-`)));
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

const testFile = (i: number) => `src/cart${String(i).padStart(3, "0")}.test.ts`;
const testText = (i: number, version: number) =>
  `import { expect, it } from "vitest";\n\nit("cart ${i}", () => {\n  expect(${version}).toBe(${version});\n});\n`;

let capped: Repo;
let shadowed: Repo;

beforeAll(() => {
  capped = makeRepo(
    "cap",
    (dir) => {
      for (let i = 0; i < TEST_FILES; i++) put(dir, testFile(i), testText(i, 1));
      put(dir, "pyproject.toml", '[project]\nname = "demo"\n\n[tool.coverage.report]\nfail_under = 90\n');
      put(dir, "setup.cfg", "[metadata]\nname = demo\n");
      put(dir, "tox.ini", "[tox]\nenvlist = py312\n");
    },
    (dir) => {
      for (let i = 0; i < TEST_FILES; i++) put(dir, testFile(i), testText(i, 2));
      const pyproject = '[project]\nname = "demo"\nversion = "2"\n\n[tool.coverage.report]\nfail_under = 90\n';
      put(dir, "pyproject.toml", pyproject);
    },
  );
  shadowed = makeRepo(
    "shadow",
    (dir) => {
      put(dir, "src/cart.ts", "export const total = (items: number[]) => items.reduce((a, b) => a + b, 0);\n");
      put(dir, "pyproject.toml", "[tool.coverage.report]\nfail_under = 90\n");
    },
    (dir) => {
      put(dir, ".coveragerc", "");
    },
  );
}, 120_000);

afterAll(() => {
  for (const dir of repos) rmSync(dir, { recursive: true, force: true });
});

/** gatherSources() on the head commit's diff of `repo`, as the CLI runs it; the parsed diff and the file list too. */
async function gather(repo: Repo): Promise<{ sources: TestSources; parsed: DiffFile[]; repoFiles: string[] }> {
  const io = await import("../src/index.js");
  const { gatherSources } = await import("../src/gatherSources.js");
  const deps = {
    git: (args: string[]) => io.runGit(repo.dir, args),
    gitBatch: (args: string[], input: string) => io.runGitBatch(repo.dir, args, input),
  };
  const parsed = parseUnifiedDiff(await deps.git(gitDiffArgs(repo.baseSha, repo.headSha)));
  const repoFiles = sh(repo.dir, "ls-files").split("\n").sort();
  const lines: string[] = [];
  const gathered = await gatherSources(deps, {
    diff: { parsed },
    revisions: io.runRevisions(deps, repo.baseSha),
    checkout: "head",
    repoFiles,
    testIntegrityMode: { input: "block" },
    dependencySettings: undefined,
    policy: undefined,
    log: (line) => lines.push(line),
    warn: (line) => lines.push(`warn ${line}`),
  });
  const sources = gathered.testSources;
  if (sources === undefined || "unavailable" in sources.base || "unavailable" in sources.head) {
    throw new Error(`the test sources are unavailable: ${JSON.stringify(sources)} (${lines.join("; ")})`);
  }
  return { sources, parsed, repoFiles };
}

const filesOf = (side: TestSources["base"]) => ("files" in side ? side.files.map((f) => f.path) : []);

describe("CORE-614: gatherSources() reads every root coverage.py file first", () => {
  it("AC-16: a head commit that modifies 199 test files and the root pyproject.toml, beside a committed setup.cfg and tox.ini, gives both sides the text of pyproject.toml, setup.cfg and tox.ini, and drops at least one modified test file at head with over-file-cap", async () => {
    const { sources, parsed } = await gather(capped);
    expect(parsed.length, "the head commit's diff touches the test files and pyproject.toml").toBe(TEST_FILES + 1);
    for (const side of ["base", "head"] as const) {
      const files = filesOf(sources[side]);
      for (const path of ["pyproject.toml", "setup.cfg", "tox.ini"]) {
        expect(files, `${side}: ${path} read`).toContain(path);
      }
    }
    const head = sources.head;
    const dropped = "dropped" in head ? head.dropped : [];
    const cappedTests = dropped.filter((d) => d.reason === "over-file-cap" && d.path.endsWith(".test.ts"));
    expect(cappedTests.length, "at least one modified test file dropped at head with over-file-cap").toBeGreaterThan(0);
  }, 120_000);

  it("AC-17: a head commit that adds only an empty root .coveragerc beside a pyproject.toml with fail_under = 90 gives the base side the text of pyproject.toml, and check() on the gathered sources gives one block TI09 at .coveragerc saying fail_under removed", async () => {
    const { sources, parsed, repoFiles } = await gather(shadowed);
    expect(
      parsed.map((f) => f.path),
      "the head commit's diff touches only .coveragerc",
    ).toEqual([".coveragerc"]);
    expect(filesOf(sources.base), "pyproject.toml read at the merge base").toContain("pyproject.toml");

    const { check } = await import("../../core/src/check.js");
    const { parsedCoverageFile } = await import("../../core/test/text-coverage.js");
    const report: Report = check({
      version: "0.1.0",
      coverage: { files: [parsedCoverageFile(fixture("test-files-deleted/coverage.info"), "lcov")] },
      diff: { parsed },
      repoRoot: shadowed.dir,
      threshold: null,
      repoFiles,
      testIntegrityMode: { input: "block" },
      testSources: sources,
    });
    expectValidReport(report);
    const ti09 = report.testIntegrity.signals.filter((s) => String(s.id) === "TI09");
    expect(ti09, "exactly one TI09 signal").toHaveLength(1);
    expect(ti09[0]?.severity).toBe("block");
    expect(ti09[0]?.path, "at .coveragerc").toBe(".coveragerc");
    expect(ti09[0]?.detail).toContain("fail_under removed");
  }, 120_000);
});
