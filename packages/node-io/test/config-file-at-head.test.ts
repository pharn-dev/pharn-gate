import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { CONFIG_FILE_MAX_BYTES, readConfigFileAt } from "../src/configFile.js";
import { runGit, runGitBatch } from "../src/io.js";
import { runRevisions } from "../src/revisions.js";

// CORE-426: readConfigFileAt(..., { at: "head" }) reads the config's committed copy at HEAD with the merge-base read's
// bounds, and is `absent` only when a tree at HEAD that was read has no entry of the next name. Real temporary
// repositories: `main` holds the base files, `feature` the head commit.

const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

interface Repo {
  dir: string;
  sh(...args: string[]): string;
  write(path: string, content: string | Buffer): void;
}

/** A repository with `base` committed on `main`, then `head` applied and committed on `feature`. */
function makeRepo(base: (repo: Repo) => void, head: (repo: Repo) => void, stagedByHead = false): Repo {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "pharn-guard-config-at-head-")));
  dirs.push(dir);
  const repo: Repo = {
    dir,
    sh: (...args) =>
      execFileSync("git", args, { cwd: dir, encoding: "utf8", env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1" } }),
    write: (path, content) => {
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), content);
    },
  };
  repo.sh("init", "-q", "-b", "main");
  repo.sh("config", "user.email", "test@example.com");
  repo.sh("config", "user.name", "test");
  repo.sh("config", "commit.gpgsign", "false");
  base(repo);
  repo.sh("add", "-A");
  repo.sh("commit", "-q", "-m", "base");
  repo.sh("checkout", "-q", "-b", "feature");
  head(repo);
  // A head step that stages the index itself (a submodule entry has no working-tree directory) is committed as it is.
  if (!stagedByHead) repo.sh("add", "-A");
  repo.sh("commit", "-q", "-m", "head", "--allow-empty");
  return repo;
}

const read = (repo: Repo, path: string, at?: "head" | "merge-base", base = "main") => {
  const deps = {
    git: (args: string[]) => runGit(repo.dir, args),
    gitBatch: (args: string[], input: string) => runGitBatch(repo.dir, args, input),
  };
  return readConfigFileAt(deps, { revisions: runRevisions(deps, base), path, ...(at === undefined ? {} : { at }) });
};

const CONFIG = ".pharn/ci.yml";
const BASE_TEXT = "coverage:\n  threshold: 90\n";
const HEAD_TEXT = "coverage:\n  threshold: 50\n";

describe("readConfigFileAt at HEAD", () => {
  it("gives the committed HEAD text even when the working tree differs", async () => {
    const repo = makeRepo(
      (r) => r.write(CONFIG, BASE_TEXT),
      (r) => r.write(CONFIG, HEAD_TEXT),
    );
    repo.write(CONFIG, "coverage:\n  threshold: 90\n# working tree only\n");
    expect(await read(repo, CONFIG, "head")).toEqual({ kind: "text", text: HEAD_TEXT });
    // The default read is still the merge base.
    expect(await read(repo, CONFIG)).toEqual({ kind: "text", text: BASE_TEXT });
    expect(await read(repo, CONFIG, "merge-base")).toEqual({ kind: "text", text: BASE_TEXT });
  });

  it("is absent for a deleted config whose directory is gone", async () => {
    const repo = makeRepo(
      (r) => {
        r.write(CONFIG, BASE_TEXT);
        r.write("README.md", "x\n");
      },
      (r) => r.sh("rm", "-q", "-r", ".pharn"),
    );
    expect(await read(repo, CONFIG, "head")).toEqual({ kind: "absent" });
  });

  it("is absent for a deleted config whose directory stays, and for a root-level path HEAD lacks", async () => {
    const repo = makeRepo(
      (r) => {
        r.write(CONFIG, BASE_TEXT);
        r.write(".pharn/other.yml", "x: 1\n");
        r.write("custom.yml", BASE_TEXT);
      },
      (r) => {
        r.sh("rm", "-q", CONFIG);
        r.sh("rm", "-q", "custom.yml");
      },
    );
    expect(await read(repo, CONFIG, "head")).toEqual({ kind: "absent" });
    expect(await read(repo, "custom.yml", "head")).toEqual({ kind: "absent" });
    // A deeper custom path whose directories never existed.
    expect(await read(repo, "config/deep/ci.yml", "head")).toEqual({ kind: "absent" });
  });

  it("is unreadable for a symbolic link at the path", async () => {
    const repo = makeRepo(
      (r) => r.write(CONFIG, BASE_TEXT),
      (r) => {
        r.sh("rm", "-q", CONFIG);
        r.write(".pharn/other.yml", HEAD_TEXT);
        symlinkSync("other.yml", join(r.dir, CONFIG));
      },
    );
    expect(await read(repo, CONFIG, "head")).toEqual({ kind: "unreadable" });
  });

  it("is unreadable for a directory on the way replaced by a committed symbolic link", async () => {
    const repo = makeRepo(
      (r) => r.write(CONFIG, BASE_TEXT),
      (r) => {
        r.sh("rm", "-q", "-r", ".pharn");
        r.write("conf/ci.yml", HEAD_TEXT);
        symlinkSync("conf", join(r.dir, ".pharn"));
      },
    );
    expect(await read(repo, CONFIG, "head")).toEqual({ kind: "unreadable" });
  });

  it("is unreadable for a directory on the way replaced by a committed regular file", async () => {
    const repo = makeRepo(
      (r) => r.write(CONFIG, BASE_TEXT),
      (r) => {
        r.sh("rm", "-q", "-r", ".pharn");
        r.write(".pharn", "not a directory\n");
      },
    );
    expect(await read(repo, CONFIG, "head")).toEqual({ kind: "unreadable" });
  });

  it("is unreadable for a directory on the way replaced by a submodule entry", async () => {
    const repo = makeRepo(
      (r) => r.write(CONFIG, BASE_TEXT),
      (r) => {
        r.sh("rm", "-q", "-r", ".pharn");
        r.sh("update-index", "--add", "--cacheinfo", `160000,${"a".repeat(40)},.pharn`);
      },
      true,
    );
    expect(await read(repo, CONFIG, "head")).toEqual({ kind: "unreadable" });
    // The merge base still holds the directory; its read is the one it always was.
    expect(await read(repo, CONFIG)).toEqual({ kind: "text", text: BASE_TEXT });
  });

  it("is unreadable for a blob over 1 MiB, for text that is not UTF-8, and for a path that is a directory", async () => {
    const repo = makeRepo(
      (r) => r.write("README.md", "x\n"),
      (r) => {
        r.write("big.yml", `# ${"x".repeat(CONFIG_FILE_MAX_BYTES)}\n`);
        r.write("latin.yml", Buffer.from([0x63, 0x3a, 0x20, 0xe9, 0x0a]));
        r.write(CONFIG, HEAD_TEXT);
      },
    );
    expect(await read(repo, "big.yml", "head")).toEqual({ kind: "unreadable" });
    expect(await read(repo, "latin.yml", "head")).toEqual({ kind: "unreadable" });
    expect(await read(repo, ".pharn", "head")).toEqual({ kind: "unreadable" });
    expect(await read(repo, CONFIG, "head")).toEqual({ kind: "text", text: HEAD_TEXT });
  });

  it("is unreadable when the merge base cannot be found, and for an unsafe path", async () => {
    const repo = makeRepo(
      (r) => r.write(CONFIG, BASE_TEXT),
      (r) => r.write(CONFIG, HEAD_TEXT),
    );
    expect(await read(repo, CONFIG, "head", "no-such-branch")).toEqual({ kind: "unreadable" });
    expect(await read(repo, "../ci.yml", "head")).toEqual({ kind: "unreadable" });
    expect(await read(repo, ".pharn/./ci.yml", "head")).toEqual({ kind: "unreadable" });
  });

  it("differs from the merge-base read for a link on the way: absent at the merge base, unreadable at HEAD", async () => {
    const repo = makeRepo(
      (r) => {
        r.write("conf/ci.yml", BASE_TEXT);
        symlinkSync("conf", join(r.dir, ".pharn"));
      },
      (r) => r.write("README.md", "x\n"),
    );
    expect(await read(repo, CONFIG)).toEqual({ kind: "absent" });
    expect(await read(repo, CONFIG, "head")).toEqual({ kind: "unreadable" });
  });
});
