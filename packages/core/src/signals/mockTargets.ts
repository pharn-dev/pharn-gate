import type { DiffFile } from "../diff/unified.js";
import { JS_TS_EXTENSIONS, type JsTsExtension, jsTsFlavor } from "../jsTsExtensions.js";
import { isTestFile } from "../testFiles.js";
import type { TestModuleMock } from "../testIndex/types.js";

const JS_CALLEES: ReadonlySet<string> = new Set(["vi.mock", "vi.doMock", "jest.mock", "jest.doMock"]);
const PYTHON_CALLEES: ReadonlySet<string> = new Set([
  "patch",
  "mock.patch",
  "unittest.mock.patch",
  "mocker.patch",
  "monkeypatch.setattr",
]);

/** The eight extensions of a JavaScript or TypeScript module, in the order candidates are tried: TypeScript, then JavaScript. */
const EXTENSIONS: readonly JsTsExtension[] = [
  ...JS_TS_EXTENSIONS.filter((extension) => jsTsFlavor(extension) === "ts"),
  ...JS_TS_EXTENSIONS.filter((extension) => jsTsFlavor(extension) === "js"),
];
/** Each JavaScript extension's TypeScript spelling (`js`→`ts`, `mjs`→`mts`), by respelling its `j` as a `t`. */
const TS_TWIN: Readonly<Record<string, string>> = Object.fromEntries(
  JS_TS_EXTENSIONS.filter((extension) => jsTsFlavor(extension) === "js").map((extension) => [
    extension,
    extension.replace("j", "t"),
  ]),
);

/**
 * The source files the change adds, modifies or renames: each new path maps to itself, and a renamed file's old path to
 * its new one. A test file is never a source; a deleted file is left out.
 */
export function changedSources(diff: readonly DiffFile[]): Map<string, string> {
  const sources = new Map<string, string>();
  for (const file of diff) {
    if (file.status === "deleted" || isTestFile(file.path)) continue;
    sources.set(file.path, file.path);
    if (file.status === "renamed") sources.set(file.oldPath, file.path);
  }
  return sources;
}

/**
 * `dir` joined with a relative specifier, `.`, `..` and empty segments resolved: a repository-relative path, the empty
 * string for the repository root itself, or null when it climbs out of the root.
 */
function joinRelative(dir: string, specifier: string): string | null {
  const parts = dir === "" ? [] : dir.split("/").filter((s) => s !== "" && s !== ".");
  const resolved: string[] = [];
  for (const part of [...parts, ...specifier.split("/")]) {
    if (part === "" || part === ".") continue;
    if (part === "..") {
      if (resolved.length === 0) return null;
      resolved.pop();
    } else {
      resolved.push(part);
    }
  }
  return resolved.join("/");
}

/** A specifier relative to the importing file: exactly `.` or `..`, or one starting `./` or `../`. */
function isRelativeSpecifier(specifier: string): boolean {
  return specifier === "." || specifier === ".." || specifier.startsWith("./") || specifier.startsWith("../");
}

function extensionOf(path: string): string | null {
  const basename = path.slice(path.lastIndexOf("/") + 1);
  const dot = basename.lastIndexOf(".");
  if (dot <= 0) return null;
  const extension = basename.slice(dot + 1);
  return (EXTENSIONS as readonly string[]).includes(extension) ? extension : null;
}

/**
 * The files a relative specifier may name, in order: the path, its TypeScript twin, or the path with each extension or
 * `/index`. A directory (`directory`, or the repository root, the empty path) names only its `index` with each extension.
 */
function jsCandidates(path: string, directory: boolean): string[] {
  if (directory || path === "") return EXTENSIONS.map((ext) => (path === "" ? `index.${ext}` : `${path}/index.${ext}`));
  const extension = extensionOf(path);
  const candidates = [path];
  if (extension !== null) {
    const twin = TS_TWIN[extension];
    if (twin !== undefined) candidates.push(`${path.slice(0, -extension.length)}${twin}`);
    return candidates;
  }
  for (const ext of EXTENSIONS) candidates.push(`${path}.${ext}`);
  for (const ext of EXTENSIONS) candidates.push(`${path}/index.${ext}`);
  return candidates;
}

/**
 * A relative JavaScript or TypeScript module specifier (exactly `.` or `..`, or one starting `./` or `../`), joined to
 * the directory of `fromPath`, resolved to the first candidate `lookup` knows: the path itself, then, for a path with a
 * JavaScript extension, its TypeScript twin (`./a.js` names `a.ts`); for a path with no JS/TS extension, the path with
 * each extension (TypeScript first), then `/index` with each. A specifier whose last segment is `.`, `..` or empty
 * (`'.'`, `'..'`, `'../'`) names a directory, as Node and TypeScript resolve it, and so does the repository root: only
 * its `index` with each extension (`'.'` in `src/a/x.test.ts` names `src/a/index.ts`; CORE-470). `lookup` maps a
 * candidate to the path to return (or undefined). Bare and alias specifiers, and a specifier that climbs out of the
 * repository root, resolve to null. Text only: no file is read.
 */
export function resolveRelativeModule(
  fromPath: string,
  specifier: string,
  lookup: (candidate: string) => string | undefined,
): string | null {
  if (!isRelativeSpecifier(specifier)) return null;
  const dir = fromPath.slice(0, Math.max(0, fromPath.lastIndexOf("/")));
  const path = joinRelative(dir, specifier);
  if (path === null) return null;
  const last = specifier.slice(specifier.lastIndexOf("/") + 1);
  for (const candidate of jsCandidates(path, last === "" || last === "." || last === "..")) {
    const target = lookup(candidate);
    if (target !== undefined) return target;
  }
  return null;
}

function isIdentifier(part: string): boolean {
  if (part === "") return false;
  for (let i = 0; i < part.length; i++) {
    const code = part.charCodeAt(i);
    const letter = (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 95;
    if (!(letter || (i > 0 && code >= 48 && code <= 57))) return false;
  }
  return true;
}

/** The dotted parts of a Python patch target made of identifiers (at least two), else null. */
function dottedParts(specifier: string): string[] | null {
  const parts = specifier.split(".");
  return parts.length >= 2 && parts.every(isIdentifier) ? parts : null;
}

/**
 * The dotted parts (at least two identifiers) of a Python patch target, for a mock whose callee is one of the five
 * Python patch callees; null for any other callee, a mock with no specifier and a specifier that is not dotted
 * identifiers.
 */
export function pythonPatchParts(mock: Pick<TestModuleMock, "callee" | "specifier">): string[] | null {
  if (mock.specifier === null || !PYTHON_CALLEES.has(mock.callee)) return null;
  return dottedParts(mock.specifier);
}

/**
 * The charge of one step of a search or a lookup, in code units, on top of the code units it reads: a few `Map`
 * operations on a name key, a few array reads by file id, or one binary search over at most `MAX_KEPT_LINES` intervals.
 */
export const STEP_UNITS = 16;

/** One module of the trie of changed paths: its children by part, and per candidate form the id of the file it names. */
interface ModuleNode {
  children: Map<string, ModuleNode>;
  /** The id found for form 0 (`P.py`), 1 (`P/__init__.py`), 2 (`src/P.py`) and 3 (`src/P/__init__.py`), or undefined. */
  forms: [number | undefined, number | undefined, number | undefined, number | undefined];
}

/**
 * The changed files as the module search reads them. Every distinct new path of the changed map has an integer id, in
 * the map's order (`paths[id]` is the path, `idOf` maps it back), so a search and a lookup never hash a path: it is
 * hashed once here, when the index is built. `root` is a trie of module names: a key ending `.py` whose segments before
 * it are all identifiers is recorded at each module node where the candidates `P.py`, `P/__init__.py`, `src/P.py` and
 * `src/P/__init__.py` would build that key, the first id recorded per form. A key with any other segment can never equal
 * a candidate, which is built from identifiers alone.
 */
export interface ChangedFileIndex {
  paths: string[];
  idOf: Map<string, number>;
  root: ModuleNode;
}

function nodeAt(root: ModuleNode, parts: readonly string[]): ModuleNode {
  let node = root;
  for (const part of parts) {
    let child = node.children.get(part);
    if (child === undefined) {
      child = { children: new Map(), forms: [undefined, undefined, undefined, undefined] };
      node.children.set(part, child);
    }
    node = child;
  }
  return node;
}

function record(root: ModuleNode, parts: readonly string[], form: 0 | 1 | 2 | 3, id: number): void {
  const node = nodeAt(root, parts);
  if (node.forms[form] === undefined) node.forms[form] = id;
}

/** The index of the changed files, in one pass over the changed map (each path hashed once, each key split once). */
export function changedFileIndex(changed: ReadonlyMap<string, string>): ChangedFileIndex {
  const paths: string[] = [];
  const idOf = new Map<string, number>();
  const root: ModuleNode = { children: new Map(), forms: [undefined, undefined, undefined, undefined] };
  for (const [key, value] of changed) {
    let id = idOf.get(value);
    if (id === undefined) {
      id = paths.length;
      paths.push(value);
      idOf.set(value, id);
    }
    if (!key.endsWith(".py")) continue;
    const segments = key.slice(0, -3).split("/");
    if (!segments.every(isIdentifier)) continue;
    const last = segments[segments.length - 1];
    const first = segments[0];
    record(root, segments, 0, id);
    if (last === "__init__" && segments.length >= 2) record(root, segments.slice(0, -1), 1, id);
    if (first === "src" && segments.length >= 2) record(root, segments.slice(1), 2, id);
    if (first === "src" && last === "__init__" && segments.length >= 3) record(root, segments.slice(1, -1), 3, id);
  }
  return { paths, idOf, root };
}

/**
 * The changed file the longest module prefix of `parts` names, as its id and the prefix's length `k`, or null; the
 * prefix is searched from `longest` (clamped to `1 … parts.length`) down to `shortest`. It tries the same candidates in
 * the same order as the loop it replaces (the deepest prefix first, then `P.py`, `P/__init__.py`, `src/P.py` and
 * `src/P/__init__.py`), by walking the trie along the parts to depth `longest`, stopping at the first part with no
 * child, and answering the deepest node at a depth from `shortest` on that holds an id. Its cost is one `Map` lookup per
 * part walked: no prefix is joined, no part is read twice and no path is read.
 *
 * With `charge`, `charge(part.length + STEP_UNITS)` is called before each part's lookup, and the marker `"exhausted"`
 * is returned when it refuses; without it the search never gives the marker.
 */
export function resolvePythonModule(
  parts: readonly string[],
  index: ChangedFileIndex,
  longest: number,
  shortest: number,
  charge?: (units: number) => boolean,
): { id: number; k: number } | null | "exhausted" {
  const depth = Math.min(longest, parts.length);
  let node = index.root;
  let found: { id: number; k: number } | null = null;
  for (let i = 0; i < depth; i++) {
    const part = parts[i] as string;
    if (charge !== undefined && !charge(part.length + STEP_UNITS)) return "exhausted";
    const child = node.children.get(part);
    if (child === undefined) break;
    node = child;
    if (i + 1 >= shortest) {
      const id = node.forms[0] ?? node.forms[1] ?? node.forms[2] ?? node.forms[3];
      if (id !== undefined) found = { id, k: i + 1 };
    }
  }
  return found;
}

/**
 * The changed source file a mock replaces, or null. JavaScript and TypeScript: `vi.mock`, `vi.doMock`, `jest.mock` and
 * `jest.doMock` with a relative specifier (`.`, `..`, or one starting `./` or `../`), joined to the directory of
 * `testPath`, resolved to the first candidate in the changed set (`resolveRelativeModule`). Python: `patch`, `mock.patch`, `unittest.mock.patch`, `mocker.patch` and
 * `monkeypatch.setattr` with a dotted name, tried from the longest module prefix down, as `P.py`, `P/__init__.py`,
 * `src/P.py` and `src/P/__init__.py` (`resolvePythonModule`, in work linear in the specifier). Bare and alias specifiers
 * and the `.object` forms resolve to nothing. The result is the new path of the changed entry.
 */
export function resolveMock(
  testPath: string,
  mock: Pick<TestModuleMock, "callee" | "specifier">,
  changed: ReadonlyMap<string, string>,
): string | null {
  const specifier = mock.specifier;
  if (specifier === null) return null;
  if (JS_CALLEES.has(mock.callee)) {
    return resolveRelativeModule(testPath, specifier, (candidate) => changed.get(candidate));
  }
  const parts = pythonPatchParts(mock);
  if (parts === null) return null;
  const index = changedFileIndex(changed);
  const hit = resolvePythonModule(parts, index, parts.length - 1, 1);
  return hit === null || hit === "exhausted" ? null : (index.paths[hit.id] as string);
}
