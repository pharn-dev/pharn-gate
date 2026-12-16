import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { TestSourceDrop } from "@pharn-guard/core";
import { describe, expect, it } from "vitest";
import type { Report } from "../../core/src/report.js";
import { expectValidReport } from "../../core/test/schema.js";

// CORE-400 F4. The six fixture cases under fixtures/test-integrity/TI03/ that pin the base-side alias rule, run with
// the real Python index. With both sides held and indexed each case gives the outcome its name prefix says; with the
// base side dropped (over-total-cap, over-file-cap, too-large, missing) the three must-trigger cases still give their
// one TI03 at the added decorator line, because the removed decorator line is merge-base text and is never read with
// the head's bindings. indexPythonTestSources and check() are loaded inside the test body, so nothing the build changes
// runs while the file loads. With no python3 of 3.8 or newer on PATH the test fails with that reason, never skips.

const FIXTURES = fileURLToPath(new URL("../../../fixtures/", import.meta.url));
const CASES = `${FIXTURES}test-integrity/TI03/`;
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

interface Finding {
  severity: string;
  line: number | null;
}

/** What a case must give in mode block: its TI03 findings, by severity and line. */
const CASE_OUTCOMES: Record<string, { both: Finding[]; baseDropped: boolean }> = {
  "block-pytest-alias-head-rebinds-pt-skip": { both: [{ severity: "block", line: 6 }], baseDropped: true },
  "block-pytest-alias-head-rebinds-from-skip": { both: [{ severity: "block", line: 6 }], baseDropped: true },
  "warn-pytest-alias-head-rebinds-skipif": { both: [{ severity: "warn", line: 6 }], baseDropped: true },
  "warn-pytest-alias-import-added-with-new-test": { both: [{ severity: "warn", line: 14 }], baseDropped: false },
  "pass-pytest-alias-bound-both-sides": { both: [], baseDropped: false },
  "pass-pytest-alias-test-moved": { both: [], baseDropped: false },
};

interface Case {
  diff: string;
  base: string;
  head: string;
}

function readCase(name: string): Case {
  const read = (file: string) => readFileSync(`${CASES}${name}/${file}`, "utf8");
  return { diff: read("change.diff"), base: read(`base/${PATH}.txt`), head: read(`head/${PATH}.txt`) };
}

/** Runs check() in mode block with the head text held and the base side held, or dropped for `drop`. */
async function run(kase: Case, drop?: TestSourceDrop["reason"]): Promise<Report> {
  const sources = {
    base:
      drop === undefined
        ? { files: [{ path: PATH, text: kase.base }], dropped: [] }
        : { files: [], dropped: [{ path: PATH, reason: drop }] },
    head: { files: [{ path: PATH, text: kase.head }], dropped: [] },
  };
  const io = await import("../src/index.js");
  const pythonTestIndex = await io.indexPythonTestSources(sources);
  expect(pythonTestIndex?.available, "the Python index ran").toBe(true);

  const { check } = await import("../../core/test/text-coverage.js");
  const report = check({
    version: "0.1.0",
    coverage: { text: readFileSync(`${FIXTURES}test-files-deleted/coverage.info`, "utf8"), format: "lcov" },
    diff: { text: kase.diff },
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

const ti03Of = (report: Report): Finding[] =>
  report.testIntegrity.signals
    .filter((s) => String(s.id) === "TI03")
    .map((s) => ({ severity: String(s.severity), line: s.line }));

describe("CORE-400 F4: the alias fixture cases that pin the base-side rule", () => {
  it(
    "with both sides held and indexed, each of the six cases gives the outcome its name prefix says in mode block",
    async () => {
      requirePython();
      for (const [name, outcome] of Object.entries(CASE_OUTCOMES)) {
        const report = await run(readCase(name));
        expect(ti03Of(report), `${name}: the TI03 findings`).toEqual(outcome.both);
        if (name.startsWith("warn-")) {
          expect(
            report.testIntegrity.signals.filter((s) => String(s.severity) === "block"),
            `${name}: no block signal`,
          ).toEqual([]);
        }
      }
    },
    SLOW,
  );

  it(
    "with the base side dropped as over-total-cap, over-file-cap, too-large and missing, the three must-trigger cases give one TI03 at the added decorator line",
    async () => {
      requirePython();
      for (const [name, outcome] of Object.entries(CASE_OUTCOMES)) {
        if (!outcome.baseDropped) continue;
        const kase = readCase(name);
        for (const drop of DROPS) {
          const report = await run(kase, drop);
          expect(ti03Of(report), `${name}, base dropped as ${drop}: the TI03 findings`).toEqual(outcome.both);
        }
      }
    },
    SLOW,
  );
});
