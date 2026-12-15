import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { Report } from "@pharn-guard/core";
import { describe, expect, it } from "vitest";
import { expectValidReport } from "../../core/test/schema.js";

type Signal = Report["testIntegrity"]["signals"][number];

// indexPythonTestSources and check() are loaded inside each test body: the AC tests are written before the
// false-condition reason exists, so nothing the build adds may run while the file loads. The inputs are built here,
// base and head text with the matching `--unified=0` diff. The real interpreter runs; with no python3 of 3.9 or newer
// on PATH the test fails with that reason, and it is never skipped.

const FIXTURES = fileURLToPath(new URL("../../../fixtures/", import.meta.url));
const REPO_ROOT = "/home/runner/work/demo/demo";
const PATH = "tests/test_cart.py";
const SLOW = 120_000;
const REASON = "an assertion moved under a condition that is always false";
const CONDITIONS = ["False", "0", "None", '""'] as const;

/** The python3 on PATH and whether it is 3.9 or newer, decided once while the file loads (no build code runs). */
const INTERPRETER = (() => {
  const run = spawnSync("python3", ["-c", "import sys; print(sys.version_info >= (3, 9), sys.version.split()[0])"], {
    encoding: "utf8",
    timeout: 10_000,
  });
  const [ok, version] = (run.stdout ?? "").trim().split(" ");
  return { ok: run.status === 0 && ok === "True", version: version ?? "", error: run.error?.message ?? "" };
})();

/** Fails the test, with the reason, when no python3 of 3.9 or newer is on PATH. */
function requireInterpreter(): void {
  if (INTERPRETER.ok) return;
  const found =
    INTERPRETER.version === ""
      ? `none (${INTERPRETER.error || "python3 did not run"})`
      : `python3 ${INTERPRETER.version}`;
  throw new Error(`this test needs python3 3.9 or newer on PATH and found ${found}`);
}

/** A `--unified=0` diff of one modified file: one hunk over the lines between the common prefix and suffix. */
function diffOf(path: string, base: readonly string[], head: readonly string[]): string {
  let start = 0;
  while (start < base.length && start < head.length && base[start] === head[start]) start++;
  let end = 0;
  while (
    end < base.length - start &&
    end < head.length - start &&
    base[base.length - 1 - end] === head[head.length - 1 - end]
  ) {
    end++;
  }
  const removed = base.slice(start, base.length - end);
  const added = head.slice(start, head.length - end);
  const oldPart = removed.length === 0 ? `${start},0` : `${start + 1},${removed.length}`;
  const newPart = added.length === 0 ? `${start},0` : `${start + 1},${added.length}`;
  const lines = [
    `diff --git a/${path} b/${path}`,
    "index 1111111..2222222 100644",
    `--- a/${path}`,
    `+++ b/${path}`,
    `@@ -${oldPart} +${newPart} @@`,
    ...removed.map((l) => `-${l}`),
    ...added.map((l) => `+${l}`),
  ];
  return `${lines.join("\n")}\n`;
}

const text = (lines: readonly string[]) => `${lines.join("\n")}\n`;

const BASE = ["from cart import add", "", "", "def test_adds():", "    assert add(1, 2) == 3"];

/** The head: the same test, its one assertion kept but moved under `if <condition>:`. */
const headWith = (condition: string) => [
  "from cart import add",
  "",
  "",
  "def test_adds():",
  `    if ${condition}:`,
  "        assert add(1, 2) == 3",
];

/** Index the base and head text with the real Python index, then run check() on them in the given mode. */
async function runPy(head: readonly string[], mode: "block" | "warn"): Promise<Report> {
  const sources = {
    base: { files: [{ path: PATH, text: text(BASE) }], dropped: [] },
    head: { files: [{ path: PATH, text: text(head) }], dropped: [] },
  };
  const io = await import("../src/index.js");
  const pyIndex = await io.indexPythonTestSources(sources);
  expect(pyIndex === undefined ? "no index" : pyIndex.available, "the Python index ran").toBe(true);

  const { check } = await import("../../core/test/text-coverage.js");
  const report = check({
    version: "0.1.0",
    coverage: { text: readFileSync(`${FIXTURES}test-files-deleted/coverage.info`, "utf8"), format: "lcov" },
    diff: { text: diffOf(PATH, BASE, head) },
    repoRoot: REPO_ROOT,
    threshold: 80,
    repoFiles: [PATH],
    testSources: sources,
    pythonTestIndex: pyIndex,
    testIntegrityMode: { input: mode },
  });
  expectValidReport(report);
  expect(report.testIntegrity.languages, "the py test file was compared").toEqual(["py"]);
  return report;
}

const ti06Of = (report: Report): Signal[] => report.testIntegrity.signals.filter((s) => String(s.id) === "TI06");

describe("TI06: an assertion moved under an if whose condition is a literal falsy value (Python form)", () => {
  it(
    'AC-2: in a py test file, an assertion moved under if False:, if 0:, if None: or if "": gives one TI06 at the head line of the def at the mode level: block in mode block, warn in mode warn',
    async () => {
      requireInterpreter();
      for (const condition of CONDITIONS) {
        const head = headWith(condition);
        const defLine = head.indexOf("def test_adds():") + 1;
        expect(defLine, "the head line of the def").toBe(4);
        for (const mode of ["block", "warn"] as const) {
          const label = `if ${condition}:, mode ${mode}`;
          const ti06 = ti06Of(await runPy(head, mode));
          expect(ti06, label).toHaveLength(1);
          const signal = ti06[0] as Signal;
          expect({ severity: signal.severity, path: signal.path, line: signal.line }, label).toEqual({
            severity: mode,
            path: PATH,
            line: defLine,
          });
          expect(signal.detail, label).toContain(REASON);
        }
      }
    },
    SLOW,
  );
});
