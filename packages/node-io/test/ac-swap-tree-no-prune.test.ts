import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, isAbsolute, join, relative } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { addSwapTree, removeSwapTree, type SwapTree } from "../src/swapTree.js";

// The swap check's cleanup (CORE-786, needed by pharn-loop's CORE-685): `removeSwapTree` removes git's record of its
// own base tree and never runs `git worktree prune`, which would drop the record and the index of every worktree whose
// directory is missing, such as a user's worktree that was moved away or sits on a disk that is not mounted. Each test
// parks such a worktree, with a file staged in its index, and checks that it survives with its staged file.

const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

function git(dir: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd: dir, encoding: "utf8", env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1" } });
}

function scratch(name: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), `pharn-guard-swap-tree-${name}-`)));
  dirs.push(dir);
  return dir;
}

/** A repository with one commit, and a scratch directory beside it for worktrees. */
function repository(): { repo: string; outside: string } {
  const outside = scratch("outside");
  const repo = join(outside, "repo");
  mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.email", "test@example.com");
  git(repo, "config", "user.name", "test");
  git(repo, "config", "commit.gpgsign", "false");
  writeFileSync(join(repo, "a.txt"), "a\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "base");
  return { repo, outside };
}

/** The worktree paths `git worktree list` names, the main one first. */
const listed = (repo: string): string[] =>
  git(repo, "worktree", "list", "--porcelain", "-z")
    .split("\0")
    .filter((field) => field.startsWith("worktree "))
    .map((field) => field.slice("worktree ".length));

/** The id of the worktree at `path`: the name of its record under `.git/worktrees`. */
const recordId = (path: string): string => {
  const gitdir = readFileSync(join(path, ".git"), "utf8")
    .trim()
    .replace(/^gitdir: /, "");
  return basename(gitdir);
};

interface Parked {
  path: string;
  away: string;
  id: string;
}

/**
 * A user's worktree with `staged.txt` staged in its index and its directory moved away, so git lists it as prunable:
 * what `git worktree prune` would drop.
 */
function park(repo: string, outside: string): Parked {
  const path = join(outside, "parked");
  git(repo, "worktree", "add", "-q", "--detach", path, "HEAD");
  writeFileSync(join(path, "staged.txt"), "kept in the index\n");
  git(path, "add", "staged.txt");
  const id = recordId(path);
  const away = join(outside, "moved-away");
  renameSync(path, away);
  expect(git(repo, "worktree", "list", "--porcelain")).toContain("prunable");
  return { path, away, id };
}

/** The parked worktree still has its record and its index, and its staged file reads back once it is moved back. */
function expectParkedKept(repo: string, parked: Parked): void {
  expect(listed(repo)).toContain(parked.path);
  expect(existsSync(join(repo, ".git", "worktrees", parked.id, "index"))).toBe(true);
  renameSync(parked.away, parked.path);
  expect(git(parked.path, "diff", "--cached", "--name-only")).toBe("staged.txt\n");
  expect(git(parked.path, "show", ":staged.txt")).toBe("kept in the index\n");
}

/** Git no longer records the swap tree, nor anything inside its directory, and the directory is gone. */
function expectTreeGone(repo: string, tree: SwapTree, id: string, realParent: string): void {
  for (const path of listed(repo)) {
    expect(path.startsWith(`${tree.parent}/`) || path.startsWith(`${realParent}/`), path).toBe(false);
  }
  expect(existsSync(join(repo, ".git", "worktrees", id))).toBe(false);
  expect(existsSync(tree.parent)).toBe(false);
}

/** Runs `fn` with `$RUNNER_TEMP` set to `temp`, so the base tree is made there. */
async function inRunnerTemp<T>(temp: string, fn: () => Promise<T>): Promise<T> {
  const saved = process.env.RUNNER_TEMP;
  process.env.RUNNER_TEMP = temp;
  try {
    return await fn();
  } finally {
    if (saved === undefined) delete process.env.RUNNER_TEMP;
    else process.env.RUNNER_TEMP = saved;
  }
}

describe("removeSwapTree never prunes", { timeout: 60_000 }, () => {
  it("removes a whole base tree and its record, and keeps a parked worktree with its index", async () => {
    const { repo, outside } = repository();
    const parked = park(repo, outside);
    const temp = scratch("runner-temp");
    const tree = await inRunnerTemp(temp, () => addSwapTree(repo, "HEAD"));
    const id = recordId(tree.path);
    const realParent = realpathSync(tree.parent);
    expect(listed(repo)).toHaveLength(3);
    await removeSwapTree(repo, tree);
    expectTreeGone(repo, tree, id, realParent);
    expect(listed(repo)).toEqual([repo, parked.path]);
    expectParkedKept(repo, parked);
  });

  it("removes the record of a base tree whose directory was already deleted, and keeps the parked worktree", async () => {
    const { repo, outside } = repository();
    const parked = park(repo, outside);
    const temp = scratch("runner-temp");
    const tree = await inRunnerTemp(temp, () => addSwapTree(repo, "HEAD"));
    const id = recordId(tree.path);
    const realParent = realpathSync(tree.parent);
    rmSync(tree.parent, { recursive: true, force: true });
    await removeSwapTree(repo, tree);
    expectTreeGone(repo, tree, id, realParent);
    expect(listed(repo)).toEqual([repo, parked.path]);
    expectParkedKept(repo, parked);
  });

  it("finds the record through a symbolic link in the tree's path, whole or already deleted", async () => {
    for (const deleted of [false, true]) {
      const { repo, outside } = repository();
      const parked = park(repo, outside);
      const real = scratch("runner-temp-real");
      const link = join(scratch("runner-temp-link"), "temp");
      symlinkSync(real, link);
      const tree = await inRunnerTemp(link, () => addSwapTree(repo, "HEAD"));
      expect(tree.parent.startsWith(`${link}/`)).toBe(true);
      const id = recordId(tree.path);
      const realParent = realpathSync(tree.parent);
      // git records the path with the link resolved: `worktree remove <tree.path>` alone cannot find it once the
      // tree's directory and the one above it are gone.
      expect(listed(repo)).toContain(join(realParent, "base"));
      expect(listed(repo)).not.toContain(tree.path);
      if (deleted) rmSync(tree.parent, { recursive: true, force: true });
      await removeSwapTree(repo, tree);
      expectTreeGone(repo, tree, id, realParent);
      expect(listed(repo), `deleted: ${deleted}`).toEqual([repo, parked.path]);
      expectParkedKept(repo, parked);
    }
  });

  it("removes the records of worktrees added inside the tree's directory, and no other", async () => {
    const { repo, outside } = repository();
    const parked = park(repo, outside);
    const temp = scratch("runner-temp");
    const tree = await inRunnerTemp(temp, () => addSwapTree(repo, "HEAD"));
    // What a base run could do: add a worktree of its own inside the base tree.
    const nested = join(tree.path, "nested");
    git(repo, "worktree", "add", "-q", "--detach", nested, "HEAD");
    // A worktree beside the tree's directory whose name starts with that directory's name, moved away: not inside it.
    const sibling = `${tree.parent}x`;
    git(repo, "worktree", "add", "-q", "--detach", sibling, "HEAD");
    renameSync(sibling, join(outside, "sibling-away"));
    const ids = [recordId(tree.path), recordId(nested)];
    const realParent = realpathSync(tree.parent);
    rmSync(tree.parent, { recursive: true, force: true });
    await removeSwapTree(repo, tree);
    for (const id of ids) expectTreeGone(repo, tree, id, realParent);
    expect([...listed(repo)].sort()).toEqual([repo, parked.path, sibling].sort());
    expectParkedKept(repo, parked);
  });

  it("removes its own record first and at most 20 records in all", async () => {
    const { repo, outside } = repository();
    const parked = park(repo, outside);
    const temp = scratch("runner-temp");
    const tree = await inRunnerTemp(temp, () => addSwapTree(repo, "HEAD"));
    const id = recordId(tree.path);
    // Beside the tree in its directory, where git, which lists worktrees by path, lists them ahead of the tree.
    for (let i = 0; i < 25; i += 1) git(repo, "worktree", "add", "-q", "--detach", join(tree.parent, `a${i}`), "HEAD");
    const realParent = realpathSync(tree.parent);
    await removeSwapTree(repo, tree);
    expect(existsSync(join(repo, ".git", "worktrees", id))).toBe(false);
    const left = listed(repo).filter((path) => path.startsWith(`${realParent}/`));
    expect(left).toHaveLength(25 + 1 - 20);
    expect(listed(repo)).toContain(parked.path);
    expectParkedKept(repo, parked);
  });

  it("never follows a link the base run leaves at the tree, its directory or $RUNNER_TEMP to another worktree", async () => {
    // git finds a worktree by its real path when the path it is given is not the one it recorded, so a link where the
    // tree was could lead `worktree remove --force --force` to a user's worktree. With a link at the tree or its
    // directory, git's own record of the tree resolves there too and which one git takes depends on directory order;
    // with $RUNNER_TEMP pointed elsewhere, only the user's worktree matches.
    for (const at of ["tree", "directory", "runner-temp"] as const) {
      const { repo, outside } = repository();
      const parked = park(repo, outside);
      // $RUNNER_TEMP through a link, so `tree.path` is not the spelling git recorded.
      const real = scratch("runner-temp-real");
      const link = join(scratch("runner-temp-link"), "temp");
      symlinkSync(real, link);
      const tree = await inRunnerTemp(link, () => addSwapTree(repo, "HEAD"));
      const id = recordId(tree.path);
      const realParent = realpathSync(tree.parent);
      // A user's whole worktree, with uncommitted work in it, where the link will lead.
      const elsewhere = join(outside, "elsewhere");
      const user =
        at === "tree"
          ? join(elsewhere, "mine")
          : join(elsewhere, ...(at === "runner-temp" ? [basename(tree.parent)] : []), "base");
      git(repo, "worktree", "add", "-q", "--detach", user, "HEAD");
      writeFileSync(join(user, "work.txt"), "uncommitted\n");
      writeFileSync(join(user, "staged.txt"), "staged\n");
      git(user, "add", "staged.txt");
      const userId = recordId(user);
      if (at === "tree") {
        rmSync(tree.path, { recursive: true, force: true });
        symlinkSync(user, tree.path);
      } else if (at === "directory") {
        rmSync(tree.parent, { recursive: true, force: true });
        symlinkSync(elsewhere, tree.parent);
      } else {
        rmSync(tree.parent, { recursive: true, force: true });
        rmSync(link);
        symlinkSync(elsewhere, link);
      }
      await removeSwapTree(repo, tree);
      expect(readFileSync(join(user, "work.txt"), "utf8"), at).toBe("uncommitted\n");
      expect(git(user, "diff", "--cached", "--name-only")).toBe("staged.txt\n");
      expect(existsSync(join(repo, ".git", "worktrees", userId, "index"))).toBe(true);
      expect([...listed(repo)].sort(), at).toEqual([repo, parked.path, user].sort());
      expect(existsSync(join(repo, ".git", "worktrees", id)), at).toBe(false);
      expect(existsSync(realParent), at).toBe(false);
      expectParkedKept(repo, parked);
    }
  });

  it("makes the tree at an absolute path when $RUNNER_TEMP is relative", async () => {
    const { repo, outside } = repository();
    const parked = park(repo, outside);
    const temp = scratch("runner-temp");
    // mkdtemp reads a relative path from this process's directory, git from the repository's.
    const tree = await inRunnerTemp(relative(process.cwd(), temp), () => addSwapTree(repo, "HEAD"));
    expect(isAbsolute(tree.parent)).toBe(true);
    expect(tree.parent.startsWith(`${temp}/`)).toBe(true);
    const id = recordId(tree.path);
    const realParent = realpathSync(tree.parent);
    expect(listed(repo)).toContain(join(realParent, "base"));
    await removeSwapTree(repo, tree);
    expectTreeGone(repo, tree, id, realParent);
    expect(readdirSync(temp)).toEqual([]);
    expect(listed(repo)).toEqual([repo, parked.path]);
    expectParkedKept(repo, parked);
  });

  it("reads the newline listing of a git before 2.36, which has no `worktree list -z`", async () => {
    const { repo, outside } = repository();
    const parked = park(repo, outside);
    const real = scratch("runner-temp-real");
    const link = join(scratch("runner-temp-link"), "temp");
    symlinkSync(real, link);
    const tree = await inRunnerTemp(link, () => addSwapTree(repo, "HEAD"));
    const id = recordId(tree.path);
    const realParent = realpathSync(tree.parent);
    rmSync(tree.parent, { recursive: true, force: true });
    // A git on PATH that refuses `-z` as git 2.35 does, and is the real git otherwise.
    const bin = scratch("old-git");
    const realGit = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
    writeFileSync(
      join(bin, "git"),
      `#!/bin/sh\nfor arg in "$@"; do [ "$arg" = "-z" ] && { echo "error: unknown switch z" >&2; exit 129; }; done\nexec "${realGit}" "$@"\n`,
      { mode: 0o755 },
    );
    const saved = process.env.PATH;
    process.env.PATH = `${bin}:${saved ?? ""}`;
    try {
      expect(() =>
        execFileSync("git", ["worktree", "list", "--porcelain", "-z"], { cwd: repo, stdio: "pipe" }),
      ).toThrow();
      await removeSwapTree(repo, tree);
    } finally {
      process.env.PATH = saved;
    }
    expectTreeGone(repo, tree, id, realParent);
    expect(listed(repo)).toEqual([repo, parked.path]);
    expectParkedKept(repo, parked);
  });

  it("a base tree that cannot be made leaves no directory and keeps the parked worktree", async () => {
    const { repo, outside } = repository();
    const parked = park(repo, outside);
    const temp = scratch("runner-temp");
    await expect(inRunnerTemp(temp, () => addSwapTree(repo, "no-such-commit"))).rejects.toThrow();
    expect(readdirSync(temp)).toEqual([]);
    expect(listed(repo)).toEqual([repo, parked.path]);
    expectParkedKept(repo, parked);
  });
});
