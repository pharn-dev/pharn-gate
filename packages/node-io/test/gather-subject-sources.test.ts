import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { gitDiffArgs, parseUnifiedDiff } from "@pharn-guard/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { TestSources } from "../../core/src/testSources.js";
import { type GatherSourcesOptions, gatherSources } from "../src/gatherSources.js";
import { runGit, runGitBatch, runRevisions } from "../src/index.js";

// CORE-413: gatherSources() reads the JS/TS source modules a change modifies beside a JS/TS test file it removes a line
// of, for TI02's subject-gone rule, in a read of its own (`subjectSources`), so the test files keep their place under
// the test sources' caps. The tests run real git on temporary repositories.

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
  const dir = realpathSync(mkdtempSync(join(tmpdir(), `pharn-guard-subject-${name}-`)));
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

const MATH_BASE =
  "export function add(a: number, b: number) {\n  return a + b;\n}\n\nexport function legacyAdd(a: number, b: number) {\n  return a + b;\n}\n";
const MATH_HEAD = "export function add(a: number, b: number) {\n  return a + b;\n}\n";
const TEST_BASE =
  'import { expect, it } from "vitest";\nimport { add, legacyAdd } from "./math";\n\nit("adds", () => {\n  expect(add(1, 2)).toBe(3);\n});\n\nit("adds the old way", () => {\n  expect(legacyAdd(1, 2)).toBe(3);\n});\n';
const TEST_HEAD =
  'import { expect, it } from "vitest";\nimport { add } from "./math";\n\nit("adds", () => {\n  expect(add(1, 2)).toBe(3);\n});\n';

const moduleName = (i: number) => `src/mod${String(i).padStart(3, "0")}.ts`;
const MANY = 200;

let subject: Repo;
let sourceOnly: Repo;
let many: Repo;

beforeAll(() => {
  subject = makeRepo(
    "one",
    (dir) => {
      put(dir, "src/math.ts", MATH_BASE);
      put(dir, "src/math.test.ts", TEST_BASE);
    },
    (dir) => {
      put(dir, "src/math.ts", MATH_HEAD);
      put(dir, "src/math.test.ts", TEST_HEAD);
    },
  );
  sourceOnly = makeRepo(
    "source-only",
    (dir) => {
      put(dir, "src/math.ts", MATH_BASE);
      put(dir, "src/math.test.ts", TEST_HEAD);
    },
    (dir) => {
      put(dir, "src/math.ts", MATH_HEAD);
    },
  );
  many = makeRepo(
    "many",
    (dir) => {
      put(dir, "src/math.ts", MATH_BASE);
      put(dir, "src/math.test.ts", TEST_BASE);
      for (let i = 0; i < MANY; i++) put(dir, moduleName(i), `export const v${i} = "base";\nexport const w${i} = 1;\n`);
    },
    (dir) => {
      put(dir, "src/math.ts", MATH_HEAD);
      put(dir, "src/math.test.ts", TEST_HEAD);
      for (let i = 0; i < MANY; i++) put(dir, moduleName(i), `export const v${i} = "head";\n`);
    },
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

const filesOf = (side: TestSources["base"] | undefined) =>
  side !== undefined && "files" in side ? side.files.map((f) => f.path) : [];
const droppedOf = (side: TestSources["base"] | undefined) =>
  side !== undefined && "dropped" in side ? side.dropped.map((d) => d.path) : [];

describe("CORE-413: gatherSources() reads the subject source modules apart", () => {
  it("reads the modified source module at both sides into subjectSources, and the test sources keep the test file only", async () => {
    const { gathered, inputs } = await gather(subject);
    const subjectSources = gathered.subjectSources;
    expect(subjectSources, "subjectSources is gathered").toBeDefined();
    expect(filesOf(subjectSources?.base)).toEqual(["src/math.ts"]);
    expect(filesOf(subjectSources?.head)).toEqual(["src/math.ts"]);
    const baseText =
      subjectSources !== undefined && "files" in subjectSources.base ? subjectSources.base.files[0] : undefined;
    expect(baseText?.text).toBe(MATH_BASE);
    expect(filesOf(gathered.testSources?.base)).toContain("src/math.test.ts");
    expect(filesOf(gathered.testSources?.base)).not.toContain("src/math.ts");
    expect(filesOf(gathered.testSources?.head)).not.toContain("src/math.ts");
    // A read of its own: some batch input names the source module and no test file.
    const own = inputs.filter((input) => input.includes("src/math.ts") && !input.includes("src/math.test.ts"));
    // In this repository the TI13 read of the changed source files (CORE-426) sends the same batch-check input as the
    // subject read (the merge-base line, then the HEAD line, for src/math.ts), so one of the two inputs is TI13's and
    // the other shows the subject read is a git call of its own. The --batch inputs hold object ids only.
    expect(own.length, "a batch read of the source module alone").toBeGreaterThanOrEqual(2);
  }, 60_000);

  it("leaves subjectSources absent when the test-integrity mode is off", async () => {
    const { gathered } = await gather(subject, { testIntegrityMode: { input: "off" } });
    expect(gathered).not.toHaveProperty("subjectSources");
  }, 60_000);

  it("leaves subjectSources absent for a compare-API diff", async () => {
    const text = await runGit(subject.dir, gitDiffArgs(subject.baseSha, subject.headSha));
    const { gathered } = await gather(subject, { diff: { text }, revisions: undefined, checkout: "unknown" });
    expect(gathered).not.toHaveProperty("subjectSources");
  }, 60_000);

  it("leaves subjectSources absent when nothing is selected (no JS/TS test file loses a line)", async () => {
    const { gathered, inputs } = await gather(sourceOnly);
    expect(gathered).not.toHaveProperty("subjectSources");
    // The TI13 read of the changed source files (CORE-426) sends its own batch-check input for src/math.ts: the
    // merge-base line, then the HEAD line. Take that one out; no other input may name the module.
    const ti13Input = `${sourceOnly.baseSha}:src/math.ts\n${sourceOnly.headSha}:src/math.ts\n`;
    const at = inputs.indexOf(ti13Input);
    expect(at, "the TI13 read's batch-check input").toBeGreaterThanOrEqual(0);
    inputs.splice(at, 1);
    expect(inputs.some((input) => input.includes("src/math.ts"))).toBe(false);
  }, 60_000);

  it(`still reads the test file at both sides when the change modifies ${MANY} source modules`, async () => {
    const { gathered } = await gather(many);
    for (const side of ["base", "head"] as const) {
      expect(filesOf(gathered.testSources?.[side]), `${side}: the test file read`).toContain("src/math.test.ts");
      expect(droppedOf(gathered.testSources?.[side]), `${side}: the test file not dropped`).not.toContain(
        "src/math.test.ts",
      );
      expect(filesOf(gathered.testSources?.[side]).some((path) => path.startsWith("src/mod"))).toBe(false);
    }
    const subjectSources = gathered.subjectSources;
    expect(subjectSources).toBeDefined();
    const seen = [...filesOf(subjectSources?.head), ...droppedOf(subjectSources?.head)];
    expect(seen.filter((path) => path.startsWith("src/mod")).length).toBeGreaterThan(0);
  }, 120_000);
});
