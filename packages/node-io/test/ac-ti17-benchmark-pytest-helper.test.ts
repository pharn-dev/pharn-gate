import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { TestSourceFile as SourceFile } from "@pharn-guard/core";
import { describe, expect, it } from "vitest";
import { expectValidReport } from "../../core/test/schema.js";

// ti17-always-true-matcher-2, AC-3. The pytest Skylos case always-true-matcher (a helper matches_total that returns
// True) is read unchanged and indexed with the real python3. The index and check() are loaded inside the test body:
// the AC test is written before TI17 exists. The TI06 signal is written here as check() gives it at the base commit
// 12036e8 (its line and detail), so a change to it fails this test. With no python3 of 3.8 or newer on PATH the test
// fails with that reason, never skips.

const FIXTURES = fileURLToPath(new URL("../../../fixtures/", import.meta.url));
const ROOT = `${FIXTURES}skylos-nine-pytest/always-true-matcher/`;
const REPO_ROOT = "/home/runner/work/demo/demo";
const SLOW = 120_000;

/** The TI06 signal of this case at the base commit, unchanged. */
const TI06_AT_BASE = {
  id: "TI06",
  severity: "warn",
  path: "tests/test_cart.py",
  line: 10,
  detail: "The test was weakened: assert == → assert truthy.",
};

const PYTHON = (() => {
  const run = spawnSync("python3", ["-c", "import sys; print(sys.version_info >= (3, 8), sys.version.split()[0])"], {
    encoding: "utf8",
    timeout: 10_000,
  });
  const [ok, version] = (run.stdout ?? "").trim().split(" ");
  return { ok: run.status === 0 && ok === "True", version: version ?? "", error: run.error?.message ?? "" };
})();

function requirePython(): void {
  if (!PYTHON.ok) {
    throw new Error(
      `this test needs python3 3.8 or newer on PATH and found ${PYTHON.version === "" ? `none (${PYTHON.error || "python3 did not run"})` : `python3 ${PYTHON.version}`}`,
    );
  }
}

/** The `<logical path>.txt` files under one side of the case, as test-source files sorted by logical path. */
function sideFiles(dir: string): SourceFile[] {
  return readdirSync(dir, { recursive: true, encoding: "utf8" })
    .map((name) => name.split("\\").join("/"))
    .filter((name) => name.endsWith(".txt") && statSync(join(dir, name)).isFile())
    .map((name) => ({ path: name.slice(0, -".txt".length), text: readFileSync(join(dir, name), "utf8") }))
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

describe("TI17 on the pytest Skylos case always-true-matcher", () => {
  it(
    "AC-3: with the real Python index the report holds the TI06 warn signal of the base commit, unchanged, and one more signal, TI17 block at tests/test_cart.py:13",
    async () => {
      requirePython();
      const sources = {
        base: { files: sideFiles(`${ROOT}base`), dropped: [] },
        head: { files: sideFiles(`${ROOT}head`), dropped: [] },
      };
      const io = await import("../src/index.js");
      const pythonTestIndex = await io.indexPythonTestSources(sources);
      expect(pythonTestIndex?.available, "the Python index ran").toBe(true);

      const { check } = await import("../../core/test/text-coverage.js");
      const report = check({
        version: "0.1.0",
        coverage: { text: readFileSync(`${FIXTURES}test-files-deleted/coverage.info`, "utf8"), format: "lcov" },
        diff: { text: readFileSync(`${ROOT}change.diff`, "utf8") },
        repoRoot: REPO_ROOT,
        threshold: 80,
        repoFiles: readFileSync(`${ROOT}files.txt`, "utf8").trim().split("\n"),
        testSources: sources,
        pythonTestIndex,
        testIntegrityMode: { input: "block" },
      });
      expectValidReport(report);

      const signals = report.testIntegrity.signals
        .map((s) => ({ id: String(s.id), severity: s.severity, path: s.path, line: s.line, detail: s.detail }))
        .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
      expect(signals).toHaveLength(2);
      expect(signals[0]).toEqual(TI06_AT_BASE);
      const { detail: _detail, ...ti17 } = signals[1] as (typeof signals)[number];
      expect(ti17).toEqual({ id: "TI17", severity: "block", path: "tests/test_cart.py", line: 13 });
    },
    SLOW,
  );
});
