import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { expectValidReport } from "../../core/test/schema.js";

// CORE-418: without --base the CLI takes the first of origin/main, origin/master, main and master that resolves to a
// commit in the local repository, says which on stderr when it is not origin/main, and exits 2 naming the fix when
// none resolves. Each test builds a real git repository in a temporary directory, with no remote fetched, no
// .pharn/ci.yml and an untracked coverage/lcov.info. main() and nodeDeps() are loaded inside the test body.

const TIMEOUT_MS = 120_000;

interface Repo {
  dir: string;
  sh: (...args: string[]) => string;
  remove: () => void;
}

function initRepo(branch: string): Repo {
  // realpath: on macOS tmpdir() is behind a symlink, while git and coverage tools report physical paths.
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "pharn-guard-base-fallback-")));
  const sh = (...args: string[]) => execFileSync("git", args, { cwd: dir, encoding: "utf8", stdio: "pipe" });
  sh("init", "-q", "-b", branch);
  sh("config", "user.email", "test@example.com");
  sh("config", "user.name", "test");
  sh("config", "commit.gpgsign", "false");
  sh("config", "tag.gpgsign", "false");
  mkdirSync(join(dir, "src"));
  return { dir, sh, remove: () => rmSync(dir, { recursive: true, force: true }) };
}

/** Commits src/math.ts with `count` lines on the current branch. */
function commitLines(repo: Repo, count: number, message: string) {
  const body = Array.from({ length: count }, (_, i) => `export const v${i + 1} = ${i + 1};\n`).join("");
  writeFileSync(join(repo.dir, "src/math.ts"), body);
  repo.sh("add", "src/math.ts");
  repo.sh("commit", "-q", "-m", message);
}

/** An untracked lcov report for src/math.ts: line `covered` is hit, every other line up to `count` is not. */
function writeCoverage(repo: Repo, count: number, covered: number[]) {
  mkdirSync(join(repo.dir, "coverage"), { recursive: true });
  const lines = Array.from({ length: count }, (_, i) => `DA:${i + 1},${covered.includes(i + 1) ? 1 : 0}\n`).join("");
  writeFileSync(join(repo.dir, "coverage/lcov.info"), `SF:${repo.dir}/src/math.ts\n${lines}end_of_record\n`);
}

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

const baseLines = (stderr: string) =>
  stderr
    .split(/\r?\n/)
    .map((line) => line.trimEnd())
    .filter((line) => line.startsWith("base:"));

/** The report on stdout, validated against the schema, or null when stdout holds none. */
function reportOf(stdout: string) {
  if (stdout.trim() === "") return null;
  const report = JSON.parse(stdout);
  expectValidReport(report);
  return report;
}

/** Runs `check --format json` without --base and with `--base <explicit>`, and compares the two. */
async function expectFallback(repo: Repo, explicit: string, line: string) {
  const fallback = await runCli(repo.dir, ["check", "--format", "json"]);
  const pinned = await runCli(repo.dir, ["check", "--format", "json", "--base", explicit]);

  expect(baseLines(fallback.stderr), fallback.stderr).toEqual([line]);
  expect(baseLines(pinned.stderr), pinned.stderr).toEqual([]);
  const pinnedReport = reportOf(pinned.stdout);
  expect(pinnedReport, `control: --base ${explicit} writes a report (${pinned.stderr})`).not.toBeNull();
  expect(pinnedReport.diffCoverage, `control: --base ${explicit} measures the change`).not.toBeNull();
  expect(fallback.code).toBe(pinned.code);
  const fallbackReport = reportOf(fallback.stdout);
  expect(fallbackReport, fallback.stderr).not.toBeNull();
  expect(fallbackReport.diffCoverage).toEqual(pinnedReport.diffCoverage);
}

describe("pharn-guard check without --base falls back from origin/main", () => {
  it(
    "AC-7: with no remote, main and master on different commits and HEAD one ahead of main, the base is main",
    async () => {
      const repo = initRepo("main");
      try {
        commitLines(repo, 2, "a");
        repo.sh("branch", "master");
        commitLines(repo, 3, "b");
        repo.sh("checkout", "-q", "-b", "feature");
        commitLines(repo, 4, "c");
        writeCoverage(repo, 4, [3]);
        expect(repo.sh("rev-parse", "main").trim()).not.toBe(repo.sh("rev-parse", "master").trim());
        expect(repo.sh("remote").trim()).toBe("");

        await expectFallback(repo, "main", "base: main (origin/main not found)");
      } finally {
        repo.remove();
      }
    },
    TIMEOUT_MS,
  );

  it(
    "AC-8: with no origin/main, origin/master and main on different commits and HEAD one ahead of origin/master, the base is origin/master",
    async () => {
      const repo = initRepo("main");
      try {
        commitLines(repo, 2, "a");
        repo.sh("checkout", "-q", "-b", "feature");
        commitLines(repo, 3, "b");
        repo.sh("update-ref", "refs/remotes/origin/master", "HEAD");
        commitLines(repo, 4, "c");
        writeCoverage(repo, 4, [3]);
        expect(repo.sh("rev-parse", "main").trim()).not.toBe(repo.sh("rev-parse", "origin/master").trim());

        await expectFallback(repo, "origin/master", "base: origin/master (origin/main not found)");
      } finally {
        repo.remove();
      }
    },
    TIMEOUT_MS,
  );

  it(
    "AC-9: when only the local branch master resolves and HEAD is one ahead of it on another branch, the base is master",
    async () => {
      const repo = initRepo("master");
      try {
        commitLines(repo, 2, "a");
        repo.sh("checkout", "-q", "-b", "feature");
        commitLines(repo, 4, "b");
        writeCoverage(repo, 4, [3]);

        await expectFallback(repo, "master", "base: master (origin/main not found)");
      } finally {
        repo.remove();
      }
    },
    TIMEOUT_MS,
  );

  it(
    "AC-10: when none of origin/main, origin/master, main and master resolves it exits 2, prints nothing on stdout and names the fix",
    async () => {
      const repo = initRepo("trunk");
      try {
        commitLines(repo, 2, "a");
        commitLines(repo, 3, "b");
        writeCoverage(repo, 3, [3]);

        const run = await runCli(repo.dir, ["check"]);

        expect(run.code, run.stderr).toBe(2);
        expect(run.stdout).toBe("");
        expect(run.stderr).toContain("pass --base <branch>");
        expect(run.stderr).toContain("origin/main");
        expect(run.stderr).toContain("origin/master");
        const bare = run.stderr.replaceAll("origin/main", "").replaceAll("origin/master", "");
        expect(bare).toMatch(/(?<![\w/-])main(?![\w/-])/);
        expect(bare).toMatch(/(?<![\w/-])master(?![\w/-])/);
      } finally {
        repo.remove();
      }
    },
    TIMEOUT_MS,
  );
});
