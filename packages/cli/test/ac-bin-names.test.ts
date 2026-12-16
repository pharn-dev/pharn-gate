import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// CORE-1222: the CLI names itself pharn-guard, and the pharn-gate and pharn-ci commands the npm package installs
// (scripts/npm-package.mjs `bin`) still run until 1.0. The bundle is built into a temporary directory with
// scripts/bundle.mjs, and each command is a symbolic link to it under its own name, as npm installs them. Every process
// is spawned with an explicit timeout.

const CLI_DIR = fileURLToPath(new URL("../", import.meta.url));
const SPAWN_TIMEOUT_MS = 60_000;
const TEST_TIMEOUT_MS = 120_000;
const HOOK_TIMEOUT_MS = 240_000;

let tmp: string;
let bin: string;
let repo: string;

function run(name: string, args: string[]) {
  const env = { ...process.env, PATH: `${dirname(process.execPath)}${delimiter}${process.env.PATH ?? ""}` };
  const ran = spawnSync(join(bin, name), args, { cwd: repo, encoding: "utf8", env, timeout: SPAWN_TIMEOUT_MS });
  return { status: ran.status, stdout: ran.stdout ?? "", stderr: ran.stderr ?? "" };
}

beforeAll(() => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), "pharn-guard-bin-names-")));
  const bundle = join(tmp, "bundle", "index.js");
  execFileSync(process.execPath, ["../../scripts/bundle.mjs", "src/index.ts", bundle, "--shebang"], {
    cwd: CLI_DIR,
    stdio: "pipe",
    timeout: HOOK_TIMEOUT_MS,
  });
  chmodSync(bundle, 0o755);
  bin = join(tmp, "bin");
  mkdirSync(bin);
  for (const name of ["pharn-guard", "pharn-gate", "pharn-ci"]) symlinkSync(bundle, join(bin, name));

  repo = join(tmp, "repo");
  mkdirSync(repo);
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, stdio: "pipe", timeout: SPAWN_TIMEOUT_MS });
  git("init", "-q", "-b", "main");
  git("config", "user.email", "test@example.com");
  git("config", "user.name", "pharn-guard-bin-names");
  git("config", "commit.gpgsign", "false");
  writeFileSync(join(repo, "a.js"), "export const a = 1;\n");
  git("add", ".");
  git("commit", "-q", "-m", "base");
  writeFileSync(join(repo, "a.js"), "export const a = 1;\nexport const b = 2;\n");
  writeFileSync(join(repo, "lcov.info"), "SF:a.js\nDA:1,1\nDA:2,1\nend_of_record\n");
  git("add", ".");
  git("commit", "-q", "-m", "head");
}, HOOK_TIMEOUT_MS);

afterAll(() => {
  if (tmp) rmSync(tmp, { recursive: true, force: true });
});

describe("CORE-1222: the command names", () => {
  it(
    "pharn-guard --help names pharn-guard and not pharn-gate",
    () => {
      const ran = run("pharn-guard", ["--help"]);
      expect(ran.status, ran.stderr).toBe(0);
      expect(ran.stdout.startsWith("pharn-guard ")).toBe(true);
      expect(ran.stdout).toContain("pharn-guard check [options]");
      expect(ran.stdout).not.toContain("pharn-gate");
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "pharn-guard, pharn-gate and pharn-ci check run and write the same report",
    () => {
      const args = ["check", "--base", "HEAD~1", "--coverage", "lcov.info", "--no-policy", "--format", "json"];
      const reports = ["pharn-guard", "pharn-gate", "pharn-ci"].map((name) => {
        const ran = run(name, args);
        expect(ran.status, `${name}: ${ran.stderr}`).toBe(0);
        const report = JSON.parse(ran.stdout) as { schemaVersion: number; verdict: string; diffCoverage: unknown };
        expect(report.schemaVersion, name).toBe(2);
        return report;
      });
      expect(reports[0]?.verdict).not.toBe("fail");
      expect(reports[1]).toEqual(reports[0]);
      expect(reports[2]).toEqual(reports[0]);
    },
    TEST_TIMEOUT_MS,
  );
});
