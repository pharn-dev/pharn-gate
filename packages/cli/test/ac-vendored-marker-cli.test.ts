import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Report } from "@pharn-guard/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { expectValidReport } from "../../core/test/schema.js";

// CORE-603, through the CLI's main() with --base over a real temporary git repository (the base commit on `main`, the
// pull request's commit on `feature`) with real git. main() is loaded inside each test body: these tests are written
// before the build reads .gitattributes at the merge base, so nothing the build changes may run while this file loads.
//
// Every long line is built at run time with repeat(): no source line of this file is long.

const CODE = "TEST_INTEGRITY_TEXT_TRUNCATED";
const BUNDLE = "gen/bundle.js";
const MARKER = "gen/** linguist-vendored\n";
const BUNDLE_BASE = "export const a = 1;\n";
/**
 * An added line of 600 non-whitespace characters whose tail holds a token (F7: a long added line of a source file marks
 * it only then): a V8 ignore-next block comment of 20 characters, built from parts, at index 580, past what TI13 reads.
 */
const LONG = `${"a=1;".repeat(145)}${["/* v8 ", "ignore ", "next */"].join("")}`;
/** Every changed line is covered, so diff coverage adds nothing to the verdict. */
const LCOV = `SF:src/app.ts\nDA:1,1\nend_of_record\nSF:${BUNDLE}\nDA:1,1\nDA:2,1\nend_of_record\n`;

const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

/** A repository whose `main` holds `base` and whose `feature` writes `change` over it; the coverage stays untracked. */
function repository(base: Record<string, string>, change: Record<string, string>): string {
  // realpath: on macOS tmpdir() is behind a symlink, while git reports physical paths.
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "pharn-guard-core603-cli-")));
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
  for (const [path, text] of Object.entries({ "src/app.ts": "export const a = 1;\n", ...base })) put(path, text);
  sh("add", "-A");
  sh("commit", "-q", "-m", "base");
  sh("checkout", "-q", "-b", "feature");
  for (const [path, text] of Object.entries(change)) put(path, text);
  sh("add", "-A");
  sh("commit", "-q", "-m", "change");
  // The coverage the pull request's test run wrote: untracked, as in CI.
  put("coverage/lcov.info", LCOV);
  return dir;
}

let markedAtBase: string;
let markedByPullRequest: string;

beforeAll(() => {
  // Run 1: the merge base already marks gen/** vendored; the pull request adds one 600-character line to the bundle.
  markedAtBase = repository(
    { ".gitattributes": MARKER, [BUNDLE]: BUNDLE_BASE },
    { [BUNDLE]: `${BUNDLE_BASE}${LONG}\n` },
  );
  // Run 2: the same bundle change, with the marker added to .gitattributes only by the pull request itself.
  markedByPullRequest = repository(
    { [BUNDLE]: BUNDLE_BASE },
    { ".gitattributes": MARKER, [BUNDLE]: `${BUNDLE_BASE}${LONG}\n` },
  );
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

describe("CORE-603: only the merge-base .gitattributes exempts a file, through the CLI over a real repository", () => {
  it("AC-3: a bundle marked at the merge base exits 0 uncut; one marked only by the pull request exits 1 with the cut error", async () => {
    expect(LONG).toHaveLength(600);
    const exempt = await cliRun(markedAtBase);
    const exemptCut = exempt.report.messages.filter((m) => m.code === CODE && m.text.includes(BUNDLE));
    expect(exemptCut, `no ${CODE} names ${BUNDLE} when the merge base marks it`).toEqual([]);
    expect(exempt.code, "exit code when the merge base marks it").toBe(0);

    const self = await cliRun(markedByPullRequest);
    const selfCut = self.report.messages.filter(
      (m) => m.code === CODE && m.level === "error" && m.text.includes(`\`${BUNDLE}\``),
    );
    expect(selfCut.length, `an error ${CODE} names ${BUNDLE} when only the pull request marks it`).toBeGreaterThan(0);
    expect(self.code, "exit code when only the pull request marks it").toBe(1);
  }, 60_000);
});
