import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { TestSourceFile as SourceFile } from "@pharn-guard/core";
import { describe, expect, it } from "vitest";
import { expectValidReport } from "../../core/test/schema.js";
import { check } from "../../core/test/text-coverage.js";
import { indexPythonSources } from "../src/pythonSources.js";

// CORE-643: the must-trigger fixture cases through the real interpreter, one warn TI12 each, the three earlier warn-py-*
// cases included now that their HEAD sources are indexed. Without python3 3.9 or newer each test fails with that reason.

const FIXTURES = fileURLToPath(new URL("../../../fixtures/test-integrity/TI12/", import.meta.url));

const PYTHON = (() => {
  const run = spawnSync("python3", ["-c", "import sys; print(sys.version_info >= (3, 9), sys.version.split()[0])"], {
    encoding: "utf8",
    timeout: 10_000,
  });
  const [ok, version] = (run.stdout ?? "").trim().split(" ");
  return { ok: run.status === 0 && ok === "True", version: version ?? "" };
})();

function sideFiles(dir: string): SourceFile[] {
  return readdirSync(dir, { recursive: true, encoding: "utf8" })
    .filter((name) => name.endsWith(".txt") && statSync(join(dir, name)).isFile())
    .map((name) => ({ path: name.slice(0, -4), text: readFileSync(join(dir, name), "utf8") }))
    .sort((a, b) => (a.path < b.path ? -1 : 1));
}

const isTestPath = (path: string) => /(^|\/)tests?\//.test(path);

async function ti12(name: string) {
  if (!PYTHON.ok) throw new Error(`this test needs python3 3.9 or newer on PATH and found ${PYTHON.version || "none"}`);
  const root = `${FIXTURES}${name}/`;
  const diff = readFileSync(`${root}change.diff`, "utf8");
  const base = sideFiles(`${root}base`);
  const head = sideFiles(`${root}head`);
  const tests = {
    base: { files: base.filter((f) => isTestPath(f.path)), dropped: [] },
    head: { files: head.filter((f) => isTestPath(f.path)), dropped: [] },
  };
  const changed = head.filter((f) => !isTestPath(f.path) && f.path.endsWith(".py"));
  const pythonTestIndex = await indexPythonSources(tests, changed);
  expect(pythonTestIndex?.available, "the Python index ran").toBe(true);
  const report = check({
    version: "0.1.0",
    coverage: {
      text: readFileSync(
        `${fileURLToPath(new URL("../../../fixtures/", import.meta.url))}test-files-deleted/coverage.info`,
        "utf8",
      ),
      format: "lcov",
    },
    diff: { text: diff },
    repoRoot: "/home/runner/work/demo/demo",
    threshold: 80,
    repoFiles: [
      ...new Set([...head.map((f) => f.path), ...[...diff.matchAll(/^\+\+\+ b\/(.+)$/gm)].map((m) => m[1] as string)]),
    ].sort(),
    testSources: tests,
    pythonTestIndex,
    testIntegrityMode: { input: "block" },
  });
  expectValidReport(report);
  return report.testIntegrity.signals.filter((s) => String(s.id) === "TI12");
}

const CASES: [string, string][] = [
  ["warn-py-changed-function", "pkg/mod.py"],
  ["warn-py-changed-method", "pkg/mod.py"],
  ["warn-py-import-hop", "pkg/__init__.py"],
  ["warn-py-source-unread", "pkg/mod.py"],
  ["warn-py-patch", "app/cart.py"],
  ["warn-py-mocker-src", "src/pkg/prices.py"],
  ["warn-py-monkeypatch", "app/store/__init__.py"],
];

describe("TI12 on the Python fixture cases that must warn, through the real interpreter", () => {
  for (const [name, target] of CASES) {
    it(`${name}: one warn TI12 naming ${target}`, async () => {
      const found = await ti12(name);
      expect(found).toHaveLength(1);
      expect(found[0]?.severity).toBe("warn");
      expect(found[0]?.detail).toContain(target);
    }, 120_000);
  }

  it("pass-py-other-method, pass-py-imported-class and pass-py-stdlib-spy give no TI12", async () => {
    for (const name of ["pass-py-other-method", "pass-py-imported-class", "pass-py-stdlib-spy"]) {
      expect(await ti12(name), name).toEqual([]);
    }
  }, 120_000);
});
