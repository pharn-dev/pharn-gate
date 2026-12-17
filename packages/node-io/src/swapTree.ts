import { execFile, spawn } from "node:child_process";
import { lstat, mkdir, mkdtemp, open, readdir, realpath, rename, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, relative, sep } from "node:path";
import { batchRead } from "./gitBlobs.js";
import { GIT_TIMEOUT_MS, gitEnv, runGit, runGitBatch } from "./io.js";

/**
 * The I/O of the swap check (`pharn-guard test --swap-check`, CLI only): a temporary git worktree at the merge base,
 * the pull request's test and support files written into it from HEAD's committed blobs, the head checkout's installed
 * dependencies linked into it, the test command run there with a timeout, and the tree removed afterwards. Core decides
 * everything else (`planSwapCheck`, `finishSwapCheck`).
 */

/** The `git worktree` calls the swap check makes; nothing else runs through `runGitWorktree`. */
type WorktreeCall = ["add", string, string] | ["remove", string] | ["prune"];

/**
 * Runs one `git worktree` call in `repoRoot`: `add --detach <path> <commit>`, `remove --force --force <path>` or
 * `prune`. Hooks are off for the call (`core.hooksPath=/dev/null`), so a checkout hook does not run in the new tree.
 * git gets the environment without `GIT_ENV_REMOVED` (`gitEnv`) and with `GIT_NO_LAZY_FETCH=1`. Rejects with git's
 * stderr when git fails.
 */
export function runGitWorktree(repoRoot: string, call: WorktreeCall): Promise<void> {
  const args =
    call[0] === "add"
      ? ["worktree", "add", "--detach", "--quiet", "--", call[1], call[2]]
      : call[0] === "remove"
        ? ["worktree", "remove", "--force", "--force", "--", call[1]]
        : ["worktree", "prune"];
  return new Promise((ok, fail) => {
    execFile(
      "git",
      ["-c", "core.hooksPath=/dev/null", ...args],
      { cwd: repoRoot, encoding: "utf8", timeout: GIT_TIMEOUT_MS, env: gitEnv({ GIT_NO_LAZY_FETCH: "1" }) },
      (err, _stdout, stderr) => (err ? fail(new Error(stderr.trim() || err.message)) : ok()),
    );
  });
}

/** A temporary base tree: `path` is the worktree, inside `parent`, the directory made for it. */
export interface SwapTree {
  parent: string;
  path: string;
}

/**
 * Makes the base tree: a new directory under `$RUNNER_TEMP` (else the system temp directory) and a detached worktree
 * of `commit` in it. On failure the directory is removed again and the error rethrown.
 */
export async function addSwapTree(repoRoot: string, commit: string): Promise<SwapTree> {
  const parent = await mkdtemp(join(process.env.RUNNER_TEMP || tmpdir(), "pharn-guard-swap-"));
  const tree = { parent, path: join(parent, "base") };
  try {
    await runGitWorktree(repoRoot, ["add", tree.path, commit]);
    return tree;
  } catch (err) {
    await removeSwapTree(repoRoot, tree);
    throw err;
  }
}

/**
 * Removes the base tree and its directory and prunes the worktree list; never rejects. Each step runs whether the one
 * before it worked: `worktree remove`, then the directory, then `worktree prune` (which drops the entry of a tree whose
 * directory is gone).
 */
export async function removeSwapTree(repoRoot: string, tree: SwapTree): Promise<void> {
  await runGitWorktree(repoRoot, ["remove", tree.path]).catch(() => {});
  await rm(tree.parent, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
  await runGitWorktree(repoRoot, ["prune"]).catch(() => {});
}

/**
 * Writes each file into the tree from its committed blob (`git cat-file --batch` in `repoRoot`), replacing what the base
 * has at that path. The paths come from core's selection (repo-relative, no `..`); a path whose directory in the tree is
 * a symbolic link is skipped, so nothing is written outside the tree.
 */
export async function writeSwapFiles(
  repoRoot: string,
  treePath: string,
  files: ReadonlyArray<{ path: string; oid: string }>,
): Promise<void> {
  const blobs = await batchRead({ gitBatch: (args, input) => runGitBatch(repoRoot, args, input) }, [
    ...new Set(files.map((file) => file.oid)),
  ]);
  for (const file of files) {
    const bytes = blobs.get(file.oid);
    if (bytes === undefined) continue;
    const target = join(treePath, ...file.path.split("/"));
    if (!(await insideWithoutLinks(treePath, dirname(target)))) continue;
    await mkdir(dirname(target), { recursive: true });
    await rm(target, { force: true });
    await writeFile(target, bytes);
  }
}

/** Whether every existing directory from `root` down to `dir` is a real directory (no symbolic link). */
async function insideWithoutLinks(root: string, dir: string): Promise<boolean> {
  const rel = relative(root, dir);
  if (rel.startsWith("..")) return false;
  let at = root;
  for (const segment of rel === "" ? [] : rel.split(sep)) {
    at = join(at, segment);
    try {
      const stat = await lstat(at);
      if (stat.isSymbolicLink() || !stat.isDirectory()) return false;
    } catch {
      return true;
    }
  }
  return true;
}

/** The most package directories whose `node_modules` is re-created, and the most entries read in one of them. */
const MAX_PACKAGE_DIRS = 1000;
const MAX_MODULE_ENTRIES = 20_000;

/**
 * The directories (repo-relative, "" for the root) that hold a `package.json` at `commit`, outside `node_modules`: where
 * a workspace keeps a `node_modules` of its own. At most 1000.
 */
export async function packageDirs(repoRoot: string, commit: string): Promise<string[]> {
  const listing = await runGit(repoRoot, ["ls-tree", "-r", "--name-only", "-z", commit]);
  const dirs = new Set<string>([""]);
  for (const path of listing.split("\0")) {
    if (dirs.size >= MAX_PACKAGE_DIRS) break;
    if (path !== "package.json" && !path.endsWith("/package.json")) continue;
    if (path.split("/").includes("node_modules")) continue;
    dirs.add(path === "package.json" ? "" : path.slice(0, -"/package.json".length));
  }
  return [...dirs];
}

const isInside = (root: string, path: string): boolean => path === root || path.startsWith(`${root}${sep}`);

/**
 * Re-creates, in the base tree, each `node_modules` directory the head checkout has in one of `dirs`, so the base run
 * finds the installed packages without an install and never resolves a workspace package to the head's sources: the
 * base tree gets a real `node_modules` directory whose entries (one level into `@scope` directories) are symbolic links.
 * An entry whose real path is inside the head checkout but outside every `node_modules` (a workspace package) is linked
 * to the same path in the base tree, or left out when the base has no such path; every other entry is linked to the head
 * entry itself. A `node_modules` the base tree already has is left as it is.
 */
export async function linkSwapDependencies(headRoot: string, treePath: string, dirs: readonly string[]): Promise<void> {
  const realHead = await realpath(headRoot);
  for (const dir of dirs) {
    const from = join(headRoot, ...dir.split("/").filter((s) => s !== ""), "node_modules");
    const to = join(treePath, ...dir.split("/").filter((s) => s !== ""), "node_modules");
    if (!(await isDirectory(from)) || (await exists(to)) || !(await isDirectory(dirname(to)))) continue;
    await mkdir(to);
    await linkEntries(from, to, realHead, treePath, 0);
  }
}

async function linkEntries(from: string, to: string, realHead: string, treePath: string, depth: number): Promise<void> {
  const names = (await readdir(from)).slice(0, MAX_MODULE_ENTRIES);
  for (const name of names) {
    const source = join(from, name);
    const target = join(to, name);
    if (depth === 0 && name.startsWith("@") && (await isRealDirectory(source))) {
      await mkdir(target);
      await linkEntries(source, target, realHead, treePath, 1);
      continue;
    }
    let real: string | null = null;
    try {
      real = await realpath(source);
    } catch {
      real = null;
    }
    if (real !== null && isInside(realHead, real)) {
      const rel = relative(realHead, real);
      if (!rel.split(sep).includes("node_modules")) {
        const inBase = join(treePath, rel);
        if (await exists(inBase)) await symlink(inBase, target);
        continue;
      }
    }
    await symlink(source, target);
  }
}

async function exists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch {
    return false;
  }
}

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

async function isRealDirectory(path: string): Promise<boolean> {
  try {
    const stat = await lstat(path);
    return stat.isDirectory() && !stat.isSymbolicLink();
  } catch {
    return false;
  }
}

/**
 * `PYTHONPATH` for the base run: the base tree's command directory and root, each with its `src` directory when there
 * is one, ahead of what `PYTHONPATH` already holds, so the base sources are imported before an editable install or a
 * head path of the caller's.
 */
export async function swapPythonPath(treePath: string, prefix: string, current: string | undefined): Promise<string> {
  const cwd = join(treePath, ...prefix.split("/").filter((s) => s !== ""));
  const candidates = [cwd, join(cwd, "src"), treePath, join(treePath, "src")];
  const found: string[] = [];
  for (const dir of candidates) {
    if (!found.includes(dir) && (await isRealDirectory(dir))) found.push(dir);
  }
  return [...found, ...(current === undefined || current === "" ? [] : [current])].join(delimiter);
}

/** How the base run ended. */
export interface SwapCommandEnd {
  code: number | null;
  signal: string | null;
  timedOut: boolean;
}

/** How long a killed run gets between SIGTERM and SIGKILL. */
const KILL_GRACE_MS = 5000;

/**
 * Runs `command` with `args` in `cwd` without a shell, with this process's stdin, stdout and stderr and `env`. On POSIX
 * it runs in a process group of its own: after `timeoutMs` the whole group gets SIGTERM, then SIGKILL 5 s later, and once
 * the command ended, whatever it left running in its group is killed too. Rejects when the command cannot be started.
 */
export function runSwapCommand(
  cwd: string,
  command: string,
  args: readonly string[],
  options: { env: NodeJS.ProcessEnv; timeoutMs: number },
): Promise<SwapCommandEnd> {
  return new Promise((done, fail) => {
    const group = process.platform !== "win32";
    const child = spawn(command, [...args], { cwd, stdio: "inherit", shell: false, env: options.env, detached: group });
    let timedOut = false;
    let grace: NodeJS.Timeout | undefined;
    const killAll = (signal: NodeJS.Signals) => {
      try {
        if (group && child.pid !== undefined) process.kill(-child.pid, signal);
        else child.kill(signal);
      } catch {
        // Already gone.
      }
    };
    const timer = setTimeout(() => {
      timedOut = true;
      killAll("SIGTERM");
      grace = setTimeout(() => killAll("SIGKILL"), KILL_GRACE_MS);
    }, options.timeoutMs);
    child.once("error", (err) => {
      clearTimeout(timer);
      if (grace !== undefined) clearTimeout(grace);
      fail(err);
    });
    child.once("close", (code, signal) => {
      clearTimeout(timer);
      if (grace !== undefined) clearTimeout(grace);
      killAll("SIGKILL");
      done({ code, signal, timedOut });
    });
  });
}

/**
 * Writes `text` to `path` without following a symbolic link at `path`: it goes to a new file beside it first (created
 * exclusively), which is then renamed over `path`. So a link the pull request planted at that path is replaced, not
 * written through.
 */
export async function writeFileReplacing(path: string, text: string | Uint8Array): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const temp = `${path}.${process.pid}.${Date.now()}.tmp`;
  const handle = await open(temp, "wx", 0o644);
  try {
    await (typeof text === "string" ? handle.writeFile(text, "utf8") : handle.writeFile(text));
  } finally {
    await handle.close();
  }
  try {
    await rename(temp, path);
  } catch (err) {
    await rm(temp, { force: true });
    throw err;
  }
}
