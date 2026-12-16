import { isJsTsExtension } from "../jsTsExtensions.js";
import { isTestFile } from "../testFiles.js";
import { isUnsafeTestSourcePath } from "../testSources.js";

/**
 * Which files the swap check lays over the base tree, and whether the change touches anything a test could detect.
 * Read from `git diff --raw -z -M --no-abbrev <merge-base> HEAD`: committed objects only, never the working tree.
 */

/** One entry of `git diff --raw -z`: the new path (the old one too for a rename or copy), the status letter, and the new blob. */
export interface SwapRawChange {
  /** A, M, R, C, D, T (type change) or another letter git uses. */
  status: string;
  path: string;
  oldPath?: string;
  /** The mode at HEAD (`000000` for a deleted file). */
  mode: string;
  /** The object id at HEAD (all zeros for a deleted file). */
  oid: string;
}

const RAW_HEADER = /^:(\d{6}) (\d{6}) ([0-9a-f]{40}(?:[0-9a-f]{24})?) ([0-9a-f]{40}(?:[0-9a-f]{24})?) ([A-Z])(\d*)$/;

/**
 * The entries of `git diff --raw -z --no-abbrev` output, in order, or null when the text is not that format (a header
 * that does not parse, or a path missing). One forward pass over the NUL-separated fields.
 */
export function parseRawDiffZ(text: string): SwapRawChange[] | null {
  const fields = text.split("\0");
  if (fields[fields.length - 1] === "") fields.pop();
  const changes: SwapRawChange[] = [];
  let at = 0;
  while (at < fields.length) {
    const header = RAW_HEADER.exec(fields[at] ?? "");
    if (header === null) return null;
    const status = header[5] as string;
    const twoPaths = status === "R" || status === "C";
    const first = fields[at + 1];
    const second = twoPaths ? fields[at + 2] : undefined;
    if (first === undefined || first === "" || (twoPaths && (second === undefined || second === ""))) return null;
    changes.push({
      status,
      path: twoPaths ? (second as string) : first,
      ...(twoPaths ? { oldPath: first } : {}),
      mode: header[2] as string,
      oid: header[4] as string,
    });
    at += twoPaths ? 3 : 2;
  }
  return changes;
}

/** The directories whose added or changed files are laid over as support files (fixtures, helpers, mocks). */
const SUPPORT_DIRECTORIES: ReadonlySet<string> = new Set([
  "test",
  "tests",
  "__tests__",
  "fixtures",
  "__fixtures__",
  "test-utils",
  "testdata",
  "__mocks__",
]);

/**
 * Configuration that is never laid over, wherever it sits: a pull request must not rewrite the runner's settings on the
 * base. Matched on the basename.
 */
const CONFIG_BASENAMES: readonly RegExp[] = [
  /^package\.json$/,
  /^tsconfig.*\.json$/,
  /^jsconfig.*\.json$/,
  /^(?:vitest|vite|jest|babel|vitest\.workspace|playwright)\.config\.[a-z]+$/,
  /^vitest\.workspace\.[a-z]+$/,
  /^\.babelrc(?:\..*)?$/,
  /^pyproject\.toml$/,
  /^pytest\.ini$/,
  /^setup\.cfg$/,
  /^setup\.py$/,
  /^tox\.ini$/,
  /^\.coveragerc$/,
  /^\.?npmrc$/,
  /^\.nvmrc$/,
];

/** The lockfiles whose change means the base sources run with the head's dependencies. Matched on the basename. */
const LOCKFILE_BASENAMES: readonly RegExp[] = [
  /^package-lock\.json$/,
  /^npm-shrinkwrap\.json$/,
  /^pnpm-lock\.yaml$/,
  /^yarn\.lock$/,
  /^bun\.lockb?$/,
  /^poetry\.lock$/,
  /^uv\.lock$/,
  /^Pipfile\.lock$/,
  /^requirements[^/]*\.txt$/,
];

const basename = (path: string): string => path.slice(path.lastIndexOf("/") + 1);

/** Whether a path is configuration the swap check never lays over. */
export function isSwapConfigFile(path: string): boolean {
  const name = basename(path);
  return CONFIG_BASENAMES.some((pattern) => pattern.test(name)) || LOCKFILE_BASENAMES.some((p) => p.test(name));
}

/** Whether a changed path is a lockfile. */
export function isSwapLockfile(path: string): boolean {
  const name = basename(path);
  return LOCKFILE_BASENAMES.some((pattern) => pattern.test(name));
}

/**
 * Whether a path is a test file the swap check can run: `isTestFile`, with a JavaScript, TypeScript or Python extension,
 * and neither configuration nor a `conftest.py` or `__init__.py` (support files, laid over but never run as tests).
 */
export function isSwapTestFile(path: string): boolean {
  if (!isTestFile(path) || isSwapConfigFile(path)) return false;
  if (basename(path) === "conftest.py" || basename(path) === "__init__.py") return false;
  const dot = basename(path).lastIndexOf(".");
  if (dot <= 0) return false;
  const ext = basename(path).slice(dot + 1);
  return ext === "py" || isJsTsExtension(ext);
}

/**
 * Whether a path is a support file laid over with the tests: any file below a `test`, `tests`, `__tests__`, `fixtures`,
 * `__fixtures__`, `test-utils`, `testdata` or `__mocks__` directory, and every `conftest.py`; never configuration.
 */
export function isSwapSupportFile(path: string): boolean {
  if (isSwapConfigFile(path)) return false;
  if (basename(path) === "conftest.py") return true;
  return path
    .split("/")
    .slice(0, -1)
    .some((segment) => SUPPORT_DIRECTORIES.has(segment));
}

/** What the swap check takes from the change. */
export interface SwapSelection {
  /** Added, modified, renamed or copied test files (new paths), sorted. Deleted test files are not among them. */
  changedTests: string[];
  /** The files written into the base tree from HEAD: the changed tests and support files, with their blobs, sorted. */
  layOver: Array<{ path: string; oid: string }>;
  /** Whether a changed file (old or new path) is neither a test nor a support file. */
  sourceChanged: boolean;
  lockfileChanged: boolean;
}

/**
 * The selection of a change. A file laid over must be a regular file at HEAD (mode 100644 or 100755): a symbolic link
 * or a submodule is never written into the base tree. A path git could not have written (absolute, `..`, a control
 * character) is left out.
 */
export function selectSwapFiles(changes: readonly SwapRawChange[]): SwapSelection {
  const changedTests = new Set<string>();
  const layOver = new Map<string, string>();
  let sourceChanged = false;
  let lockfileChanged = false;
  for (const change of changes) {
    for (const path of [change.path, change.oldPath]) {
      if (path === undefined) continue;
      if (isSwapLockfile(path)) lockfileChanged = true;
      if (!isTestFile(path) && !isSwapSupportFile(path)) sourceChanged = true;
    }
    if (change.status === "D" || isUnsafeTestSourcePath(change.path)) continue;
    if (change.mode !== "100644" && change.mode !== "100755") continue;
    const test = isSwapTestFile(change.path);
    if (test) changedTests.add(change.path);
    if (test || isSwapSupportFile(change.path)) layOver.set(change.path, change.oid);
  }
  const byPath = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  return {
    changedTests: [...changedTests].sort(byPath),
    layOver: [...layOver.entries()].sort(([a], [b]) => byPath(a, b)).map(([path, oid]) => ({ path, oid })),
    sourceChanged,
    lockfileChanged,
  };
}
