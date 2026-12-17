import { execFile, spawn } from "node:child_process";
import { lstat, mkdir, mkdtemp, open, readdir, realpath, rename, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, delimiter, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { batchRead } from "./gitBlobs.js";
import { GIT_TIMEOUT_MS, runGit, runGitBatch } from "./io.js";

/**
 * The I/O of the swap check (`pharn-guard test --swap-check`, CLI only): a temporary git worktree at the merge base,
 * the pull request's test and support files written into it from HEAD's committed blobs, the head checkout's installed
 * dependencies linked into it, the test command run there with a timeout, and the tree removed afterwards. Core decides
 * everything else (`planSwapCheck`, `finishSwapCheck`).
 */

/**
 * The `git worktree` calls the swap check makes; nothing else runs through `runGitWorktree`. Never `prune`: it acts on
 * the whole repository and drops the record and the index (with what was staged in it) of every worktree whose
 * directory is missing at that moment, such as a user's worktree that was moved away or sits on a disk that is not
 * mounted.
 */
type WorktreeCall = ["add", string, string] | ["remove", string] | ["list", "nul" | "newline"];

/**
 * Runs one `git worktree` call in `repoRoot`: `add --detach <path> <commit>`, `remove --force --force <path>` or
 * `list --porcelain` (with `-z` for `nul`), and resolves git's stdout. Hooks are off for the call
 * (`core.hooksPath=/dev/null`), so a checkout hook does not run in the new tree. Rejects with git's stderr when git fails.
 */
export function runGitWorktree(repoRoot: string, call: WorktreeCall): Promise<string> {
  const args =
    call[0] === "add"
      ? ["worktree", "add", "--detach", "--quiet", "--", call[1], call[2]]
      : call[0] === "remove"
        ? ["worktree", "remove", "--force", "--force", "--", call[1]]
        : ["worktree", "list", "--porcelain", ...(call[1] === "nul" ? ["-z"] : [])];
  return new Promise((ok, fail) => {
    execFile(
      "git",
      ["-c", "core.hooksPath=/dev/null", ...args],
      {
        cwd: repoRoot,
        encoding: "utf8",
        timeout: GIT_TIMEOUT_MS,
        maxBuffer: 16 * 1024 * 1024,
        env: { ...process.env, GIT_NO_LAZY_FETCH: "1" },
      },
      (err, stdout, stderr) => (err ? fail(new Error(stderr.trim() || err.message)) : ok(stdout)),
    );
  });
}

/**
 * A temporary base tree: `path` is the worktree, inside `parent`, the directory made for it. `realParent` is `parent`
 * with its symbolic links resolved as it was made, before any pull request code ran: git records the tree there.
 */
export interface SwapTree {
  parent: string;
  path: string;
  realParent: string;
}

/**
 * Makes the base tree: a new directory under `$RUNNER_TEMP` (else the system temp directory) and a detached worktree
 * of `commit` in it. On failure the directory is removed again and the error rethrown.
 */
export async function addSwapTree(repoRoot: string, commit: string): Promise<SwapTree> {
  // Absolute: mkdtemp reads a relative path from this process's directory, git from the repository's.
  const parent = await mkdtemp(join(resolve(process.env.RUNNER_TEMP || tmpdir()), "pharn-guard-swap-"));
  const realParent = await realpath(parent).catch(() => parent);
  const tree = { parent, path: join(parent, "base"), realParent };
  try {
    await runGitWorktree(repoRoot, ["add", tree.path, commit]);
    return tree;
  } catch (err) {
    await removeSwapTree(repoRoot, tree);
    throw err;
  }
}

/** The most worktree records `removeSwapTree` removes: its own tree's, then any the base run added inside it. */
const MAX_RECORDS_REMOVED = 20;

/**
 * Removes the base tree, its directory and git's record of it, and no other worktree; never rejects. First the directory
 * made for the tree, at the real path it had when it was made; a symbolic link in it is removed, never followed. Then
 * git's record of each worktree at or inside that directory, the tree's own first and at most 20, with `worktree remove
 * --force --force` given the path exactly as git recorded it: git finds the record by that path itself (by its real path
 * only when the path it is given is not one it recorded, which could follow a link the base run left to another
 * worktree), and removes only the record of a worktree whose directory is gone. Records are matched with the symbolic
 * links of the directories above them resolved, as git records them (on macOS the system temp directory is under
 * `/var`, a link to `/private/var`). Nothing is pruned (see `WorktreeCall`).
 */
export async function removeSwapTree(repoRoot: string, tree: SwapTree): Promise<void> {
  await rm(tree.realParent, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
  let recorded: string[];
  try {
    recorded = recordedPaths(await runGitWorktree(repoRoot, ["list", "nul"]), "\0");
  } catch {
    // git before 2.36 has no `-z`; it prints each path as it is, one line per field.
    try {
      recorded = recordedPaths(await runGitWorktree(repoRoot, ["list", "newline"]), "\n");
    } catch {
      return;
    }
  }
  const own = join(tree.realParent, basename(tree.path));
  const inside: Array<{ path: string; own: boolean }> = [];
  for (const path of recorded) {
    const place = await placeOf(path);
    if (place !== tree.realParent && !place.startsWith(`${tree.realParent}${sep}`)) continue;
    inside.push({ path, own: place === own });
  }
  inside.sort((a, b) => Number(b.own) - Number(a.own));
  for (const { path } of inside.slice(0, MAX_RECORDS_REMOVED)) {
    await runGitWorktree(repoRoot, ["remove", path]).catch(() => {});
  }
}

/** The worktree paths of `git worktree list --porcelain` output whose fields end with `separator`, the main one's too. */
function recordedPaths(listing: string, separator: string): string[] {
  return listing
    .split(separator)
    .filter((field) => field.startsWith("worktree "))
    .map((field) => field.slice("worktree ".length))
    .filter((path) => isAbsolute(path));
}

/**
 * Where `path` is: the symbolic links of the directories above it resolved, as far up as those directories exist, and
 * the components below kept as they are, its last one included, so a link at `path` itself is never followed. git
 * records a worktree's path this way, so a record is found whether its directory, and the directories above it, are
 * still there or not.
 */
async function placeOf(path: string): Promise<string> {
  const absolute = resolve(path);
  const below = [basename(absolute)];
  let dir = dirname(absolute);
  for (;;) {
    try {
      return join(await realpath(dir), ...below);
    } catch {
      const up = dirname(dir);
      if (up === dir) return absolute;
      below.unshift(basename(dir));
      dir = up;
    }
  }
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
