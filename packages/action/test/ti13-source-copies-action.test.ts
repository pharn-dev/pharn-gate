import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Report } from "@pharn-guard/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { expectValidReport } from "../../core/test/schema.js";
import { harness, PR_CONTEXT } from "./harness.js";

// CORE-426: the Action passes the source copies to check(). run() and the Node git runners are loaded inside the test
// body. A real temporary git repository: the pull request's commit appends to src/app.ts a line whose Istanbul hint
// sits past character 400. The diff reader cuts that line, so a TI13 signal can come only from the copies. This
// repository's own CI runs test integrity in mode block over this file, so the hint is built from parts and the padding
// at run time.

const PAD = " ".repeat(420);
const HINT = ["/* istan", "bul ig", "nore next */"].join("");
const LCOV = "SF:src/app.ts\nDA:1,1\nend_of_record\n";

let dir: string;
let mainId: string;
let headId: string;

beforeAll(() => {
  // realpath: on macOS tmpdir() is behind a symlink, while git reports physical paths.
  dir = realpathSync(mkdtempSync(join(tmpdir(), "pharn-guard-core426-action-")));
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
  sh("add", "-A");
  sh("commit", "-q", "-m", "base");
  mainId = sh("rev-parse", "HEAD").trim();
  sh("checkout", "-q", "-b", "feature");
  put("src/app.ts", `export const a = 1;\n${PAD}${HINT}\n`);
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

describe("action: TI13 reads the changed source files", () => {
  it("a hint padded past character 400 in a source file gives one TI13 signal from the copies", async () => {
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

    const signals = report.testIntegrity.signals.filter((s) => String(s.id) === "TI13");
    expect(signals.map((s) => ({ path: s.path, line: s.line, severity: s.severity }))).toEqual([
      { path: "src/app.ts", line: 2, severity: "block" },
    ]);
    const messages = report.messages.filter((m) => m.code === "TEST_INTEGRITY_TI13");
    expect(messages.map((m) => m.level)).toEqual(["error"]);
  }, 60_000);
});
