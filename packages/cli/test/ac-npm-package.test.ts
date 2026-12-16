import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// CORE-418 and CORE-1218: the npm package `pharn-guard`, staged by `node scripts/npm-package.mjs <dir> --bundle <bundle>`. The CLI
// bundle is built here into a temporary directory with scripts/bundle.mjs (packages/cli/dist is git-ignored and CI
// runs the tests before `pnpm build`), so nothing is written into the repository. Every process is spawned with an
// explicit timeout, and the hooks and tests set their own timeouts instead of vitest's 5000 ms default.

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const CLI_DIR = fileURLToPath(new URL("../", import.meta.url));
const SCRIPT = "scripts/npm-package.mjs";
const SPAWN_TIMEOUT_MS = 60_000;
const TEST_TIMEOUT_MS = 120_000;
const HOOK_TIMEOUT_MS = 240_000;

interface Ran {
  status: number | null;
  stdout: string;
  stderr: string;
}

function node(args: string[], cwd: string = ROOT): Ran {
  const ran = spawnSync(process.execPath, args, { cwd, encoding: "utf8", timeout: SPAWN_TIMEOUT_MS });
  return { status: ran.status, stdout: ran.stdout ?? "", stderr: ran.stderr ?? "" };
}

let tmp: string;
let bundle: string;
let staged: string;
let staging: Ran;

beforeAll(() => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), "pharn-guard-npm-package-")));
  bundle = join(tmp, "bundle", "index.js");
  execFileSync(process.execPath, ["../../scripts/bundle.mjs", "src/index.ts", bundle, "--shebang"], {
    cwd: CLI_DIR,
    stdio: "pipe",
    timeout: HOOK_TIMEOUT_MS,
  });
  staged = join(tmp, "staged");
  mkdirSync(staged);
  staging = node([SCRIPT, staged, "--bundle", bundle]);
}, HOOK_TIMEOUT_MS);

afterAll(() => {
  if (tmp) rmSync(tmp, { recursive: true, force: true });
});

const stagedManifest = (): Record<string, unknown> => JSON.parse(readFileSync(join(staged, "package.json"), "utf8"));
const cliVersion = (): string => JSON.parse(readFileSync(join(ROOT, "packages/cli/package.json"), "utf8")).version;

describe("node scripts/npm-package.mjs <dir> stages the npm package pharn-guard", () => {
  it(
    "AC-1: exits 0 and writes exactly package.json, index.js, LICENSE and README.md; index.js is the bundle, LICENSE the repo's",
    () => {
      expect(staging.status, staging.stderr).toBe(0);
      expect(readdirSync(staged).sort()).toEqual(["LICENSE", "README.md", "index.js", "package.json"]);
      const index = readFileSync(join(staged, "index.js"));
      expect(index.equals(readFileSync(bundle)), "index.js is byte-identical to the bundle").toBe(true);
      expect(index.toString("utf8").split("\n")[0]).toBe("#!/usr/bin/env node");
      const license = readFileSync(join(staged, "LICENSE"));
      expect(license.equals(readFileSync(join(ROOT, "LICENSE"))), "LICENSE is byte-identical to the repo's").toBe(true);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "AC-2: package.json names pharn-guard at the cli version, with the bin, type, engines, license, repository, files, homepage, bugs and keywords",
    () => {
      const manifest = stagedManifest();
      expect(manifest.name).toBe("pharn-guard");
      expect(manifest.version).toBe(cliVersion());
      expect(manifest.bin).toEqual({ "pharn-guard": "index.js", "pharn-gate": "index.js", "pharn-ci": "index.js" });
      expect(manifest.type).toBe("module");
      expect((manifest.engines as Record<string, unknown> | undefined)?.node).toBe(">=24");
      expect(manifest.license).toBe("Apache-2.0");
      expect(manifest.repository).toEqual({ type: "git", url: "git+https://github.com/pharn-dev/pharn-guard.git" });
      expect(Array.isArray(manifest.files)).toBe(true);
      expect([...(manifest.files as string[])].sort()).toEqual(["LICENSE", "README.md", "index.js"]);
      expect(typeof manifest.homepage).toBe("string");
      expect(manifest.homepage as string).toMatch(/^https:\/\/\S+$/);
      const bugs = manifest.bugs;
      const bugsUrl = typeof bugs === "string" ? bugs : (bugs as { url?: unknown } | undefined)?.url;
      expect(typeof bugsUrl).toBe("string");
      expect(bugsUrl as string).toMatch(/^https:\/\/\S+$/);
      expect(Array.isArray(manifest.keywords)).toBe(true);
      expect((manifest.keywords as unknown[]).length).toBeGreaterThan(0);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "AC-3: package.json has no scripts, no private and no *ependencies key",
    () => {
      const keys = Object.keys(stagedManifest());
      expect(keys).not.toContain("scripts");
      expect(keys).not.toContain("private");
      expect(keys.filter((key) => key.endsWith("ependencies"))).toEqual([]);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "AC-4: the staged index.js runs: check --help prints the usage naming pharn-guard check, --version prints the staged version",
    () => {
      const version = stagedManifest().version;
      const help = node([join(staged, "index.js"), "check", "--help"]);
      expect(help.status, help.stderr).toBe(0);
      expect(help.stdout).toContain("pharn-guard check");
      const printed = node([join(staged, "index.js"), "--version"]);
      expect(printed.status, printed.stderr).toBe(0);
      expect(printed.stdout.trim()).toBe(version);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "AC-5: README.md holds npx pharn-guard, says Node 24 or later, and links only to absolute https:// URLs, one under the repo",
    () => {
      const readme = readFileSync(join(staged, "README.md"), "utf8");
      const folded = readme.replace(/\s+/g, " ");
      expect(readme).toContain("npx pharn-guard");
      expect(folded).toMatch(/Node(?:\.js)? 24 or later/i);
      const targets = [
        ...[...readme.matchAll(/\]\(\s*<?([^)\s>]+)/g)].map((m) => m[1] as string),
        ...[...readme.matchAll(/^\s*\[[^\]]+\]:\s*<?(\S+?)>?(?:\s|$)/gm)].map((m) => m[1] as string),
        ...[...readme.matchAll(/<([a-z][a-z0-9+.-]*:[^>\s]+)>/gi)].map((m) => m[1] as string),
        ...[...readme.matchAll(/\b[a-z][a-z0-9+.-]*:\/\/[^\s)>\]`"']+/gi)].map((m) => m[0]),
      ];
      expect(targets.length, "the README links somewhere").toBeGreaterThan(0);
      for (const target of targets) expect(target, "every link is an absolute https:// URL").toMatch(/^https:\/\/\S+/);
      expect(targets.some((target) => target.startsWith("https://github.com/pharn-dev/pharn-guard"))).toBe(true);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "AC-6: with no bundle at the given path it exits non-zero, names that path and pnpm build, and writes no package.json",
    () => {
      const missing = join(tmp, "missing", "index.js");
      const target = join(tmp, "no-bundle");
      mkdirSync(target);
      const ran = node([SCRIPT, target, "--bundle", missing]);
      expect(ran.status).not.toBe(0);
      expect(ran.stderr).toContain(missing);
      expect(ran.stderr).toContain("pnpm build");
      expect(existsSync(join(target, "package.json"))).toBe(false);
    },
    TEST_TIMEOUT_MS,
  );
});
