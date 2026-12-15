import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Report } from "@pharn-guard/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { expectValidReport } from "../../core/test/schema.js";

// ti11-changed-in-place (CORE-412), AC-15, through the CLI's main() with --base over a real temporary git repository
// (the base commit on `main`, the pull request's commit on `feature`) with real git. main() and nodeDeps() are loaded
// inside the test body: the test is written before the CLI carries the root package.json in its workflow read and
// before TI11 judges a test command changed in place, so nothing the build changes may run while this file loads.

const CI = ".github/workflows/ci.yml";
const LCOV = "SF:src/app.ts\nDA:1,1\nend_of_record\n";
const PACKAGE_JSON = `${JSON.stringify({ name: "demo", private: true, scripts: { test: "vitest run" } }, null, 2)}\n`;
const workflow = (command: string) =>
  `${[
    "name: CI",
    "on:",
    "  pull_request:",
    "jobs:",
    "  unit:",
    "    runs-on: ubuntu-latest",
    "    steps:",
    "      - uses: actions/checkout@v4",
    `      - run: ${command}`,
  ].join("\n")}\n`;

const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

/** A repository whose `main` holds `base` and whose `feature` writes `change` over it; the coverage stays untracked. */
function repository(base: Record<string, string>, change: Record<string, string>): string {
  // realpath: on macOS tmpdir() is behind a symlink, while git reports physical paths.
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "pharn-guard-ti11cip-cli-")));
  dirs.push(dir);
  const sh = (...args: string[]) =>
    execFileSync("git", args, { cwd: dir, encoding: "utf8", env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1" } });
  const put = (path: string, content: string) => {
    mkdirSync(join(dir, dirname(path)), { recursive: true });
    writeFileSync(join(dir, path), content);
  };
  sh("init", "-q", "-b", "main");
  sh("config", "user.email", "test@example.com");
  sh("config", "user.name", "test");
  sh("config", "commit.gpgsign", "false");
  for (const [path, content] of Object.entries({ "src/app.ts": "export const a = 1;\n", ...base })) put(path, content);
  sh("add", "-A");
  sh("commit", "-q", "-m", "base");
  sh("checkout", "-q", "-b", "feature");
  for (const [path, content] of Object.entries(change)) put(path, content);
  sh("add", "-A");
  sh("commit", "-q", "-m", "change");
  // The coverage the pull request's test run wrote: untracked, as in CI.
  put("coverage/lcov.info", LCOV);
  return dir;
}

let repo: string;

beforeAll(() => {
  repo = repository(
    { "package.json": PACKAGE_JSON, [CI]: workflow("npm test") },
    { [CI]: workflow("npx vitest run --coverage --coverage.reporter=lcov") },
  );
}, 60_000);

describe("TI11: the README quick start respelling through the CLI over a real repository (CORE-412)", () => {
  it("AC-15: npm test changed to npx vitest run --coverage --coverage.reporter=lcov gives no TI11 and a passing test-integrity verdict in block", async () => {
    const { main } = await import("../src/main.js");
    const { nodeDeps } = await import("../src/nodeDeps.js");
    const deps = nodeDeps(repo);
    let out = "";
    let err = "";
    deps.stdout = (chunk) => {
      out += chunk;
    };
    deps.stderr = (chunk) => {
      err += chunk;
    };
    const argv = ["check", "--base", "main", "--format", "json", "--test-integrity", "block"];
    const code = await main([...argv, "--coverage", "coverage/lcov.info"], deps);
    if (out === "") throw new Error(`no report was printed (exit ${code}): ${err}`);
    const report = JSON.parse(out) as Report;
    expectValidReport(report);
    expect(
      report.testIntegrity.signals.filter((s) => String(s.id) === "TI11"),
      "no TI11 signal",
    ).toEqual([]);
    expect(report.testIntegrity.verdict, "the test-integrity verdict").toBe("pass");
  }, 60_000);
});
