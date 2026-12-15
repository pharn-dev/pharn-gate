import {
  type PythonIndexRun,
  type PythonSourceFile,
  type PythonTestIndex,
  pythonTestIndexFromRun,
  pythonTestSourceFiles,
  type TestSources,
} from "@pharn-guard/core";
import { indexPythonTests } from "./pythonIndex.js";

/**
 * Runs the Python index over the `.py` test files and, as a second argument only when there are any, the changed Python
 * source files (`changed`), and gives the run. A function of one parameter is a valid indexer: it gets no sources.
 */
export type PythonIndexer = (
  files: readonly PythonSourceFile[],
  changed?: readonly PythonSourceFile[],
) => Promise<PythonIndexRun>;

/** The default indexer: `indexPythonTests` with no deps, never `indexPythonTests` itself (its second parameter is `deps`). */
export const defaultPythonIndexer: PythonIndexer = (files, changed) => indexPythonTests(files, {}, changed ?? []);

/**
 * Indexes the `.py` test files of the test sources (base files, then head files) with one Python run, and gives
 * `check()` the plain-data result, the changed Python source files (`changed`, at HEAD) indexed in the same run. Undefined,
 * and `index` never called, when the sources hold no `.py` test file. `index(testFiles)` is called with one argument when
 * `changed` is empty and `index(testFiles, changed)` otherwise. A failed run is the run's own `{ available: false, … }`;
 * a throw from `index` is Pharn Guard's own failure and rejects this function, so the caller's top-level handler fails the
 * run. The run's `detail` is dropped; nothing is logged here.
 */
export async function indexPythonSources(
  tests: TestSources,
  changed: readonly PythonSourceFile[],
  index: PythonIndexer = defaultPythonIndexer,
): Promise<PythonTestIndex | undefined> {
  const files = pythonTestSourceFiles(tests);
  if (files.length === 0) return undefined;
  const run: PythonIndexRun = changed.length === 0 ? await index(files) : await index(files, changed);
  return pythonTestIndexFromRun(tests, run);
}

/** `indexPythonSources` with no changed source files: the `.py` test files alone. */
export async function indexPythonTestSources(
  sources: TestSources,
  index: PythonIndexer = defaultPythonIndexer,
): Promise<PythonTestIndex | undefined> {
  return indexPythonSources(sources, [], index);
}
