import type { CoverageMap } from "./coverage/types.js";
import type { DiffFile } from "./diff/unified.js";
import { isAbsolutePath, normalizePath } from "./paths.js";
import { byCodeUnit } from "./text.js";

/** Config file read when no `--config` / `config` input names another. */
const DEFAULT_CONFIG_PATH = ".pharn/ci.yml";
const WORKFLOWS_DIR = ".github/workflows/";

/**
 * The repo-relative path of the Pharn Guard config in use (`.pharn/ci.yml` when none is named), or null when the
 * configured path is outside the repository, so it can match no diff path.
 */
export function configRepoPath(configPath: string | undefined, repoRoot: string | undefined): string | null {
  const config = normalizePath(configPath ?? DEFAULT_CONFIG_PATH, repoRoot);
  const inRepo = !isAbsolutePath(config) && config !== ".." && !config.startsWith("../");
  return inRepo ? config : null;
}

/**
 * The diff paths that edit the inputs of this check's own grade: the Pharn Guard config in use (added, changed,
 * renamed from or to, or deleted) and anything under `.github/workflows/`. A config outside the repo can match
 * no diff path, so then only workflows count. Distinct, sorted in code-unit order.
 */
export function changedConfigPaths(
  diff: readonly DiffFile[],
  configPath: string | undefined,
  repoRoot: string | undefined,
): string[] {
  const config = configRepoPath(configPath, repoRoot);
  const found = new Set<string>();
  for (const file of diff) {
    for (const path of file.oldPath === file.path ? [file.path] : [file.path, file.oldPath]) {
      if ((config !== null && path === config) || path.startsWith(WORKFLOWS_DIR)) found.add(path);
    }
  }
  return [...found].sort(byCodeUnit);
}

/**
 * How the change under review touches the Pharn Guard config in use (CORE-95): `modified` when the file is there before
 * and after the change, `added` when it is there only after (added, or renamed to the config's path), `deleted` when it
 * is there only before (deleted, or renamed away), `untouched` when the diff does not name it (a config outside the
 * repository included).
 */
export type ConfigDiffState = "untouched" | "modified" | "added" | "deleted";

/**
 * Where an adapter read the Pharn Guard config in use from, when the change touches it (CORE-95): `merge-base` (its copy
 * at the merge base, because the change modifies or deletes it), `absent` (no config, because the change adds it) or
 * `unreadable` (no config, because the copy at the merge base could not be read).
 */
export type ConfigSource = "merge-base" | "absent" | "unreadable";

/** How `diff` touches the Pharn Guard config in use; see `ConfigDiffState`. */
export function configDiffState(
  diff: readonly DiffFile[],
  configPath: string | undefined,
  repoRoot: string | undefined,
): ConfigDiffState {
  const config = configRepoPath(configPath, repoRoot);
  if (config === null) return "untouched";
  let before = false;
  let after = false;
  for (const file of diff) {
    // A deleted entry's `path` is its old path, and an added entry's `oldPath` is its new one.
    if (file.oldPath === config && file.status !== "added") before = true;
    if (file.path === config && file.status !== "deleted") after = true;
  }
  if (before && after) return "modified";
  if (before) return "deleted";
  return after ? "added" : "untouched";
}

/**
 * The repo-relative path of the coverage file when it is a tracked file (so the change under review can
 * supply its own coverage numbers), else null. A path left absolute or `..`-led is never tracked.
 */
export function trackedCoverageFile(
  file: string | undefined,
  repoRoot: string | undefined,
  repoFiles: readonly string[],
): string | null {
  if (file === undefined) return null;
  const path = normalizePath(file, repoRoot);
  return repoFiles.includes(path) ? path : null;
}

/**
 * Whether the diff adds, modifies or renames a file to `path` (a repo-relative tracked coverage file), so the change
 * under review wrote the coverage numbers it is graded by. A deletion or a rename away from `path` does not count.
 */
export function trackedCoverageInDiff(path: string, diff: readonly DiffFile[]): boolean {
  return diff.some((file) => file.status !== "deleted" && file.path === path);
}

/**
 * Changed files the diff shows as binary although the coverage report knows them (typically `-diff` in
 * `.gitattributes`), so their added lines were not measured. `coverage` is keyed by the paths `parseCoverage`
 * already normalized. Distinct, sorted in code-unit order.
 */
export function binaryCoveredPaths(diff: readonly DiffFile[], coverage: CoverageMap): string[] {
  const found = new Set<string>();
  for (const file of diff) {
    if (file.binary !== true) continue;
    if (coverage.has(file.path)) found.add(file.path);
    else if (coverage.has(file.oldPath)) found.add(file.oldPath);
  }
  return [...found].sort(byCodeUnit);
}
