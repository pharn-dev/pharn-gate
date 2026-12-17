import { readFile, realpath, rm } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import {
  finishSwapCheck,
  type JunitCase,
  parseJunitSources,
  parseRawDiffZ,
  planSwapCheck,
  type SwapBaseRun,
  type SwapCheck,
  type SwapMode,
  type SwapTreeRoots,
} from "@pharn-guard/core";
import {
  addSwapTree,
  linkSwapDependencies,
  matchJunitFiles,
  packageDirs,
  readJunitFiles,
  removeSwapTree,
  runSwapCommand,
  type SwapTree,
  swapPythonPath,
  writeFileReplacing,
  writeSwapFiles,
} from "@pharn-guard/node-io";
import type { CliDeps } from "./main.js";

/** What the swap check needs from the wrapper's options. */
export interface SwapCheckOptions {
  mode: SwapMode;
  /** The full object id of the merge base (`resolveSwapBase`). */
  mergeBase: string;
  /** The repository root and the command's directory below it, as `resolveSwapBase` found them. */
  repoRoot: string;
  prefix: string;
  /** The test command, as given after `--`. */
  command: readonly string[];
  /** The `--junit` patterns: where the command writes its JUnit, relative to its directory, in both trees. */
  junit: readonly string[];
  /** The head run's cases, read with `details`. */
  headCases: readonly JunitCase[];
  /**
   * The head JUnit files (absolute): restored when the base run rewrote them, as a command that writes its JUnit to an
   * absolute path does, so a later step that reads them gets the head's results.
   */
  headJunitFiles: readonly string[];
  /** The base run's timeout. */
  timeoutMs: number;
  log(line: string): void;
}

/**
 * The `git diff --raw` of the committed change the swap check plans from: every changed path from the merge base to HEAD,
 * named from the repository root. `--no-relative` keeps it so when the command runs in a subdirectory with
 * `diff.relative=true` set, which would otherwise list only the files under that directory, named from it (CORE-1249).
 * `--ignore-submodules=none` keeps a submodule change listed whatever `diff.ignoreSubmodules` or a `.gitmodules`
 * `ignore` says, so it still counts as a source change and the plan does not skip the base run (review of #413).
 * `diff.orderFile` and `diff.renameLimit` need no option here: a rename and a delete plus an add select the same files,
 * and the plan sorts its lists.
 */
export function swapDiffArgs(mergeBase: string): string[] {
  return [
    "diff",
    "--no-relative",
    "--ignore-submodules=none",
    "--raw",
    "-z",
    "-M",
    "--no-abbrev",
    mergeBase,
    "HEAD",
    "--",
  ];
}

/** The repository root, the command's directory below it and the merge base of `base` and HEAD, for the swap check. */
export interface SwapBase {
  repoRoot: string;
  prefix: string;
  mergeBase: string;
}

/**
 * Resolves the swap base before anything runs: the repository root (its real path), the command's directory below it,
 * and the merge base of `--swap-base` and HEAD as a full object id. Rejects with git's message when the base does not
 * resolve or has no merge base with HEAD.
 */
export async function resolveSwapBase(deps: CliDeps, base: string): Promise<SwapBase> {
  const repoRoot = await realpath((await deps.git(["rev-parse", "--show-toplevel"])).trim());
  const prefix = relative(repoRoot, await realpath(deps.cwd))
    .split(sep)
    .join("/");
  const mergeBase = (await deps.git(["merge-base", "--end-of-options", base, "HEAD"])).trim();
  if (!/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/.test(mergeBase)) {
    throw new Error(`--swap-base "${base}": git merge-base gave no commit`);
  }
  return { repoRoot, prefix, mergeBase };
}

/** Every spelling of a directory a runner may print: as given and its real path, without a trailing separator. */
async function spellings(path: string): Promise<string[]> {
  const out = [path];
  try {
    const real = await realpath(path);
    if (!out.includes(real)) out.push(real);
  } catch {
    // Gone: the given spelling is all there is.
  }
  return out.map((p) => p.split(sep).join("/"));
}

/**
 * The swap check: plans it in core from the committed change and the head cases, and when a base run is needed makes the
 * base tree, writes the changed test and support files into it from HEAD's blobs, links the head's installed
 * dependencies, removes any file the `--junit` patterns match there, runs the command with the changed test files
 * appended (with the base tree's directories first on `PYTHONPATH` for pytest), reads the base JUnit and lets core
 * decide. The tree is removed and the worktree list pruned in a `finally`, whatever happened. Never rejects: a step
 * that fails is a `no-proof` reason.
 */
export async function runSwapCheck(deps: CliDeps, options: SwapCheckOptions): Promise<SwapCheck> {
  const { repoRoot, prefix, mergeBase } = options;
  const headRoots = await spellings(repoRoot);
  const plan = planSwapCheck({
    mode: options.mode,
    base: mergeBase,
    command: options.command,
    changes: parseRawDiffZ(await deps.git(swapDiffArgs(mergeBase))) ?? [],
    headCases: options.headCases,
    roots: { base: [], head: headRoots, prefix },
  });
  if ("done" in plan) return plan.done;
  const { run } = plan;
  const context = { mode: options.mode, base: mergeBase };
  let tree: SwapTree;
  try {
    tree = await addSwapTree(repoRoot, mergeBase);
  } catch (err) {
    options.log(`swap check: could not make the base tree: ${firstLine(err)}`);
    return finishSwapCheck({ ...context, roots: { base: [], head: headRoots, prefix } }, run, {
      failure: "worktree-failed",
    });
  }
  try {
    const roots: SwapTreeRoots = { base: await spellings(tree.path), head: headRoots, prefix };
    const baseCwd = join(tree.path, ...prefix.split("/").filter((s) => s !== ""));
    let baseRun: SwapBaseRun;
    try {
      await writeSwapFiles(repoRoot, tree.path, run.layOver);
      await linkSwapDependencies(repoRoot, tree.path, await packageDirs(repoRoot, mergeBase));
      await removeJunitFiles(deps, baseCwd, options.junit);
    } catch (err) {
      options.log(`swap check: could not prepare the base tree: ${firstLine(err)}`);
      return finishSwapCheck({ ...context, roots }, run, { failure: "worktree-failed" });
    }
    const env: NodeJS.ProcessEnv = { ...process.env };
    if (run.runner === "pytest") env.PYTHONPATH = await swapPythonPath(tree.path, prefix, process.env.PYTHONPATH);
    const [program, ...args] = options.command;
    options.log(
      `swap check: running ${run.candidates.length} changed test file(s) on the base ${mergeBase.slice(0, 12)}`,
    );
    const headJunit = await snapshot(options.headJunitFiles);
    let ended = false;
    try {
      const end = await runSwapCommand(baseCwd, program ?? "", [...args, ...run.args], {
        env,
        timeoutMs: options.timeoutMs,
      });
      ended = true;
      baseRun = end.timedOut ? { failure: "base-timeout" } : { cases: [] };
    } catch (err) {
      options.log(`swap check: could not start the command in the base tree: ${firstLine(err)}`);
      baseRun = { failure: "base-run-failed-to-start" };
    }
    await restore(headJunit, options.log);
    if (ended && !("failure" in baseRun)) {
      // The command ran: a JUnit that cannot be read leaves every changed file with no base case (cannot-run).
      try {
        const sources = await readJunitFiles(deps, { patterns: options.junit, label: "--junit", baseDir: baseCwd });
        baseRun = { cases: parseJunitSources(sources, { details: true }).cases };
      } catch (err) {
        options.log(`swap check: could not read the base JUnit: ${firstLine(err)}`);
      }
    }
    return finishSwapCheck({ ...context, roots }, run, baseRun);
  } finally {
    await removeSwapTree(repoRoot, tree);
  }
}

/** The bytes of each file now (a file that cannot be read is left out). */
async function snapshot(paths: readonly string[]): Promise<Map<string, Buffer>> {
  const out = new Map<string, Buffer>();
  for (const path of paths) {
    try {
      out.set(path, await readFile(path));
    } catch {
      // Gone or unreadable: nothing to restore.
    }
  }
  return out;
}

/** Writes back each file whose bytes changed or that is gone, replacing (never writing through) a link there. */
async function restore(saved: ReadonlyMap<string, Buffer>, log: (line: string) => void): Promise<void> {
  for (const [path, bytes] of saved) {
    let now: Buffer | null = null;
    try {
      now = await readFile(path);
    } catch {
      now = null;
    }
    if (now?.equals(bytes)) continue;
    try {
      await writeFileReplacing(path, bytes);
      log(`swap check: the base run rewrote a head JUnit file (${path}); it was restored`);
    } catch (err) {
      log(
        `swap check: the base run rewrote a head JUnit file (${path}) and it could not be restored: ${firstLine(err)}`,
      );
    }
  }
}

/** Removes every file the `--junit` patterns match in the base tree, so only what the base run writes is read. */
async function removeJunitFiles(deps: CliDeps, baseCwd: string, patterns: readonly string[]): Promise<void> {
  const matches = await matchJunitFiles(deps, { patterns, label: "--junit", baseDir: baseCwd });
  for (const path of matches.paths) await rm(join(baseCwd, ...path.split("/")), { force: true });
}

function firstLine(err: unknown): string {
  return (err instanceof Error ? err.message : String(err)).trim().split("\n")[0]?.slice(0, 300) ?? "";
}
