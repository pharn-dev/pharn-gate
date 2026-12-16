import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadConfigInUse } from "../src/configFile.js";
import { runGit, runGitBatch } from "../src/io.js";
import { runRevisions } from "../src/revisions.js";

// CORE-415: loadConfigInUse hands core both copies of the config (configCopies) only when the check runs with the
// merge-base copy and the working tree's copy could be read. A real temporary repository: `main` holds the base config,
// `feature` leaves the working tree's copy.

let dir: string;
const sh = (...args: string[]) =>
  execFileSync("git", args, { cwd: dir, encoding: "utf8", env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1" } });
const gitDeps = () => ({
  git: (args: string[]) => runGit(dir, args),
  gitBatch: (args: string[], input: string) => runGitBatch(dir, args, input),
});
const CONFIG = ".pharn/ci.yml";
const BASE = "coverage:\n  threshold: 80\n";
const HEAD = "coverage:\n  threshold: 90\n";
const file = (path: string, status: "added" | "modified" | "deleted") => ({
  path,
  oldPath: path,
  status,
  addedLines: [],
});

function readOrNull(path: string): string | null {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
}

async function inUse(diff: ReturnType<typeof file>[] | null, base: string | null = "main") {
  const deps = gitDeps();
  return loadConfigInUse(
    { ...deps, readFile: async (path) => readOrNull(path) },
    {
      path: join(dir, CONFIG),
      name: CONFIG,
      explicit: false,
      configPath: undefined,
      repoRoot: dir,
      diff,
      revisions: base === null ? undefined : runRevisions(deps, base),
    },
  );
}

beforeAll(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "pharn-guard-config-copies-")));
  sh("init", "-q", "-b", "main");
  sh("config", "user.email", "test@example.com");
  sh("config", "user.name", "test");
  sh("config", "commit.gpgsign", "false");
  mkdirSync(join(dir, ".pharn"));
  writeFileSync(join(dir, CONFIG), BASE);
  sh("add", "-A");
  sh("commit", "-q", "-m", "base");
  sh("checkout", "-q", "-b", "feature");
});

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("loadConfigInUse: configCopies", () => {
  it("a modified config gives the merge-base text and the working tree's text", async () => {
    writeFileSync(join(dir, CONFIG), HEAD);
    const result = await inUse([file(CONFIG, "modified")]);
    expect(result.configSource).toBe("merge-base");
    expect(result.configCopies).toEqual({ base: BASE, head: HEAD });
  });

  it("gives none when the working tree has no config file", async () => {
    rmSync(join(dir, CONFIG));
    const result = await inUse([file(CONFIG, "modified")]);
    expect(result.configSource).toBe("merge-base");
    expect(result.configCopies).toBeUndefined();
    writeFileSync(join(dir, CONFIG), HEAD);
  });

  it("gives none for an added config, an unreadable base copy, no diff and a diff that leaves the config alone", async () => {
    expect((await inUse([file(CONFIG, "added")])).configCopies).toBeUndefined();
    expect((await inUse([file(CONFIG, "modified")], null)).configCopies, "no revisions").toBeUndefined();
    expect((await inUse(null)).configCopies, "no diff").toBeUndefined();
    expect((await inUse([file("src/a.ts", "modified")])).configCopies, "config untouched").toBeUndefined();
  });
});
