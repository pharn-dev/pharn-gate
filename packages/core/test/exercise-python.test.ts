import { describe, expect, it } from "vitest";
import { parseUnifiedDiff } from "../src/diff/unified.js";
import * as exercise from "../src/signals/exercise.js";
import { indexTouchedTestFiles } from "../src/signals/testPairs.js";
import { pythonIndexFromRaw } from "../src/testIndex/pythonRaw.js";

// CORE-104 (R3.8): the parts below check() that let TESTS_NOT_EXERCISING_CHANGES cover Python: the mapping of a Python
// module name to the changed source paths it can mean, the optional `imports` field of the raw Python index output,
// and the evidence rule. The end-to-end cases (real python3, fixtures/exercise/py-*) are in
// packages/node-io/test/ac-py-exercise.test.ts.

const none = () => false;
const HUNK = ["@@ -0,0 +1 @@", "+X = 1"];
const added = (path: string) => [
  `diff --git a/${path} b/${path}`,
  "new file mode 100644",
  "index 0000000..2222222",
  "--- /dev/null",
  `+++ b/${path}`,
  ...HUNK,
];
const diffOf = (...entries: string[][]) => parseUnifiedDiff(`${entries.flat().join("\n")}\n`);

describe("pythonModulePaths: a module name to the paths it can mean", () => {
  it("AC-4: maps an absolute name to the .py file and the package __init__.py at the root and under src/, and a relative name from the test's directory", () => {
    const map = exercise.pythonModulePaths;
    expect(map("tests/test_billing.py", "pkg.billing")).toEqual([
      "pkg/billing.py",
      "pkg/billing/__init__.py",
      "src/pkg/billing.py",
      "src/pkg/billing/__init__.py",
    ]);
    expect(map("tests/test_billing.py", "billing")).toEqual([
      "billing.py",
      "billing/__init__.py",
      "src/billing.py",
      "src/billing/__init__.py",
    ]);
    // One dot is the test's own directory; each extra dot one level up.
    expect(map("src/pkg/test_billing.py", ".billing")).toEqual(["src/pkg/billing.py", "src/pkg/billing/__init__.py"]);
    expect(map("src/pkg/tests/test_billing.py", "..billing")).toEqual([
      "src/pkg/billing.py",
      "src/pkg/billing/__init__.py",
    ]);
    expect(map("src/pkg/tests/test_billing.py", "..sub.mod.x")).toEqual([
      "src/pkg/sub/mod/x.py",
      "src/pkg/sub/mod/x/__init__.py",
    ]);
    expect(map("test_billing.py", ".billing"), "a test at the root").toEqual(["billing.py", "billing/__init__.py"]);
    expect(map("a/test_x.py", "..billing"), "up to the root, not above it").toEqual([
      "billing.py",
      "billing/__init__.py",
    ]);
    // A name that climbs above the root resolves to nothing.
    expect(map("test_billing.py", "..billing")).toEqual([]);
    expect(map("a/test_x.py", "...billing")).toEqual([]);
    expect(map("a/b/test_x.py", "....pkg")).toEqual([]);
    // A malformed name (never written by the index, refused here all the same) resolves to nothing.
    for (const name of ["", "a..b", "a.", "a/b", "a\\b"]) expect(map("tests/test_x.py", name), name).toEqual([]);
  });
});

describe("CORE-470: Python package roots and the pytest base directory", () => {
  const layout = exercise.pythonPackageLayout([
    "libs/core/langchain_core/__init__.py",
    "libs/core/langchain_core/utils/__init__.py",
    "libs/core/langchain_core/utils/json.py",
    "libs/core/tests/__init__.py",
    "libs/core/tests/unit_tests/__init__.py",
    "libs/core/tests/unit_tests/test_json.py",
    "libs/partners/openai/langchain_openai/__init__.py",
    "pydantic-core/python/pydantic_core/__init__.py",
    "pydantic/__init__.py",
    "src/pkg/__init__.py",
    "__init__.py",
    "scripts/check.py",
  ]);

  it("pythonPackageLayout: each directory with an __init__.py, and the roots of each top-level package by name", () => {
    expect([...layout.packages].sort()).toEqual([
      "libs/core/langchain_core",
      "libs/core/langchain_core/utils",
      "libs/core/tests",
      "libs/core/tests/unit_tests",
      "libs/partners/openai/langchain_openai",
      "pydantic",
      "pydantic-core/python/pydantic_core",
      "src/pkg",
    ]);
    expect(Object.fromEntries([...layout.roots].sort(([a], [b]) => (a < b ? -1 : 1)))).toEqual({
      langchain_core: ["libs/core"],
      langchain_openai: ["libs/partners/openai"],
      pkg: ["src"],
      pydantic: [""],
      pydantic_core: ["pydantic-core/python"],
      tests: ["libs/core"],
    });
    expect(layout.roots.has("utils"), "a subpackage is no top-level package").toBe(false);
    expect(layout.roots.has("unit_tests"), "nor is a package inside a package").toBe(false);
  });

  it("pythonModulePaths with a layout: the root and src/ first, then the package's other roots, then the test's pytest base directory", () => {
    const map = exercise.pythonModulePaths;
    // tests/ and unit_tests/ hold an __init__.py, so the base directory climbs to libs/core.
    expect(map("libs/core/tests/unit_tests/test_json.py", "langchain_core.utils.json", layout)).toEqual([
      "langchain_core/utils/json.py",
      "langchain_core/utils/json/__init__.py",
      "src/langchain_core/utils/json.py",
      "src/langchain_core/utils/json/__init__.py",
      "libs/core/langchain_core/utils/json.py",
      "libs/core/langchain_core/utils/json/__init__.py",
    ]);
    // A root test imports a package that lives under pydantic-core/python; its own base directory is tests/.
    expect(map("tests/test_x.py", "pydantic_core", layout)).toEqual([
      "pydantic_core.py",
      "pydantic_core/__init__.py",
      "src/pydantic_core.py",
      "src/pydantic_core/__init__.py",
      "pydantic-core/python/pydantic_core.py",
      "pydantic-core/python/pydantic_core/__init__.py",
      "tests/pydantic_core.py",
      "tests/pydantic_core/__init__.py",
    ]);
    // A module beside a test in a directory with no __init__.py.
    expect(map(".github/scripts/test_check_diff.py", "check_diff", layout)).toEqual([
      "check_diff.py",
      "check_diff/__init__.py",
      "src/check_diff.py",
      "src/check_diff/__init__.py",
      ".github/scripts/check_diff.py",
      ".github/scripts/check_diff/__init__.py",
    ]);
    // A root or base directory already tried is not tried twice; a test at the root has the root as its base.
    expect(map("test_x.py", "pydantic.mypy", layout)).toEqual([
      "pydantic/mypy.py",
      "pydantic/mypy/__init__.py",
      "src/pydantic/mypy.py",
      "src/pydantic/mypy/__init__.py",
    ]);
    expect(map("src/pkg/test_x.py", "pkg.a", layout), "src/pkg holds an __init__.py: the base is src").toEqual([
      "pkg/a.py",
      "pkg/a/__init__.py",
      "src/pkg/a.py",
      "src/pkg/a/__init__.py",
    ]);
    // A relative name is unchanged by the layout, and a malformed name still resolves to nothing.
    expect(map("libs/core/tests/unit_tests/test_json.py", ".helpers", layout)).toEqual([
      "libs/core/tests/unit_tests/helpers.py",
      "libs/core/tests/unit_tests/helpers/__init__.py",
    ]);
    for (const name of ["", "a..b", "a.", "a/b"]) expect(map("tests/test_x.py", name, layout), name).toEqual([]);
  });

  it("a package name under several roots maps only to the roots nearest the test file, all of them when they tie", () => {
    const services = exercise.pythonPackageLayout([
      "services/a/app/__init__.py",
      "services/b/app/__init__.py",
      "services/b/sub/app/__init__.py",
    ]);
    // The package roots only: the test's own base directory (services/b/tests here) is a candidate of its own.
    const map = (test: string) =>
      exercise
        .pythonModulePaths(test, "app.models", services)
        .filter((path) => path.startsWith("services/") && !path.includes("/tests/"));
    expect(map("services/b/tests/test_models.py"), "services/b holds the test; services/b/sub does not").toEqual([
      "services/b/app/models.py",
      "services/b/app/models/__init__.py",
    ]);
    expect(map("services/b/sub/tests/test_models.py"), "of the two roots that hold the test, the deeper").toEqual([
      "services/b/sub/app/models.py",
      "services/b/sub/app/models/__init__.py",
    ]);
    expect(map("services/c/tests/test_models.py"), "none holds the test: the most shared directories, tied").toEqual([
      "services/a/app/models.py",
      "services/a/app/models/__init__.py",
      "services/b/app/models.py",
      "services/b/app/models/__init__.py",
      "services/b/sub/app/models.py",
      "services/b/sub/app/models/__init__.py",
    ]);
    expect(map("tests/test_models.py"), "a root test is as near to every copy").toEqual([
      "services/a/app/models.py",
      "services/a/app/models/__init__.py",
      "services/b/app/models.py",
      "services/b/app/models/__init__.py",
      "services/b/sub/app/models.py",
      "services/b/sub/app/models/__init__.py",
    ]);
  });

  it("200,000 tied roots of one package name do not overflow the engine's argument limit (CodeRabbit on #410)", () => {
    const many = exercise.pythonPackageLayout(
      Array.from({ length: 200_000 }, (_, i) => `packages/p${String(i).padStart(6, "0")}/common/__init__.py`),
    );
    const paths = exercise.pythonModulePaths("test_x.py", "common.x", many);
    expect(paths).toHaveLength(2 * (2 + 200_000));
    expect(paths.at(-2)).toBe("packages/p199999/common/x.py");
  });

  it("a module built into the interpreter maps to no file, at any root or beside the test (CodeRabbit on #410)", () => {
    const map = exercise.pythonModulePaths;
    const scripts = exercise.pythonPackageLayout(["scripts/check_diff.py", "scripts/sys.py"]);
    for (const name of ["sys", "sys.flags", "time", "gc", "builtins", "_thread", "itertools.chain"]) {
      expect(map("scripts/test_x.py", name, scripts), name).toEqual([]);
      expect(map("scripts/test_x.py", name), `${name}, without a layout`).toEqual([]);
    }
    expect(map("scripts/test_x.py", "check_diff", scripts), "control: a sibling module that is not built in").toContain(
      "scripts/check_diff.py",
    );
    expect(map("scripts/test_x.py", "sysconfig", scripts), "a name that only starts like one").toContain(
      "scripts/sysconfig.py",
    );
    expect(map("scripts/test_x.py", ".sys", scripts), "a relative name is a file of the package").toEqual([
      "scripts/sys.py",
      "scripts/sys/__init__.py",
    ]);
  });

  it("detectUnexercisedChanges counts a Python test's import under a package root it maps to, and not one under no root", () => {
    const test = "libs/core/tests/unit_tests/test_json.py";
    const diff = diffOf(added("libs/core/langchain_core/utils/json.py"), added(test));
    const touched = indexTouchedTestFiles(
      diff,
      { base: { files: [], dropped: [] }, head: { files: [{ path: test, text: "" }], dropped: [] } },
      {
        available: true,
        base: [],
        head: [
          {
            path: test,
            result: {
              parsed: true,
              syntaxErrors: 0,
              tests: [
                {
                  kind: "test",
                  name: "test_json",
                  nameDynamic: false,
                  path: ["test_json"],
                  line: 1,
                  endLine: 2,
                  modifiers: [],
                  body: "",
                  bodyHash: "0",
                  assertionCount: 1,
                  assertions: [],
                  guards: [],
                },
              ],
              mocks: [],
            },
            imports: ["langchain_core.utils.json"],
          },
        ],
      } as never,
    );
    const tracked = ["libs/core/langchain_core/__init__.py", "libs/core/langchain_core/utils/__init__.py"];
    expect(exercise.detectUnexercisedChanges(diff, touched, tracked, none)).toEqual({ checked: 1, notExercised: [] });
    expect(
      exercise.detectUnexercisedChanges(diff, touched, [], none),
      "control: no __init__.py tracked, so libs/core is no root and the test's base directory is unit_tests",
    ).toEqual({ checked: 1, notExercised: ["libs/core/langchain_core/utils/json.py"] });
  });
});

describe("the raw Python index output: the optional imports field", () => {
  const entry = (extra: Record<string, unknown>) =>
    JSON.stringify([{ id: 0, parsed: true, normalized: "", tests: [], mocks: [], ...extra }]);

  it("AC-5: is mapped beside each result when present, and absent otherwise; a wrong one is bad-output", () => {
    // Either result read through one view, so the expects below need no narrowing.
    const mapped: { available: boolean; results?: unknown; imports?: unknown } = pythonIndexFromRaw(
      entry({ imports: ["pkg.billing", ".sibling"] }),
      1,
    );
    expect(mapped.available).toBe(true);
    expect(mapped.results).toEqual([{ parsed: true, syntaxErrors: 0, tests: [], mocks: [] }]);
    expect(mapped.imports).toEqual([["pkg.billing", ".sibling"]]);
    const without: { available: boolean; imports?: unknown } = pythonIndexFromRaw(entry({}), 1);
    expect(without.imports).toEqual([undefined]);

    const cases: Array<[unknown, string]> = [
      ["pkg", "imports is not an array"],
      [[1], "import is not a string"],
      [[""], "import is empty"],
      [["a".repeat(501)], "import is longer than 500"],
      [Array.from({ length: 1001 }, (_, i) => `m${i}`), "imports is longer than 1000"],
    ];
    for (const [imports, detail] of cases) {
      expect(pythonIndexFromRaw(entry({ imports }), 1), detail).toEqual({
        available: false,
        reason: "bad-output",
        detail: `entry 0: ${detail}`,
      });
    }
    expect(pythonIndexFromRaw(entry({ imports: ["a".repeat(500)] }), 1).available, "500 characters is kept").toBe(true);
    expect(
      pythonIndexFromRaw(JSON.stringify([{ id: 0, parsed: false, reason: "too-deep", imports: [] }]), 1).available,
      "a refused entry carries no imports",
    ).toBe(false);
  });
});

describe("detectUnexercisedChanges on Python", () => {
  const py = (path: string, text: string) => ({ path, text });
  const sources = (head: Array<{ path: string; text: string }>) => ({
    base: { files: [], dropped: [] },
    head: { files: head, dropped: [] },
  });
  const testText = "import pkg.billing\n\ndef test_total():\n    assert pkg.billing.X == 1\n";
  const pythonIndex = (imports: string[] | undefined, assertionCount = 1) => ({
    available: true as const,
    base: [],
    head: [
      {
        path: "tests/test_billing.py",
        result: {
          parsed: true as const,
          syntaxErrors: 0,
          tests: [
            {
              kind: "test" as const,
              name: "test_total",
              nameDynamic: false,
              path: ["test_total"],
              line: 3,
              endLine: 4,
              modifiers: [],
              body: "",
              bodyHash: "0",
              assertionCount,
              assertions: [],
              guards: [],
            },
          ],
          mocks: [],
        },
        ...(imports === undefined ? {} : { imports }),
      },
    ],
  });

  it("AC-6: a Python test file's imports exercise the Python source they map to; a JS/TS import of a .py path does not; with python false Python sources are not asked", () => {
    const diff = diffOf(added("src/pkg/billing.py"), added("tests/test_billing.py"));
    const touched = (imports: string[] | undefined, assertions = 1) =>
      indexTouchedTestFiles(
        diff,
        sources([py("tests/test_billing.py", testText)]),
        pythonIndex(imports, assertions) as never,
      );
    const detect = exercise.detectUnexercisedChanges;
    // Control: a test that imports another module leaves the source not exercised.
    expect(detect(diff, touched(["pkg.other"]), [], none)).toEqual({
      checked: 1,
      notExercised: ["src/pkg/billing.py"],
    });
    expect(detect(diff, touched(["pkg.billing"]), [], none)).toEqual({ checked: 1, notExercised: [] });
    expect(detect(diff, touched([".billing"]), [], none), "a relative name from tests/ means tests/billing.py").toEqual(
      {
        checked: 1,
        notExercised: ["src/pkg/billing.py"],
      },
    );
    expect(detect(diff, touched(["pkg.billing"], 0), [], none), "a test file with no assertion").toEqual({
      checked: 1,
      notExercised: ["src/pkg/billing.py"],
    });
    expect(detect(diff, touched(undefined), [], none), "a file that imports nothing").toEqual({
      checked: 1,
      notExercised: ["src/pkg/billing.py"],
    });
    expect(detect(diff, touched(["pkg.billing"]), [], none, false), "python false").toBeNull();
    expect(exercise.exerciseCandidates(diff, none, false)).toEqual([]);
    expect(exercise.exerciseCandidates(diff, none)).toEqual(["src/pkg/billing.py"]);

    // A JS/TS test that names the .py file gives no evidence for it.
    const jsDiff = diffOf(added("src/pkg/billing.py"), added("src/pkg/billing.test.ts"));
    const jsText = 'import "./billing.py";\nit("b", () => {\n  expect(1).toBe(1);\n});\n';
    const jsTouched = indexTouchedTestFiles(
      jsDiff,
      sources([{ path: "src/pkg/billing.test.ts", text: jsText }]),
      undefined,
    );
    expect(detect(jsDiff, jsTouched, ["src/pkg/billing.py"], none)).toEqual({
      checked: 1,
      notExercised: ["src/pkg/billing.py"],
    });
  });
});
