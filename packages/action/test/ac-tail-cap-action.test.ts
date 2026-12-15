import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Report } from "@pharn-guard/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { expectValidReport } from "../../core/test/schema.js";
import { harness, PR_CONTEXT } from "./harness.js";

// text-truncated-tail-scan-3 (F7, CORE-400 follow-up), AC-12, through the Action's run() over the two repositories of
// AC-11, built in real temporary git repositories as ac-long-line-cut-action.test.ts builds them: src/app.ts gains a
// long Tailwind class line with no token past character 400 in the first, and a line padded past character 400 before
// a coverage-ignore comment in the second. No accept label is on the pull request. run() and the Node git runners are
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

interface Repo {
  dir: string;
  baseSha: string;
  headSha: string;
}

const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

/** A repository whose `main` holds src/app.ts and whose `feature` adds `line` to it; the coverage stays untracked. */
function repository(line: string): Repo {
  // realpath: on macOS tmpdir() is behind a symlink, while git reports physical paths.
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "pharn-guard-f7-action-")));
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
  const baseSha = sh("rev-parse", "HEAD").trim();
  sh("checkout", "-q", "-b", "feature");
  put(PATH, `export const a = 1;\n${line}\n`);
  sh("add", "-A");
  sh("commit", "-q", "-m", "feature");
  const headSha = sh("rev-parse", "HEAD").trim();
  // The coverage report is written by the test run, never committed.
  put("coverage/lcov.info", LCOV);
  return { dir, baseSha, headSha };
}

let cleanRepo: Repo;
let markerRepo: Repo;

beforeAll(() => {
  cleanRepo = repository(CLASS_LINE);
  markerRepo = repository(MARKER_LINE);
}, 60_000);

async function realReadFile(path: string): Promise<string | null> {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    const code = (error as { code?: string }).code;
    if (code === "ENOENT" || code === "ENOTDIR") return null;
    throw error;
  }
}

/** The Action's run() on `repo` in mode block with no accept label: the report it writes and the step's failures. */
async function actionRun(repo: Repo): Promise<{ report: Report; failed: string[] }> {
  const { run } = await import("../src/run.js");
  const { createNodeIo } = await import("../src/node-io.js");
  const h = harness({
    inputs: { "test-integrity": "block", policy: "never", upload: "never", comment: "false" },
    context: {
      ...PR_CONTEXT,
      payload: {
        pull_request: {
          number: 7,
          base: { sha: repo.baseSha },
          head: { sha: repo.headSha },
          user: { login: "octocat", type: "User" },
          labels: [],
          commits: 1,
        },
      },
    },
  });
  const io = createNodeIo(repo.dir);
  Object.assign(h.deps, {
    workspace: repo.dir,
    readFile: realReadFile,
    git: io.git,
    gitStream: io.gitStream,
    gitBatch: io.gitBatch,
    listDir: io.listDir,
  });

  await run(h.deps);
  const text = h.written[h.outputs["report-path"] ?? ""];
  if (text === undefined) throw new Error(`no report was written; failed: ${JSON.stringify(h.failed)}`);
  const report = JSON.parse(text) as Report;
  expectValidReport(report);
  return { report, failed: h.failed };
}

describe("action: the tail scan in mode block", () => {
  it("AC-12: a long class line with no token does not fail the step; a coverage-ignore comment padded past 400 fails it with one error", async () => {
    expect(CLASS_LINE.length).toBeGreaterThan(400);
    const clean = await actionRun(cleanRepo);
    expect(
      clean.report.messages.filter((m) => m.code === CODE),
      `no ${CODE} for the class line`,
    ).toEqual([]);
    expect(clean.failed, "the step is not marked failed for the class line").toEqual([]);

    const marked = await actionRun(markerRepo);
    expect(marked.failed.length, "the step is marked failed for the padded comment").toBeGreaterThan(0);
    const messages = marked.report.messages.filter((m) => m.code === CODE);
    expect(messages).toHaveLength(1);
    expect(messages[0]?.level).toBe("error");
    expect(messages[0]?.text).toContain(`\`${PATH}\``);
  }, 60_000);
});
