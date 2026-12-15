import { describe, expect, it } from "vitest";
import type { Report } from "../src/report.js";
import type { TestSourceDrop, TestSourceFile } from "../src/testSources.js";
import { runFixture, signalsOf } from "./ac-e1-fix-shared.js";
import { fixture } from "./helpers.js";
import { expectValidReport } from "./schema.js";

// CORE-590 (N6.2): TI10 reads the flags it names in their dashed spelling too (`--pass-with-no-tests` is
// `--passWithNoTests`). Each TI10 case is a directory of fixtures/test-integrity/TI10/ (change.diff,
// base/package.json.txt, head/package.json.txt), run on both paths: with both texts in the test sources (the `scripts`
// objects are compared) and with none (the diff lines are read). check() is loaded inside each test body.

const REPO_ROOT = "/home/runner/work/demo/demo";
const PATH = "package.json";
// src/cart holds one of the two tracked tests, so a positional `src/cart` would narrow the run.
const REPO_FILES = ["package.json", "src/a.ts", "src/a.test.ts", "src/cart/cart.test.ts"];
const PASS_WITH_NO_TESTS = "A test script now lets a run that finds no tests pass.";
const PATH_FILTER =
  "A test script now limits the run to the test files matching a path pattern, so the other test files do not run.";
const NAME_FILTER =
  "A test script now limits the run to the tests whose names match a pattern, so the other tests do not run.";
const IGNORE_FILTER =
  "A test script now makes the run skip the test files matching a pattern, so those tests do not run.";
const CHANGED_COMMAND = "A step's test command was changed to one Pharn Guard cannot read as the same test run.";

type Mode = "block" | "warn";
type Reading = "scripts objects" | "diff lines";
const MODES: readonly Mode[] = ["block", "warn"];
const READINGS: readonly Reading[] = ["scripts objects", "diff lines"];

interface Case {
  diff: string;
  base: string;
  head: string;
}

const caseFile = (name: string, file: string) => fixture(`test-integrity/TI10/${name}/${file}`);
const loadCase = (name: string): Case => ({
  diff: caseFile(name, "change.diff"),
  base: caseFile(name, "base/package.json.txt"),
  head: caseFile(name, "head/package.json.txt"),
});

const side = (text: string): { files: TestSourceFile[]; dropped: TestSourceDrop[] } => ({
  files: [{ path: PATH, text }],
  dropped: [],
});

async function run(input: Case, reading: Reading, mode: Mode): Promise<Report> {
  const { check } = await import("./text-coverage.js");
  const report = check({
    version: "0.1.0",
    coverage: { text: fixture("test-files-deleted/coverage.info"), format: "lcov" },
    diff: { text: input.diff },
    repoRoot: REPO_ROOT,
    threshold: 80,
    repoFiles: REPO_FILES,
    testIntegrityMode: { input: mode },
    ...(reading === "scripts objects" ? { testSources: { base: side(input.base), head: side(input.head) } } : {}),
  });
  expectValidReport(report);
  return report;
}

const ti10 = (report: Report) =>
  report.testIntegrity.signals
    .filter((signal) => String(signal.id) === "TI10")
    .map((signal) => ({ path: signal.path, line: signal.line, severity: signal.severity, detail: signal.detail }));
const scripts = (text: string) => (JSON.parse(text) as { scripts: Record<string, string> }).scripts;

/** The same case with one dashed flag written in camelCase instead, in the diff and in both texts. */
function inCamelCase(input: Case, dashed: string, camel: string): Case {
  const swap = (text: string) => text.split(dashed).join(camel);
  return { diff: swap(input.diff), base: swap(input.base), head: swap(input.head) };
}

describe("CORE-590: TI10 reads the dashed spelling of the flags it names", () => {
  it("each dashed flag added to a test script gives one TI10 at its line, at the mode's level, on both readings, as its camelCase spelling does", async () => {
    const cases: Array<{ name: string; base: string; head: string; dashed: string; camel: string; detail: string }> = [
      {
        name: "block-dashed-pass-with-no-tests",
        base: "jest",
        head: "jest --pass-with-no-tests",
        dashed: "--pass-with-no-tests",
        camel: "--passWithNoTests",
        detail: PASS_WITH_NO_TESTS,
      },
      {
        name: "block-dashed-test-path-ignore-patterns",
        base: "jest",
        head: "jest --test-path-ignore-patterns=src/billing",
        dashed: "--test-path-ignore-patterns",
        camel: "--testPathIgnorePatterns",
        detail: IGNORE_FILTER,
      },
      {
        name: "block-dashed-test-path-pattern",
        base: "jest",
        head: "jest --test-path-pattern=src/one",
        dashed: "--test-path-pattern",
        camel: "--testPathPattern",
        detail: PATH_FILTER,
      },
      {
        name: "block-dashed-test-name-pattern",
        base: "vitest run",
        head: "vitest run --test-name-pattern=x",
        dashed: "--test-name-pattern",
        camel: "--testNamePattern",
        detail: NAME_FILTER,
      },
    ];
    for (const { name, base, head, dashed, camel, detail } of cases) {
      const input = loadCase(name);
      expect(scripts(input.base).test, `${name}: base`).toBe(base);
      expect(scripts(input.head).test, `${name}: head`).toBe(head);
      expect(input.diff, `${name}: the diff adds the head script`).toContain(`+    "test": "${head}",`);
      for (const reading of READINGS) {
        for (const mode of MODES) {
          const label = `${name} (${reading}, ${mode})`;
          const report = await run(input, reading, mode);
          const signals = ti10(report);
          expect(signals, label).toEqual([{ path: PATH, line: 7, severity: mode, detail }]);
          expect(report.testIntegrity.verdict, label).toBe(mode === "block" ? "fail" : "warn");
          expect(ti10(await run(inCamelCase(input, dashed, camel), reading, mode)), `${label}: camelCase`).toEqual(
            signals,
          );
        }
      }
    }
  });

  it("an added --test-timeout, a dashed flag already there and a flag respelled either way give no TI10 on both readings", async () => {
    const cases: Array<{ name: string; base: Record<string, string>; head: Record<string, string> }> = [
      {
        name: "pass-dashed-test-timeout",
        base: { test: "jest" },
        head: { test: "jest --test-timeout=5000" },
      },
      {
        name: "pass-dashed-flag-already-there",
        base: { test: "jest --pass-with-no-tests" },
        head: { test: "jest --pass-with-no-tests --verbose" },
      },
      {
        name: "pass-dashed-camel-respelled",
        base: { test: "jest --testPathIgnorePatterns src/cart", "test:unit": "vitest run --test-name-pattern=unit" },
        head: { test: "jest --test-path-ignore-patterns src/cart", "test:unit": "vitest run --testNamePattern=unit" },
      },
    ];
    for (const { name, base, head } of cases) {
      const input = loadCase(name);
      for (const [key, value] of Object.entries(base))
        expect(scripts(input.base)[key], `${name}: base ${key}`).toBe(value);
      for (const [key, value] of Object.entries(head))
        expect(scripts(input.head)[key], `${name}: head ${key}`).toBe(value);
      for (const reading of READINGS) {
        for (const mode of MODES) {
          const report = await run(input, reading, mode);
          expect(ti10(report), `${name} (${reading}, ${mode})`).toEqual([]);
        }
      }
    }
  });

  it("TI11: a dashed flag added to a workflow test command is not a report flag, so the changed command gives one finding at the mode's level", async () => {
    const name = "TI11/block-dashed-flag-added/change.diff";
    const diff = fixture(`test-integrity/${name}`);
    expect(diff).toContain("+        run: npx jest --ci --pass-with-no-tests\n");
    for (const mode of MODES) {
      const signals = signalsOf(await runFixture(name, mode), "TI11");
      expect(
        signals.map((signal) => ({ severity: signal.severity, detail: signal.detail })),
        mode,
      ).toEqual([{ severity: mode, detail: CHANGED_COMMAND }]);
    }
  });
});
