import { describe, expect, it } from "vitest";
import { type JunitCase, parseJunitSources } from "../src/index.js";
import { parseRawDiffZ } from "../src/swap/files.js";
import { parseSwapReport } from "../src/swap/parse.js";
import { finishSwapCheck, planSwapCheck, type SwapPlanInput, type SwapRun } from "../src/swap/result.js";
import type { SwapCheck } from "../src/swap/types.js";
import { fixture } from "./helpers.js";

// CORE-786 (L3.5), the swap check's decision in core, per runner, over the JUnit files vitest 5.1.2 and pytest 9.0.2
// really wrote for one change run against the fixed sources (head) and the old ones (base) (fixtures/swap/README.md).
// Each acceptance case keeps the base cases of one test and asserts the result the rules give it.

const BASE = "0123456789abcdef0123456789abcdef01234567";
const VITEST = ["pnpm", "exec", "vitest", "run", "--reporter=junit", "--outputFile.junit=out/junit.xml"];
const PYTEST = ["python", "-m", "pytest", "--junitxml=out/junit.xml"];

const changes = (name: string) => {
  const parsed = parseRawDiffZ(fixture(`swap/changes/${name}.raw`).replace(/\n/g, "\0"));
  if (parsed === null) throw new Error(`fixtures/swap/changes/${name}.raw does not parse`);
  return parsed;
};
const cases = (name: string): JunitCase[] =>
  parseJunitSources({ files: [{ path: name, text: fixture(`swap/junit/${name}`) }] }, { details: true }).cases;

/** The fixtures name the trees `/repo` (base) and `/head` (head), with the command at the repository root. */
const roots = { base: ["/repo"], head: ["/head"], prefix: "" };

function plan(input: Partial<SwapPlanInput> & Pick<SwapPlanInput, "changes" | "headCases" | "command">) {
  return planSwapCheck({ mode: "two-run", base: BASE, roots, ...input });
}

function run(input: Parameters<typeof plan>[0]): SwapRun {
  const planned = plan(input);
  if (!("run" in planned)) throw new Error(`expected a base run, got ${JSON.stringify(planned.done)}`);
  return planned.run;
}

/** The result for the base cases whose name passes `keep`. */
function finish(runner: "vitest" | "pytest", keep: (c: JunitCase) => boolean, base = `${runner}-base.xml`): SwapCheck {
  const planned = run({
    changes: changes(`${runner}-fix`),
    headCases: cases(`${runner}-head.xml`),
    command: runner === "vitest" ? VITEST : PYTEST,
  });
  return finishSwapCheck({ mode: "two-run", base: BASE, roots }, planned, { cases: cases(base).filter(keep) });
}

const named = (name: string) => (c: JunitCase) => c.name === name || c.name === `calc > ${name}`;

describe("swap check: vitest 5 JUnit", () => {
  it("plans a base run of the changed test files that have a head case, with the support files laid over", () => {
    const planned = run({ changes: changes("vitest-fix"), headCases: cases("vitest-head.xml"), command: VITEST });
    expect(planned.runner).toBe("vitest");
    expect(planned.candidates).toEqual(["test/calc.test.ts", "test/missing.test.ts"]);
    expect(planned.args).toEqual(["test/calc.test.ts", "test/missing.test.ts"]);
    expect(planned.layOver.map((f) => f.path)).toEqual([
      "test/calc.test.ts",
      "test/fixtures/new.json",
      "test/missing.test.ts",
    ]);
    expect(planned.headPassed).toHaveLength(8);
  });

  it("a test that fails on the base by a failed assertion is proof", () => {
    const check = finish("vitest", named("adds"));
    expect(check.result).toBe("proof");
    expect(check.reason).toBeUndefined();
    expect(check.cases).toEqual([
      {
        path: "test/calc.test.ts",
        id: "test/calc.test.ts::calc > adds",
        outcome: "assertion-failed",
        headPassed: true,
      },
      { path: "test/missing.test.ts", id: "test/missing.test.ts", outcome: "cannot-run", headPassed: false },
    ]);
  });

  it("a test that fails on the base by an exception raised in the repository's source is proof, and says so", () => {
    const check = finish(
      "vitest",
      (c) => named("parses the empty text as zero")(c) || c.name === "test/missing.test.ts",
    );
    expect(check.result).toBe("proof");
    expect(check.cases[0]).toEqual({
      path: "test/calc.test.ts",
      id: "test/calc.test.ts::calc > parses the empty text as zero",
      outcome: "exception-failed",
      headPassed: true,
    });
  });

  it("a test that passes on the base too: the tests do not detect the change", () => {
    const check = finish("vitest", named("parses a number"));
    // The import-error file has no base case here, so it counts as one file-level cannot-run case.
    expect(check.result).toBe("no-proof");
    const alone = finishSwapCheck(
      { mode: "two-run", base: BASE, roots },
      {
        ...run({ changes: changes("vitest-fix"), headCases: cases("vitest-head.xml"), command: VITEST }),
        candidates: ["test/calc.test.ts"],
      },
      { cases: cases("vitest-base.xml").filter(named("parses a number")) },
    );
    expect(alone.result).toBe("tests-do-not-detect-change");
    expect(alone.cases).toEqual([
      {
        path: "test/calc.test.ts",
        id: "test/calc.test.ts::calc > parses a number",
        outcome: "passed",
        headPassed: true,
      },
    ]);
  });

  it("a test file that cannot load on the base (a module the change adds) is cannot-run: no-proof", () => {
    const check = finish("vitest", (c) => c.name === "test/missing.test.ts");
    expect(check.result).toBe("no-proof");
    expect(check.reason).toBe("cannot-run");
    expect(check.cases.find((c) => c.path === "test/missing.test.ts")).toEqual({
      path: "test/missing.test.ts",
      id: "test/missing.test.ts::test/missing.test.ts",
      outcome: "cannot-run",
      headPassed: false,
    });
  });

  it("a missing export, a missing fixture file and a per-test timeout never prove", () => {
    const outcomes = finish("vitest", () => true).cases.map((c) => [
      c.id.replace("test/calc.test.ts::calc > ", ""),
      c.outcome,
    ]);
    expect(outcomes).toEqual([
      ["adds", "assertion-failed"],
      ["parses the empty text as zero", "exception-failed"],
      ["reads a fixture the change adds", "cannot-run"],
      ["uses an export the change adds", "cannot-run"],
      ["test/missing.test.ts::test/missing.test.ts", "cannot-run"],
      ["answers in time", "indeterminate"],
      ["looks a key up", "indeterminate"],
      ["parses a number", "passed"],
    ]);
    const timeout = finish("vitest", (c) => named("answers in time")(c) || c.name === "test/missing.test.ts");
    expect(timeout.result).toBe("no-proof");
    expect(timeout.reason).toBe("cannot-run");
    const onlyTimeout = finishSwapCheck(
      { mode: "two-run", base: BASE, roots },
      {
        ...run({ changes: changes("vitest-fix"), headCases: cases("vitest-head.xml"), command: VITEST }),
        candidates: ["test/calc.test.ts"],
      },
      { cases: cases("vitest-base.xml").filter(named("answers in time")) },
    );
    expect(onlyTimeout.result).toBe("no-proof");
    expect(onlyTimeout.reason).toBe("indeterminate");
  });
});

describe("swap check: pytest 9 JUnit", () => {
  const pyRun = () => run({ changes: changes("pytest-fix"), headCases: cases("pytest-head.xml"), command: PYTEST });
  const only = (keep: (c: JunitCase) => boolean, file = "pytest-base.xml", candidates = ["tests/test_calc.py"]) =>
    finishSwapCheck(
      { mode: "two-run", base: BASE, roots },
      { ...pyRun(), candidates },
      { cases: cases(file).filter(keep) },
    );

  it("maps dotted module names to the changed files and runs them with --continue-on-collection-errors", () => {
    const planned = pyRun();
    expect(planned.runner).toBe("pytest");
    expect(planned.candidates).toEqual(["tests/test_calc.py", "tests/test_missing.py"]);
    expect(planned.args).toEqual(["--continue-on-collection-errors", "tests/test_calc.py", "tests/test_missing.py"]);
  });

  it("a failed assertion is proof", () => {
    const check = only(named("test_adds"));
    expect(check.result).toBe("proof");
    expect(check.cases).toEqual([
      { path: "tests/test_calc.py", id: "tests.test_calc::test_adds", outcome: "assertion-failed", headPassed: true },
    ]);
  });

  it("a ValueError raised in src/calc/__init__.py is proof by exception", () => {
    const check = only(named("test_parses_the_empty_text_as_zero"));
    expect(check.result).toBe("proof");
    expect(check.cases[0]?.outcome).toBe("exception-failed");
  });

  it("a test that passes on the base: tests-do-not-detect-change", () => {
    expect(only(named("test_parses_a_number")).result).toBe("tests-do-not-detect-change");
  });

  it("an import error at collection is cannot-run: no-proof", () => {
    const check = only((c) => c.name === "tests.test_missing", "pytest-base.xml", ["tests/test_missing.py"]);
    expect(check.result).toBe("no-proof");
    expect(check.reason).toBe("cannot-run");
    expect(check.cases).toEqual([
      { path: "tests/test_missing.py", id: "pytest::tests.test_missing", outcome: "cannot-run", headPassed: false },
    ]);
  });

  it("a timeout is indeterminate (pytest-timeout's message; hand-written fixture)", () => {
    const planned = run({
      changes: changes("pytest-fix"),
      headCases: cases("pytest-timeout-head.xml"),
      command: PYTEST,
    });
    const check = finishSwapCheck(
      { mode: "two-run", base: BASE, roots },
      { ...planned, candidates: ["tests/test_calc.py"] },
      {
        cases: cases("pytest-timeout-base.xml"),
      },
    );
    expect(check.result).toBe("no-proof");
    expect(check.reason).toBe("indeterminate");
    expect(check.cases[0]?.outcome).toBe("indeterminate");
  });

  it("classifies every pytest base case", () => {
    const outcomes = finish("pytest", () => true).cases.map((c) => [c.id, c.outcome]);
    expect(outcomes).toEqual([
      ["tests.test_calc::test_adds", "assertion-failed"],
      ["tests.test_calc::test_parses_the_empty_text_as_zero", "exception-failed"],
      ["tests.test_calc::test_reads_a_fixture_the_change_adds", "cannot-run"],
      ["tests.test_calc::test_takes_a_keyword_the_change_adds", "cannot-run"],
      ["tests.test_calc::test_uses_an_export_the_change_adds", "cannot-run"],
      ["pytest::tests.test_missing", "cannot-run"],
      ["tests.test_calc::test_looks_a_key_up", "indeterminate"],
      ["tests.test_calc::test_parses_a_number", "passed"],
    ]);
  });
});

describe("swap check: what never reaches a base run", () => {
  it("no changed test file: not-applicable (no-changed-test)", () => {
    const planned = plan({ changes: changes("no-test"), headCases: cases("vitest-head.xml"), command: VITEST });
    expect(planned).toEqual({
      done: {
        result: "not-applicable",
        mode: "two-run",
        base: BASE,
        reason: "no-changed-test",
        lockfileChanged: false,
        cases: [],
        truncated: false,
      },
    });
  });

  it("a deleted test file is not laid over and is not a changed test: not-applicable", () => {
    const planned = plan({ changes: changes("deleted-test"), headCases: cases("vitest-head.xml"), command: VITEST });
    expect("done" in planned && planned.done.result).toBe("not-applicable");
    expect("done" in planned && planned.done.reason).toBe("no-changed-test");
  });

  it("only tests and fixtures changed: not-applicable (no-source-change)", () => {
    const planned = plan({ changes: changes("tests-only"), headCases: cases("vitest-head.xml"), command: VITEST });
    expect("done" in planned && planned.done.reason).toBe("no-source-change");
  });

  it("an unknown runner gives no-proof with a reason, and nothing runs", () => {
    const planned = plan({
      changes: changes("vitest-fix"),
      headCases: cases("vitest-head.xml"),
      command: ["npm", "test"],
    });
    expect("done" in planned && planned.done).toMatchObject({ result: "no-proof", reason: "runner-unknown" });
  });

  it("no changed test file in the head JUnit: no-proof (no-head-case)", () => {
    const planned = plan({ changes: changes("vitest-fix"), headCases: [], command: VITEST });
    expect("done" in planned && planned.done).toMatchObject({
      result: "no-proof",
      reason: "no-head-case",
      runner: "vitest",
    });
  });

  it("a base run that could not start or timed out is no-proof with that reason; a timeout is never proof", () => {
    const planned = run({ changes: changes("vitest-fix"), headCases: cases("vitest-head.xml"), command: VITEST });
    const ctx = { mode: "two-run" as const, base: BASE, roots };
    expect(finishSwapCheck(ctx, planned, { failure: "base-run-failed-to-start" })).toMatchObject({
      result: "no-proof",
      reason: "base-run-failed-to-start",
      cases: [],
    });
    const timeout = finishSwapCheck(ctx, planned, { failure: "base-timeout" });
    expect(timeout.result).toBe("no-proof");
    expect(timeout.cases.map((c) => c.outcome)).toEqual(["indeterminate", "indeterminate"]);
  });
});

describe("swap check: what the head results can and cannot do", () => {
  const planned = () => run({ changes: changes("vitest-fix"), headCases: cases("vitest-head.xml"), command: VITEST });
  const ctx = { mode: "base-only" as const, base: BASE, roots };

  it("a base run in which every changed test passed is never proof, whatever the head files claim", () => {
    const passing = cases("vitest-head.xml");
    const check = finishSwapCheck(ctx, planned(), { cases: passing });
    expect(check.result).toBe("tests-do-not-detect-change");
    // Even a head file that "passed" every id cannot turn it into proof.
    const lying = { ...planned(), headPassed: [...planned().headPassed, "anything::else"] };
    expect(finishSwapCheck(ctx, lying, { cases: passing }).result).toBe("tests-do-not-detect-change");
  });

  it("a test that failed on the head too proves nothing", () => {
    const noHead = { ...planned(), headPassed: [] };
    const check = finishSwapCheck(ctx, noHead, { cases: cases("vitest-base.xml").filter(named("adds")) });
    expect(check.result).toBe("no-proof");
    // The counted file-level case of test/missing.test.ts sorts first since the review of PR #409 (counted cases
    // before uncounted ones); the assertion case is still there, uncounted.
    expect(check.cases).toEqual([
      { path: "test/missing.test.ts", id: "test/missing.test.ts", outcome: "cannot-run", headPassed: false },
      {
        path: "test/calc.test.ts",
        id: "test/calc.test.ts::calc > adds",
        outcome: "assertion-failed",
        headPassed: false,
      },
    ]);
  });

  it("the two modes give the same result code on one change", () => {
    const base = { cases: cases("vitest-base.xml") };
    const twoRun = finishSwapCheck({ ...ctx, mode: "two-run" }, planned(), base);
    const baseOnly = finishSwapCheck(ctx, planned(), base);
    expect(baseOnly.result).toBe(twoRun.result);
    expect({ ...baseOnly, mode: "two-run" }).toEqual(twoRun);
  });

  it("puts the proving cases first and cuts the list at 200 with a truncation flag", () => {
    const many: JunitCase[] = [];
    for (let i = 0; i < 250; i++) {
      many.push({
        id: `test/calc.test.ts::t${i}`,
        suite: "",
        classname: "test/calc.test.ts",
        name: `t${i}`,
        time: 0,
        status: "passed",
      });
    }
    const failing = cases("vitest-base.xml").filter(named("adds"));
    const check = finishSwapCheck(
      ctx,
      { ...planned(), candidates: ["test/calc.test.ts"], headPassed: [...many.map((c) => c.id), failing[0]?.id ?? ""] },
      {
        cases: [...many, ...failing],
      },
    );
    expect(check.result).toBe("proof");
    expect(check.cases).toHaveLength(200);
    expect(check.truncated).toBe(true);
    expect(check.cases[0]?.outcome).toBe("assertion-failed");
  });
});

// Review of PR #409: what the second reviewer found in the result rules, each pinned by a fixture or a case list.
describe("swap check: review fixes", () => {
  const vitestRun = () => run({ changes: changes("vitest-fix"), headCases: cases("vitest-head.xml"), command: VITEST });
  const ctx = { mode: "two-run" as const, base: BASE, roots };
  const byName = (check: SwapCheck) =>
    Object.fromEntries(check.cases.map((c) => [c.id.replace(/^.*::(?:calc > )?/, ""), c.outcome]));

  it("an exception thrown inside a package linked in from the head is the source's when a source frame called it", () => {
    const check = finishSwapCheck(
      ctx,
      { ...vitestRun(), candidates: ["test/calc.test.ts"] },
      { cases: cases("vitest-library-base.xml") },
    );
    expect(byName(check)).toEqual({
      "parses the empty text as zero": "exception-failed",
      // Library frame, then the test file only: not the source's.
      "looks a key up": "indeterminate",
      // The innermost frame is the head's own source: the base run reached the head's code.
      "parses a number": "indeterminate",
    });
    expect(check.result).toBe("proof");
  });

  it("the same for pytest: a frame in the head's .venv site-packages is skipped like any library frame", () => {
    const planned = run({ changes: changes("pytest-fix"), headCases: cases("pytest-head.xml"), command: PYTEST });
    const check = finishSwapCheck(
      ctx,
      { ...planned, candidates: ["tests/test_calc.py"] },
      { cases: cases("pytest-library-base.xml") },
    );
    expect(byName(check)).toEqual({
      test_parses_the_empty_text_as_zero: "exception-failed",
      test_looks_a_key_up: "indeterminate",
    });
    expect(check.result).toBe("proof");
  });

  it("a changed test file whose base cases were all skipped is not a file-level cannot-run case", () => {
    const passing = cases("vitest-base.xml").filter(named("parses a number"));
    const skipped: JunitCase = {
      id: "test/missing.test.ts::subtracts",
      suite: "",
      classname: "test/missing.test.ts",
      name: "subtracts",
      time: 0,
      status: "skipped",
    };
    const check = finishSwapCheck(ctx, vitestRun(), { cases: [...passing, skipped] });
    expect(check.result).toBe("tests-do-not-detect-change");
    expect(check.cases.map((c) => c.path)).toEqual(["test/calc.test.ts"]);
    // A candidate with no base case at all still is one.
    const none = finishSwapCheck(ctx, vitestRun(), { cases: passing });
    expect(none.result).toBe("no-proof");
    expect(none.reason).toBe("cannot-run");
  });

  it("a cut at 200 keeps the counted cases, so tests-do-not-detect-change stays a report its reader accepts", () => {
    const failingOnBoth: JunitCase[] = [];
    for (let i = 0; i < 250; i++) {
      failingOnBoth.push({
        id: `test/calc.test.ts::f${i}`,
        suite: "",
        classname: "test/calc.test.ts",
        name: `f${i}`,
        time: 0,
        status: "failed",
        failureType: "AssertionError",
        failureText: "",
      });
    }
    const passing = cases("vitest-base.xml").filter(named("parses a number"));
    const check = finishSwapCheck(
      ctx,
      { ...vitestRun(), candidates: ["test/calc.test.ts"] },
      { cases: [...failingOnBoth, ...passing] },
    );
    expect(check.result).toBe("tests-do-not-detect-change");
    expect(check.truncated).toBe(true);
    expect(check.cases[0]).toMatchObject({ outcome: "passed", headPassed: true });
    const parsed = parseSwapReport(JSON.stringify(check));
    expect(parsed).toEqual({ ok: true, check });
  });

  it("a file-level case of a long path gets an id of at most 500 units; a path over 1024 units is not a candidate", () => {
    const long = `test/${"d/".repeat(300)}long.test.ts`;
    const oid = "1".repeat(40);
    const change = { status: "M", path: long, mode: "100644", oid };
    const source = { status: "M", path: "src/calc.ts", mode: "100644", oid };
    const head: JunitCase = {
      id: `${long}::works`,
      suite: "",
      classname: long,
      name: "works",
      time: 0,
      status: "passed",
    };
    const planned = run({ changes: [change, source], headCases: [head], command: VITEST });
    expect(planned.candidates).toEqual([long]);
    const timedOut = finishSwapCheck(ctx, planned, { failure: "base-timeout" });
    const noCase = finishSwapCheck(ctx, planned, { cases: [] });
    for (const check of [timedOut, noCase]) {
      expect(check.cases[0]?.id.length).toBeLessThanOrEqual(500);
      expect(parseSwapReport(JSON.stringify(check))).toEqual({ ok: true, check });
    }
    const tooLong = `test/${"d/".repeat(600)}long.test.ts`;
    const over = plan({
      changes: [{ ...change, path: tooLong }, source],
      headCases: [{ ...head, classname: tooLong }],
      command: VITEST,
    });
    expect(over).toEqual({ done: expect.objectContaining({ result: "not-applicable", reason: "no-changed-test" }) });
  });
});
