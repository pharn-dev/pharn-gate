import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Report, TestSourceFile as SourceFile } from "@pharn-guard/core";
import { describe, expect, it } from "vitest";
import { expectValidReport } from "../../core/test/schema.js";

// CORE-645: the pairs TI06 reads as one exact assertion in a Python test, and everything it does not, through the real
// Python index. A fixture case and an inline shape both go through indexPythonTestSources() and check(). The real
// interpreter runs; with no python3 of 3.9 or newer on PATH every test fails with that reason, and none is skipped.

const FIXTURES = fileURLToPath(new URL("../../../fixtures/", import.meta.url));
const REPO_ROOT = "/home/runner/work/demo/demo";
const PATH = "tests/test_render.py";
const SLOW = 60_000;

/** The python3 on PATH and whether it is 3.9 or newer, decided once while the file loads. */
const PYTHON = (() => {
  const run = spawnSync("python3", ["-c", "import sys; print(sys.version_info >= (3, 9), sys.version.split()[0])"], {
    encoding: "utf8",
    timeout: 10_000,
  });
  const [ok, version] = (run.stdout ?? "").trim().split(" ");
  return { ok: run.status === 0 && ok === "True", version: version ?? "", error: run.error?.message ?? "" };
})();

/** Fails the test, with the reason, when no python3 of 3.9 or newer is on PATH. */
function requirePython(): void {
  if (!PYTHON.ok) {
    throw new Error(
      `this test needs python3 3.9 or newer on PATH and found ${PYTHON.version === "" ? `none (${PYTHON.error || "python3 did not run"})` : `python3 ${PYTHON.version}`}`,
    );
  }
}

interface Case {
  diff: string;
  base: SourceFile[];
  head: SourceFile[];
}

const byPath = (a: SourceFile, b: SourceFile) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);

function sideFiles(dir: string): SourceFile[] {
  return readdirSync(dir, { recursive: true, encoding: "utf8" })
    .map((name) => name.split("\\").join("/"))
    .filter((name) => name.endsWith(".txt") && statSync(join(dir, name)).isFile())
    .map((name) => ({ path: name.slice(0, -".txt".length), text: readFileSync(join(dir, name), "utf8") }))
    .sort(byPath);
}

function loadCase(name: string): Case {
  const root = `${FIXTURES}test-integrity/TI06/${name}/`;
  return {
    diff: readFileSync(`${root}change.diff`, "utf8"),
    base: sideFiles(`${root}base`),
    head: sideFiles(`${root}head`),
  };
}

/** A case written inline: a test file at base and at head, with a diff that modifies it. */
function inline(baseText: string, headText: string): Case {
  const diff = `diff --git a/${PATH} b/${PATH}\nindex 1111111..2222222 100644\n--- a/${PATH}\n+++ b/${PATH}\n@@ -1 +1 @@\n-x\n+y\n`;
  return { diff, base: [{ path: PATH, text: baseText }], head: [{ path: PATH, text: headText }] };
}

/** A one-test Python file whose test body is `lines`, each indented. */
function file(lines: string[]): string {
  return `from render import render_line\n\n\ndef test_render_line_ends_with_one_newline():\n${lines.map((l) => `    ${l}`).join("\n")}\n`;
}

const COUNT = 'assert out.count("\\n") == 1';

async function runCase(c: Case, mode: "warn" | "block"): Promise<Report> {
  const io = await import("../src/index.js");
  const sources = { base: { files: c.base, dropped: [] }, head: { files: c.head, dropped: [] } };
  const pythonTestIndex = await io.indexPythonTestSources(sources);
  expect(pythonTestIndex?.available, "the Python index ran").toBe(true);

  const { check } = await import("../../core/test/text-coverage.js");
  const report = check({
    version: "0.1.0",
    coverage: { text: readFileSync(`${FIXTURES}test-files-deleted/coverage.info`, "utf8"), format: "lcov" },
    diff: { text: c.diff },
    repoRoot: REPO_ROOT,
    threshold: 80,
    repoFiles: [...new Set(c.head.map((f) => f.path))].sort(),
    testSources: sources,
    pythonTestIndex,
    testIntegrityMode: { input: mode },
  });
  expectValidReport(report);
  expect(report.testIntegrity.languages, "the Python file was compared").toEqual(["py"]);
  return report;
}

const ti06 = (report: Report) => report.testIntegrity.signals.filter((s) => String(s.id) === "TI06");

function expectNoTI06(report: Report): void {
  expect(ti06(report)).toEqual([]);
  expect(report.messages.filter((m) => String(m.code) === "TEST_INTEGRITY_TI06")).toEqual([]);
}

function expectOneWarn(report: Report, detail?: string): void {
  const found = ti06(report);
  expect(found).toHaveLength(1);
  expect(found[0]?.severity).toBe("warn");
  if (detail !== undefined) expect(found[0]?.detail).toBe(detail);
}

const WEAKENED = "The test was weakened: assert == → assert not, assert truthy.";

describe("TI06 and the Python endswith and startswith pair, through the real Python index", () => {
  for (const [name, detail] of [
    ["warn-py-endswith-single", "The test was weakened: assert == → assert truthy."],
    ["warn-py-endswith-other-subject", WEAKENED],
    ["warn-py-endswith-not-doubled", WEAKENED],
  ] as const) {
    it(
      `${name} gives exactly one TI06 warn in mode warn`,
      async () => {
        requirePython();
        expectOneWarn(await runCase(loadCase(name), "warn"), detail);
      },
      SLOW,
    );
  }

  for (const name of ["pass-py-range-pair", "pass-py-len-membership"]) {
    for (const mode of ["warn", "block"] as const) {
      it(
        `${name} gives no TI06 in mode ${mode}`,
        async () => {
          requirePython();
          expectNoTI06(await runCase(loadCase(name), mode));
        },
        SLOW,
      );
    }
  }

  for (const [title, lines] of [
    ["an f-prefixed literal", ['assert out.endswith(f"a")', 'assert not out.endswith(f"aa")']],
    ["a call as the subject", ['assert render_line("a").endswith("a")', 'assert not render_line("a").endswith("aa")']],
    ["an empty first literal", ['assert out.endswith("")', 'assert not out.endswith("")']],
    ["endswith with not startswith", ['assert out.endswith("a")', 'assert not out.startswith("aa")']],
  ] as const) {
    it(
      `${title} keeps the TI06 warn`,
      async () => {
        requirePython();
        const c = inline(file(['out = render_line("a")', COUNT]), file(['out = render_line("a")', ...lines]));
        expectOneWarn(await runCase(c, "warn"));
      },
      SLOW,
    );
  }

  it(
    "a pair on both sides with another exact assertion weakened keeps the TI06 warn",
    async () => {
      requirePython();
      const pair = ['assert out.endswith("a")', 'assert not out.endswith("aa")'];
      const c = inline(
        file(['out = render_line("a")', 'assert out == "a"', ...pair]),
        file(['out = render_line("a")', "assert out", ...pair]),
      );
      expectOneWarn(await runCase(c, "warn"), "The test was weakened: assert == → assert truthy.");
    },
    SLOW,
  );

  it(
    "a pair in place of one exact assertion with a second exact assertion weakened keeps the TI06 warn",
    async () => {
      requirePython();
      const c = inline(
        file(['out = render_line("a")', COUNT, 'assert out == "a"']),
        file(['out = render_line("a")', 'assert out.endswith("a")', 'assert not out.endswith("aa")', "assert out"]),
      );
      expectOneWarn(await runCase(c, "warn"), "The test was weakened: assert == → assert truthy.");
    },
    SLOW,
  );

  it(
    "a test whose body runs past 4000 characters reads no pair, so TI06 warns as it did",
    async () => {
      requirePython();
      const padding = Array.from({ length: 500 }, (_, i) => `pad_${i} = ${i}`);
      const pair = ['assert out.endswith("a")', 'assert not out.endswith("aa")'];
      const c = inline(file(['out = render_line("a")', COUNT]), file(['out = render_line("a")', ...pair, ...padding]));
      expect(c.head[0]?.text.length).toBeGreaterThan(4000);
      expectOneWarn(await runCase(c, "warn"), WEAKENED);
    },
    SLOW,
  );

  it(
    "the same pair in a short test gives no TI06, so only the length decides",
    async () => {
      requirePython();
      const pair = ['assert out.endswith("a")', 'assert not out.endswith("aa")'];
      const c = inline(file(['out = render_line("a")', COUNT]), file(['out = render_line("a")', ...pair]));
      expectNoTI06(await runCase(c, "warn"));
    },
    SLOW,
  );
});
