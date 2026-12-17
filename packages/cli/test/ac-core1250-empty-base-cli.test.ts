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
// takes the fallback (origin/main, origin/master, main, master), a named ref that resolves is measured as before, and
// one git cannot resolve to a commit exits 2 before the diff. `--base ':/feature'` is the case that passed silently:
// `:/feature^{commit}` searches the commit messages for other text and does not resolve, while `git diff` read
// `:/feature` as HEAD, whose message is "feature", and the empty diff passed as NO_COVERABLE_CHANGES.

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

  it('":/feature", which git diff read as HEAD, exits 2 before the diff with no report', async () => {
    // The setup: git diff took `:/feature` as HEAD, while the commit probe of the run does not resolve it.
    expect(sh("rev-parse", "--verify", ":/feature").trim()).toBe(sh("rev-parse", "HEAD").trim());
    expect(() => sh("rev-parse", "--verify", "--quiet", ":/feature^{commit}")).toThrow();

    const { code, stdout, stderr } = await runCli([
      "--base",
      ":/feature",
      "--threshold",
      "80",
      "--test-integrity",
      "block",
      "--format",
      "json",
    ]);

    expect(code, stderr).toBe(EXIT_ERROR);
    expect(stdout).toBe("");
    expect(stderr).toContain('pharn-guard: could not diff against ":/feature": git cannot resolve it to a commit');
    expect(stderr).toContain("git rev-parse --verify --quiet --end-of-options :/feature^{commit}");
    expect(stderr).not.toContain("NO_COVERABLE_CHANGES");
  });

  it.each([":/base", "no-such-branch"])("a --base git cannot resolve to a commit exits 2 (%s)", async (base) => {
    if (base === ":/base") {
      // git diff took `:/base` as the commit on main, so the old run measured a real change with the reads of the test
      // and test-config files from git skipped.
      expect(sh("rev-parse", "--verify", ":/base").trim()).toBe(sh("rev-parse", "main").trim());
    }

    const { code, stdout, stderr } = await runCli(["--base", base, "--threshold", "80", "--format", "json"]);

    expect(code, stderr).toBe(EXIT_ERROR);
    expect(stdout).toBe("");
    expect(stderr).toContain(`could not diff against "${base}"`);
  });
});

describe("cli: a named --base is resolved to a commit once, before the diff", () => {
  const BASE_OID = "e".repeat(40);
  const HEAD_OID = "c".repeat(40);
  const MERGE_BASE_OID = "d".repeat(40);
  const args = ["check", "--coverage", "lcov.info", "--base", "develop", "--threshold", "80", "--format", "json"];
  const probe = (ref: string) => ["rev-parse", "--verify", "--quiet", "--end-of-options", `${ref}^{commit}`];

  it("exits 2 before any diff when git cannot resolve it", async () => {
    const deps = fakeDeps(coverage);
    const fallback = deps.git.bind(deps);
    deps.git = async (gitArgs) => {
      if (gitArgs.at(-1) === "develop^{commit}") {
        deps.gitCalls.push(gitArgs);
        throw new Error("fatal: Needed a single revision");
      }
      return fallback(gitArgs);
    };

    expect(await main(args, deps)).toBe(EXIT_ERROR);
    expect(deps.gitCalls).toEqual([["rev-parse", "--show-toplevel"], probe("develop")]);
    expect(deps.err).toContain('could not diff against "develop": git cannot resolve it to a commit');
    expect(deps.err).toContain(
      "git rev-parse --verify --quiet --end-of-options develop^{commit}: fatal: Needed a single revision",
    );
    expect(deps.out).toBe("");
  });

  it("passes the probe's answer on: the base is asked once and the diff names the commit ids", async () => {
    const deps = fakeDeps(coverage);
    const fallback = deps.git.bind(deps);
    deps.git = async (gitArgs) => {
      if (gitArgs[0] === "merge-base" || (gitArgs[0] === "rev-parse" && gitArgs.at(-1)?.endsWith("^{commit}"))) {
        deps.gitCalls.push(gitArgs);
        if (gitArgs[0] === "merge-base") return `${MERGE_BASE_OID}\n`;
        return `${gitArgs.at(-1) === "HEAD^{commit}" ? HEAD_OID : BASE_OID}\n`;
      }
      return fallback(gitArgs);
    };

    await main(args, deps);

    // The probe's output stands in for the base call of `runRevisions`, so the base is asked of git once.
    expect(deps.gitCalls.filter((a) => a.at(-1) === "develop^{commit}")).toEqual([probe("develop")]);
    expect(deps.gitCalls.slice(0, 4)).toEqual([
      ["rev-parse", "--show-toplevel"],
      probe("develop"),
      probe("HEAD"),
      ["merge-base", BASE_OID, HEAD_OID],
    ]);
    expect(deps.gitCalls.find((a) => a[0] === "diff")?.at(-1)).toBe(`${BASE_OID}...${HEAD_OID}`);
    expect(JSON.parse(deps.out)).toMatchObject({ schemaVersion: 2 });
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
