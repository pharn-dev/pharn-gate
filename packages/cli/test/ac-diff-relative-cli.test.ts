import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Report } from "@pharn-guard/core";
import { describe, expect, it } from "vitest";
import { expectValidReport } from "../../core/test/schema.js";

// CORE-1249: with `diff.relative=true` in the user's git config, `git diff` run from a subdirectory lists only the
// files under it, with paths relative to it (`src/inside.ts`), while the coverage report and `git ls-files` name them
// from the repository root (`pkg/src/inside.ts`). The CLI then measured nothing and passed with NO_COVERABLE_CHANGES.
// Each test builds a real git repository in a temporary directory and sets `diff.relative` in that repository's own
// config only (never the global one). main() and nodeDeps() are loaded inside the test body.

const TIMEOUT_MS = 120_000;

interface Repo {
  dir: string;
  sh: (...args: string[]) => string;
  remove: () => void;
}

const lines = (count: number, name: string) =>
  Array.from({ length: count }, (_, i) => `export const ${name}${i + 1} = ${i + 1};\n`).join("");

/**
 * main holds `pkg/src/inside.ts` and `lib/outside.ts` with two lines each; the branch `feature` adds lines 3 to 5 of
 * the first (inside the subdirectory `pkg`) and lines 3 and 4 of the second (outside it). The untracked LCOV report
 * names both from the repository root: lines 3 and 4 of inside.ts and line 3 of outside.ts are hit, so 3 of the 5
 * added lines are covered (60 %).
 */
function initRepo(): Repo {
  // realpath: on macOS tmpdir() is behind a symlink, while git reports physical paths.
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "pharn-guard-diff-relative-")));
  const sh = (...args: string[]) => execFileSync("git", args, { cwd: dir, encoding: "utf8", stdio: "pipe" });
  sh("init", "-q", "-b", "main");
  sh("config", "user.email", "test@example.com");
  sh("config", "user.name", "test");
  sh("config", "commit.gpgsign", "false");
  sh("config", "tag.gpgsign", "false");
  mkdirSync(join(dir, "pkg/src"), { recursive: true });
  mkdirSync(join(dir, "lib"));
  writeFileSync(join(dir, "pkg/src/inside.ts"), lines(2, "inside"));
  writeFileSync(join(dir, "lib/outside.ts"), lines(2, "outside"));
  sh("add", "pkg/src/inside.ts", "lib/outside.ts");
  sh("commit", "-q", "-m", "base");
  sh("checkout", "-q", "-b", "feature");
  writeFileSync(join(dir, "pkg/src/inside.ts"), lines(5, "inside"));
  writeFileSync(join(dir, "lib/outside.ts"), lines(4, "outside"));
  sh("add", "pkg/src/inside.ts", "lib/outside.ts");
  sh("commit", "-q", "-m", "change");
  mkdirSync(join(dir, "coverage"));
  writeFileSync(
    join(dir, "coverage/lcov.info"),
    [
      "SF:pkg/src/inside.ts",
      "DA:1,1",
      "DA:2,1",
      "DA:3,1",
      "DA:4,1",
      "DA:5,0",
      "end_of_record",
      "SF:lib/outside.ts",
      "DA:1,1",
      "DA:2,1",
      "DA:3,1",
      "DA:4,0",
      "end_of_record",
      "",
    ].join("\n"),
  );
  return { dir, sh, remove: () => rmSync(dir, { recursive: true, force: true }) };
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

/** `check --format json --base main --threshold 80` from `cwd`, with `diff.relative` set to `relative` in the repo. */
async function checkFrom(repo: Repo, cwd: string, relative: boolean) {
  repo.sh("config", "diff.relative", String(relative));
  const run = await runCli(cwd, [
    "check",
    "--format",
    "json",
    "--base",
    "main",
    "--threshold",
    "80",
    "--coverage",
    join(repo.dir, "coverage/lcov.info"),
  ]);
  expect(run.stdout.trim(), run.stderr).not.toBe("");
  const report = JSON.parse(run.stdout) as Report;
  expectValidReport(report);
  return { code: run.code, report, stderr: run.stderr };
}

const EXPECTED_PATHS = ["lib/outside.ts", "pkg/src/inside.ts"];

describe("pharn-guard check measures the whole repository wherever it runs, whatever diff.relative says (CORE-1249)", () => {
  it(
    "AC-1: from the subdirectory with diff.relative=true, the change outside the subdirectory and the one inside it are both listed by their repository-relative paths",
    async () => {
      const repo = initRepo();
      try {
        // Control: git itself, as configured, lists only the file under pkg/ and names it from pkg/.
        repo.sh("config", "diff.relative", "true");
        const asConfigured = execFileSync("git", ["diff", "--name-only", "main...HEAD"], {
          cwd: join(repo.dir, "pkg"),
          encoding: "utf8",
        });
        expect(asConfigured.trim()).toBe("src/inside.ts");

        const { report, stderr } = await checkFrom(repo, join(repo.dir, "pkg"), true);
        const paths = (report.changes?.files ?? []).map((f) => f.path).sort();
        expect(paths, stderr).toEqual(EXPECTED_PATHS);
        const measured = (report.diffCoverage?.files ?? []).map((f) => f.path).sort();
        expect(measured, stderr).toEqual(EXPECTED_PATHS);
      } finally {
        repo.remove();
      }
    },
    TIMEOUT_MS,
  );

  it(
    "AC-2: from the root and from the subdirectory, with diff.relative true and false, the reports list the same files and the same coverage",
    async () => {
      const repo = initRepo();
      try {
        const runs = [];
        for (const cwd of [repo.dir, join(repo.dir, "pkg")]) {
          for (const relative of [false, true]) {
            const run = await checkFrom(repo, cwd, relative);
            runs.push({ label: `${cwd === repo.dir ? "root" : "pkg"}, diff.relative=${relative}`, ...run });
          }
        }
        const [first, ...rest] = runs;
        if (first === undefined) throw new Error("no run");
        const paths = (first.report.changes?.files ?? []).map((f) => f.path).sort();
        expect(paths, first.stderr).toEqual(EXPECTED_PATHS);
        expect(first.report.diffCoverage, first.stderr).not.toBeNull();
        // The whole report, not only the paths: nothing in it depends on where the CLI runs or on diff.relative.
        for (const run of rest) {
          expect(run.report, run.label).toStrictEqual(first.report);
          expect(run.code, run.label).toBe(first.code);
        }
      } finally {
        repo.remove();
      }
    },
    TIMEOUT_MS,
  );

  it(
    "AC-3: from the subdirectory with diff.relative=true, an uncovered changed line at threshold 80 exits 1 with DIFF_COVERAGE_BELOW_THRESHOLD",
    async () => {
      const repo = initRepo();
      try {
        const { code, report, stderr } = await checkFrom(repo, join(repo.dir, "pkg"), true);
        const codes = report.messages.map((m) => m.code);
        expect(codes, stderr).toContain("DIFF_COVERAGE_BELOW_THRESHOLD");
        expect(codes, stderr).not.toContain("NO_COVERABLE_CHANGES");
        expect(report.diffCoverage?.coveredLines, stderr).toBe(3);
        expect(report.diffCoverage?.coverableLines, stderr).toBe(5);
        const uncovered = Object.fromEntries((report.diffCoverage?.files ?? []).map((f) => [f.path, f.uncoveredLines]));
        expect(uncovered, stderr).toStrictEqual({ "lib/outside.ts": [4], "pkg/src/inside.ts": [5] });
        expect(code, stderr).toBe(1);
      } finally {
        repo.remove();
      }
    },
    TIMEOUT_MS,
  );
});

describe("the config copy is chosen from the whole change, whatever diff.relative says (CORE-1249)", () => {
  it(
    "AC-5: from the subdirectory with diff.relative=true, an edit of .pharn/ci.yml outside it is seen, so the merge-base copy applies and its exclusion does not hide lib/outside.ts",
    async () => {
      const repo = initRepo();
      try {
        // Rebuild the change so the base holds a config with threshold 80 and the change adds an exclusion of lib/**.
        repo.sh("checkout", "-q", "main");
        mkdirSync(join(repo.dir, ".pharn"));
        writeFileSync(join(repo.dir, ".pharn/ci.yml"), "coverage:\n  threshold: 80\n");
        repo.sh("add", ".pharn/ci.yml");
        repo.sh("commit", "-q", "-m", "config");
        repo.sh("checkout", "-q", "feature");
        repo.sh("rebase", "-q", "main");
        writeFileSync(join(repo.dir, ".pharn/ci.yml"), 'coverage:\n  threshold: 80\n  exclude: ["lib/**"]\n');
        repo.sh("add", ".pharn/ci.yml");
        repo.sh("commit", "-q", "-m", "loosen");
        repo.sh("config", "diff.relative", "true");

        const run = await runCli(join(repo.dir, "pkg"), [
          "check",
          "--format",
          "json",
          "--base",
          "main",
          "--coverage",
          join(repo.dir, "coverage/lcov.info"),
        ]);
        expect(run.stdout.trim(), run.stderr).not.toBe("");
        const report = JSON.parse(run.stdout) as Report;
        expectValidReport(report);
        const codes = report.messages.map((m) => m.code);
        expect(codes, run.stderr).toContain("CONFIG_CHANGED_IN_DIFF");
        expect(codes, run.stderr).toContain("DIFF_COVERAGE_BELOW_THRESHOLD");
        expect((report.diffCoverage?.files ?? []).map((f) => f.path).sort(), run.stderr).toEqual(EXPECTED_PATHS);
        expect(report.diffCoverage?.excludedFiles, run.stderr).toBeUndefined();
        expect(run.code, run.stderr).toBe(1);
      } finally {
        repo.remove();
      }
    },
    TIMEOUT_MS,
  );
});

describe("the swap check reads the committed change from the repository root, whatever diff.relative says (CORE-1249)", () => {
  it(
    "AC-4: from the subdirectory with diff.relative=true, the swap check's git diff --raw names both changed files from the root",
    async () => {
      const repo = initRepo();
      try {
        const { swapDiffArgs } = await import("../src/swapCheck.js");
        const { nodeDeps } = await import("../src/nodeDeps.js");
        const { parseRawDiffZ } = await import("../../core/src/index.js");
        const mergeBase = repo.sh("merge-base", "main", "HEAD").trim();
        const listed: Record<string, string[]> = {};
        for (const relative of [false, true]) {
          repo.sh("config", "diff.relative", String(relative));
          for (const [label, cwd] of [
            ["root", repo.dir],
            ["pkg", join(repo.dir, "pkg")],
          ] as const) {
            const out = await nodeDeps(cwd).git(swapDiffArgs(mergeBase));
            listed[`${label}, diff.relative=${relative}`] = (parseRawDiffZ(out) ?? []).map((c) => c.path).sort();
          }
        }
        for (const [label, paths] of Object.entries(listed)) expect(paths, label).toEqual(EXPECTED_PATHS);
      } finally {
        repo.remove();
      }
    },
    TIMEOUT_MS,
  );
});
