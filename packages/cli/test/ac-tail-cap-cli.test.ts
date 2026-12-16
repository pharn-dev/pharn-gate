import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Report } from "@pharn-guard/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { expectValidReport } from "../../core/test/schema.js";

// text-truncated-tail-scan-3 (F7, CORE-400 follow-up), AC-11, through the CLI's main() with --base over two real
// temporary git repositories (the base commit on `main`, the pull request's commit on `feature`) with real git, as
// ac-long-line-cut-cli.test.ts builds them. In the first, src/app.ts gains a long Tailwind class line with no token
// past character 400; in the second, a line padded past character 400 before a coverage-ignore comment. main() is
// loaded inside the test body, so nothing the build changes runs while this file loads.
//
// This repository's own CI runs test integrity in mode block over this file, so every marker a signal detects is built
// here from parts, and every long line is built at run time with repeat() and join(): no source line of this file is
// long.

const CODE = "TEST_INTEGRITY_TEXT_TRUNCATED";
const PATH = "src/app.ts";
const PAD = " ".repeat(420);
const V8_START = ["/* v8 ", "ignore ", "start */"].join("");
/** The added line is line 2, so the coverage covers both lines and diff coverage passes. */
const LCOV = "SF:src/app.ts\nDA:1,1\nDA:2,1\nend_of_record\n";

/** C of AC-1: the class list made of three parts joined by single spaces, written five times with one space between. */
const CLASS_PARTS = [
  "inline-flex items-center gap-1 rounded-md border px-2 text-xs",
  "disabled:pointer-events-none aria-disabled:opacity-50",
  "data-disabled:opacity-50 data-exiting:animate-out",
];
const C = Array.from({ length: 5 }, () => CLASS_PARTS.join(" ")).join(" ");
const CLASS_LINE = `  className="${C}"`;
const MARKER_LINE = `{${PAD}${V8_START}`;

const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

/** A repository whose `main` holds src/app.ts and whose `feature` adds `line` to it; the coverage stays untracked. */
function repository(line: string): string {
  // realpath: on macOS tmpdir() is behind a symlink, while git reports physical paths.
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "pharn-guard-f7-cli-")));
  dirs.push(dir);
  const sh = (...args: string[]) =>
    execFileSync("git", args, { cwd: dir, encoding: "utf8", env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1" } });
  const put = (path: string, text: string) => {
    mkdirSync(join(dir, dirname(path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  };
  sh("init", "-q", "-b", "main");
  sh("config", "user.email", "test@example.com");
  sh("config", "user.name", "test");
  sh("config", "commit.gpgsign", "false");
  put(PATH, "export const a = 1;\n");
  sh("add", "-A");
  sh("commit", "-q", "-m", "base");
  sh("checkout", "-q", "-b", "feature");
  put(PATH, `export const a = 1;\n${line}\n`);
  sh("add", "-A");
  sh("commit", "-q", "-m", "change");
  // The coverage the pull request's test run wrote: untracked, as in CI.
  put("coverage/lcov.info", LCOV);
  return dir;
}

let cleanRepo: string;
let markerRepo: string;

beforeAll(() => {
  cleanRepo = repository(CLASS_LINE);
  markerRepo = repository(MARKER_LINE);
}, 60_000);

async function cliRun(dir: string): Promise<{ code: number; report: Report }> {
  const { main } = await import("../src/main.js");
  const { nodeDeps } = await import("../src/nodeDeps.js");
  const deps = nodeDeps(dir);
  let out = "";
  let err = "";
  deps.stdout = (text) => {
    out += text;
  };
  deps.stderr = (text) => {
    err += text;
  };
  const argv = ["check", "--base", "main", "--format", "json", "--test-integrity", "block"];
  const code = await main([...argv, "--coverage", "coverage/lcov.info"], deps);
  if (out === "") throw new Error(`no report was printed (exit ${code}): ${err}`);
  const report = JSON.parse(out) as Report;
  expectValidReport(report);
  return { code, report };
}

describe("F7: the tail scan through the CLI over a real repository", () => {
  it("AC-11: a long class line with no token exits 0 with no cut message; a coverage-ignore comment padded past 400 exits 1 with one error", async () => {
    expect(CLASS_LINE.length).toBeGreaterThan(400);
    const clean = await cliRun(cleanRepo);
    expect(
      clean.report.messages.filter((m) => m.code === CODE),
      `no ${CODE} for the class line`,
    ).toEqual([]);
    expect(clean.code, "exit code for the class line").toBe(0);

    const marked = await cliRun(markerRepo);
    expect(marked.code, "exit code for the padded comment").toBe(1);
    const messages = marked.report.messages.filter((m) => m.code === CODE);
    expect(messages).toHaveLength(1);
    expect(messages[0]?.level).toBe("error");
    expect(messages[0]?.text).toContain(`\`${PATH}\``);
  }, 60_000);
});
