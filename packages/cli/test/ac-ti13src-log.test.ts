import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Report } from "@pharn-guard/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { expectValidReport } from "../../core/test/schema.js";

// CORE-426 step 4 (TI13 from the source copies), AC-14: when the run's revisions resolved and the git read of the
// changed source files then fails, the CLI logs one line of its own that names TI13 and the failed git step, and TI13
// falls back to the diff lines. main() and nodeDeps() are loaded inside the test body: this file is written before the
// build, so nothing the build changes may run while it loads. The repository is a real temporary git repository; only
// the batch calls that name src/app.ts are made to fail. The hint spelling is built from parts.

const IGNORE = ["ig", "nore"].join("");
const ISTANBUL_NEXT = `/* ${["istan", "bul"].join("")} ${IGNORE} next */`;
const BASE_APP = "export function a() {\n  return 1;\n}\n";

let dir: string;
let baseSha: string;

beforeAll(() => {
  // realpath: on macOS tmpdir() is behind a symlink, while git reports physical paths.
  dir = realpathSync(mkdtempSync(join(tmpdir(), "pharn-guard-ti13src-log-")));
  const sh = (...args: string[]) =>
    execFileSync("git", args, { cwd: dir, encoding: "utf8", env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1" } });
  sh("init", "-q", "-b", "main");
  sh("config", "user.email", "test@example.com");
  sh("config", "user.name", "test");
  sh("config", "commit.gpgsign", "false");
  mkdirSync(join(dir, "src"));
  writeFileSync(join(dir, "src/app.ts"), BASE_APP);
  sh("add", "-A");
  sh("commit", "-q", "-m", "base");
  baseSha = sh("rev-parse", "HEAD").trim();
  sh("checkout", "-q", "-b", "feature");
  writeFileSync(join(dir, "src/app.ts"), `${BASE_APP}${ISTANBUL_NEXT}\nexport const b = 2;\n`);
  sh("add", "-A");
  sh("commit", "-q", "-m", "change");
  // The coverage the pull request's test run wrote: untracked, as in CI, and found by coverage discovery.
  mkdirSync(join(dir, "coverage"));
  writeFileSync(join(dir, "coverage/lcov.info"), "SF:src/app.ts\nDA:1,1\nend_of_record\n");
});

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("pharn-guard check: a failed git read of the source copies", () => {
  it("AC-14: logs one TI13 line naming git cat-file and the error, and TI13 falls back to the diff lines", async () => {
    const { main } = await import("../src/main.js");
    const { nodeDeps } = await import("../src/nodeDeps.js");
    const deps = nodeDeps(dir);
    const realBatch = deps.gitBatch;
    deps.gitBatch = (args, input) =>
      input.includes("src/app.ts") ? Promise.reject(new Error("boom")) : realBatch(args, input);
    let out = "";
    let err = "";
    deps.stdout = (text) => {
      out += text;
    };
    deps.stderr = (text) => {
      err += text;
    };

    const code = await main(["check", "--format", "json", "--test-integrity", "block", "--base", baseSha], deps);

    const lines = err.split("\n").filter((line) => line.includes("TI13"));
    expect(lines, `exactly one stderr line names TI13; stderr was:\n${err}`).toHaveLength(1);
    const line = lines[0] as string;
    expect(line.startsWith("pharn-guard: could not read"), `starts with "pharn-guard: could not read": ${line}`).toBe(
      true,
    );
    expect(line).toContain("git cat-file");
    expect(line).toContain("boom");

    if (out === "") throw new Error(`no report was printed (exit ${code}): ${err}`);
    const report = JSON.parse(out) as Report;
    expectValidReport(report);
    const ti13 = report.testIntegrity.signals
      .filter((s) => String(s.id) === "TI13")
      .map(({ path, line, severity }) => ({ path, line, severity }));
    expect(ti13).toEqual([{ path: "src/app.ts", line: 4, severity: "block" }]);
    expect(code).toBe(1);
  }, 60_000);
});
