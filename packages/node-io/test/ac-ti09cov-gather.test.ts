import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { gitDiffArgs, parseUnifiedDiff, selectTestSourcePaths } from "@pharn-guard/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Report } from "../../core/src/report.js";
import { fixture } from "../../core/test/helpers.js";
import { expectValidReport } from "../../core/test/schema.js";

// CORE-405 (N1.1). .coveragerc becomes a test-config file read at the merge base and at HEAD in the one place the test
// sources are selected (`selectTestSourcePaths`), so node-io's gatherSources() reads both sides of it with no change of
// its own. gatherSources and check() are loaded inside the test body: the AC test is written before .coveragerc is a
// test-config name and before TI09 reads it, so nothing that depends on them may run while the file loads. The second
// part runs real git on a temporary repository whose head commit drops lib from `source = src, lib` in pkg/.coveragerc.

const NESTED = "pkg/.coveragerc";

/** A `--unified=0` diff that modifies `.coveragerc` and `pkg/.coveragerc`. */
const TWO_COVERAGERC = [".coveragerc", NESTED]
  .map((path) =>
    [
      `diff --git a/${path} b/${path}`,
      "index 1111111..2222222 100644",
      `--- a/${path}`,
      `+++ b/${path}`,
      "@@ -2 +2 @@",
      "-source = src, lib",
      "+source = src",
      "",
    ].join("\n"),
  )
  .join("");

let dir: string;
let baseSha: string;
let headSha: string;

function sh(...args: string[]): string {
  return execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim();
}

function put(path: string, text: string): void {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), text);
}

beforeAll(() => {
  // realpath: on macOS tmpdir() is behind a symlink, while git reports physical paths.
  dir = realpathSync(mkdtempSync(join(tmpdir(), "pharn-guard-ti09cov-gather-")));
  sh("init", "-q", "-b", "main");
  sh("config", "user.email", "test@example.com");
  sh("config", "user.name", "test");
  sh("config", "commit.gpgsign", "false");
  put("pkg/src/cart.py", "def total(items):\n    return sum(items)\n");
  put(NESTED, "[run]\nsource = src, lib\n");
  sh("add", "-A");
  sh("commit", "-q", "-m", "base");
  baseSha = sh("rev-parse", "HEAD");
  put(NESTED, "[run]\nsource = src\n");
  sh("add", "-A");
  sh("commit", "-q", "-m", "head");
  headSha = sh("rev-parse", "HEAD");
}, 60_000);

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("CORE-405: .coveragerc is gathered at the merge base and at HEAD", () => {
  it("AC-12: selectTestSourcePaths lists .coveragerc and pkg/.coveragerc on both sides, and gatherSources() on a real repository whose head drops lib from pkg/.coveragerc source gives check() the sources for one TI09 at pkg/.coveragerc saying source narrowed", async () => {
    const selected = selectTestSourcePaths(parseUnifiedDiff(TWO_COVERAGERC));
    for (const path of [".coveragerc", NESTED]) {
      expect(selected.base, `${path} in the base list`).toContain(path);
      expect(selected.head, `${path} in the head list`).toContain(path);
    }

    const io = await import("../src/index.js");
    const { gatherSources } = await import("../src/gatherSources.js");
    const deps = {
      git: (args: string[]) => io.runGit(dir, args),
      gitBatch: (args: string[], input: string) => io.runGitBatch(dir, args, input),
    };
    const parsed = parseUnifiedDiff(await deps.git(gitDiffArgs(baseSha, headSha)));
    expect(
      parsed.map((f) => f.path),
      "the head commit's diff touches pkg/.coveragerc",
    ).toEqual([NESTED]);
    const repoFiles = sh("ls-files").split("\n").sort();
    const lines: string[] = [];
    const gathered = await gatherSources(deps, {
      diff: { parsed },
      revisions: io.runRevisions(deps, baseSha),
      checkout: "head",
      repoFiles,
      testIntegrityMode: { input: "block" },
      dependencySettings: undefined,
      policy: undefined,
      log: (line) => lines.push(line),
      warn: (line) => lines.push(`warn ${line}`),
    });
    const sources = gathered.testSources;
    expect(sources, "the test sources were gathered").toBeDefined();
    if (sources === undefined || "unavailable" in sources.base || "unavailable" in sources.head) {
      throw new Error(`the test sources are unavailable: ${JSON.stringify(sources)} (${lines.join("; ")})`);
    }
    expect(
      sources.base.files.map((f) => f.path),
      "pkg/.coveragerc read at the merge base",
    ).toContain(NESTED);
    expect(
      sources.head.files.map((f) => f.path),
      "pkg/.coveragerc read at HEAD",
    ).toContain(NESTED);

    const { check } = await import("../../core/src/check.js");
    const { parsedCoverageFile } = await import("../../core/test/text-coverage.js");
    const report: Report = check({
      version: "0.1.0",
      coverage: { files: [parsedCoverageFile(fixture("test-files-deleted/coverage.info"), "lcov")] },
      diff: { parsed },
      repoRoot: dir,
      threshold: null,
      repoFiles,
      testIntegrityMode: { input: "block" },
      testSources: sources,
    });
    expectValidReport(report);
    const ti09 = report.testIntegrity.signals.filter((s) => String(s.id) === "TI09");
    expect(ti09, "one TI09 signal").toHaveLength(1);
    expect(ti09[0]?.path, "at pkg/.coveragerc").toBe(NESTED);
    expect(ti09[0]?.detail).toContain("source narrowed");
  }, 120_000);
});
