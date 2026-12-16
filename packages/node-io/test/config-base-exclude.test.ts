import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadConfigInUse } from "../src/configFile.js";
import { runGit, runGitBatch } from "../src/io.js";
import { runRevisions } from "../src/revisions.js";

// CORE-406: loadConfigInUse hands TI14 the merge-base copy's coverage.exclude list (baseConfigExclude) beside the
// working tree's (headConfigExclude), so a padded one-line list is caught by comparison. A real temporary repository:
// `main` holds the base config, `feature` leaves the working tree's copy.

let dir: string;
const sh = (...args: string[]) =>
  execFileSync("git", args, { cwd: dir, encoding: "utf8", env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1" } });
const gitDeps = () => ({
  git: (args: string[]) => runGit(dir, args),
  gitBatch: (args: string[], input: string) => runGitBatch(dir, args, input),
});
const CONFIG = ".pharn/ci.yml";
const writeConfig = (text: string) => writeFileSync(join(dir, CONFIG), text);
const file = (path: string, status: "added" | "modified" | "deleted") => ({
  path,
  oldPath: path,
  status,
  addedLines: [],
});

async function inUse(diff: ReturnType<typeof file>[] | null, base: string | null = "main") {
  const deps = gitDeps();
  return loadConfigInUse(
    { ...deps, readFile: async (path) => (path === join(dir, CONFIG) ? readOrNull(path) : null) },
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

function readOrNull(path: string): string | null {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
}

beforeAll(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "pharn-guard-base-exclude-")));
  sh("init", "-q", "-b", "main");
  sh("config", "user.email", "test@example.com");
  sh("config", "user.name", "test");
  sh("config", "commit.gpgsign", "false");
  mkdirSync(join(dir, ".pharn"));
  writeConfig('coverage:\n  exclude: ["dist/**", "gen/**"]\n');
  sh("add", "-A");
  sh("commit", "-q", "-m", "base");
  sh("checkout", "-q", "-b", "feature");
});

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("loadConfigInUse: baseConfigExclude", () => {
  it("a modified config gives the merge-base copy's list and the working tree's list", async () => {
    writeConfig('coverage:\n  exclude: ["dist/**", "**"]\n');
    const result = await inUse([file(CONFIG, "modified")]);
    expect(result.configSource).toBe("merge-base");
    expect(result.baseConfigExclude).toEqual(["dist/**", "gen/**"]);
    expect(result.headConfigExclude).toEqual(["dist/**", "**"]);
  });

  it("a base copy with no coverage.exclude gives an empty list", async () => {
    sh("checkout", "-q", "main");
    sh("checkout", "-q", "-b", "no-exclude");
    writeConfig("coverage:\n  threshold: 80\n");
    sh("add", "-A");
    sh("commit", "-q", "-m", "no exclude at the base");
    writeConfig('coverage:\n  threshold: 80\n  exclude: ["**"]\n');
    const result = await inUse([file(CONFIG, "modified")], "no-exclude");
    expect(result.configSource).toBe("merge-base");
    expect(result.baseConfigExclude).toEqual([]);
    expect(result.headConfigExclude).toEqual(["**"]);
    sh("checkout", "-q", "-f", "feature");
  });

  it("an added config gives an empty base list", async () => {
    writeConfig('coverage:\n  exclude: ["**"]\n');
    const result = await inUse([file(CONFIG, "added")]);
    expect(result.configSource).toBe("absent");
    expect(result.baseConfigExclude).toEqual([]);
    expect(result.headConfigExclude).toEqual(["**"]);
  });

  it("an unreadable base copy and the working-tree branch carry no baseConfigExclude key", async () => {
    writeConfig('coverage:\n  exclude: ["**"]\n');
    // No revisions: the merge-base copy cannot be read.
    const unreadable = await inUse([file(CONFIG, "modified")], null);
    expect(unreadable.configSource).toBe("unreadable");
    expect("baseConfigExclude" in unreadable).toBe(false);
    // No diff: the working tree's copy is used.
    const tree = await inUse(null);
    expect(tree.configSource).toBeUndefined();
    expect("baseConfigExclude" in tree).toBe(false);
  });
});
