import type { JunitCase } from "../junit/parse.js";
import { isTestFile } from "../testFiles.js";
import { isSwapSupportFile } from "./files.js";
import type { SwapOutcome, SwapRunner } from "./types.js";

/**
 * Per-case rules of the swap check: which changed test file a JUnit case belongs to, and how it ended on the base. The
 * JUnit shapes are the ones vitest 5 and pytest 9 write (fixtures/swap/junit), and jest-junit's `file` attribute. See
 * docs/output.md ("Swap check") for the rules in words.
 */

/** Where the trees are, so a stack frame's path can be read as a repository path. Absolute, forward slashes, no trailing `/`. */
export interface SwapTreeRoots {
  /** The base tree's root, in every spelling the runner may print (as made, and its real path). */
  base: readonly string[];
  /** The head checkout's root, in every spelling; a frame there means the base run reached the head's code. */
  head: readonly string[];
  /** The command's directory below the repository root ("" at the root). */
  prefix: string;
}

/** `a/b/test_x.py` → the dotted module names pytest may write for it: `a.b.test_x`, `b.test_x`, `test_x`. */
function pythonModules(path: string): string[] {
  const parts = path.slice(0, -3).split("/");
  const out: string[] = [];
  for (let i = 0; i < parts.length; i++) out.push(parts.slice(i).join("."));
  return out;
}

/** The path relative to the command's directory, with a base or head root prefix removed; null outside both. */
function relativeToTree(path: string, roots: SwapTreeRoots): string | null {
  for (const root of [...roots.base, ...roots.head]) {
    if (path.startsWith(`${root}/`)) {
      const repo = path.slice(root.length + 1);
      if (roots.prefix === "") return repo;
      return repo.startsWith(`${roots.prefix}/`) ? repo.slice(roots.prefix.length + 1) : null;
    }
  }
  return path.startsWith("/") ? null : path;
}

/**
 * The changed test file (repo-relative) a case belongs to, or null. `files` are repo-relative; the runner writes paths
 * relative to the command's directory. vitest names the file in `classname` (and, for a file that failed to load, in
 * `name` too); jest-junit in `file`; pytest writes a dotted module in `classname` (`tests.test_x` or
 * `tests.test_x.TestClass`), or, for a collection error, an empty `classname` and the module as `name`. When several
 * files' modules match a pytest case, the longest module wins.
 */
export function swapCaseFile(
  testCase: JunitCase,
  files: readonly string[],
  roots: SwapTreeRoots,
  runner: SwapRunner,
): string | null {
  const local = (path: string) =>
    roots.prefix === "" ? path : path.startsWith(`${roots.prefix}/`) ? path.slice(roots.prefix.length + 1) : null;
  const named = [testCase.file ?? "", testCase.classname, testCase.name]
    .filter((value) => value !== "")
    .map((value) => relativeToTree(value.replace(/\\/g, "/").replace(/^\.\//, ""), roots));
  for (const file of files) {
    const rel = local(file);
    if (rel !== null && named.includes(rel)) return file;
  }
  if (runner !== "pytest") return null;
  let best: { file: string; length: number } | null = null;
  for (const file of files) {
    const rel = local(file);
    if (rel === null || !rel.endsWith(".py")) continue;
    for (const module of pythonModules(rel)) {
      const hit =
        testCase.classname === module ||
        testCase.classname.startsWith(`${module}.`) ||
        (testCase.classname === "" && testCase.name === module);
      if (hit && (best === null || module.length > best.length)) best = { file, length: module.length };
    }
  }
  return best?.file ?? null;
}

/** A per-test timeout: vitest's TestTimeoutError, jest's "Exceeded timeout", pytest-timeout's "Failed: Timeout". */
const TIMEOUT =
  /^(?:TestTimeoutError\b|Test timed out in \d|Exceeded timeout of \d|thrown: "Exceeded timeout|Failed: Timeout\b)/;
/** A file the change adds and the base lacks. */
const MISSING_FILE = /\bENOENT\b|\bFileNotFoundError\b/;
/** Code the change adds that the base does not have: a module, an export, an attribute, a parameter. */
const MISSING_API: readonly RegExp[] = [
  /^(?:ImportError|ModuleNotFoundError|NameError)\b/,
  /^AttributeError: (?:module|type object) .* has no attribute\b/,
  /^AttributeError: '[^']+' object has no attribute\b/,
  /^TypeError: .*(?:unexpected keyword argument|takes \d+ positional|missing \d+ required)/,
  /\bis not a (?:function|constructor)\b/,
  /does not provide an export named|Cannot find module|Cannot find package|ERR_MODULE_NOT_FOUND/,
];
/** A failed assertion, by the exception class some runners write in `type`. */
const ASSERTION_TYPES: ReadonlySet<string> = new Set([
  "AssertionError",
  "AssertionError [ERR_ASSERTION]",
  "JestAssertionError",
  "ExpectationFailed",
]);
/** A failed assertion, by the start of the message (pytest's rewritten assert, AssertionError, `pytest.fail`, jest's expect). */
const ASSERTION_MESSAGE = /^(?:assert |AssertionError\b|Failed: |E\s+assert |Error: expect\(|expect\()/;

/** One stack frame's file, as written. */
type Frame = string;

/**
 * The stack frames of a failure text, innermost first: vitest's ` ❯ [name] path:line:col` lines (innermost first),
 * Node's `    at [name (]path:line:col[)]` lines (innermost first), and pytest's `path:line: in name` and `path:line:
 * ExceptionName` lines (outermost first, so they are reversed).
 */
function framesOf(text: string, runner: SwapRunner): Frame[] {
  const frames: Frame[] = [];
  const lines = text.split("\n");
  if (runner === "pytest") {
    for (const line of lines) {
      const match = /^(\S[^:\n]*?):(\d+): (?:in \S+|[A-Za-z_][\w.]*(?:: .*)?)$/.exec(line.trimEnd());
      if (match !== null) frames.push(match[1] as string);
    }
    return frames.reverse();
  }
  for (const line of lines) {
    const vitest = /^\s*❯ (?:\S+ )?(\S+?):\d+:\d+$/.exec(line.trimEnd());
    if (vitest !== null) {
      frames.push(vitest[1] as string);
      continue;
    }
    const node = /^\s+at (?:.*?\()?([^()\s]+?):\d+:\d+\)?$/.exec(line.trimEnd());
    if (node !== null) frames.push((node[1] as string).replace(/^file:\/\//, ""));
  }
  return frames;
}

/** Library or runtime code: installed packages, the interpreter's own files, Node's internals. */
function outsideRepository(path: string): boolean {
  return (
    /(?:^|\/)(?:node_modules|site-packages|dist-packages)\//.test(path) ||
    path.startsWith("node:") ||
    path.startsWith("<") ||
    path.startsWith("../")
  );
}

/**
 * Where an exception came from: `source` when the innermost frame inside the repository is a source file (not a test
 * file, not a support file such as `conftest.py` or a fixture), `elsewhere` when it is a test or support file, `head`
 * when a frame inside the repository is in the head checkout (the base run reached the head's code), and `unknown` when
 * no frame is inside the repository. Frames in installed packages and the runtime are skipped, so an exception a
 * library raises on a bad argument from the repository's source counts as the source's.
 */
function exceptionOrigin(
  text: string,
  runner: SwapRunner,
  roots: SwapTreeRoots,
): "source" | "elsewhere" | "head" | "unknown" {
  for (const raw of framesOf(text, runner)) {
    const path = raw.replace(/\\/g, "/");
    if (path.startsWith("/")) {
      // An installed package of the head checkout (its `node_modules`, a `.venv`'s `site-packages`) is library code,
      // linked into the base tree: skipped like any library frame, never read as the base run reaching the head's code.
      const head = roots.head.find((root) => path.startsWith(`${root}/`));
      if (head !== undefined) {
        if (outsideRepository(path.slice(head.length + 1))) continue;
        return "head";
      }
      if (!roots.base.some((root) => path.startsWith(`${root}/`))) continue;
    }
    const rel = relativeToTree(path, roots);
    if (rel === null || outsideRepository(rel)) continue;
    const repo = roots.prefix === "" ? rel : `${roots.prefix}/${rel}`;
    return isTestFile(repo) || isSwapSupportFile(repo) ? "elsewhere" : "source";
  }
  return "unknown";
}

/**
 * How a case ended on the base, or null for a skipped case (which says nothing and is left out). In order:
 *
 * 1. passed is `passed`;
 * 2. a load error is `cannot-run`: vitest's one case per file whose name is the file's path, a pytest `<error>`
 *    (collection, or setup and teardown of a fixture);
 * 3. a per-test timeout is `indeterminate`;
 * 4. a failed assertion (`type="AssertionError"`, or a message that starts like pytest's `assert`, `AssertionError`,
 *    `Failed:` or jest's `expect(`) is `assertion-failed`: the test ran up to its assertion;
 * 5. a missing file (`ENOENT`, `FileNotFoundError`) or a missing API (an import error, `is not a function`, a missing
 *    attribute or keyword parameter) is `cannot-run`;
 * 6. any other exception is `exception-failed` when it came from a source file of the repository (the innermost frame
 *    inside the base tree is neither a test nor a support file), else `indeterminate`.
 */
export function swapCaseOutcome(
  testCase: JunitCase,
  file: string,
  roots: SwapTreeRoots,
  runner: SwapRunner,
): SwapOutcome | null {
  if (testCase.status === "passed") return "passed";
  if (testCase.status === "skipped") return null;
  const rel = roots.prefix === "" ? file : file.slice(roots.prefix.length + 1);
  if (runner !== "pytest" && testCase.name === rel) return "cannot-run";
  if (testCase.status === "error") return "cannot-run";
  const type = testCase.failureType ?? "";
  const message = (testCase.message ?? "").trimStart();
  const text = testCase.failureText ?? "";
  const head = `${type === "" ? "" : `${type}: `}${message}`;
  if (type === "TestTimeoutError" || TIMEOUT.test(message) || TIMEOUT.test(head)) return "indeterminate";
  if (ASSERTION_TYPES.has(type) || ASSERTION_MESSAGE.test(message)) return "assertion-failed";
  if (MISSING_FILE.test(message) || MISSING_FILE.test(head)) return "cannot-run";
  if (MISSING_API.some((pattern) => pattern.test(head) || pattern.test(message))) return "cannot-run";
  const origin = exceptionOrigin(text === "" ? message : text, runner, roots);
  return origin === "source" ? "exception-failed" : "indeterminate";
}
