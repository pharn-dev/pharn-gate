import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Report } from "../src/report.js";
import { FIXTURES } from "./helpers.js";
import { expectValidReport } from "./schema.js";
import { check } from "./text-coverage.js";

// CORE-426 gate reviews of PR 368. On the parsed reading, a test key keeps a removed or changed test step only where
// more head steps run it than base steps (per file, a multiset that step pairing cannot change), and a gain inside the
// file makes up one loss of the same key. Swapping two steps' `id` or `name` re-pairs them but adds no key, so it no
// longer hides a removed test step in another file or a neutered one in the same file; a test step moved to another job
// of the same file still keeps it. A matrix list in a head job with no counterpart list is compared with the base lists
// that lost their job (a job with no counterpart, or a counterpart with no list under that key). A removed step of a
// parsed workflow is kept by an unparsed workflow's added `run:` lines only. Each case directory of
// fixtures/test-integrity/TI11/ holds change.diff, base/<path>.txt and head/<path>.txt and runs with both copies.

const REPO_ROOT = "/home/runner/work/demo/demo";
const PASSING_LCOV = "SF:src/cart.ts\nDA:1,1\nend_of_record\n";
const TI11 = `${FIXTURES}test-integrity/TI11`;
const CI = ".github/workflows/ci.yml";
const TEST_STEP = "A step that runs tests was removed from a workflow.";
const CHANGED = "A step's test command was changed to one Pharn Guard cannot read as the same test run.";
const MATRIX = "A matrix list in a workflow was reduced, so CI covers fewer combinations.";

type Expected = { severity: "block" | "warn"; path: string; line: number; detail: string }[];

const CASES: Record<string, Expected> = {
  "block-swap-id-other-file": [{ severity: "block", path: CI, line: 10, detail: TEST_STEP }],
  "block-swap-name-other-file": [{ severity: "block", path: CI, line: 10, detail: TEST_STEP }],
  "block-swap-id-same-file": [{ severity: "block", path: CI, line: 18, detail: CHANGED }],
  "block-swap-name-same-file": [{ severity: "block", path: CI, line: 18, detail: CHANGED }],
  "warn-matrix-renamed-job": [{ severity: "warn", path: CI, line: 8, detail: MATRIX }],
  "pass-moved-step-same-file": [],
  // Second gate review: a renamed job's list is compared with the base lists that lost their job, whatever else changes.
  "warn-matrix-renamed-job-new-job": [{ severity: "warn", path: CI, line: 8, detail: MATRIX }],
  "warn-matrix-renamed-two-jobs": [{ severity: "warn", path: CI, line: 8, detail: MATRIX }],
  "warn-matrix-renamed-job-deleted-job": [{ severity: "warn", path: CI, line: 8, detail: MATRIX }],
  "warn-matrix-renamed-job-name-taken": [{ severity: "warn", path: CI, line: 8, detail: MATRIX }],
  "warn-matrix-renamed-job-name-twice": [{ severity: "warn", path: CI, line: 9, detail: MATRIX }],
  // Fail closed: other.yml cannot be parsed (a YAML anchor), so only its added `run:` lines may keep ci.yml's step.
  "block-unknown-copy-env-text": [{ severity: "block", path: CI, line: 10, detail: TEST_STEP }],
  "pass-unknown-copy-run-block": [],
  // Third gate review: the diff-line matrix rule is the parsed reading's floor (a job keeping its id with a longer list
  // adopts the base list, so only the diff lines show the new job's shorter one), and items are counted once each.
  "warn-matrix-decoy-keeps-id": [{ severity: "warn", path: CI, line: 15, detail: MATRIX }],
  "warn-matrix-duplicate-items": [{ severity: "warn", path: CI, line: 8, detail: MATRIX }],
  "warn-matrix-duplicate-block-items": [{ severity: "warn", path: CI, line: 8, detail: MATRIX }],
  // CodeRabbit on PR 368: a respelled command that also changes its working directory is no same run; quoted white
  // space keeps two matrix items apart; quoting a moved step's run text keeps it paired; a flow list of mappings under
  // include: counts its mappings, not their commas.
  "block-respelled-working-directory": [{ severity: "block", path: CI, line: 8, detail: CHANGED }],
  "warn-matrix-quoted-whitespace": [{ severity: "warn", path: CI, line: 8, detail: MATRIX }],
  "pass-swapped-quoted-run-steps": [],
  "pass-matrix-include-flow-to-block": [],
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

function run(name: string): Report {
  const dir = `${TI11}/${name}`;
  const head = readSide(join(dir, "head"));
  const report = check({
    version: "0.1.0",
    coverage: { text: PASSING_LCOV, format: "lcov" },
    diff: { text: readFileSync(join(dir, "change.diff"), "utf8") },
    repoRoot: REPO_ROOT,
    threshold: 80,
    repoFiles: ["src/cart.ts", ...head.files.map((file) => file.path)].sort(),
    testIntegrityMode: { input: "block" },
    testSources: { base: readSide(join(dir, "base")), head },
  });
  expectValidReport(report);
  return report;
}

const ti11 = (report: Report) =>
  report.testIntegrity.signals
    .filter((s) => String(s.id) === "TI11")
    .map((s) => ({ severity: s.severity, path: s.path, line: s.line, detail: s.detail }));

describe("TI11 parsed reading: only net additions keep a removed test step; a renamed job's matrix is still compared", () => {
  for (const [name, expected] of Object.entries(CASES)) {
    it(`${name}`, () => {
      expect(ti11(run(name))).toEqual(expected);
    });
  }
});
