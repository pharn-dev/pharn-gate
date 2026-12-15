import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Report } from "@pharn-guard/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { expectValidReport } from "../../core/test/schema.js";
import { harness, PR_CONTEXT } from "./harness.js";

// CORE-406, AC-8. run() and the Node git runners are loaded inside the test body: the AC test is written before the
// build marks a file cut at a long line, so nothing the build changes may run while this file loads. A real temporary
// git repository: the pull request's commit modifies a test file, a workflow and a source file by one added line each,
// whose marker sits past character 400. No accept label is on the pull request.
//
// This repository's own CI runs test integrity in mode block over this file, so every marker a signal detects is built
// here from parts, and every long line is built at run time with repeat(): no source line of this file is long.

const CODE = "TEST_INTEGRITY_TEXT_TRUNCATED";
const PAD = " ".repeat(420);
const FOCUS = ["it", ".on", "ly(", '"runs", () => {});'].join("");
const OR_TRUE = ["|", "| tr", "ue"].join("");
const V8_START = ["/* v8 ", "ignore ", "start */"].join("");
const LCOV = "SF:src/app.ts\nDA:1,1\nend_of_record\n";
const WORKFLOW_BASE = "name: ci\non: push\njobs:\n  test:\n    runs-on: ubuntu-latest\n    steps:\n";
const PATHS = ["src/focus.test.ts", ".github/workflows/ci.yml", "src/app.ts"];

let dir: string;
let mainId: string;
let headId: string;

beforeAll(() => {
  // realpath: on macOS tmpdir() is behind a symlink, while git reports physical paths.
  dir = realpathSync(mkdtempSync(join(tmpdir(), "pharn-guard-core406-action-")));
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
  put("src/app.ts", "export const a = 1;\n");
  put("src/focus.test.ts", "export const base = 1;\n");
  put(".github/workflows/ci.yml", WORKFLOW_BASE);
  sh("add", "-A");
  sh("commit", "-q", "-m", "base");
  mainId = sh("rev-parse", "HEAD").trim();
  sh("checkout", "-q", "-b", "feature");
  put("src/focus.test.ts", `export const base = 1;\n${PAD}${FOCUS}\n`);
  put(".github/workflows/ci.yml", `${WORKFLOW_BASE}      - run: npm test${PAD}${OR_TRUE}\n`);
  put("src/app.ts", `export const a = 1;\n{${PAD}${V8_START}\n`);
  sh("add", "-A");
  sh("commit", "-q", "-m", "feature");
  headId = sh("rev-parse", "HEAD").trim();
  // The coverage report is written by the test run, never committed.
  put("coverage/lcov.info", LCOV);
}, 60_000);

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

async function realReadFile(path: string): Promise<string | null> {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    const code = (error as { code?: string }).code;
    if (code === "ENOENT" || code === "ENOTDIR") return null;
    throw error;
  }
}

describe("action: a long-line cut in mode block fails the step", () => {
  it("AC-8: three files padded past character 400, no accept label: the step fails and one error names all three", async () => {
    const { run } = await import("../src/run.js");
    const { createNodeIo } = await import("../src/node-io.js");
    const h = harness({
      inputs: { "test-integrity": "block", policy: "never", upload: "never", comment: "false" },
      context: {
        ...PR_CONTEXT,
        payload: {
          pull_request: {
            number: 7,
            base: { sha: mainId },
            head: { sha: headId },
            user: { login: "octocat", type: "User" },
            labels: [],
            commits: 1,
          },
        },
      },
    });
    const io = createNodeIo(dir);
    Object.assign(h.deps, {
      workspace: dir,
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

    expect(h.failed.length, "the step is marked failed").toBeGreaterThan(0);
    const messages = report.messages.filter((m) => m.code === CODE);
    expect(messages).toHaveLength(1);
    expect(messages[0]?.level).toBe("error");
    const body = messages[0]?.text ?? "";
    for (const path of PATHS) expect(body, path).toContain(`\`${path}\``);
  }, 60_000);
});
