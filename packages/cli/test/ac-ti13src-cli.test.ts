import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Report } from "@pharn-guard/core";
import { afterAll, describe, expect, it } from "vitest";
import { expectValidReport } from "../../core/test/schema.js";

// CORE-426 step 4 (TI13 from the source copies), AC-10 to AC-12: `pharn-guard check` reads the changed source files from
// committed git objects at the merge base and at HEAD, in a read of its own with its own caps, and TI13 decides from
// them. Each case runs the CLI's main() with nodeDeps() over a real temporary git repository (the base commit on
// `main`, the pull request's commit on `feature`). main() and nodeDeps() are loaded inside each test body: this file is
// written before the build, so nothing the build changes may run while it loads. Every hint spelling is built from parts
// and every padded or long text is built at run time with repeat(), so no line of this file is a hint or longer than
// 400 characters.

const PAD = " ".repeat(420);
const IGNORE = ["ig", "nore"].join("");
const ISTANBUL_NEXT = `/* ${["istan", "bul"].join("")} ${IGNORE} next */`;
const LCOV = "SF:src/app.ts\nDA:1,1\nend_of_record\n";

const BASE_APP = "export function a() {\n  return 1;\n}\n";
const HEAD_APP = `${BASE_APP}${PAD}${ISTANBUL_NEXT}\nexport const b = 2;\n`;

interface Repo {
  dir: string;
  baseSha: string;
}

const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

/**
 * A repository whose `main` commits `base` and whose `feature` commits `change` over it; `worktree` is then written over
 * the checkout and never committed, beside the untracked coverage file.
 */
function repository(
  base: Record<string, string>,
  change: Record<string, string>,
  worktree: Record<string, string> = {},
): Repo {
  // realpath: on macOS tmpdir() is behind a symlink, while git reports physical paths.
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "pharn-guard-ti13src-cli-")));
  dirs.push(dir);
  const sh = (...args: string[]) =>
    execFileSync("git", args, {
      cwd: dir,
      encoding: "utf8",
      env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1" },
      maxBuffer: 64 * 1024 * 1024,
    });
  const put = (path: string, text: string) => {
    mkdirSync(join(dir, dirname(path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  };
  sh("init", "-q", "-b", "main");
  sh("config", "user.email", "test@example.com");
  sh("config", "user.name", "test");
  sh("config", "commit.gpgsign", "false");
  for (const [path, text] of Object.entries(base)) put(path, text);
  sh("add", "-A");
  sh("commit", "-q", "-m", "base");
  const baseSha = sh("rev-parse", "HEAD").trim();
  sh("checkout", "-q", "-b", "feature");
  for (const [path, text] of Object.entries(change)) put(path, text);
  sh("add", "-A");
  sh("commit", "-q", "-m", "change");
  // An edit nobody committed: it is not part of the change under review.
  for (const [path, text] of Object.entries(worktree)) put(path, text);
  // The coverage the pull request's test run wrote: untracked, as in CI, and found by coverage discovery.
  put("coverage/lcov.info", LCOV);
  return { dir, baseSha };
}

async function cliRun(repo: Repo): Promise<{ code: number; report: Report }> {
  const { main } = await import("../src/main.js");
  const { nodeDeps } = await import("../src/nodeDeps.js");
  const deps = nodeDeps(repo.dir);
  let out = "";
  let err = "";
  deps.stdout = (text) => {
    out += text;
  };
  deps.stderr = (text) => {
    err += text;
  };
  const code = await main(["check", "--format", "json", "--test-integrity", "block", "--base", repo.baseSha], deps);
  if (out === "") throw new Error(`no report was printed (exit ${code}): ${err}`);
  const report = JSON.parse(out) as Report;
  expectValidReport(report);
  return { code, report };
}

const ti13Of = (report: Report) =>
  report.testIntegrity.signals
    .filter((s) => String(s.id) === "TI13")
    .map(({ path, line, severity }) => ({ path, line, severity }));

describe("pharn-guard check: TI13 from the source copies read from git", () => {
  it("AC-10: a padded hint committed at HEAD, with the base text back in the working tree, gives one TI13 at line 4 and exit code 1", async () => {
    const repo = repository({ "src/app.ts": BASE_APP }, { "src/app.ts": HEAD_APP }, { "src/app.ts": BASE_APP });
    const { code, report } = await cliRun(repo);
    expect(ti13Of(report)).toEqual([{ path: "src/app.ts", line: 4, severity: "block" }]);
    expect(code).toBe(1);
  }, 60_000);

  it("AC-11: the source read and the 200 test files' read do not share one file cap", async () => {
    const baseTest = 'it("a", () => {\n  expect(1).toBe(1);\n});\n';
    const headTest = `${baseTest}it("b", () => {\n  expect(2).toBe(2);\n});\n`;
    const base: Record<string, string> = { "src/app.ts": BASE_APP };
    const change: Record<string, string> = { "src/app.ts": HEAD_APP };
    for (let i = 0; i < 200; i++) {
      base[`src/t${i}.test.ts`] = baseTest;
      change[`src/t${i}.test.ts`] = headTest;
    }
    const repo = repository(base, change);
    const { report } = await cliRun(repo);
    expect(ti13Of(report)).toEqual([{ path: "src/app.ts", line: 4, severity: "block" }]);
    expect(
      report.messages.filter((m) => m.code === "TEST_INTEGRITY_INDEX_UNAVAILABLE"),
      "no TEST_INTEGRITY_INDEX_UNAVAILABLE message",
    ).toEqual([]);
  }, 180_000);

  it("AC-12: a source file past 524,288 bytes keeps the diff-line reader and the truncation message, beside one read from its copies", async () => {
    const lines: string[] = [];
    let size = 0;
    for (let i = 1; size <= 524_288; i++) {
      const line = `export const v${i} = ${i};\n`;
      lines.push(line);
      size += line.length;
    }
    const bigBase = lines.join("");
    const tail = `${PAD}${ISTANBUL_NEXT}\nexport const z = 0;\n`;
    const repo = repository(
      { "src/app.ts": BASE_APP, "src/big.ts": bigBase },
      { "src/app.ts": `${BASE_APP}${tail}`, "src/big.ts": `${bigBase}${tail}` },
    );
    const { code, report } = await cliRun(repo);
    const ti13 = ti13Of(report);
    expect(ti13, "one TI13 for src/app.ts at line 4").toEqual([{ path: "src/app.ts", line: 4, severity: "block" }]);
    expect(
      ti13.filter((s) => s.path === "src/big.ts"),
      "none for src/big.ts",
    ).toEqual([]);
    const truncated = report.messages.filter((m) => m.code === "TEST_INTEGRITY_TEXT_TRUNCATED");
    expect(truncated, "one TEST_INTEGRITY_TEXT_TRUNCATED message").toHaveLength(1);
    expect(truncated[0]?.level).toBe("error");
    expect(truncated[0]?.text).toContain("src/big.ts");
    expect(code).toBe(1);
  }, 120_000);
});
