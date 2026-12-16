import { describe, expect, it } from "vitest";
import { evaluatePolicyRules } from "../src/policy/rules/evaluate.js";
import {
  P15_DIFF_UNAVAILABLE_DETAIL,
  P15_INDEX_UNAVAILABLE_DETAIL,
  P15_PATH_DETAIL,
  P15_SOURCES_UNAVAILABLE_DETAIL,
  P15_STRICTEST,
  P15_SWAP_UNDETECTED_DETAIL,
  p15SwapResult,
} from "../src/policy/rules/p15.js";
import type { PolicyRuleInput } from "../src/policy/rules/types.js";
import { renderMarkdown } from "../src/render/markdown.js";
import { parseSwapReport } from "../src/swap/parse.js";
import { fixture } from "./helpers.js";
import { appPolicy, filePolicy, p15, p15Messages, p15Policy, runP15 } from "./p15-run.js";
import type { TextCheckInput } from "./text-coverage.js";

// CORE-470 (L3.3): policy rule P15. A pull request that names an incident it fixes (`meta.fixes`, L3.2) must change a
// test that exercises what it changes: each changed source file the tests-exercise check asks about must be imported
// directly by a test file the pull request adds or modifies that keeps or raises its assertion count. Off by default.
// P15 ships at warn only (the precision corpora, docs/PRECISION.md): a policy's `block` applies as `warn`, so the runs
// below under the block policy carry warn findings. Every report is validated against schema/report.v2.json.

const FIX = ["INC-42"];
const BLOCK = appPolicy(p15Policy("policy-block.json"));
const CAPPED =
  "The policy sets P15 to block; this release applies P15 as a warning at most, because its evidence (a direct import and an assertion count) blocks too many pull requests whose tests do exercise the change.";
const pathFinding = (path: string, severity = "warn") => ({
  id: "P15",
  severity,
  path,
  line: null,
  detail: P15_PATH_DETAIL,
});

describe("P15 on a fix pull request (the issue's fixtures)", () => {
  it("a test the PR modifies imports the changed file and adds an assertion: no finding", () => {
    const report = runP15({ case: "imports", policy: BLOCK, fixes: FIX });
    expect(p15(report)).toEqual([]);
    expect(p15Messages(report)).toEqual([]);
    expect(report.policy?.violations).toEqual([]);
  });

  it("the PR changes a source file and no test: one finding with the path and fix kind add-test, at warn", () => {
    const report = runP15({ case: "no-test", policy: BLOCK, fixes: FIX });
    expect(p15(report)).toEqual([pathFinding("src/cart.ts")]);
    const violation = report.policy?.violations.find((v) => v.id === "P15");
    expect(violation?.fix).toEqual({
      kind: "add-test",
      target: "src/cart.ts",
      hint: "Add or change a test file that imports the changed source file directly and asserts on what the fix changes, so it fails on the code before the fix.",
    });
    const messages = p15Messages(report);
    expect(messages).toHaveLength(1);
    expect(messages[0]?.level).toBe("warn");
    expect(messages[0]?.text).toBe(
      `This pull request names an incident it fixes, and 1 changed source file is not exercised by a test file it adds or modifies: \`src/cart.ts\`. A file counts when such a test file imports it directly and keeps or raises its assertion count. ${CAPPED}`,
    );
    expect(messages[0]?.fix?.kind).toBe("add-test");
    expect(report.verdict).toBe("warn");
  });

  it("the PR's only test change removes an assertion from the test that imports the file: a finding", () => {
    const report = runP15({ case: "fewer-assertions", policy: BLOCK, fixes: FIX });
    expect(p15(report)).toEqual([pathFinding("src/cart.ts")]);
  });

  it("the same change without an incident id: no finding, and the report is the one a run with no policy rule gives", () => {
    for (const fixes of [undefined, [], ["not valid"], ["x".repeat(65)]]) {
      const report = runP15({ case: "no-test", policy: BLOCK, ...(fixes === undefined ? {} : { fixes }) });
      expect(p15(report), JSON.stringify(fixes)).toEqual([]);
      expect(p15Messages(report)).toEqual([]);
      expect(JSON.stringify(report)).toBe(JSON.stringify(runP15({ case: "no-test", policy: BLOCK })));
    }
  });

  it("a config-only fix asks about no source file: no finding", () => {
    const report = runP15({ case: "config-only", policy: BLOCK, fixes: FIX });
    expect(p15(report)).toEqual([]);
    expect(report.policy?.violations).toEqual([]);
  });

  it("an integration test with no direct import of the changed module is no evidence without the swap check", () => {
    // The swap evidence (L3.5, CORE-786) is not wired yet: see the seam test below.
    const report = runP15({ case: "integration", policy: BLOCK, fixes: FIX });
    expect(p15(report)).toEqual([pathFinding("src/cart.ts")]);
  });
});

describe("P15 severity: off by default, set by policy.rules.P15", () => {
  it("a policy that does not name P15, or sets it off, gives the report of a run without incident ids, byte for byte", () => {
    for (const name of ["policy-no-key.json", "policy-off.json"]) {
      for (const policy of [appPolicy(p15Policy(name)), filePolicy(p15Policy(name))]) {
        const fixed = runP15({ case: "no-test", policy, fixes: FIX });
        const plain = runP15({ case: "no-test", policy });
        expect(JSON.stringify(fixed), `${policy.source} ${name}`).toBe(JSON.stringify(plain));
        expect(p15(fixed)).toEqual([]);
      }
    }
  });

  it("with no policy at all the ids change nothing", () => {
    const fixed = runP15({ case: "no-test", fixes: FIX });
    expect(JSON.stringify(fixed)).toBe(JSON.stringify(runP15({ case: "no-test" })));
    expect(fixed.policy).toBeUndefined();
  });

  it("warn gives a warn finding and a warning, and does not fail the check; the message names no cap", () => {
    for (const policy of [appPolicy(p15Policy("policy-warn.json")), filePolicy(p15Policy("policy-warn.json"))]) {
      const report = runP15({ case: "no-test", policy, fixes: FIX });
      expect(p15(report)).toEqual([pathFinding("src/cart.ts", "warn")]);
      expect(p15Messages(report)[0]?.level).toBe("warn");
      expect(p15Messages(report)[0]?.text).not.toContain("sets P15 to block");
      expect(report.verdict).not.toBe("fail");
    }
  });

  it("P15 ships at warn only: block applies as warn and the message says so; info applies as info", () => {
    expect(P15_STRICTEST).toBe("warn");
    for (const policy of [BLOCK, filePolicy(p15Policy("policy-block.json"))]) {
      const report = runP15({ case: "no-test", policy, fixes: FIX });
      expect(p15(report)).toEqual([pathFinding("src/cart.ts", "warn")]);
      expect(p15Messages(report)[0]?.text.endsWith(CAPPED)).toBe(true);
      expect(report.verdict).toBe("warn");
    }
    const info = runP15({
      case: "no-test",
      policy: appPolicy({ version: 1, policy: { rules: { P15: "info" } } }),
      fixes: FIX,
    });
    expect(p15(info)).toEqual([pathFinding("src/cart.ts", "info")]);
    expect(p15Messages(info)[0]?.level).toBe("info");
  });

  it("a file: policy that sets P15 applies it: any value raises the default off", () => {
    const report = runP15({ case: "no-test", policy: filePolicy(p15Policy("policy-block.json")), fixes: FIX });
    expect(p15(report)).toEqual([pathFinding("src/cart.ts")]);
  });
});

describe("P15 cannot be dodged by the pull request's own settings", () => {
  it("a .pharn/ci.yml the PR edits to exclude its changed file does not remove the finding", () => {
    const report = runP15({
      case: "config-excludes",
      policy: BLOCK,
      fixes: FIX,
      extra: { exclude: ["src/cart.ts"] },
    });
    expect(p15(report)).toEqual([pathFinding("src/cart.ts")]);
    // Control: the tests-exercise warning reads the exclusions as given, so it asks about nothing.
    expect(report.testIntegrity.exercise).toBeUndefined();
  });

  it("exclusions the PR did not write (the config is not in the diff) still leave a file out", () => {
    const report = runP15({ case: "no-test", policy: BLOCK, fixes: FIX, extra: { exclude: ["src/cart.ts"] } });
    expect(p15(report)).toEqual([]);
  });

  it("test integrity off: the test files are still indexed when the sources were given", () => {
    const report = runP15({
      case: "no-test",
      policy: BLOCK,
      fixes: FIX,
      extra: { testIntegrityMode: { input: "off" } },
    });
    expect(p15(report)).toEqual([pathFinding("src/cart.ts")]);
    const passing = runP15({
      case: "imports",
      policy: BLOCK,
      fixes: FIX,
      extra: { testIntegrityMode: { input: "off" } },
    });
    expect(p15(passing)).toEqual([]);
  });
});

describe("P15 fails closed when it cannot check", () => {
  const pathless = (detail: string) => [{ id: "P15", severity: "warn", path: null, line: null, detail }];

  it("no diff: one path-less finding", () => {
    const report = runP15({
      case: "no-test",
      policy: BLOCK,
      fixes: FIX,
      extra: { diff: { unavailable: "git diff failed" } },
    });
    expect(p15(report)).toEqual(pathless(P15_DIFF_UNAVAILABLE_DETAIL));
    expect(p15Messages(report)[0]?.text).toBe(
      `This pull request names an incident it fixes, and whether its tests exercise the change could not be checked, because the diff is unavailable. ${CAPPED}`,
    );
  });

  it("no test sources (a compare-API diff, PR-number mode, test integrity off in an adapter): one path-less finding", () => {
    const report = runP15({ case: "no-test", policy: BLOCK, fixes: FIX, extra: { testSources: undefined } });
    expect(p15(report)).toEqual(pathless(P15_SOURCES_UNAVAILABLE_DETAIL));
    const unreadable = runP15({
      case: "no-test",
      policy: BLOCK,
      fixes: FIX,
      extra: { testSources: { base: { files: [], dropped: [] }, head: { unavailable: "git show failed" } } },
    });
    expect(p15(unreadable)).toEqual(pathless(P15_SOURCES_UNAVAILABLE_DETAIL));
  });

  it("touched test files that could not be indexed: one path-less finding", () => {
    const report = runP15({
      case: "imports",
      policy: BLOCK,
      fixes: FIX,
      extra: { testSources: { base: { unavailable: "git show failed" }, head: { files: [], dropped: [] } } },
    });
    expect(p15(report)).toEqual(pathless(P15_INDEX_UNAVAILABLE_DETAIL));
  });

  it("a direct caller that gives no exercise result fails closed", () => {
    const evaluation = evaluatePolicyRules({
      policy: BLOCK,
      agentSetupFileCount: 1,
      agentTools: [],
      repoFiles: ["src/cart.ts"],
      diff: [],
      configPath: null,
      ignored: [],
      fixes: FIX,
    });
    expect(evaluation.violations.map((v) => v.detail)).toEqual([P15_SOURCES_UNAVAILABLE_DETAIL]);
  });
});

describe("P15 fails closed only for a change it asks about (second review of PR #408)", () => {
  const pathless = (detail: string) => [{ id: "P15", severity: "warn", path: null, line: null, detail }];
  const unread = { testSources: undefined };
  const baseUnreadable = {
    testSources: {
      base: { unavailable: "git show failed" },
      head: { files: [{ path: "src/cart.test.ts", text: "" }], dropped: [] },
    },
  };
  // The test hunk of fixtures/policy-rules/p15/imports alone: a fix pull request that changes only a test file.
  const testOnly = {
    text: fixture("policy-rules/p15/imports/change.diff").split("diff --git a/src/cart.ts")[0] as string,
  };

  it("a docs-only or config-only fix whose test files were not read gives nothing", () => {
    for (const name of ["docs-only", "config-only"]) {
      const report = runP15({ case: name, policy: BLOCK, fixes: FIX, extra: unread });
      expect(p15(report), name).toEqual([]);
      expect(p15Messages(report), name).toEqual([]);
    }
  });

  it("a test-only fix whose merge base could not be read gives nothing", () => {
    const report = runP15({ case: "imports", policy: BLOCK, fixes: FIX, extra: { ...baseUnreadable, diff: testOnly } });
    expect(p15(report)).toEqual([]);
  });

  it("a source change with the same unread or uncompared test files still fails closed, and the text names the cause", () => {
    const report = runP15({ case: "no-test", policy: BLOCK, fixes: FIX, extra: unread });
    expect(p15(report)).toEqual(pathless(P15_SOURCES_UNAVAILABLE_DETAIL));
    expect(p15Messages(report)[0]?.text).toBe(
      `This pull request names an incident it fixes, and whether its tests exercise the change could not be checked, because its test files were not read (test integrity is off, the run has no local diff, or the test files could not be read at head). ${CAPPED}`,
    );
    const uncompared = runP15({ case: "imports", policy: BLOCK, fixes: FIX, extra: baseUnreadable });
    expect(p15(uncompared)).toEqual(pathless(P15_INDEX_UNAVAILABLE_DETAIL));
    expect(p15Messages(uncompared)[0]?.text).toBe(
      `This pull request names an incident it fixes, and whether its tests exercise the change could not be checked, because the test files it changes could not be compared (the test files at the merge base could not be read, for example in a shallow checkout). ${CAPPED}`,
    );
  });

  it("no Python interpreter: a changed Python test file gives no evidence, and the JS/TS evidence still counts", () => {
    const report = runP15({
      case: "mixed-python",
      policy: BLOCK,
      fixes: FIX,
      extra: { pythonTestIndex: { available: false, reason: "python-not-found" } },
    });
    // src/cart.ts is exercised by src/cart.test.ts; app/util.py is asked, and tests/test_util.py gives no evidence.
    expect(p15(report)).toEqual([pathFinding("app/util.py")]);
  });
});

describe("P15 takes the swap check's result as evidence (L3.5, CORE-786)", () => {
  /** A swap report fixture as check() takes it, parsed by core's own reader. */
  const swap = (name: string): NonNullable<TextCheckInput["swapCheck"]> => {
    const parsed = parseSwapReport(fixture(`policy-rules/p15/${name}`));
    if (!parsed.ok) throw new Error(`fixture ${name} is not a swap report: ${parsed.reason}`);
    return { check: parsed.check };
  };

  it("an integration test with no direct import of the changed module and a swap result of proof gives no P15 violation", () => {
    const report = runP15({
      case: "integration",
      policy: BLOCK,
      fixes: FIX,
      extra: { swapCheck: swap("swap-proof.json") },
    });
    expect(p15(report)).toEqual([]);
    expect(p15Messages(report)).toEqual([]);
    expect(report.swapCheck?.result).toBe("proof");
    // Control: the same change without the swap report is a violation (no direct import).
    expect(p15(runP15({ case: "integration", policy: BLOCK, fixes: FIX }))).toEqual([pathFinding("src/cart.ts")]);
  });

  it("tests-do-not-detect-change is a violation even when the test imports the file and adds an assertion", () => {
    const report = runP15({
      case: "imports",
      policy: BLOCK,
      fixes: FIX,
      extra: { swapCheck: swap("swap-undetected.json") },
    });
    expect(p15(report)).toEqual([
      { id: "P15", severity: "warn", path: null, line: null, detail: P15_SWAP_UNDETECTED_DETAIL },
    ]);
    expect(p15Messages(report)[0]?.text).toBe(
      `This pull request names an incident it fixes, and the swap check found that its changed tests pass on the base sources too, so they do not detect the change. ${CAPPED}`,
    );
    // Control: without the swap report the import and the assertion count satisfy P15.
    expect(p15(runP15({ case: "imports", policy: BLOCK, fixes: FIX }))).toEqual([]);
  });

  it("no-proof falls back to the import and the assertion count", () => {
    const flagged = runP15({
      case: "integration",
      policy: BLOCK,
      fixes: FIX,
      extra: { swapCheck: swap("swap-no-proof.json") },
    });
    expect(p15(flagged)).toEqual([pathFinding("src/cart.ts")]);
    const passing = runP15({
      case: "imports",
      policy: BLOCK,
      fixes: FIX,
      extra: { swapCheck: swap("swap-no-proof.json") },
    });
    expect(p15(passing)).toEqual([]);
  });

  it("a change with no source file P15 asks about gives nothing, whatever the swap result", () => {
    for (const name of ["swap-proof.json", "swap-undetected.json", "swap-no-proof.json"]) {
      const report = runP15({ case: "config-only", policy: BLOCK, fixes: FIX, extra: { swapCheck: swap(name) } });
      expect(p15(report), name).toEqual([]);
    }
  });

  it("proof clears P15 for the whole pull request, every flagged file at once, and fail-closed cases too", () => {
    const input = (swapResult: PolicyRuleInput["swapResult"], fixExercise: PolicyRuleInput["fixExercise"]) =>
      evaluatePolicyRules({
        policy: BLOCK,
        agentSetupFileCount: 1,
        agentTools: [],
        repoFiles: ["src/a.ts", "src/b.ts"],
        diff: [],
        configPath: null,
        ignored: [],
        fixes: FIX,
        ...(fixExercise === undefined ? {} : { fixExercise }),
        ...(swapResult === undefined ? {} : { swapResult }),
      }).violations.map((v) => v.path);
    const two = { checked: 2, notExercised: ["src/a.ts", "src/b.ts"] };
    expect(input(undefined, two)).toEqual(["src/a.ts", "src/b.ts"]);
    expect(input("not-applicable", two)).toEqual(["src/a.ts", "src/b.ts"]);
    expect(input("proof", two)).toEqual([]);
    expect(input("proof", { unavailable: "sources" })).toEqual([]);
    expect(input("tests-do-not-detect-change", { checked: 2, notExercised: [] })).toEqual([null]);
    expect(input("tests-do-not-detect-change", { checked: 0, notExercised: [] })).toEqual([]);
  });

  // Second review of ab10f840: in base-only mode the caller's own head JUnit says which tests passed on the head, a trust
  // the Action does not offer (DECISIONS 2026-12-16 point 3(c)), and P15 judges only Action runs. So a base-only `proof`
  // is not evidence for P15; a base-only `tests-do-not-detect-change` still is, since it can only make P15 stricter.
  it("a base-only proof does not satisfy P15: it falls back to the import and the assertion count", () => {
    const report = runP15({
      case: "integration",
      policy: BLOCK,
      fixes: FIX,
      extra: { swapCheck: swap("swap-proof-base-only.json") },
    });
    expect(report.swapCheck).toMatchObject({ result: "proof", mode: "base-only" });
    expect(p15(report)).toEqual([pathFinding("src/cart.ts")]);
    // The same proof from a two-run report clears it (the first case of this block).
    expect(
      p15(runP15({ case: "integration", policy: BLOCK, fixes: FIX, extra: { swapCheck: swap("swap-proof.json") } })),
    ).toEqual([]);
  });

  it("a base-only tests-do-not-detect-change still violates P15", () => {
    const report = runP15({
      case: "imports",
      policy: BLOCK,
      fixes: FIX,
      extra: { swapCheck: swap("swap-undetected-base-only.json") },
    });
    expect(p15(report)).toEqual([
      { id: "P15", severity: "warn", path: null, line: null, detail: P15_SWAP_UNDETECTED_DETAIL },
    ]);
  });

  it("p15SwapResult passes every result through except a proof that is not two-run", () => {
    expect(p15SwapResult(undefined)).toBeUndefined();
    for (const result of ["proof", "tests-do-not-detect-change", "no-proof", "not-applicable"] as const) {
      expect(p15SwapResult({ result, mode: "two-run" }), result).toBe(result);
      expect(p15SwapResult({ result, mode: "base-only" }), result).toBe(result === "proof" ? undefined : result);
    }
  });
});

describe("P15 in the PR comment", () => {
  it("the Policy section lists the finding with its hint and never an incident id", () => {
    const report = runP15({ case: "no-test", policy: BLOCK, fixes: ["INC-ZQ77"] });
    const markdown = renderMarkdown(report);
    expect(markdown).toContain(`**P15** \`src/cart.ts\` — ${P15_PATH_DETAIL}`);
    expect(markdown).toContain(
      "  - Hint: Add or change a test file that imports the changed source file directly and asserts on what the fix changes, so it fails on the code before the fix.",
    );
    expect(markdown).not.toContain("INC-ZQ77");
    expect(JSON.stringify(report)).not.toContain("INC-ZQ77");
  });
});
