import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";

// Review of CORE-1249 (#413): `GIT_DIFF_OPTS` in the environment wins over `--unified=0` on the command line, and
// `GIT_LITERAL_PATHSPECS=1` makes `git ls-files -- :/` list nothing. The git runners give git the environment without
// those variables (and the other pathspec variables). gitEnv and the runners are loaded inside the test body.

const TIMEOUT_MS = 60_000;

// A pass-through mock of node:child_process that records the `env` option of every git child the runners start.
const children = vi.hoisted(() => [] as { args: readonly string[]; env: NodeJS.ProcessEnv | undefined }[]);
vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  const record = (command: unknown, args: unknown, options: unknown) => {
    if (command === "git") {
      children.push({ args: args as string[], env: (options as { env?: NodeJS.ProcessEnv } | undefined)?.env });
    }
  };
  return {
    ...actual,
    spawn: (...args: unknown[]) => {
      record(args[0], args[1], args[2]);
      return (actual.spawn as (...a: unknown[]) => unknown)(...args);
    },
    execFile: (...args: unknown[]) => {
      record(args[0], args[1], args[2]);
      return (actual.execFile as (...a: unknown[]) => unknown)(...args);
    },
  };
});

const GIT_LOCATION_VARIABLES = [
  "GIT_DIR",
  "GIT_WORK_TREE",
  "GIT_INDEX_FILE",
  "GIT_OBJECT_DIRECTORY",
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  "GIT_COMMON_DIR",
];

/** Runs `body` with `set` applied to `process.env` (undefined removes), and restores every name afterwards. */
async function withProcessEnv<T>(
  set: Readonly<Record<string, string | undefined>>,
  body: () => Promise<T>,
): Promise<T> {
  const saved = new Map<string, string | undefined>();
  for (const [name, value] of Object.entries(set)) {
    saved.set(name, process.env[name]);
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  try {
    return await body();
  } finally {
    for (const [name, value] of saved) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}

/** The isolated environment the fixture's git and the runners get: no location variables, no system or global config. */
const ISOLATED: Readonly<Record<string, string | undefined>> = {
  ...Object.fromEntries(GIT_LOCATION_VARIABLES.map((name) => [name, undefined])),
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
};

function fixtureEnv(extra: Readonly<Record<string, string>> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const [name, value] of Object.entries(ISOLATED)) {
    if (value === undefined) delete env[name];
    else env[name] = value;
  }
  return { ...env, ...extra };
}

const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A repository with `a.ts` (lines a, b, c, d, e) on main, and HEAD changing line 3 to C. */
function repo(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "pharn-guard-git-env-")));
  dirs.push(dir);
  const sh = (...args: string[]) => execFileSync("git", args, { cwd: dir, encoding: "utf8", env: fixtureEnv() });
  sh("init", "-q", "-b", "main");
  sh("config", "user.email", "test@example.com");
  sh("config", "user.name", "test");
  sh("config", "commit.gpgsign", "false");
  writeFileSync(join(dir, "a.ts"), "a\nb\nc\nd\ne\n");
  writeFileSync(join(dir, "b.ts"), "b\n");
  sh("add", "a.ts", "b.ts");
  sh("commit", "-q", "-m", "base");
  writeFileSync(join(dir, "a.ts"), "a\nb\nC\nd\ne\n");
  sh("commit", "-q", "-am", "change");
  return dir;
}

describe("gitEnv: the environment git gets", () => {
  it("drops GIT_DIFF_OPTS and the four pathspec variables in any spelling, keeps every other variable as spelled, and does not change its source", async () => {
    const { gitEnv, GIT_ENV_REMOVED } = await import("../src/io.js");
    expect([...GIT_ENV_REMOVED]).toEqual([
      "GIT_DIFF_OPTS",
      "GIT_GLOB_PATHSPECS",
      "GIT_ICASE_PATHSPECS",
      "GIT_LITERAL_PATHSPECS",
      "GIT_NOGLOB_PATHSPECS",
    ]);
    const source: NodeJS.ProcessEnv = {
      GIT_DIFF_OPTS: "--unified=3",
      git_diff_opts: "--unified=3",
      GIT_GLOB_PATHSPECS: "1",
      GIT_ICASE_PATHSPECS: "1",
      Git_Literal_Pathspecs: "1",
      GIT_LITERAL_PATHSPECS: "1",
      GIT_NOGLOB_PATHSPECS: "1",
      Path: "C:\\Windows",
      PATH: "/usr/bin",
      HOME: "/home/u",
      GIT_DIR: "/repo/.git",
      GIT_INDEX_FILE: "/repo/.git/index",
      GIT_CONFIG_COUNT: "1",
      GIT_CONFIG_KEY_0: "core.quotePath",
      GIT_CONFIG_VALUE_0: "false",
      GIT_DIFF_OPTS_UNRELATED: "kept",
      UNDEFINED_ONE: undefined,
    };
    const copy = { ...source };
    expect(gitEnv({}, source)).toStrictEqual({
      Path: "C:\\Windows",
      PATH: "/usr/bin",
      HOME: "/home/u",
      GIT_DIR: "/repo/.git",
      GIT_INDEX_FILE: "/repo/.git/index",
      GIT_CONFIG_COUNT: "1",
      GIT_CONFIG_KEY_0: "core.quotePath",
      GIT_CONFIG_VALUE_0: "false",
      GIT_DIFF_OPTS_UNRELATED: "kept",
    });
    expect(source).toStrictEqual(copy);
  });

  it("sets extra over any spelling of its names", async () => {
    const { gitEnv } = await import("../src/io.js");
    expect(
      gitEnv({ GIT_NO_LAZY_FETCH: "1" }, { git_no_lazy_fetch: "0", Git_No_Lazy_Fetch: "0", HOME: "/h" }),
    ).toStrictEqual({
      HOME: "/h",
      GIT_NO_LAZY_FETCH: "1",
    });
  });

  it("reads process.env on each call", async () => {
    const { gitEnv } = await import("../src/io.js");
    await withProcessEnv({ PHARN_GUARD_GIT_ENV_PROBE: "one" }, async () => {
      expect(gitEnv().PHARN_GUARD_GIT_ENV_PROBE).toBe("one");
      process.env.PHARN_GUARD_GIT_ENV_PROBE = "two";
      expect(gitEnv().PHARN_GUARD_GIT_ENV_PROBE).toBe("two");
    });
  });
});

describe("the git runners give git the environment without those variables", () => {
  it(
    "runGit lists the files with ls-files -z --full-name -- :/ under GIT_LITERAL_PATHSPECS=1",
    async () => {
      const { runGit } = await import("../src/io.js");
      const dir = repo();
      const args = ["ls-files", "-z", "--full-name", "--", ":/"];
      // Control: git with the variable lists nothing.
      const control = execFileSync("git", args, {
        cwd: dir,
        encoding: "utf8",
        env: fixtureEnv({ GIT_LITERAL_PATHSPECS: "1" }),
      });
      expect(control).toBe("");

      const listed = await withProcessEnv({ ...ISOLATED, GIT_LITERAL_PATHSPECS: "1" }, () => runGit(dir, args));
      expect(listed.split("\0").filter(Boolean)).toEqual(["a.ts", "b.ts"]);
    },
    TIMEOUT_MS,
  );

  it(
    "streamGit's diff --unified=0 has no context line under GIT_DIFF_OPTS=--unified=3",
    async () => {
      const { streamGit } = await import("../src/io.js");
      const dir = repo();
      const args = ["diff", "--unified=0", "--no-color", "main~1...main"];
      const contextLines = (diff: string) =>
        diff.split("\n").filter((line) => line.startsWith(" ") || line === "").length;
      // Control: git with the variable prints context lines around the change.
      const control = execFileSync("git", args, {
        cwd: dir,
        encoding: "utf8",
        env: fixtureEnv({ GIT_DIFF_OPTS: "--unified=3" }),
      });
      expect(control).toContain("\n a\n b\n-c\n+C\n d\n e\n");

      const streamed = await withProcessEnv({ ...ISOLATED, GIT_DIFF_OPTS: "--unified=3" }, async () => {
        let text = "";
        for await (const chunk of streamGit(dir, args)) text += chunk;
        return text;
      });
      expect(streamed).toMatch(/^@@ -3 \+3 @@[^\n]*\n-c\n\+C\n$/m);
      // The only empty string is the one after the last newline.
      expect(contextLines(streamed)).toBe(1);
    },
    TIMEOUT_MS,
  );

  it(
    "every git child of runGit, streamGit, runGitBatch and runGitWorktree gets the environment without those variables, the batch and worktree calls with GIT_NO_LAZY_FETCH=1",
    async () => {
      const { runGit, runGitBatch, streamGit } = await import("../src/io.js");
      const { runGitWorktree } = await import("../src/swapTree.js");
      const dir = repo();
      const planted = {
        GIT_DIFF_OPTS: "--unified=3",
        GIT_GLOB_PATHSPECS: "1",
        GIT_ICASE_PATHSPECS: "1",
        GIT_LITERAL_PATHSPECS: "1",
        GIT_NOGLOB_PATHSPECS: "1",
        PHARN_GUARD_GIT_ENV_KEPT: "kept",
      };
      children.length = 0;
      const out = await withProcessEnv({ ...ISOLATED, GIT_NO_LAZY_FETCH: undefined, ...planted }, async () => {
        await runGit(dir, ["rev-parse", "HEAD"]);
        for await (const _ of streamGit(dir, ["rev-parse", "HEAD"])) {
          // drained
        }
        await runGitWorktree(dir, ["prune"]);
        return runGitBatch(dir, ["ls-files", "-z", "--full-name", "--", ":/"], "");
      });
      expect(out.toString("utf8").split("\0").filter(Boolean)).toEqual(["a.ts", "b.ts"]);
      expect(children.map((c) => (c.args[0] === "-c" ? c.args[2] : c.args[0]))).toEqual([
        "rev-parse",
        "rev-parse",
        "worktree",
        "ls-files",
      ]);
      for (const [i, child] of children.entries()) {
        const env = child.env;
        expect(env, `child ${i} has an env`).toBeDefined();
        for (const name of Object.keys(planted).filter((n) => n.startsWith("GIT_"))) {
          expect(env?.[name], `child ${i}: ${name}`).toBeUndefined();
        }
        expect(env?.PHARN_GUARD_GIT_ENV_KEPT, `child ${i} keeps the rest`).toBe("kept");
        expect(env?.GIT_CONFIG_NOSYSTEM, `child ${i} keeps the rest`).toBe("1");
      }
      expect(children.map((c) => c.env?.GIT_NO_LAZY_FETCH)).toEqual([undefined, undefined, "1", "1"]);
    },
    TIMEOUT_MS,
  );
});
