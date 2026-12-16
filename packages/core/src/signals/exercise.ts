import type { DiffFile } from "../diff/unified.js";
import { compileGlob } from "../glob.js";
import { P14_GENERATED_FILES } from "../policy/rules/p14.js";
import { isTestFile } from "../testFiles.js";
import type { TestBlock } from "../testIndex/types.js";
import { isTestConfigFile } from "../testSources.js";
import { byCodeUnit } from "../text.js";
import { resolveRelativeModule } from "./mockTargets.js";
import { languageOf, type TouchedTests } from "./testPairs.js";

/**
 * The files the tests-exercise check never asks a test for, besides P14's generated files (lockfiles, snapshots,
 * `*.generated.*`): committed build output and vendored code, as globs in the syntax of `coverage.exclude`.
 */
export const EXERCISE_SKIPPED_FILES: readonly string[] = Object.freeze([
  ...P14_GENERATED_FILES,
  "**/dist/**",
  "**/node_modules/**",
  "**/vendor/**",
  "**/*.min.*",
]);

/** What the tests-exercise check found: how many changed source files it checked, and those no changed test imports. */
export interface ExerciseResult {
  checked: number;
  /** Sorted in code-unit order; every one of them, uncapped. */
  notExercised: string[];
}

const DECLARATION_SUFFIXES: readonly string[] = [".d.ts", ".d.mts", ".d.cts"];

/** A tool's config file by name: a dotfile, a basename with `.config.` in it, or a test-runner config file. */
function isConfigFile(path: string): boolean {
  const basename = path.slice(path.lastIndexOf("/") + 1);
  return basename.startsWith(".") || basename.includes(".config.") || isTestConfigFile(path);
}

/**
 * The changed source files the check asks a test for, sorted in code-unit order: an added, modified or renamed entry
 * with at least one added line (not binary) whose path has a JavaScript or TypeScript extension, or ends in `.py` when
 * `python` is true, and is not a test file, a declaration file (`.d.ts`, `.d.mts`, `.d.cts`), a config file (a
 * dotfile, a basename with `.config.` in it, or a test-runner config such as `conftest.py`), a generated or
 * build-output file (`EXERCISE_SKIPPED_FILES`) or a path `excluded` matches.
 */
export function exerciseCandidates(
  diff: readonly DiffFile[],
  excluded: (path: string) => boolean,
  python = true,
): string[] {
  const skipped = EXERCISE_SKIPPED_FILES.map((glob) => compileGlob(glob));
  const paths = new Set<string>();
  for (const file of diff) {
    if (file.status === "deleted" || file.binary === true || file.addedLines.length === 0) continue;
    const path = file.path;
    const language = languageOf(path);
    if (language === null || (language === "py" && !python)) continue;
    if (isTestFile(path) || DECLARATION_SUFFIXES.some((suffix) => path.endsWith(suffix)) || isConfigFile(path)) {
      continue;
    }
    if (skipped.some((matches) => matches(path)) || excluded(path)) continue;
    paths.add(path);
  }
  return [...paths].sort(byCodeUnit);
}

/** The assertions of a file's tests, summed. */
function assertionsOf(tests: readonly TestBlock[]): number {
  let total = 0;
  for (const test of tests) total += test.assertionCount;
  return total;
}

/** A segment of a Python module name that maps to a path: not empty and without a path separator. */
function moduleSegmentOk(segment: string): boolean {
  return segment !== "" && !segment.includes("/") && !segment.includes("\\");
}

/**
 * Module names CPython builds into the interpreter (`sys.builtin_module_names` of its Linux, macOS and Windows builds):
 * an import of one never reads a file, so it exercises no file of that name, such as a `sys.py` beside a test that
 * imports `sys`, wherever the file is. A name built in on only some platforms is here too, so the evidence errs strict.
 */
const PYTHON_BUILTIN_MODULES: ReadonlySet<string> = new Set([
  "_abc",
  "_ast",
  "_codecs",
  "_collections",
  "_functools",
  "_imp",
  "_io",
  "_locale",
  "_operator",
  "_signal",
  "_sre",
  "_stat",
  "_string",
  "_suggestions",
  "_symtable",
  "_sysconfig",
  "_thread",
  "_tokenize",
  "_tracemalloc",
  "_typing",
  "_warnings",
  "_weakref",
  "_winapi",
  "atexit",
  "builtins",
  "errno",
  "faulthandler",
  "gc",
  "itertools",
  "marshal",
  "msvcrt",
  "nt",
  "posix",
  "pwd",
  "sys",
  "time",
  "winreg",
  "xxsubtype",
]);

/**
 * Where the tracked files put Python packages, for the import roots of `pythonModulePaths` (CORE-470): every directory
 * that holds an `__init__.py` (`packages`), and, by name, the directories that hold a top-level package (`roots`): a
 * package directory whose parent holds no `__init__.py`. `libs/core/langchain_core/__init__.py` with no
 * `libs/core/__init__.py` makes `libs/core` a root of `langchain_core`. A namespace package (no `__init__.py`) makes no
 * root. By path only: no file is read.
 */
export interface PythonPackageLayout {
  packages: ReadonlySet<string>;
  roots: ReadonlyMap<string, readonly string[]>;
}

/** The package layout of a list of repository paths (see `PythonPackageLayout`), in one pass over them. */
export function pythonPackageLayout(paths: Iterable<string>): PythonPackageLayout {
  const packages = new Set<string>();
  for (const path of paths) {
    if (path === "__init__.py" || !path.endsWith("/__init__.py")) continue;
    packages.add(path.slice(0, -"/__init__.py".length));
  }
  const roots = new Map<string, string[]>();
  for (const dir of packages) {
    const slash = dir.lastIndexOf("/");
    const parent = slash === -1 ? "" : dir.slice(0, slash);
    if (packages.has(parent)) continue;
    const name = dir.slice(slash + 1);
    const list = roots.get(name);
    if (list === undefined) roots.set(name, [parent]);
    else list.push(parent);
  }
  return { packages, roots };
}

/**
 * The roots of a package name nearest the test file at `testPath`. A root that holds the test file (its directory is
 * one of the test's directories) is nearer than one that does not, and the deepest such root wins; without one, the
 * roots that share the most leading directories with the test's own directory win, all of them when they tie. A
 * monorepo with an `app` package in `services/a/` and in `services/b/` maps a test in `services/b/tests/` to
 * `services/b/app` only, never to the other service's copy (the second review of #410).
 */
function nearestRoots(roots: readonly string[], testPath: string): readonly string[] {
  if (roots.length <= 1) return roots;
  const testDirs = testPath.split("/").slice(0, -1);
  const rank = (root: string): number => {
    if (root === "") return 0;
    const parts = root.split("/");
    let shared = 0;
    while (shared < parts.length && shared < testDirs.length && parts[shared] === testDirs[shared]) shared++;
    // A root that holds the test ranks above every root that does not, whatever its depth.
    return shared === parts.length ? testDirs.length + 1 + shared : shared;
  };
  // A loop, not `Math.max(...ranks)`: a spread of some 200,000 roots exceeds the engine's argument limit (CodeRabbit, #410).
  const ranks = roots.map(rank);
  let best = 0;
  for (const value of ranks) if (value > best) best = value;
  return roots.filter((_, i) => ranks[i] === best);
}

/**
 * The directory pytest puts first on `sys.path` for the test file at `testPath` in its default `prepend` import mode:
 * the first directory upward from the file's own that holds no `__init__.py` (the empty string for the repository root).
 */
function pytestBasedir(testPath: string, packages: ReadonlySet<string>): string {
  let dir = testPath.slice(0, Math.max(0, testPath.lastIndexOf("/")));
  while (dir !== "" && packages.has(dir)) dir = dir.slice(0, Math.max(0, dir.lastIndexOf("/")));
  return dir;
}

/**
 * The repository paths a Python module name, as the Python index writes it, can mean for the test file at `testPath`
 * (CORE-104). An absolute name whose first part is a module built into the interpreter (`sys`, `time`, `gc`;
 * `PYTHON_BUILTIN_MODULES`) gives none. Any other absolute name `a.b.c` gives `a/b/c.py` and `a/b/c/__init__.py`, at the
 * repository root and then under
 * `src/`; with a `layout` (CORE-470), also under the other roots of the top-level package `a` nearest the test file
 * (`libs/core/langchain_core/x.py` for `langchain_core.x`; `nearestRoots`) and under the test file's pytest base
 * directory, the first
 * directory upward from it that holds no `__init__.py` (`.github/scripts/check_diff.py` for `check_diff` imported by
 * `.github/scripts/test_check_diff.py`). A relative name resolves from the test file's directory: one leading dot is
 * that directory and each further dot one level up; it gives the same two paths there (the package's `__init__.py`
 * alone for dots with no name). A name that climbs above the root, or that has an empty segment or a path separator,
 * gives none. Syntax and the layout's paths only: no file is read.
 */
export function pythonModulePaths(testPath: string, name: string, layout?: PythonPackageLayout): string[] {
  let dots = 0;
  while (dots < name.length && name[dots] === ".") dots++;
  const rest = name.slice(dots);
  const parts = rest === "" ? [] : rest.split(".");
  if (!parts.every(moduleSegmentOk)) return [];
  if (dots === 0) {
    if (parts.length === 0 || PYTHON_BUILTIN_MODULES.has(parts[0] as string)) return [];
    const module = parts.join("/");
    // A set keeps the order the roots are tried in and checks each one once, however many roots tie (CodeRabbit, #410).
    const roots = new Set(["", "src"]);
    if (layout !== undefined) {
      for (const root of nearestRoots(layout.roots.get(parts[0] as string) ?? [], testPath)) roots.add(root);
      roots.add(pytestBasedir(testPath, layout.packages));
    }
    return [...roots].flatMap((root) => {
      const prefix = root === "" ? "" : `${root}/`;
      return [`${prefix}${module}.py`, `${prefix}${module}/__init__.py`];
    });
  }
  const dir = testPath.split("/").slice(0, -1);
  const up = dots - 1;
  if (up > dir.length) return [];
  const base = dir.slice(0, dir.length - up);
  if (parts.length === 0) return [[...base, "__init__.py"].join("/")];
  const module = [...base, ...parts].join("/");
  return [`${module}.py`, `${module}/__init__.py`];
}

/**
 * The tests-exercise check (A8 step 1). A changed source file (`exerciseCandidates`) counts as exercised when a test
 * file of its language family the change adds or modifies imports it directly and keeps or raises its assertion count:
 * an added test file with at least one assertion at head, or a compared test file (modified, or renamed between two
 * test paths) whose diff adds or removes a line and whose head has at least one assertion and no fewer than its base,
 * counting the assertions of its tests. For a JavaScript or TypeScript test file the imports are the head file's
 * relative module specifiers (`headImports`: `.`, `..`, or starting `./` or `../`), resolved from the test file's head
 * path with `resolveRelativeModule` against the tracked files and the diff's new paths; they never count for a `.py`
 * file. For a Python test file they are the module names of its import statements (`headImports`, from the Python
 * index), each mapped with `pythonModulePaths` under the package layout of the tracked files and the diff's new paths
 * (`pythonPackageLayout`); they count only for a `.py` file (CORE-104, CORE-470). With `python` false (no usable Python
 * interpreter for the touched Python test files) Python source files are not asked. A test file that could not be
 * indexed gives no evidence. Null when there is no candidate.
 */
export function detectUnexercisedChanges(
  diff: readonly DiffFile[],
  touched: Pick<TouchedTests, "pairs" | "added">,
  repoFiles: readonly string[],
  excluded: (path: string) => boolean,
  python = true,
): ExerciseResult | null {
  const candidates = exerciseCandidates(diff, excluded, python);
  if (candidates.length === 0) return null;
  const known = new Set(repoFiles);
  const edited = new Set<string>();
  for (const file of diff) {
    if (file.status === "deleted") continue;
    known.add(file.path);
    if (file.addedLines.length > 0 || (file.removedCount ?? 0) > 0) edited.add(file.path);
  }
  const lookup = (candidate: string) => (known.has(candidate) ? candidate : undefined);

  const evidence: Array<{ path: string; imports: readonly string[] }> = [];
  for (const file of touched.added) {
    if (file.headImports !== undefined && assertionsOf(file.head) > 0) {
      evidence.push({ path: file.headPath, imports: file.headImports });
    }
  }
  for (const file of touched.pairs) {
    if (file.headImports === undefined || !edited.has(file.headPath)) continue;
    const head = assertionsOf(file.head);
    if (head > 0 && head >= assertionsOf(file.base)) evidence.push({ path: file.headPath, imports: file.headImports });
  }

  const wanted = new Set(candidates);
  const exercised = new Set<string>();
  let layout: PythonPackageLayout | undefined;
  for (const { path, imports } of evidence) {
    if (languageOf(path) === "py") {
      layout ??= pythonPackageLayout(known);
      for (const name of imports) {
        for (const target of pythonModulePaths(path, name, layout)) if (wanted.has(target)) exercised.add(target);
      }
      continue;
    }
    for (const specifier of imports) {
      const target = resolveRelativeModule(path, specifier, lookup);
      if (target !== null && wanted.has(target) && languageOf(target) !== "py") exercised.add(target);
    }
  }
  return { checked: candidates.length, notExercised: candidates.filter((path) => !exercised.has(path)) };
}
