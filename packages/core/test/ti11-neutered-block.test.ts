import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Report } from "../src/report.js";
import { FIXTURES } from "./helpers.js";
import { expectValidReport } from "./schema.js";
import { check } from "./text-coverage.js";

// CORE-426 G2-1. A respelled test command loses its same-run excuse when its changed block in the diff (the changed
// lines at one position of a hunk) also adds `continue-on-error: true` or a disabling `if:`, on any line, a neighbouring
// step's included. The diff-line reading has always done so; the parsed reading does it too, beside the gains of the
// step and its job. Each case directory of fixtures/test-integrity/TI11/ holds change.diff, base/<path>.txt and
// head/<path>.txt; each runs with both copies (the parsed reading) and with no base copy (the diff-line reading), and
// both must give the same signals.

const REPO_ROOT = "/home/runner/work/demo/demo";
const PASSING_LCOV = "SF:src/cart.ts\nDA:1,1\nend_of_record\n";
const TI11 = `${FIXTURES}test-integrity/TI11`;
const CI = ".github/workflows/ci.yml";
const CHANGED = "A step's test command was changed to one Pharn Guard cannot read as the same test run.";
const CONTINUE = "continue-on-error: true was added in a workflow, so a failing step no longer fails the job.";
const CONDITION = "An if: condition was added in a workflow that disables a step or job, or skips pull requests.";

type Expected = { severity: "block" | "warn"; line: number; detail: string }[];

const CASES: Record<string, Expected> = {
  "block-neutered-block-continue": [
    { severity: "block", line: 10, detail: CHANGED },
    { severity: "warn", line: 10, detail: CONTINUE },
  ],
  "block-neutered-block-if": [
    { severity: "block", line: 10, detail: CHANGED },
    { severity: "warn", line: 10, detail: CONDITION },
  ],
  "warn-neutered-block-apart": [{ severity: "warn", line: 10, detail: CONTINUE }],
};

interface Side {
  files: { path: string; text: string }[];
  dropped: never[];
}

function readSide(dir: string): Side {
  if (!existsSync(dir)) return { files: [], dropped: [] };
  const names = readdirSync(dir, { recursive: true, encoding: "utf8" })
    .map((name) => name.split("\\").join("/"))
    .filter((name) => statSync(join(dir, name)).isFile() && name.endsWith(".txt"))
    .sort();
  return {
    files: names.map((name) => ({ path: name.slice(0, -".txt".length), text: readFileSync(join(dir, name), "utf8") })),
    dropped: [],
  };
}

function run(name: string, withBase: boolean): Report {
  const dir = `${TI11}/${name}`;
  const head = readSide(join(dir, "head"));
  const base = withBase ? readSide(join(dir, "base")) : { files: [], dropped: [] as never[] };
  const report = check({
    version: "0.1.0",
    coverage: { text: PASSING_LCOV, format: "lcov" },
    diff: { text: readFileSync(join(dir, "change.diff"), "utf8") },
    repoRoot: REPO_ROOT,
    threshold: 80,
    repoFiles: ["src/cart.ts", ...head.files.map((file) => file.path)].sort(),
    testIntegrityMode: { input: "block" },
    testSources: { base, head },
  });
  expectValidReport(report);
  return report;
}

const ti11 = (report: Report) =>
  report.testIntegrity.signals
    .filter((s) => String(s.id) === "TI11")
    .map((s) => ({ severity: s.severity, path: s.path, line: s.line, detail: s.detail }));

describe("TI11 G2-1: a changed block that adds continue-on-error: true or a disabling if: withdraws the same-run excuse", () => {
  for (const [name, expected] of Object.entries(CASES)) {
    it(`${name}: the parsed reading and the diff-line reading give the same signals`, () => {
      const want = expected.map((e) => ({ ...e, path: CI }));
      expect(ti11(run(name, true)), `${name} with both copies`).toEqual(want);
      expect(ti11(run(name, false)), `${name} with no base copy`).toEqual(want);
    });
  }

  it("a respelled test step whose neighbour gains continue-on-error: true in the same changed block blocks", () => {
    const blocks = ti11(run("block-neutered-block-continue", true)).filter((s) => s.severity === "block");
    expect(blocks).toEqual([{ severity: "block", path: CI, line: 10, detail: CHANGED }]);
  });
});
