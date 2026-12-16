import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { PythonIndexRun, Report, PythonSourceFile as SourceFile } from "@pharn-guard/core";
import { describe, expect, it } from "vitest";
import { expectValidReport } from "../../core/test/schema.js";

// CORE-104 (R3.8): TESTS_NOT_EXERCISING_CHANGES covers Python. Each case under fixtures/exercise/py-*/ is a diff
// (change.diff), the tracked files at HEAD (files.txt) and the touched test files' text at the merge base and at HEAD
// (base/ and head/, each file stored as <path>.txt). The sources go through the real python3 with node-io's
// indexPythonTestSources and then through check(), as the CLI and the Action run them; there is no skip, so with no
// usable python3 the tests fail. Everything the build changes is loaded inside the test bodies.

const FIXTURES = fileURLToPath(new URL("../../../fixtures/", import.meta.url));
const REPO_ROOT = "/home/runner/work/demo/demo";
const CODE = "TESTS_NOT_EXERCISING_CHANGES";
const UNAVAILABLE = "TEST_INTEGRITY_INDEX_UNAVAILABLE";
const SLOW = 60_000;

interface Case {
  diff: string;
  repoFiles: string[];
  base: SourceFile[];
  head: SourceFile[];
}

function sideFiles(dir: string): SourceFile[] {
  let names: string[];
  try {
    names = readdirSync(dir, { recursive: true, encoding: "utf8" });
  } catch (error) {
    if ((error as { code?: string }).code === "ENOENT") return [];
    throw error;
  }
  return names
    .map((name) => name.split("\\").join("/"))
    .filter((name) => name.endsWith(".txt") && statSync(join(dir, name)).isFile())
    .map((name) => ({ path: name.slice(0, -".txt".length), text: readFileSync(join(dir, name), "utf8") }))
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

function loadCase(name: string): Case {
  const root = `${FIXTURES}exercise/${name}/`;
  return {
    diff: readFileSync(`${root}change.diff`, "utf8"),
    repoFiles: readFileSync(`${root}files.txt`, "utf8").trim().split("\n"),
    base: sideFiles(`${root}base`),
    head: sideFiles(`${root}head`),
  };
}

type Index = (files: readonly SourceFile[]) => Promise<PythonIndexRun>;

/** Indexes the case's Python test sources (with the real python3 unless `index` is given), then runs check(). */
async function runCase(c: Case, index?: Index): Promise<Report> {
  const io = await import("../src/index.js");
  const sources = { base: { files: c.base, dropped: [] }, head: { files: c.head, dropped: [] } };
  const pythonTestIndex = await io.indexPythonTestSources(sources, index);
  if (index === undefined) expect(pythonTestIndex?.available, "the real python3 indexed the tests").toBe(true);
  const { check } = await import("../../core/test/text-coverage.js");
  const report = check({
    version: "0.1.0",
    coverage: { missingFile: "coverage/lcov.info" },
    diff: { text: c.diff },
    repoRoot: REPO_ROOT,
    threshold: null,
    repoFiles: c.repoFiles,
    testSources: sources,
    pythonTestIndex,
  });
  expectValidReport(report);
  return report;
}

const exerciseOf = (report: Report) => report.messages.filter((m) => m.code === CODE);

/** The case with every import line of its head test files replaced by `import json`, which maps to no changed file. */
function withoutSubjectImport(c: Case): Case {
  const strip = (text: string) =>
    text
      .split("\n")
      .map((line) => (/^(?:from|import)\s/.test(line) ? "import json" : line))
      .join("\n");
  return { ...c, head: c.head.map((file) => ({ path: file.path, text: strip(file.text) })) };
}

describe("CORE-104: TESTS_NOT_EXERCISING_CHANGES on Python, must trigger", () => {
  const cases: Array<[string, string]> = [
    ["py-warn-src", "src/pkg/billing.py"],
    ["py-warn-flat", "pkg/billing.py"],
  ];
  for (const [name, path] of cases) {
    it(
      `AC-1: ${name}: a new ${path} that the changed tests import nothing from gives the warning naming it`,
      async () => {
        const report = await runCase(loadCase(name));
        const messages = exerciseOf(report);
        expect(messages).toHaveLength(1);
        expect(messages[0]?.level).toBe("warn");
        expect(messages[0]?.text).toContain(
          `1 of 1 changed source file is not imported by a test file this change adds or modifies: \`${path}\`.`,
        );
        expect(report.testIntegrity.exercise).toEqual({ checked: 1, notExercised: [path] });
      },
      SLOW,
    );
  }
});

describe("CORE-104: TESTS_NOT_EXERCISING_CHANGES on Python, must not trigger", () => {
  const cases: Array<[string, string, string]> = [
    ["py-pass-from-src", "src/pkg/billing.py", "a modified tests/test_billing.py with `from pkg.billing import total`"],
    ["py-pass-from-flat", "pkg/billing.py", "a modified tests/test_billing.py with `from pkg.billing import total`"],
    ["py-pass-import-as-src", "src/pkg/billing.py", "an added tests/test_billing.py with `import pkg.billing as b`"],
    ["py-pass-import-as-flat", "pkg/billing.py", "an added tests/test_billing.py with `import pkg.billing as b`"],
    ["py-pass-relative-src", "src/pkg/billing.py", "an added test beside the module with `from . import billing`"],
    ["py-pass-relative-flat", "pkg/billing.py", "an added test beside the module with `from . import billing`"],
  ];
  for (const [name, path, why] of cases) {
    it(
      `AC-2: ${name}: ${why} exercises ${path}`,
      async () => {
        const c = loadCase(name);
        // Control: the same case whose test imports something else gives the warning for the file.
        const control = await runCase(withoutSubjectImport(c));
        expect(control.testIntegrity.exercise, "control: without the import the file is not exercised").toEqual({
          checked: 1,
          notExercised: [path],
        });
        const report = await runCase(c);
        expect(exerciseOf(report)).toEqual([]);
        expect("exercise" in report.testIntegrity).toBe(false);
      },
      SLOW,
    );
  }
});

describe("CORE-104: without python3 on the runner", () => {
  it(
    "AC-3: gives no tests-exercise message and no new error, and the index-unavailable message is as without the Python source",
    async () => {
      const c = loadCase("py-warn-src");
      // Control: with the real python3 the new source file is reported.
      const control = await runCase(c);
      expect(control.testIntegrity.exercise).toEqual({ checked: 1, notExercised: ["src/pkg/billing.py"] });

      const notFound: Index = async () => ({
        available: false,
        reason: "python-not-found",
        detail: "no Python interpreter found: tried python3, python",
      });
      const report = await runCase(c, notFound);
      expect(exerciseOf(report)).toEqual([]);
      expect("exercise" in report.testIntegrity).toBe(false);

      // The same run without the Python source file in the diff: every message is the same.
      const testOnly = c.diff.slice(c.diff.indexOf("diff --git a/tests/"));
      expect(testOnly.startsWith("diff --git a/tests/test_other.py")).toBe(true);
      const before = await runCase({ ...c, diff: testOnly }, notFound);
      expect(report.messages.filter((m) => m.code === UNAVAILABLE)).toHaveLength(1);
      expect(report.messages.filter((m) => m.code === UNAVAILABLE)).toEqual(
        before.messages.filter((m) => m.code === UNAVAILABLE),
      );
      expect(report.messages.filter((m) => m.level === "error")).toEqual([]);
      expect(report.messages.map((m) => m.code)).toEqual(before.messages.map((m) => m.code));
    },
    SLOW,
  );
});

// CORE-470: a Python module name also resolves under the other roots of its top-level package (a directory that holds
// the package's `__init__.py` while its own parent holds none, as langchain's `libs/*/`) and under the test file's
// pytest base directory (the first directory upward from it that holds no `__init__.py`). The precision corpora's
// Python false blocks of P15 were tests that import their module from such a root.
describe("CORE-470: Python package roots other than the repository root and src/", () => {
  const passes: Array<[string, string, string]> = [
    [
      "py-pass-package-root",
      "libs/core/langchain_core/chat_history.py",
      "a modified libs/core/tests/unit_tests/test_chat_history.py with `from langchain_core.chat_history import …`, and libs/core/langchain_core/__init__.py tracked",
    ],
    [
      "py-pass-basedir",
      ".github/scripts/check_diff.py",
      "a modified .github/scripts/test_check_diff.py with `from check_diff import …` beside it, in a directory with no __init__.py",
    ],
  ];
  for (const [name, path, why] of passes) {
    it(
      `${name}: ${why} exercises ${path}`,
      async () => {
        const c = loadCase(name);
        const control = await runCase(withoutSubjectImport(c));
        expect(control.testIntegrity.exercise, "control: without the import the file is not exercised").toEqual({
          checked: 1,
          notExercised: [path],
        });
        const report = await runCase(c);
        expect(exerciseOf(report)).toEqual([]);
        expect("exercise" in report.testIntegrity).toBe(false);
      },
      SLOW,
    );
  }

  // The second review of #410, finding 1: a package name with several roots maps only to the roots nearest the test.
  it(
    "py-warn-other-root: services/a and services/b each hold an `app` package; services/b's test exercises services/b/app/models.py, never services/a's",
    async () => {
      const report = await runCase(loadCase("py-warn-other-root"));
      expect(exerciseOf(report)).toHaveLength(1);
      expect(report.testIntegrity.exercise).toEqual({
        checked: 2,
        notExercised: ["services/a/app/models.py"],
      });
    },
    SLOW,
  );

  // CodeRabbit on #410: `import sys` loads the interpreter's built-in module, never scripts/sys.py beside the test.
  it(
    "py-warn-builtin-sibling: a test beside scripts/sys.py that imports `sys` does not exercise scripts/sys.py",
    async () => {
      const report = await runCase(loadCase("py-warn-builtin-sibling"));
      expect(exerciseOf(report)).toHaveLength(1);
      expect(report.testIntegrity.exercise).toEqual({ checked: 1, notExercised: ["scripts/sys.py"] });
    },
    SLOW,
  );

  it(
    "py-warn-namespace-root: the same import of a package with no __init__.py (a namespace package) is not resolved under libs/core, and the file is named",
    async () => {
      const report = await runCase(loadCase("py-warn-namespace-root"));
      const messages = exerciseOf(report);
      expect(messages).toHaveLength(1);
      expect(messages[0]?.level).toBe("warn");
      expect(report.testIntegrity.exercise).toEqual({
        checked: 1,
        notExercised: ["libs/core/langchain_core/chat_history.py"],
      });
    },
    SLOW,
  );
});
