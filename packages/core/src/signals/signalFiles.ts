import type { DiffFile } from "../diff/unified.js";
import { configRepoPath } from "../gateInputs.js";
import { sourceLanguage } from "../sourceLanguage.js";
import { isTestFile, keepTestFileText } from "../testFiles.js";
import { byCodeUnit } from "../text.js";
import { holdsExtendCall } from "./alwaysTrue.js";
import { testLanguage } from "./testLines.js";

const WORKFLOWS_DIR = ".github/workflows/";

/** Whether a repo-relative path is a workflow file: `.yml` or `.yaml` directly under `.github/workflows/`. */
export function isWorkflowFile(path: string): boolean {
  if (!path.startsWith(WORKFLOWS_DIR)) return false;
  const name = path.slice(WORKFLOWS_DIR.length);
  return name !== "" && !name.includes("/") && (name.endsWith(".yml") || name.endsWith(".yaml"));
}

const PYTEST_CONFIG_NAMES: ReadonlySet<string> = new Set(["pytest.ini", "pyproject.toml", "setup.cfg", "tox.ini"]);

/**
 * Whether a repo-relative path is a pytest config file: its basename is exactly `pytest.ini`, `pyproject.toml`,
 * `setup.cfg` or `tox.ini`, at the root or nested. The list is this module's own (`testSources.ts` keeps a wider list of test-config names, `conftest.py` and
 * `package.json` included).
 */
export function isPytestConfigFile(path: string): boolean {
  return PYTEST_CONFIG_NAMES.has(path.slice(path.lastIndexOf("/") + 1));
}

/**
 * Whether a repo-relative path is a snapshot file: some directory segment is exactly `__snapshots__`, or the basename
 * ends `.snap` or `.ambr`. Case-sensitive. By name only: it reads no file.
 */
export function isSnapshotFile(path: string): boolean {
  const segments = path.split("/");
  const basename = segments[segments.length - 1] ?? "";
  if (basename.endsWith(".snap") || basename.endsWith(".ambr")) return true;
  return segments.slice(0, -1).includes("__snapshots__");
}

/** Whether a repo-relative path is a `package.json`: its basename is exactly that, at the root or nested. */
export function isPackageJsonFile(path: string): boolean {
  return path.slice(path.lastIndexOf("/") + 1) === "package.json";
}

/**
 * The language of a source file by its extension (`sourceLanguage`): `jsts` for js, jsx, ts, tsx, mjs, cjs, mts and cts,
 * `python` for py, else null. Case-sensitive.
 */
export function coverageSourceLanguage(path: string): "jsts" | "python" | null {
  const language = sourceLanguage(path);
  return language === null ? null : language === "py" ? "python" : "jsts";
}

/**
 * The files whose added and removed line text the diff reader keeps for the test-integrity signals: the test files,
 * the Pharn Guard config in use (`.pharn/ci.yml`, or the path given, when it is inside the repository), the workflow
 * files, every `package.json`, the pytest config files (`pytest.ini`, `pyproject.toml`, `setup.cfg`, `tox.ini`) and the
 * JavaScript, TypeScript and Python source files, each judged by its new and old path. Nothing else keeps text.
 */
export function keepSignalFileText(
  configPath?: string,
  repoRoot?: string,
): (file: { path: string; oldPath: string }) => boolean {
  const config = configRepoPath(configPath, repoRoot);
  return (file) =>
    keepTestFileText(file) ||
    keepsTextByName(file.path) ||
    keepsTextByName(file.oldPath) ||
    (config !== null && (file.path === config || file.oldPath === config));
}

/** One path of `keepSignalFileText` besides the test files and the config: workflow, manifest, pytest config, source. */
function keepsTextByName(path: string): boolean {
  return (
    isWorkflowFile(path) || isPackageJsonFile(path) || isPytestConfigFile(path) || coverageSourceLanguage(path) !== null
  );
}

/** What kind of code file a path is, for the long-line rule and the diff reader's tail scan. */
export type CodeFileKind = { readonly kind: "test" | "source"; readonly language: "jsts" | "python" | "go" };

/**
 * The one classifier of a code file, by path: a test file in a language TI03 reads (JS/TS, Python or Go) is a test
 * file of that language; a JavaScript, TypeScript or Python file that is not a test file is a source file of its
 * language; anything else is null. The long-line rule (`cutFilesRead`) and the tail scan's choice of matcher
 * (`tailScanFor`) both read it, so the two cannot disagree on which file is a code file.
 */
export function codeFileKind(path: string): CodeFileKind | null {
  if (isTestFile(path)) {
    const language = testLanguage(path);
    return language === null ? null : { kind: "test", language };
  }
  const language = coverageSourceLanguage(path);
  return language === null ? null : { kind: "source", language };
}

/**
 * The files whose kept text was cut, past 5000 lines (`textTruncated`) or at a long ADDED line (a long line only on the
 * removed side does not count here), where a signal reads the added lines, so a finding past the cut is not seen: a
 * test file in a language TI03 reads (TI03, TI04; this covers the JavaScript and TypeScript test files TI08, TI16 and
 * TI17 read), a workflow file (TI11), a modified or renamed `package.json` (TI10), a pytest config file (TI08), a
 * JavaScript, TypeScript or Python file that is not a test file (TI13) and the Pharn Guard config in use (TI14). A deleted
 * file has no added lines and TI01 already counts a cut test file, so deleted files are left out; so are files no signal
 * reads past the cut (a large fixture or snapshot under a test directory). Sorted by path.
 *
 * A long added line marks a file (the long-line mark) in four cases, decided by kind, config files first:
 *
 * 1. a code file (`codeFileKind`) one of whose long added lines held a token of its scanner past character 400, or a
 *    token anywhere on the line (the diff reader's tail scan);
 * 2. a code file one of whose long added lines was longer than the scan bound;
 * 3. a command or config file (a workflow, a `package.json` that is not added, a pytest config file, the Pharn Guard config
 *    by new or old path) with `textAddedLineCut`, as before;
 * 4. a JS/TS test file with `textAddedLineCut` whose kept added text holds the matcher-definition call
 *    (`holdsExtendCall`), since a matcher name has no fixed spelling.
 *
 * A code file is also marked when `tailAliasHit` says one of its alias names is among the words of its scanned lines.
 * Cases 1 and 2 are read from the absence of `textAddedTailClean`, so a code file the reader did not scan (no scanner,
 * a `DiffFile` built by hand) keeps the rule of `textAddedLineCut` alone: the fallback fails closed.
 */
export function textCutSignalFiles(
  diff: readonly DiffFile[],
  configPath?: string,
  repoRoot?: string,
  tailAliasHit?: (file: DiffFile) => boolean,
): string[] {
  return cutFilesRead(diff, configPath, repoRoot, true, tailAliasHit);
}

/**
 * The subset of `textCutSignalFiles` that the long-line mark names (the four cases above), which is what changes the
 * text of the message that names them. A file named only for the 5000-line cut is not in it. Sorted by path.
 */
export function lineCutSignalFiles(
  diff: readonly DiffFile[],
  configPath?: string,
  repoRoot?: string,
  tailAliasHit?: (file: DiffFile) => boolean,
): string[] {
  return cutFilesRead(diff, configPath, repoRoot, false, tailAliasHit);
}

/** The paths of the cut files a signal reads past the cut (the rule is written once, here). */
function cutFilesRead(
  diff: readonly DiffFile[],
  configPath: string | undefined,
  repoRoot: string | undefined,
  withTruncated: boolean,
  tailAliasHit: ((file: DiffFile) => boolean) | undefined,
): string[] {
  const config = configRepoPath(configPath, repoRoot);
  const cut = new Set<string>();
  for (const file of diff) {
    if (file.status === "deleted" || file.binary === true) continue;
    const truncated = withTruncated && file.textTruncated === true;
    const lineCut = file.textAddedLineCut === true;
    if (!truncated && !lineCut) continue;
    const { path } = file;
    const commandOrConfig =
      isWorkflowFile(path) ||
      (isPackageJsonFile(path) && file.status !== "added") ||
      isPytestConfigFile(path) ||
      (config !== null && (path === config || file.oldPath === config));
    let lineMark: boolean;
    if (commandOrConfig) {
      lineMark = lineCut;
    } else {
      const code = codeFileKind(path);
      if (code === null) continue;
      lineMark =
        lineCut &&
        (file.textAddedTailClean !== true ||
          (code.kind === "test" && code.language === "jsts" && holdsExtendCall(file)) ||
          tailAliasHit?.(file) === true);
    }
    if (truncated || lineMark) cut.add(path);
  }
  return [...cut].sort(byCodeUnit);
}
