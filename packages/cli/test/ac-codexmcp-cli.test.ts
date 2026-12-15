import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Report } from "@pharn-guard/core";
import { afterAll, describe, expect, it } from "vitest";
import { expectValidReport } from "../../core/test/schema.js";

// policy-codex-mcp (N6.5, CORE-585), AC-14. main() and nodeDeps() are loaded inside the test body: the AC test is
// written before policy mode reads `.codex/config.toml`, the test-first convention. It runs the CLI with its real Node
// deps on a temporary git repository that tracks the Codex file and a look-alike `codex/config.toml`.

const POLICY = { version: 1, setup: { forbidden_mcp_servers: ["evil"] } };
const CODEX_TEXT = ['model = "o3"', "", "[mcp_servers.evil]", 'command = "evil-server"', ""].join("\n");

const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A repository whose base commit holds `files` and the policy, a feature commit, and an lcov file. */
function repo(files: Record<string, string>): string {
  // realpath: on macOS tmpdir() is behind a symlink, while git and coverage tools report physical paths.
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "pharn-guard-codexmcp-cli-")));
  dirs.push(dir);
  const sh = (...args: string[]) => execFileSync("git", args, { cwd: dir, encoding: "utf8" });
  const put = (path: string, text: string) => {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  };
  sh("init", "-q", "-b", "main");
  sh("config", "user.email", "test@example.com");
  sh("config", "user.name", "test");
  sh("config", "commit.gpgsign", "false");
  put("src/math.ts", "export const a = 1;\nexport const b = 2;\n");
  put("policy/org.json", `${JSON.stringify(POLICY, null, 2)}\n`);
  for (const [path, text] of Object.entries(files)) put(path, text);
  sh("add", "-A");
  sh("commit", "-q", "-m", "base");
  sh("checkout", "-q", "-b", "feature");
  put("src/math.ts", "export const a = 1;\nexport const b = 3;\nexport const c = 4;\n");
  sh("add", "-A");
  sh("commit", "-q", "-m", "feature");
  put("coverage/lcov.info", `SF:${dir}/src/math.ts\nDA:1,1\nDA:2,1\nDA:3,1\nend_of_record\n`);
  return dir;
}

describe("pharn-guard check: policy mode reads the committed .codex/config.toml", () => {
  it("AC-14: a forbidden server in the tracked .codex/config.toml fails the check with exactly one P05 block at that path, and the look-alike codex/config.toml gives none", async () => {
    const dir = repo({ ".codex/config.toml": CODEX_TEXT, "codex/config.toml": CODEX_TEXT });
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
    const code = await main(
      [
        "check",
        "--base",
        "main",
        "--coverage",
        "coverage/lcov.info",
        "--policy-file",
        "policy/org.json",
        "--format",
        "json",
      ],
      deps,
    );

    expect(code, err).toBe(1);
    const report = JSON.parse(out) as Report;
    expectValidReport(report);
    const p05 = (report.policy?.violations ?? []).filter((v) => v.id === "P05");
    expect(p05.map((v) => [v.severity, v.path])).toEqual([["block", ".codex/config.toml"]]);
  }, 120_000);
});
