import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// CORE-418, the build's own regression tests (not the AC tests) for scripts/npm-package.mjs: its refusals and its default
// bundle path. A temporary file holding `#!/usr/bin/env node` stands in for a valid bundle, because the script only
// copies the bytes. Not tested, by design: the script's exit 1 when a tracked input (LICENSE, packages/cli/npm-README.md,
// packages/cli/package.json) cannot be read, because that would mean removing a tracked file; and the cli version's
// format, which ac-release-version.test.ts and the release job's --version check hold. Everything is written under one
// mkdtemp directory; nothing is written into the repository and packages/cli/dist is never built or touched.

const ROOT = realpathSync(fileURLToPath(new URL("../../../", import.meta.url)));
const SCRIPT = "scripts/npm-package.mjs";
const DEFAULT_BUNDLE = join(ROOT, "packages/cli/dist/index.js");
const SPAWN_TIMEOUT_MS = 60_000;
const TEST_TIMEOUT_MS = 60_000;

function run(args: string[]) {
  const ran = spawnSync(process.execPath, [SCRIPT, ...args], {
    cwd: ROOT,
    encoding: "utf8",
    timeout: SPAWN_TIMEOUT_MS,
  });
  return { status: ran.status, stdout: ran.stdout ?? "", stderr: ran.stderr ?? "" };
}

let tmp: string;
let standIn: string;
let counter = 0;

const emptyDir = () => {
  const dir = join(tmp, `dir-${counter++}`);
  mkdirSync(dir);
  return dir;
};

beforeAll(() => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), "pharn-guard-npm-script-")));
  standIn = join(tmp, "stand-in.js");
  writeFileSync(standIn, "#!/usr/bin/env node\n");
});

afterAll(() => {
  if (tmp) rmSync(tmp, { recursive: true, force: true });
});

describe("scripts/npm-package.mjs refusals", () => {
  it(
    "refuses a non-empty target with exit 2 and leaves it as it was",
    () => {
      const dir = emptyDir();
      writeFileSync(join(dir, "stale.txt"), "stale\n");
      const ran = run([dir, "--bundle", standIn]);
      expect(ran.status).toBe(2);
      expect(ran.stderr).toContain(dir);
      expect(readdirSync(dir).sort()).toEqual(["stale.txt"]);
      expect(readFileSync(join(dir, "stale.txt"), "utf8")).toBe("stale\n");
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "refuses a bundle without the shebang with exit 1, naming its path and pnpm build",
    () => {
      const bundle = join(tmp, "no-shebang.js");
      writeFileSync(bundle, "console.log(1)\n");
      const dir = emptyDir();
      const ran = run([dir, "--bundle", bundle]);
      expect(ran.status).toBe(1);
      expect(ran.stderr).toContain(bundle);
      expect(ran.stderr).toContain("pnpm build");
      expect(readdirSync(dir)).toEqual([]);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "exits 2 with a usage line when no directory is given",
    () => {
      const ran = run(["--bundle", standIn]);
      expect(ran.status).toBe(2);
      expect(ran.stderr).toMatch(/^usage:/m);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "exits 2 with a usage line for two directories and writes into neither",
    () => {
      const a = emptyDir();
      const b = emptyDir();
      const ran = run([a, b, "--bundle", standIn]);
      expect(ran.status).toBe(2);
      expect(ran.stderr).toMatch(/^usage:/m);
      expect(readdirSync(a)).toEqual([]);
      expect(readdirSync(b)).toEqual([]);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "exits 2 with a usage line for an unknown option",
    () => {
      const dir = emptyDir();
      const ran = run([dir, "--bogus"]);
      expect(ran.status).toBe(2);
      expect(ran.stderr).toMatch(/^usage:/m);
      expect(readdirSync(dir)).toEqual([]);
    },
    TEST_TIMEOUT_MS,
  );
});

describe("scripts/npm-package.mjs staging", () => {
  it(
    "stages the four files into a directory that does not exist yet",
    () => {
      const dir = join(tmp, "new-target");
      const ran = run([dir, "--bundle", standIn]);
      expect(ran.status, ran.stderr).toBe(0);
      expect(readdirSync(dir).sort()).toEqual(["LICENSE", "README.md", "index.js", "package.json"]);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "reads the default bundle from packages/cli/dist/index.js under the repository: exit 0 with the four files, or exit 1 naming that path and pnpm build",
    () => {
      const dir = join(tmp, "default-bundle");
      const ran = run([dir]);
      if (ran.status === 0) {
        expect(readdirSync(dir).sort()).toEqual(["LICENSE", "README.md", "index.js", "package.json"]);
        return;
      }
      expect(ran.status, ran.stderr).toBe(1);
      expect(ran.stderr).toContain(DEFAULT_BUNDLE);
      expect(ran.stderr).toContain("pnpm build");
      expect(existsSync(join(dir, "package.json"))).toBe(false);
    },
    TEST_TIMEOUT_MS,
  );
});
