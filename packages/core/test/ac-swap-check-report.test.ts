import { describe, expect, it } from "vitest";
import {
  parseJunitSources,
  parseSwapReport,
  renderMarkdown,
  SWAP_REPORT_MAX_BYTES,
  swapCheckSummary,
} from "../src/index.js";
import { parseRawDiffZ, selectSwapFiles } from "../src/swap/files.js";
import { swapBaseArgs, swapRunner } from "../src/swap/runner.js";
import type { SwapCheck } from "../src/swap/types.js";
import { fixture } from "./helpers.js";
import { expectValidReport, validateReport } from "./schema.js";
import { type TextCheckInput as CheckInput, check } from "./text-coverage.js";

// CORE-786 (L3.5): the swap report file (`--swap-report`, the Action's `swap-report` input) read into the report's
// swapCheck, the files the swap check lays over, and the runners it knows. Reports are validated against
// schema/report.v2.json; without a swap report the report is byte-identical to the one before.

const report = (name: string) => fixture(`swap/reports/${name}`);

function input(extra: Partial<CheckInput> = {}): CheckInput {
  return {
    version: "0.17.0",
    coverage: { text: "SF:src/a.ts\nDA:1,1\nend_of_record\n", format: "lcov" },
    diff: { parsed: [{ path: "src/a.ts", oldPath: "src/a.ts", status: "modified", addedLines: [1] }] },
    threshold: null,
    repoFiles: ["AGENTS.md", "src/a.ts"],
    ...extra,
  };
}

const parsed = (name: string): SwapCheck => {
  const result = parseSwapReport(report(name));
  if (!result.ok) throw new Error(`${name}: ${result.reason}`);
  return result.check;
};

describe("swap report in check()", () => {
  it("adds nothing without a swap report: the report is byte-identical", () => {
    const without = check(input());
    expect(without.swapCheck).toBeUndefined();
    expect(JSON.stringify(without)).toBe(JSON.stringify(check(input({ swapCheck: undefined }))));
    expect(without.messages.some((m) => m.code.startsWith("SWAP_"))).toBe(false);
  });

  it("copies a proof into swapCheck with an info note; the verdict does not change", () => {
    const before = check(input());
    const withSwap = check(input({ swapCheck: { check: parsed("proof.json") } }));
    expectValidReport(withSwap);
    expect(withSwap.swapCheck).toEqual(JSON.parse(report("proof.json")));
    expect(withSwap.verdict).toBe(before.verdict);
    const note = withSwap.messages.find((m) => m.code === "SWAP_CHECK_RESULT");
    expect(note?.level).toBe("info");
    expect(note?.text).toBe(
      "Swap check: proof. 1 changed test that passed on the head failed on the base code (1 by a failed assertion, 0 by an exception from the repository's source). This is evidence, not a pass: a test can be written to fail on the base without exercising the change, so read the tests that failed.",
    );
    expect(note?.fix?.kind).toBe("none");
    expect(renderMarkdown(withSwap)).toContain("Swap check: proof.");
  });

  it("names the reason of a not-applicable result and the base-only mode", () => {
    const withSwap = check(input({ swapCheck: { check: parsed("not-applicable.json") } }));
    expectValidReport(withSwap);
    expect(withSwap.messages.find((m) => m.code === "SWAP_CHECK_RESULT")?.text).toBe(
      "Swap check: not-applicable (the change adds or changes no test file the test command runs). The head results came from the caller (base-only mode).",
    );
  });

  it("an unusable file is a warning and never a swapCheck", () => {
    for (const reason of ["not-found", "not-json", "invalid", "inconsistent", "too-large", "not-a-file"] as const) {
      const withSwap = check(input({ swapCheck: { unusable: reason } }));
      expectValidReport(withSwap);
      expect(withSwap.swapCheck).toBeUndefined();
      expect(withSwap.verdict).toBe("warn");
      const warning = withSwap.messages.find((m) => m.code === "SWAP_REPORT_UNUSABLE");
      expect(warning?.level).toBe("warn");
      expect(warning?.text).toMatch(/^The swap report could not be used \(.+\), so this report has no swap check\.$/);
    }
  });

  it("validates every case shape the schema allows, and the schema refuses what the parser refuses", () => {
    const base = check(input({ swapCheck: { check: parsed("proof.json") } }));
    expect(validateReport({ ...base, swapCheck: { ...base.swapCheck, extra: 1 } })).toBe(false);
    expect(validateReport({ ...base, swapCheck: { ...base.swapCheck, result: "pass" } })).toBe(false);
    expect(validateReport({ ...base, swapCheck: { ...base.swapCheck, base: "HEAD" } })).toBe(false);
    expect(validateReport({ ...base, swapCheck: { ...base.swapCheck, cases: [{ path: "a", id: "b" }] } })).toBe(false);
  });
});

describe("parseSwapReport", () => {
  it("reads a valid report and refuses a broken or forged one with a fixed reason", () => {
    expect(parseSwapReport(report("proof.json")).ok).toBe(true);
    expect(parseSwapReport(report("not-applicable.json")).ok).toBe(true);
    expect(parseSwapReport(report("not-json.json"))).toEqual({ ok: false, reason: "not-json" });
    expect(parseSwapReport(report("extra-key.json"))).toEqual({ ok: false, reason: "invalid" });
    expect(parseSwapReport(report("bad-path.json"))).toEqual({ ok: false, reason: "invalid" });
    // A proof whose only failing case did not pass on the head is not a proof.
    expect(parseSwapReport(report("inconsistent-proof.json"))).toEqual({ ok: false, reason: "inconsistent" });
    expect(parseSwapReport("[]")).toEqual({ ok: false, reason: "invalid" });
    expect(parseSwapReport(" ".repeat(SWAP_REPORT_MAX_BYTES + 1))).toEqual({ ok: false, reason: "too-large" });
  });

  it("refuses a no-proof with a proving case, a not-applicable with cases, and a reason on a proof", () => {
    const proof = JSON.parse(report("proof.json")) as Record<string, unknown>;
    const text = (patch: Record<string, unknown>) => JSON.stringify({ ...proof, ...patch });
    expect(parseSwapReport(text({ result: "no-proof", reason: "cannot-run" }))).toEqual({
      ok: false,
      reason: "inconsistent",
    });
    expect(parseSwapReport(text({ result: "not-applicable", reason: "no-changed-test" }))).toEqual({
      ok: false,
      reason: "inconsistent",
    });
    expect(parseSwapReport(text({ reason: "cannot-run" }))).toEqual({ ok: false, reason: "inconsistent" });
    expect(parseSwapReport(text({ result: "tests-do-not-detect-change" }))).toEqual({
      ok: false,
      reason: "inconsistent",
    });
  });
});

describe("the files the swap check lays over", () => {
  const changes = parseRawDiffZ(fixture("swap/changes/config-and-links.raw").replace(/\n/g, "\0"));

  it("lays over test, support and mock files as regular files from HEAD, never configuration, links or submodules", () => {
    expect(changes).not.toBeNull();
    const selection = selectSwapFiles(changes ?? []);
    expect(selection.changedTests).toEqual(["test/calc.test.ts", "test/new-name.test.ts"]);
    expect(selection.layOver.map((f) => f.path)).toEqual([
      "__mocks__/fs.ts",
      "test/calc.test.ts",
      "test/new-name.test.ts",
      "tests/conftest.py",
    ]);
    expect(selection.sourceChanged).toBe(true);
    expect(selection.lockfileChanged).toBe(true);
  });

  it("refuses text that is not git diff --raw -z output", () => {
    expect(parseRawDiffZ("M\0src/a.ts\0")).toBeNull();
    expect(parseRawDiffZ("")).toEqual([]);
  });
});

describe("the runners the swap check knows", () => {
  it("finds vitest, jest and pytest in the command, and nothing behind a package script", () => {
    expect(swapRunner(["pnpm", "exec", "vitest", "run"])).toBe("vitest");
    expect(swapRunner(["node_modules/.bin/vitest", "run"])).toBe("vitest");
    expect(swapRunner(["npx", "jest", "--ci"])).toBe("jest");
    expect(swapRunner(["python", "-m", "pytest", "-q"])).toBe("pytest");
    expect(swapRunner(["uv", "run", "pytest"])).toBe("pytest");
    expect(swapRunner(["node", "/x/fixtures/swap/runners/vitest.mjs"])).toBe("vitest");
    expect(swapRunner(["npm", "test"])).toBeNull();
    expect(swapRunner(["pnpm", "run", "test", "--", "-c", "pytest.ini"])).toBeNull();
  });

  it("appends the changed files and each runner's one flag", () => {
    expect(swapBaseArgs("vitest", ["a.test.ts"])).toEqual(["a.test.ts"]);
    expect(swapBaseArgs("jest", ["[id].test.ts"])).toEqual(["--runTestsByPath", "[id].test.ts"]);
    expect(swapBaseArgs("pytest", ["tests/test_a.py"])).toEqual(["--continue-on-collection-errors", "tests/test_a.py"]);
  });
});

describe("the JUnit details the swap check reads", () => {
  const sources = { files: [{ path: "base.xml", text: fixture("swap/junit/vitest-base.xml") }] };

  it("keeps the file attribute and the failure's type and text only when asked", () => {
    const plain = parseJunitSources(sources).cases[0];
    expect(Object.keys(plain ?? {}).sort()).toEqual(["classname", "id", "message", "name", "status", "suite", "time"]);
    const detailed = parseJunitSources(sources, { details: true }).cases[0];
    expect(detailed?.failureType).toBe("AssertionError");
    expect(detailed?.file).toBe("");
    expect(detailed?.failureText).toContain(" ❯ test/calc.test.ts:6:28");
    const passed = parseJunitSources(sources, { details: true }).cases.find((c) => c.status === "passed");
    expect(passed?.failureType).toBeUndefined();
  });
});

describe("the swap check's summary under the 200-case cap", () => {
  it("counts the proving cases exactly when the cut left out only other cases", () => {
    const proof = parseSwapReport(fixture("swap/reports/proof.json"));
    if (!proof.ok) throw new Error("proof.json");
    const many = { ...proof.check, truncated: true };
    expect(swapCheckSummary(many)).toContain("Swap check: proof. 1 changed test that passed on the head failed");
    const full = {
      ...proof.check,
      truncated: true,
      cases: Array.from({ length: 200 }, (_, i) => ({
        path: "test/calc.test.ts",
        id: `test/calc.test.ts::t${i}`,
        outcome: "assertion-failed" as const,
        headPassed: true,
      })),
    };
    expect(swapCheckSummary(full)).toContain("Swap check: proof. at least 200 changed tests that passed on the head");
  });
});
