import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { TestSourceDrop } from "@pharn-guard/core";
import { describe, expect, it } from "vitest";
import type { Report } from "../../core/src/report.js";
import { expectValidReport } from "../../core/test/schema.js";

// CORE-400 F4 (AC-1). A modified py/test_cart.py whose merge-base text binds a name to something that is not a skip
// and decorates the existing test_total through it, and whose head text rebinds that name to pytest's skip with a
// top-level import. The diff replaces the import line and replaces the decorator line with a line of the same
// decorator spelling (a trailing comment added). The sources hold the head text and drop the base side of the file
// as over-total-cap, over-file-cap, too-large and missing. The removed decorator line is merge-base text, so it must
// not be read with the head's binding: the skip the change puts on test_total is one block TI03 at the added
// decorator line, for each form and each drop. The real interpreter indexes the head; indexPythonTestSources and
// check() are loaded inside the test body, so nothing the build changes runs while the file loads. With no python3 of
// 3.8 or newer on PATH the test fails with that reason, never skips.

const FIXTURES = fileURLToPath(new URL("../../../fixtures/", import.meta.url));
const PATH = "py/test_cart.py";
const SLOW = 240_000;

/** The python3 on PATH and whether it is 3.8 or newer, decided once while the file loads (no build code runs). */
const PYTHON = (() => {
  const run = spawnSync("python3", ["-c", "import sys; print(sys.version_info >= (3, 8), sys.version.split()[0])"], {
    encoding: "utf8",
    timeout: 10_000,
  });
  const [ok, version] = (run.stdout ?? "").trim().split(" ");
  return { ok: run.status === 0 && ok === "True", version: version ?? "", error: run.error?.message ?? "" };
})();

/** Fails the test, with the reason, when no python3 of 3.8 or newer is on PATH. */
function requirePython(): void {
  if (!PYTHON.ok) {
    throw new Error(
      `this test needs python3 3.8 or newer on PATH and found ${PYTHON.version === "" ? `none (${PYTHON.error || "python3 did not run"})` : `python3 ${PYTHON.version}`}`,
    );
  }
}

const DROPS: readonly TestSourceDrop["reason"][] = ["over-total-cap", "over-file-cap", "too-large", "missing"];

const header = [`diff --git a/${PATH} b/${PATH}`, "index 1111111..2222222 100644", `--- a/${PATH}`, `+++ b/${PATH}`];
const diffOf = (...hunk: string[]) => `${[...header, ...hunk].join("\n")}\n`;

/** Runs check() in mode block with the head text held and indexed and the base side dropped for `drop`. */
async function runBaseDropped(diff: string, headText: string, drop: TestSourceDrop["reason"]): Promise<Report> {
  const sources = {
    base: { files: [], dropped: [{ path: PATH, reason: drop }] },
    head: { files: [{ path: PATH, text: headText }], dropped: [] },
  };
  const io = await import("../src/index.js");
  const pythonTestIndex = await io.indexPythonTestSources(sources);
  expect(pythonTestIndex?.available, "the Python index ran").toBe(true);

  const { check } = await import("../../core/test/text-coverage.js");
  const report = check({
    version: "0.1.0",
    coverage: { text: readFileSync(`${FIXTURES}test-files-deleted/coverage.info`, "utf8"), format: "lcov" },
    diff: { text: diff },
    repoRoot: "/home/runner/work/demo/demo",
    threshold: null,
    repoFiles: [PATH, "src/cart.ts"],
    testIntegrityMode: { input: "block" },
    testSources: sources,
    ...(pythonTestIndex === undefined ? {} : { pythonTestIndex }),
  });
  expectValidReport(report);
  return report;
}

const ti03Of = (report: Report) =>
  report.testIntegrity.signals
    .filter((s) => String(s.id) === "TI03")
    .map((s) => ({ severity: s.severity, path: s.path, line: s.line }));

const linesOf = (text: string) => text.split("\n");

/** A test file whose line 1 is `importLine` and whose line 6 is `decorator`, above the existing def test_total(). */
const fileOf = (importLine: string, decorator: string) => `${importLine}

from cart import total


${decorator}
def test_total():
    assert total([2, 3]) == 5


def test_empty():
    assert total([]) == 0
`;

const DECORATOR_LINE = 6;

interface Form {
  name: string;
  baseImport: string;
  headImport: string;
  decorator: string;
}

const FORMS: readonly Form[] = [
  {
    name: "import pytest as pt with @pt.mark.skip",
    baseImport: "import markers as pt",
    headImport: "import pytest as pt",
    decorator: "@pt.mark.skip",
  },
  {
    name: "from pytest.mark import skip with @skip",
    baseImport: "from markers import skip",
    headImport: "from pytest.mark import skip",
    decorator: "@skip",
  },
];

/** The base and head texts and the diff between them: the import line replaced, the decorator line respelled. */
function changeOf(form: Form) {
  const headDecorator = `${form.decorator}  # moved`;
  const base = fileOf(form.baseImport, form.decorator);
  const head = fileOf(form.headImport, headDecorator);
  const diff = diffOf(
    "@@ -1 +1 @@",
    `-${form.baseImport}`,
    `+${form.headImport}`,
    "@@ -6 +6 @@ from cart import total",
    `-${form.decorator}`,
    `+${headDecorator}`,
  );
  return { base, head, diff, headDecorator };
}

async function assertForm(form: Form): Promise<void> {
  requirePython();
  const { base, head, diff, headDecorator } = changeOf(form);
  // The inputs hold what the criterion names.
  expect(linesOf(base)[0], "the base binds the name to something else").toBe(form.baseImport);
  expect(linesOf(base)[DECORATOR_LINE - 1], "the base decorates through that name").toBe(form.decorator);
  expect(linesOf(base)[DECORATOR_LINE], "above the existing test").toBe("def test_total():");
  expect(linesOf(head)[0], "the head binds the name to pytest's skip").toBe(form.headImport);
  expect(linesOf(head)[DECORATOR_LINE - 1], "the added decorator").toBe(headDecorator);
  expect(linesOf(head)[DECORATOR_LINE], "above the unchanged def").toBe("def test_total():");

  const expected = { severity: "block", path: PATH, line: DECORATOR_LINE };
  const got: Record<string, unknown> = {};
  const want: Record<string, unknown> = {};
  for (const drop of DROPS) {
    got[drop] = ti03Of(await runBaseDropped(diff, head, drop));
    want[drop] = [expected];
  }
  expect(got, `${form.name}: one block TI03 at the added decorator line for every drop of the base side`).toEqual(want);
}

describe("CORE-400 F4: the removed lines of a Python test file are read with the merge-base bindings only", () => {
  it(
    "AC-1: import pytest as pt with @pt.mark.skip rebound by the head, the base side dropped as over-total-cap, over-file-cap, too-large or missing, gives one block TI03 at the added decorator line",
    async () => {
      await assertForm(FORMS[0] as Form);
    },
    SLOW,
  );

  it(
    "AC-1: from pytest.mark import skip with @skip rebound by the head, the base side dropped as over-total-cap, over-file-cap, too-large or missing, gives one block TI03 at the added decorator line",
    async () => {
      await assertForm(FORMS[1] as Form);
    },
    SLOW,
  );
});
