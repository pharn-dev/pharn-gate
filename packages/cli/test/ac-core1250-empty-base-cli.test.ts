import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Report } from "@pharn-guard/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { expectValidReport } from "../../core/test/schema.js";
import { EXIT_ERROR, EXIT_FAIL, main } from "../src/main.js";
import { nodeDeps } from "../src/nodeDeps.js";
import { coverage, fakeDeps } from "./fake-deps.js";

// CORE-1250: `pharn-guard check --base "$BASE"` with BASE unset passes an empty --base. git could not resolve it, the
// diff range became `...HEAD`, which git reads as HEAD...HEAD, and the empty diff passed as NO_COVERABLE_CHANGES with
// exit 0 whatever the change. An empty or blank --base now exits 2 before any git call; leaving the flag out still
// takes the fallback (origin/main, origin/master, main, master), and a named ref is handled as before.

const MESSAGE = "--base must not be empty";
const codes = (report: Report) => report.messages.map((m) => m.code);
const baseLines = (stderr: string) =>
  stderr
    .split(/\r?\n/)
    .map((line) => line.trimEnd())
    .filter((line) => line.startsWith("base:"));

describe("cli: an empty --base (real git repo)", () => {
  let dir: string;
  const sh = (...args: string[]) => execFileSync("git", args, { cwd: dir, encoding: "utf8", stdio: "pipe" });

  async function runCli(args: string[]) {
    const deps = nodeDeps(dir);
    let stdout = "";
    let stderr = "";
    deps.stdout = (t) => {
      stdout += t;
    };
    deps.stderr = (t) => {
      stderr += t;
    };
    const code = await main(["check", "--coverage", "coverage/lcov.info", ...args], deps);
    return { code, stdout, stderr };
  }

  beforeAll(() => {
    // realpath: on macOS tmpdir() is behind a symlink, while git and coverage tools report physical paths.
    dir = realpathSync(mkdtempSync(join(tmpdir(), "pharn-guard-empty-base-")));
    sh("init", "-q", "-b", "main");
    sh("config", "user.email", "test@example.com");
    sh("config", "user.name", "test");
    sh("config", "commit.gpgsign", "false");
    mkdirSync(join(dir, "src"));
    writeFileSync(join(dir, "src/math.ts"), "export const a = 1;\nexport const b = 2;\n");
    sh("add", ".");
    sh("commit", "-q", "-m", "base");
    sh("checkout", "-q", "-b", "feature");
    writeFileSync(join(dir, "src/math.ts"), "export const a = 1;\nexport const b = 3;\nexport const c = 4;\n");
    sh("add", ".");
    sh("commit", "-q", "-m", "feature");
    // Added lines 2 and 3, one covered: 50%, below --threshold 80. No remote, so origin/main does not resolve.
    mkdirSync(join(dir, "coverage"));
    writeFileSync(join(dir, "coverage/lcov.info"), `SF:${dir}/src/math.ts\nDA:1,1\nDA:2,1\nDA:3,0\nend_of_record\n`);
  });

  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it.each([[["--base", ""]], [["--base="]]])(
    "AC-1: %j with a threshold exits 2 with a --base message on stderr and no report",
    async (flag) => {
      const { code, stdout, stderr } = await runCli([...flag, "--threshold", "80", "--format", "json"]);

      expect(code, stderr).toBe(EXIT_ERROR);
      expect(stderr).toContain(`pharn-guard: ${MESSAGE}`);
      expect(stderr).not.toContain("NO_COVERABLE_CHANGES");
      expect(stdout).toBe("");
    },
  );

  it("AC-2: without --base the fallback still applies and the change is measured", async () => {
    const { code, stdout, stderr } = await runCli(["--threshold", "80", "--format", "json"]);
    const report = JSON.parse(stdout) as Report;

    expectValidReport(report);
    expect(baseLines(stderr)).toEqual(["base: main (origin/main not found)"]);
    expect(code).toBe(EXIT_FAIL);
    expect(report.diffCoverage?.percent).toBe(50);
    expect(codes(report)).not.toContain("NO_COVERABLE_CHANGES");
    expect(codes(report)).not.toContain("DIFF_UNAVAILABLE");
  });

  it("AC-3: a named --base is measured as before, with no fallback line", async () => {
    const { code, stdout, stderr } = await runCli(["--base", "main", "--threshold", "80", "--format", "json"]);
    const report = JSON.parse(stdout) as Report;

    expectValidReport(report);
    expect(baseLines(stderr)).toEqual([]);
    expect(code).toBe(EXIT_FAIL);
    expect(report.diffCoverage?.percent).toBe(50);
  });

  it("AC-3: --base HEAD keeps its DIFF_UNAVAILABLE no-change handling", async () => {
    const { code, stdout } = await runCli(["--base", "HEAD", "--threshold", "80", "--format", "json"]);
    const report = JSON.parse(stdout) as Report;

    expectValidReport(report);
    expect(code).toBe(EXIT_FAIL);
    expect(report.messages.find((m) => m.code === "DIFF_UNAVAILABLE")?.text).toContain(
      '--base "HEAD" resolves to HEAD or a descendant of HEAD',
    );
    expect(codes(report)).not.toContain("NO_COVERABLE_CHANGES");
  });
});

describe("cli: an empty or blank --base is refused before any git call", () => {
  it.each([[["--base", ""]], [["--base="]], [["--base", "  "]], [["--base=\t"]], [["--base", "\n"]]])(
    "%j exits 2 without calling git or printing a report",
    async (flag) => {
      const deps = fakeDeps(coverage);

      expect(await main(["check", "--coverage", "lcov.info", ...flag], deps)).toBe(EXIT_ERROR);
      expect(deps.gitCalls).toEqual([]);
      expect(deps.err).toContain(`pharn-guard: ${MESSAGE}`);
      expect(deps.out).toBe("");
    },
  );
});
