import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Report } from "@pharn-guard/core";
import { afterAll, describe, expect, it } from "vitest";
import { expectValidReport } from "../../core/test/schema.js";

// Review of CORE-1249 (#413): git settings from outside the change (the machine's git config) and lines the change
// adds to `.gitattributes` or `.gitmodules` changed which files and lines `git diff` reported, so the gate measured
// other lines than the change's. Each test builds a real repository in a temporary directory, runs the CLI once
// without the setting (the baseline), sets it in that repository's own config (never the global one), runs again and
// expects the same report and exit code. A control runs git as configured, without the gate's options, and shows the
// effect the setting has. main() and nodeDeps() are loaded inside the test body.

const TIMEOUT_MS = 120_000;

// Variables that point git at another repository (a git hook running this suite sets them): they are removed, and the
// system and global git config are ignored, so the only settings are the ones a test puts in its repository.
const GIT_LOCATION_VARIABLES = [
  "GIT_DIR",
  "GIT_WORK_TREE",
  "GIT_INDEX_FILE",
  "GIT_OBJECT_DIRECTORY",
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  "GIT_COMMON_DIR",
] as const;
const ISOLATED: Readonly<Record<string, string | undefined>> = {
  ...Object.fromEntries(GIT_LOCATION_VARIABLES.map((name) => [name, undefined])),
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
};

/** The environment for the fixture's own git commands: the isolated one, plus `extra`. */
function fixtureEnv(extra: Readonly<Record<string, string>> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const [name, value] of Object.entries(ISOLATED)) {
    if (value === undefined) delete env[name];
    else env[name] = value;
  }
  return { ...env, ...extra };
}

/** Runs `body` with `process.env` isolated as above and `extra` set; the in-process CLI's git inherits it. */
async function withEnv<T>(extra: Readonly<Record<string, string>>, body: () => Promise<T>): Promise<T> {
  const changes: Record<string, string | undefined> = { ...ISOLATED, ...extra };
  const saved = new Map<string, string | undefined>();
  for (const [name, value] of Object.entries(changes)) {
    saved.set(name, process.env[name]);
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  try {
    return await body();
  } finally {
    for (const [name, value] of saved) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}

const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(label: string): string {
  // realpath: on macOS tmpdir() is behind a symlink, while git reports physical paths.
  const dir = realpathSync(mkdtempSync(join(tmpdir(), `pharn-guard-git-settings-${label}-`)));
  dirs.push(dir);
  return dir;
}

type Git = (...args: string[]) => string;

function gitIn(dir: string, env: NodeJS.ProcessEnv = fixtureEnv()): Git {
  return (...args) => execFileSync("git", args, { cwd: dir, encoding: "utf8", stdio: "pipe", env });
}

function put(dir: string, files: Readonly<Record<string, string>>): void {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(join(dir, dirname(path)), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
}

function identify(sh: Git): void {
  sh("config", "user.email", "test@example.com");
  sh("config", "user.name", "test");
  sh("config", "commit.gpgsign", "false");
  sh("config", "tag.gpgsign", "false");
}

interface Repo {
  dir: string;
  sh: Git;
  lcov: string;
}

/**
 * A repository whose `main` holds `base`, and whose branch `feature` (checked out) removes the files `remove` and
 * commits `head` on top. The LCOV report `lcov` is written outside the repository, so it is neither tracked nor part
 * of the change.
 */
function twoCommits(
  label: string,
  base: Readonly<Record<string, string>>,
  head: Readonly<Record<string, string>>,
  lcov: string,
  remove: readonly string[] = [],
): Repo {
  const dir = tempDir(label);
  const sh = gitIn(dir);
  sh("init", "-q", "-b", "main");
  identify(sh);
  put(dir, base);
  sh("add", "--", ...Object.keys(base));
  sh("commit", "-q", "-m", "base");
  sh("checkout", "-q", "-b", "feature");
  if (remove.length > 0) sh("rm", "-q", "--", ...remove);
  put(dir, head);
  sh("add", "--", ...Object.keys(head));
  sh("commit", "-q", "-m", "change");
  const lcovDir = tempDir(`${label}-lcov`);
  writeFileSync(join(lcovDir, "lcov.info"), lcov);
  return { dir, sh, lcov: join(lcovDir, "lcov.info") };
}

const lcovOf = (path: string, hits: readonly (readonly [number, number])[]) =>
  [`SF:${path}`, ...hits.map(([line, count]) => `DA:${line},${count}`), "end_of_record", ""].join("\n");

async function runCli(cwd: string, argv: string[]) {
  const { main } = await import("../src/main.js");
  const { nodeDeps } = await import("../src/nodeDeps.js");
  const deps = nodeDeps(cwd);
  let out = "";
  let err = "";
  deps.stdout = (text: string) => {
    out += text;
  };
  deps.stderr = (text: string) => {
    err += text;
  };
  const code = await main(argv, deps);
  return { code, stdout: out, stderr: err };
}

interface Run {
  code: number;
  report: Report;
  stderr: string;
}

/** `check --format json --base main --threshold 80 --coverage <coverage>` in the repository, with `env` set. */
async function check(repo: Repo, env: Readonly<Record<string, string>> = {}, coverage = repo.lcov): Promise<Run> {
  const run = await withEnv(env, () =>
    runCli(repo.dir, ["check", "--format", "json", "--base", "main", "--threshold", "80", "--coverage", coverage]),
  );
  expect(run.stdout.trim(), run.stderr).not.toBe("");
  const report = JSON.parse(run.stdout) as Report;
  expectValidReport(report);
  return { code: run.code, report, stderr: run.stderr };
}

/** The coverable and covered line counts and the uncovered lines per file. */
function measured(run: Run) {
  return {
    coverable: run.report.diffCoverage?.coverableLines,
    covered: run.report.diffCoverage?.coveredLines,
    uncovered: Object.fromEntries((run.report.diffCoverage?.files ?? []).map((f) => [f.path, f.uncoveredLines])),
  };
}

const codes = (run: Run) => run.report.messages.map((m) => m.code);
const changedPaths = (run: Run) => (run.report.changes?.files ?? []).map((f) => f.path).sort();

/** The new-side line numbers a `--unified=0` diff adds, from its hunk headers. */
function addedLines(diff: string): number[] {
  const added: number[] = [];
  for (const match of diff.matchAll(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/gm)) {
    const start = Number(match[1]);
    const count = match[2] === undefined ? 1 : Number(match[2]);
    for (let i = 0; i < count; i++) added.push(start + i);
  }
  return added;
}

/** The new-side lines of the hunks git prints, split into lines, without the file headers. */
function hunkBodies(diff: string): string[] {
  const body: string[] = [];
  let inHunk = false;
  for (const line of diff.split("\n")) {
    if (line.startsWith("diff --git ")) inHunk = false;
    else if (line.startsWith("@@ ")) inHunk = true;
    else if (inHunk) body.push(line);
  }
  return body;
}

/** Expects the run to equal the baseline: the same report and the same exit code. */
function expectSame(run: Run, baseline: Run, label: string): void {
  expect(run.report, `${label}: ${run.stderr}`).toStrictEqual(baseline.report);
  expect(run.code, label).toBe(baseline.code);
}

// src/m.ts: the change inserts `a2` after line 1 and appends `d2`. Lines 3 and 6 of the head are empty, so the two
// added lines are 5 lines apart and an empty line separates each from the context between them.
const M_BASE = "export const a = 1;\n\nexport const b = 2;\nexport const c = 3;\n\nexport const d = 4;\n";
const M_HEAD =
  "export const a = 1;\nexport const a2 = 11;\n\nexport const b = 2;\nexport const c = 3;\n\nexport const d = 4;\nexport const d2 = 44;\n";
const M_LCOV = lcovOf("src/m.ts", [
  [1, 1],
  [2, 1],
  [4, 1],
  [5, 1],
  [7, 1],
  [8, 0],
]);

/** The F1/F2 repository: added lines 2 (covered) and 8 (not), so 1 of 2 is covered and threshold 80 fails. */
function mRepo(label: string, extraHead: Readonly<Record<string, string>> = {}): Repo {
  return twoCommits(label, { "src/m.ts": M_BASE }, { "src/m.ts": M_HEAD, ...extraHead }, M_LCOV);
}

function expectMeasuredM(run: Run): void {
  expect(measured(run), run.stderr).toStrictEqual({ coverable: 2, covered: 1, uncovered: { "src/m.ts": [8] } });
  expect(codes(run), run.stderr).toContain("DIFF_COVERAGE_BELOW_THRESHOLD");
  expect(codes(run), run.stderr).not.toContain("NO_COVERABLE_CHANGES");
  expect(run.code, run.stderr).toBe(1);
}

/** The git version as [major, minor]. */
function gitVersion(): [number, number] {
  const match = /git version (\d+)\.(\d+)/.exec(execFileSync("git", ["--version"], { encoding: "utf8" }));
  return [Number(match?.[1] ?? 0), Number(match?.[2] ?? 0)];
}
const [GIT_MAJOR, GIT_MINOR] = gitVersion();
const BEFORE_2_42 = GIT_MAJOR < 2 || (GIT_MAJOR === 2 && GIT_MINOR < 42);

/**
 * A repository whose `main` holds `src/m.ts` and a submodule `sub` (a second repository with `s.ts` = `one`), and whose
 * branch `feature` writes `head` (by default, a second line of `src/m.ts`) and moves `sub` to a commit that adds `two`
 * to `sub/s.ts`. `extraFeature` runs in the feature commit before it is made.
 */
function submoduleRepo(
  label: string,
  extraFeature: (sh: Git) => void = () => {},
  head: Readonly<Record<string, string>> = { "src/m.ts": "export const a = 1;\nexport const b = 2;\n" },
): Repo {
  const subsrc = tempDir(`${label}-subsrc`);
  const subSh = gitIn(subsrc);
  subSh("init", "-q", "-b", "main");
  identify(subSh);
  put(subsrc, { "s.ts": "one\n" });
  subSh("add", "s.ts");
  subSh("commit", "-q", "-m", "one");

  const dir = tempDir(label);
  const sh = gitIn(dir);
  sh("init", "-q", "-b", "main");
  identify(sh);
  put(dir, { "src/m.ts": "export const a = 1;\n" });
  sh("add", "src/m.ts");
  sh("commit", "-q", "-m", "base");
  sh("-c", "protocol.file.allow=always", "submodule", "add", "-q", subsrc, "sub");
  sh("commit", "-q", "-m", "submodule");
  sh("checkout", "-q", "-b", "feature");
  const inSub = gitIn(join(dir, "sub"));
  identify(inSub);
  put(join(dir, "sub"), { "s.ts": "one\ntwo\n" });
  inSub("commit", "-q", "-am", "two");
  put(dir, head);
  sh("add", "sub", ...Object.keys(head));
  extraFeature(sh);
  sh("commit", "-q", "-m", "change");
  const lcovDir = tempDir(`${label}-lcov`);
  writeFileSync(
    join(lcovDir, "lcov.info"),
    lcovOf("src/m.ts", [
      [1, 1],
      [2, 1],
    ]),
  );
  return { dir, sh, lcov: join(lcovDir, "lcov.info") };
}

describe("the diff of the change does not depend on the git settings of the machine or on .gitattributes (review of #413)", () => {
  it(
    "F1: a textconv program that .gitattributes in the change selects does not run, and the lines it would drop are measured",
    async () => {
      const repo = mRepo("textconv", { ".gitattributes": "*.ts diff=strip\n" });
      const marker = join(tempDir("textconv-marker"), "ran");
      const baseline = await check(repo);
      expectMeasuredM(baseline);

      repo.sh("config", "diff.strip.textconv", `touch '${marker}' && sed -e /a2/d -e /d2/d`);
      // Control: git as configured runs the program and shows neither added line.
      const asConfigured = repo.sh("diff", "main...HEAD");
      expect(asConfigured).not.toContain("+export const a2");
      expect(asConfigured).not.toContain("+export const d2");
      expect(existsSync(marker), "git as configured ran the textconv program").toBe(true);
      rmSync(marker);

      const run = await check(repo);
      expect(existsSync(marker), "the gate ran the textconv program").toBe(false);
      expectMeasuredM(run);
      expectSame(run, baseline, "diff.strip.textconv");
    },
    TIMEOUT_MS,
  );

  it(
    "F2: diff.interHunkContext with diff.suppressBlankEmpty fuses no hunks, so the added line after an empty line is measured",
    async () => {
      const repo = mRepo("inter-hunk");
      const baseline = await check(repo);
      expectMeasuredM(baseline);

      repo.sh("config", "diff.interHunkContext", "5");
      repo.sh("config", "diff.suppressBlankEmpty", "true");
      // Control: git as configured fuses the two hunks and prints the empty context lines as empty lines.
      const asConfigured = repo.sh("diff", "--unified=0", "main...HEAD");
      expect(hunkBodies(asConfigured)).toContain("");
      expect(asConfigured.match(/^@@ /gm)).toHaveLength(1);

      const run = await check(repo);
      expectMeasuredM(run);
      expectSame(run, baseline, "diff.interHunkContext=5, diff.suppressBlankEmpty=true");
    },
    TIMEOUT_MS,
  );

  // The change moves `u` from the top to the bottom. Myers (git's default) adds line 4, which is not covered;
  // patience and histogram keep `u` and add lines 1 to 3, which are.
  const U_BASE = "export const u = 1;\ncall();\ncall();\ncall();\n";
  const U_HEAD = "call();\ncall();\ncall();\nexport const u = 1;\n";
  const U_LCOV = lcovOf("src/u.ts", [
    [1, 1],
    [2, 1],
    [3, 1],
    [4, 0],
  ]);
  function expectMeasuredU(run: Run): void {
    expect(measured(run), run.stderr).toStrictEqual({ coverable: 1, covered: 0, uncovered: { "src/u.ts": [4] } });
    expect(codes(run), run.stderr).toContain("DIFF_COVERAGE_BELOW_THRESHOLD");
    expect(run.code, run.stderr).toBe(1);
  }

  it.each(["patience", "histogram"])(
    "F7a: diff.algorithm=%s does not move a line onto covered lines",
    async (algorithm) => {
      const repo = twoCommits(`algorithm-${algorithm}`, { "src/u.ts": U_BASE }, { "src/u.ts": U_HEAD }, U_LCOV);
      const baseline = await check(repo);
      expectMeasuredU(baseline);
      expect(addedLines(repo.sh("diff", "--unified=0", "main...HEAD"))).toEqual([4]);

      repo.sh("config", "diff.algorithm", algorithm);
      // Control: git as configured adds lines 1 to 3 instead.
      expect(addedLines(repo.sh("diff", "--unified=0", "main...HEAD"))).toEqual([1, 2, 3]);

      const run = await check(repo);
      expectMeasuredU(run);
      expectSame(run, baseline, `diff.algorithm=${algorithm}`);
    },
    TIMEOUT_MS,
  );

  it.skipIf(BEFORE_2_42)(
    "F7a': a diff driver's algorithm that .gitattributes in the change selects does not move the added lines (skipped before git 2.42, which added diff.<driver>.algorithm)",
    async () => {
      const repo = twoCommits(
        "driver-algorithm",
        { "src/u.ts": U_BASE },
        { "src/u.ts": U_HEAD, ".gitattributes": "*.ts diff=alg\n" },
        U_LCOV,
      );
      const baseline = await check(repo);
      expectMeasuredU(baseline);

      repo.sh("config", "diff.alg.algorithm", "patience");
      // Control: git as configured adds lines 1 to 3 of src/u.ts.
      const asConfigured = repo.sh("diff", "--unified=0", "main...HEAD", "--", "src/u.ts");
      expect(addedLines(asConfigured)).toEqual([1, 2, 3]);

      const run = await check(repo);
      expectMeasuredU(run);
      expectSame(run, baseline, "diff.alg.algorithm=patience");
    },
    TIMEOUT_MS,
  );

  it(
    "F7b: diff.indentHeuristic=false does not move the added lines",
    async () => {
      // The change repeats `run();`, an empty line and `stop();` after line 5. With the indent heuristic (git's
      // default) the added lines are 5 to 7, of which line 5 is not covered; without it they are 6 to 8, all covered.
      const repo = twoCommits(
        "indent-heuristic",
        { "src/h.ts": "export const one = 1;\nexport const two = 2;\nrun();\n\nstop();\nexport const three = 3;\n" },
        {
          "src/h.ts":
            "export const one = 1;\nexport const two = 2;\nrun();\n\nstop();\nrun();\n\nstop();\nexport const three = 3;\n",
        },
        lcovOf("src/h.ts", [
          [1, 1],
          [2, 1],
          [3, 1],
          [5, 0],
          [6, 1],
          [8, 1],
          [9, 1],
        ]),
      );
      const expectMeasuredH = (run: Run) => {
        expect(measured(run), run.stderr).toStrictEqual({ coverable: 2, covered: 1, uncovered: { "src/h.ts": [5] } });
        expect(codes(run), run.stderr).toContain("DIFF_COVERAGE_BELOW_THRESHOLD");
        expect(run.code, run.stderr).toBe(1);
      };
      const baseline = await check(repo);
      expectMeasuredH(baseline);
      expect(addedLines(repo.sh("diff", "--unified=0", "main...HEAD"))).toEqual([5, 6, 7]);

      repo.sh("config", "diff.indentHeuristic", "false");
      // Control: git as configured adds lines 6 to 8 instead.
      expect(addedLines(repo.sh("diff", "--unified=0", "main...HEAD"))).toEqual([6, 7, 8]);

      const run = await check(repo);
      expectMeasuredH(run);
      expectSame(run, baseline, "diff.indentHeuristic=false");
    },
    TIMEOUT_MS,
  );

  it(
    "F4: diff.submodule=diff lists a submodule change as the submodule's path, not as the submodule's files",
    async () => {
      const repo = submoduleRepo("submodule-diff");
      const baseline = await check(repo);
      expect(changedPaths(baseline), baseline.stderr).toEqual(["src/m.ts", "sub"]);

      repo.sh("config", "diff.submodule", "diff");
      // Control: git as configured prints the submodule's own file as a file of the repository.
      expect(repo.sh("diff", "main...HEAD")).toContain("diff --git a/sub/s.ts");

      const run = await check(repo);
      expect(changedPaths(run), run.stderr).toEqual(["src/m.ts", "sub"]);
      expectSame(run, baseline, "diff.submodule=diff");
    },
    TIMEOUT_MS,
  );

  it(
    "F8: a submodule change stays in the diff when diff.ignoreSubmodules or .gitmodules in the change says ignore = all",
    async () => {
      // (a) diff.ignoreSubmodules=all in the repository's config.
      const repo = submoduleRepo("ignore-submodules");
      const baseline = await check(repo);
      expect(changedPaths(baseline), baseline.stderr).toEqual(["src/m.ts", "sub"]);
      repo.sh("config", "diff.ignoreSubmodules", "all");
      // Control: git as configured does not list sub.
      expect(repo.sh("diff", "--name-only", "main...HEAD").trim().split("\n")).toEqual(["src/m.ts"]);
      const run = await check(repo);
      expectSame(run, baseline, "diff.ignoreSubmodules=all");

      // (b) submodule.sub.ignore = all in the .gitmodules the change commits.
      const ignoring = submoduleRepo("gitmodules-ignore", (sh) => {
        sh("config", "-f", ".gitmodules", "submodule.sub.ignore", "all");
        sh("add", ".gitmodules");
      });
      // Control: git as configured does not list sub.
      expect(ignoring.sh("diff", "--name-only", "main...HEAD").trim().split("\n")).not.toContain("sub");
      const ignored = await check(ignoring);
      expect(changedPaths(ignored), ignored.stderr).toContain("sub");
      expect(changedPaths(ignored), ignored.stderr).toEqual([".gitmodules", "src/m.ts", "sub"]);
    },
    TIMEOUT_MS,
  );

  it(
    "F9: diff.orderFile does not reorder the files of the diff, so the report lists them in git's order",
    async () => {
      const repo = twoCommits(
        "order-file",
        { "src/a.ts": "export const a = 1;\n", "src/b.ts": "export const b = 1;\n" },
        {
          "src/a.ts": "export const a = 1;\nexport const a2 = 2;\n",
          "src/b.ts": "export const b = 1;\nexport const b2 = 2;\n",
        },
        lcovOf("src/a.ts", [
          [1, 1],
          [2, 1],
        ]) +
          lcovOf("src/b.ts", [
            [1, 1],
            [2, 0],
          ]),
      );
      // buildChanges keeps the order of the diff, so `changes` shows the order git printed the files in.
      const inOrder = (run: Run) => (run.report.changes?.files ?? []).map((f) => f.path);
      const baseline = await check(repo);
      expect(inOrder(baseline), baseline.stderr).toEqual(["src/a.ts", "src/b.ts"]);

      const orderFile = join(tempDir("order-file-list"), "order");
      writeFileSync(orderFile, "src/b.ts\nsrc/a.ts\n");
      repo.sh("config", "diff.orderFile", orderFile);
      // Control: git as configured lists src/b.ts first.
      expect(repo.sh("diff", "--name-only", "main...HEAD").trim().split("\n")).toEqual(["src/b.ts", "src/a.ts"]);

      const run = await check(repo);
      expect(inOrder(run), run.stderr).toEqual(["src/a.ts", "src/b.ts"]);
      expectSame(run, baseline, "diff.orderFile");
    },
    TIMEOUT_MS,
  );

  it(
    "F10: diff.renameLimit=1 does not turn two edited renames into a delete and an add each, so the uncovered edit still fails",
    async () => {
      // Two renames that change the file name: at limit 1, git (from 2.33) still pairs a single rename or a move that
      // keeps the file name, but not these.
      const ten = (name: string, five: number) =>
        Array.from({ length: 10 }, (_, i) => `export const ${name}${i + 1} = ${i === 4 ? five : i + 1};\n`).join("");
      const hits = (path: string) =>
        lcovOf(
          path,
          Array.from({ length: 10 }, (_, i) => [i + 1, i === 4 ? 0 : 1] as const),
        );
      const repo = twoCommits(
        "rename-limit",
        { "src/alpha.ts": ten("a", 5), "src/beta.ts": ten("b", 5) },
        { "src/gamma.ts": ten("a", 55), "src/delta.ts": ten("b", 55) },
        hits("src/gamma.ts") + hits("src/delta.ts"),
        ["src/alpha.ts", "src/beta.ts"],
      );
      const expectMeasuredRenames = (run: Run) => {
        expect(
          (run.report.changes?.files ?? []).map((f) => [f.status, f.oldPath, f.path]),
          run.stderr,
        ).toStrictEqual([
          ["renamed", "src/beta.ts", "src/delta.ts"],
          ["renamed", "src/alpha.ts", "src/gamma.ts"],
        ]);
        expect(measured(run), run.stderr).toStrictEqual({
          coverable: 2,
          covered: 0,
          uncovered: { "src/delta.ts": [5], "src/gamma.ts": [5] },
        });
        expect(codes(run), run.stderr).toContain("DIFF_COVERAGE_BELOW_THRESHOLD");
        expect(run.code, run.stderr).toBe(1);
      };
      const baseline = await check(repo);
      expectMeasuredRenames(baseline);

      repo.sh("config", "diff.renameLimit", "1");
      // Control: git as configured shows two deletes and two adds, and adds all 20 lines.
      expect(repo.sh("diff", "--name-status", "--find-renames", "main...HEAD").trim().split("\n")).toEqual([
        "D\tsrc/alpha.ts",
        "D\tsrc/beta.ts",
        "A\tsrc/delta.ts",
        "A\tsrc/gamma.ts",
      ]);
      expect(addedLines(repo.sh("diff", "--unified=0", "--find-renames", "main...HEAD"))).toHaveLength(20);

      const run = await check(repo);
      expectMeasuredRenames(run);
      expectSame(run, baseline, "diff.renameLimit=1");
    },
    TIMEOUT_MS,
  );
});

describe("the swap check's raw diff keeps a submodule change, whatever diff.ignoreSubmodules says (review of #413)", () => {
  it(
    "S1: with diff.ignoreSubmodules=all, the swap check's git diff --raw still lists a submodule bump, so it counts as a source change",
    async () => {
      // The change bumps `sub` and adds a test file: `sub` is its only source change.
      const repo = submoduleRepo("swap-ignore-submodules", () => {}, {
        "src/m.test.ts": 'import { a } from "./m";\ntest("a", () => expect(a).toBe(1));\n',
      });
      const { swapDiffArgs } = await import("../src/swapCheck.js");
      const { nodeDeps } = await import("../src/nodeDeps.js");
      const { parseRawDiffZ } = await import("../../core/src/index.js");
      const { selectSwapFiles } = await import("../../core/src/swap/files.js");
      const mergeBase = repo.sh("merge-base", "main", "HEAD").trim();
      const swapChanges = () =>
        withEnv({}, async () => parseRawDiffZ(await nodeDeps(repo.dir).git(swapDiffArgs(mergeBase))) ?? []);

      const baseline = await swapChanges();
      expect(baseline.map((c) => c.path).sort()).toEqual(["src/m.test.ts", "sub"]);
      expect(selectSwapFiles(baseline).sourceChanged).toBe(true);

      repo.sh("config", "diff.ignoreSubmodules", "all");
      // Control: git as configured leaves `sub` out, and the change then has no source change.
      const asConfigured =
        parseRawDiffZ(repo.sh("diff", "--raw", "-z", "-M", "--no-abbrev", mergeBase, "HEAD", "--")) ?? [];
      expect(asConfigured.map((c) => c.path)).toEqual(["src/m.test.ts"]);
      expect(selectSwapFiles(asConfigured).sourceChanged).toBe(false);

      const changes = await swapChanges();
      expect(changes).toStrictEqual(baseline);
      expect(selectSwapFiles(changes).sourceChanged).toBe(true);
    },
    TIMEOUT_MS,
  );
});

// No complete secret is written in this file (gitleaks and GitHub push protection read it): the token is assembled at
// test time from a prefix and a run cut from ALPHABET, as packages/cli/test/ac-secrets-cli.test.ts does.
const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";

/** `n` distinct characters of ALPHABET, stepping 7 places from `seed` (7 is coprime with 62). */
function cut(n: number, seed: number): string {
  let s = "";
  for (let i = 0; i < n; i++) s += ALPHABET[(seed + i * 7) % ALPHABET.length];
  return s;
}

describe("git runs without GIT_DIFF_OPTS and the pathspec variables of the environment (review of #413)", () => {
  it(
    "F3: GIT_DIFF_OPTS=--unified=3 adds no context line, so the report equals the run without it",
    async () => {
      const repo = mRepo("diff-opts");
      repo.sh("config", "diff.suppressBlankEmpty", "true");
      const baseline = await check(repo);
      expectMeasuredM(baseline);

      // Control: git with the variable prints context lines, the empty ones as empty lines.
      const asConfigured = execFileSync("git", ["diff", "--unified=0", "main...HEAD"], {
        cwd: repo.dir,
        encoding: "utf8",
        env: fixtureEnv({ GIT_DIFF_OPTS: "--unified=3" }),
      });
      expect(hunkBodies(asConfigured)).toContain(" export const b = 2;");
      expect(hunkBodies(asConfigured)).toContain("");

      const run = await check(repo, { GIT_DIFF_OPTS: "--unified=3" });
      expectMeasuredM(run);
      expectSame(run, baseline, "GIT_DIFF_OPTS=--unified=3");
    },
    TIMEOUT_MS,
  );

  it(
    "F5: with GIT_LITERAL_PATHSPECS=1 the files of the repository are still listed: the agent config secret and the tracked coverage file are reported",
    async () => {
      const secret = ["ghp", cut(36, 11)].join("_");
      const repo = twoCommits(
        "literal-pathspecs",
        { "src/math.ts": "export const one = 1;\n" },
        {
          "src/math.ts": "export const one = 1;\nexport const two = 2;\n",
          "CLAUDE.md": "# Agent notes\n\nRun the tests before you commit.\n",
          ".mcp.json": `{\n  "mcpServers": {\n    "github": { "env": { "GITHUB_TOKEN": "${secret}" } }\n  }\n}\n`,
          "coverage/lcov.info": lcovOf("src/math.ts", [
            [1, 1],
            [2, 1],
          ]),
        },
        "",
      );
      const args = ["ls-files", "-z", "--full-name", "--", ":/"];
      // Control: git with the variable lists nothing.
      const control = execFileSync("git", args, {
        cwd: repo.dir,
        encoding: "utf8",
        env: fixtureEnv({ GIT_LITERAL_PATHSPECS: "1" }),
      });
      expect(control).toBe("");

      const expectReported = (run: Run) => {
        const errors = run.report.messages.filter((m) => m.level === "error").map((m) => m.code);
        expect(errors, run.stderr).toContain("AGENT_CONFIG_SECRET_S01");
        expect(errors, run.stderr).toContain("COVERAGE_FILE_TRACKED");
        expect(codes(run), run.stderr).not.toContain("NO_AGENT_SETUP_FILES");
        expect(run.report.agentSetup.files.map((f) => f.path).sort(), run.stderr).toEqual([".mcp.json", "CLAUDE.md"]);
        expect(JSON.stringify(run.report).includes(secret), "the report holds no secret").toBe(false);
        expect(run.code, run.stderr).toBe(1);
      };
      const baseline = await check(repo, {}, "coverage/lcov.info");
      expectReported(baseline);

      const run = await check(repo, { GIT_LITERAL_PATHSPECS: "1" }, "coverage/lcov.info");
      expectReported(run);
      expectSame(run, baseline, "GIT_LITERAL_PATHSPECS=1");
    },
    TIMEOUT_MS,
  );
});
