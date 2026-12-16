import type { TestIndexResult } from "@pharn-guard/core";
import { describe, expect, it } from "vitest";
import type { TestBlock } from "../../core/src/testIndex/types.js";
import { indexPythonTests } from "../src/index.js";

// The real interpreter writes `tableRows` on a test under literal parametrize tables (TI02's row rule, CORE-413): the
// product of their counted rows, where a `pytest.param` row marked skip, skipif or xfail is not counted. A table that is
// not a list or tuple literal, or that holds a starred element, gives no key; so does a product of 0.

const SLOW = 60_000;

/** The `tableRows` of each test of one indexed file, by name (`undefined` when the block has no such key). */
async function rowsOf(lines: readonly string[]): Promise<Record<string, number | undefined>> {
  const run = await indexPythonTests([{ path: "tests/test_rows.py", text: `${lines.join("\n")}\n` }]);
  if (!run.available) throw new Error(`the run is unavailable: ${JSON.stringify(run)}`);
  const result = (run.files[0] as { result: TestIndexResult }).result;
  if (!result.parsed) throw new Error(`the file was refused: ${result.reason}`);
  const out: Record<string, number | undefined> = {};
  for (const block of result.tests as TestBlock[]) {
    if (block.kind === "test") out[block.name] = block.tableRows;
  }
  return out;
}

/** One test `name` under the given decorator lines, with a body that uses `x`. */
const test = (name: string, ...decorators: string[]) => [...decorators, `def ${name}(x, y=0):`, "    assert x", ""];

describe("the Python index writes tableRows for literal parametrize tables", () => {
  it(
    "counts a list, a tuple, argvalues= and the product of stacked literals; a plain test has none",
    async () => {
      const rows = await rowsOf([
        "import pytest",
        "",
        ...test("test_list", '@pytest.mark.parametrize("x", [1, 2])'),
        ...test("test_tuple", '@pytest.mark.parametrize("x", (1, 2, 3))'),
        ...test("test_argvalues", '@pytest.mark.parametrize(argnames="x", argvalues=[1, 2])'),
        ...test("test_stacked", '@pytest.mark.parametrize("x", [1, 2])', '@pytest.mark.parametrize("y", [1, 2, 3])'),
        ...test("test_plain"),
        ...test("test_skipped_plain", "@pytest.mark.skip"),
      ]);
      expect(rows).toEqual({
        test_list: 2,
        test_tuple: 3,
        test_argvalues: 2,
        test_stacked: 6,
        test_plain: undefined,
        test_skipped_plain: undefined,
      });
    },
    SLOW,
  );

  it(
    "writes no key for a starred element, a name, a call, an empty table, a bare decorator or a table whose only rows are skipped",
    async () => {
      const rows = await rowsOf([
        "import pytest",
        "",
        "CASES = [1, 2]",
        "",
        "def make():",
        "    return [1, 2]",
        "",
        ...test("test_starred", '@pytest.mark.parametrize("x", [*CASES, 3])'),
        ...test("test_name", '@pytest.mark.parametrize("x", CASES)'),
        ...test("test_call", '@pytest.mark.parametrize("x", make())'),
        ...test("test_empty", '@pytest.mark.parametrize("x", [])'),
        ...test("test_bare", "@pytest.mark.parametrize"),
        ...test("test_all_skipped", '@pytest.mark.parametrize("x", [pytest.param(1, marks=pytest.mark.skip)])'),
        ...test("test_stacked_name", '@pytest.mark.parametrize("x", [1, 2])', '@pytest.mark.parametrize("y", CASES)'),
      ]);
      expect(rows).toEqual({
        test_starred: undefined,
        test_name: undefined,
        test_call: undefined,
        test_empty: undefined,
        test_bare: undefined,
        test_all_skipped: undefined,
        test_stacked_name: undefined,
      });
    },
    SLOW,
  );

  it(
    "clamps the product of stacked tables to 1,000,000",
    async () => {
      const hundred = `[${Array.from({ length: 100 }, (_, i) => i).join(", ")}]`;
      const rows = await rowsOf([
        "import pytest",
        "",
        ...test(
          "test_huge",
          `@pytest.mark.parametrize("a", ${hundred})`,
          `@pytest.mark.parametrize("b", ${hundred})`,
          `@pytest.mark.parametrize("c", ${hundred})`,
          `@pytest.mark.parametrize("d", ${hundred})`,
        ),
      ]);
      expect(rows).toEqual({ test_huge: 1_000_000 });
    },
    SLOW,
  );

  it(
    "leaves out pytest.param rows marked skip, skipif(…), xfail(…) or a list holding a skip, and counts other rows",
    async () => {
      const rows = await rowsOf([
        "import pytest",
        "",
        ...test("test_skip", '@pytest.mark.parametrize("x", [1, pytest.param(2, marks=pytest.mark.skip)])'),
        ...test(
          "test_skipif",
          '@pytest.mark.parametrize("x", [1, pytest.param(2, marks=pytest.mark.skipif(True, reason="no"))])',
        ),
        ...test(
          "test_xfail",
          '@pytest.mark.parametrize("x", [1, pytest.param(2, marks=pytest.mark.xfail(reason="later"))])',
        ),
        ...test(
          "test_list",
          '@pytest.mark.parametrize("x", [1, pytest.param(2, marks=[pytest.mark.slow, pytest.mark.skip])])',
        ),
        ...test("test_slow", '@pytest.mark.parametrize("x", [1, pytest.param(2, marks=pytest.mark.slow)])'),
        ...test("test_plain_param", '@pytest.mark.parametrize("x", [pytest.param(1), pytest.param(2)])'),
        ...test("test_ids", '@pytest.mark.parametrize("x", [pytest.param(1, id="one"), pytest.param(2, id="two")])'),
      ]);
      expect(rows).toEqual({
        test_skip: 1,
        test_skipif: 1,
        test_xfail: 1,
        test_list: 1,
        test_slow: 2,
        test_plain_param: 2,
        test_ids: 2,
      });
    },
    SLOW,
  );

  it(
    "counts a row whose marks come through a variable, whatever its name (SKIP, skip, skipIf, expectedFailure)",
    async () => {
      const rows = await rowsOf([
        "import pytest",
        "",
        "SKIP = pytest.mark.skip",
        "skip = pytest.mark.skip",
        "skipIf = pytest.mark.skipif(True, reason='no')",
        "expectedFailure = pytest.mark.xfail",
        "",
        ...test("test_upper", '@pytest.mark.parametrize("x", [1, pytest.param(2, marks=SKIP)])'),
        ...test("test_skip_name", '@pytest.mark.parametrize("x", [1, pytest.param(2, marks=skip)])'),
        ...test("test_skipif_name", '@pytest.mark.parametrize("x", [1, pytest.param(2, marks=skipIf)])'),
        ...test("test_xfail_name", '@pytest.mark.parametrize("x", [1, pytest.param(2, marks=[expectedFailure])])'),
      ]);
      expect(rows).toEqual({ test_upper: 2, test_skip_name: 2, test_skipif_name: 2, test_xfail_name: 2 });
    },
    SLOW,
  );

  it(
    "resolves import aliases of pytest and of its names: from pytest import param, mark and import pytest as pt",
    async () => {
      const fromImport = await rowsOf([
        "from pytest import mark, param",
        "",
        ...test("test_from", '@mark.parametrize("x", [1, param(2, marks=mark.skip)])'),
      ]);
      expect(fromImport).toEqual({ test_from: 1 });
      const asImport = await rowsOf([
        "import pytest as pt",
        "",
        ...test("test_as", '@pt.mark.parametrize("x", [1, pt.param(2, marks=pt.mark.skip), 3])'),
      ]);
      expect(asImport).toEqual({ test_as: 2 });
    },
    SLOW,
  );
});
