import { describe, expect, it } from "vitest";
import { EXIT_ERROR, main } from "../src/main.js";
import { coverage, fakeDeps } from "./fake-deps.js";

// CORE-614: when the change touches a root coverage.py file, the CLI takes the five root names from `git ls-tree HEAD`.
// If that listing fails, the index list could hide the file coverage.py reads at HEAD, so the run fails closed with exit
// 2 instead of comparing TI09's root settings from it.

const touchSetupCfg = [
  "diff --git a/setup.cfg b/setup.cfg",
  "index 1111111..2222222 100644",
  "--- a/setup.cfg",
  "+++ b/setup.cfg",
  "@@ -1,2 +1,4 @@",
  " [metadata]",
  " name = x",
  "+[coverage:report]",
  "+fail_under = 60",
  "",
].join("\n");

const args = ["check", "--coverage", "lcov.info", "--format", "json"];

describe("pharn-guard check when git cannot list HEAD", () => {
  it("exits 2 naming the failed ls-tree when the change touches a root coverage.py file, and writes no report", async () => {
    const fake = fakeDeps(coverage, {
      diff: touchSetupCfg,
      "ls-files": "setup.cfg\0app.py\0",
      "ls-tree": new Error("fatal: not a valid object name HEAD"),
    });
    expect(await main(args, fake)).toBe(EXIT_ERROR);
    expect(fake.err).toContain("git ls-tree HEAD failed, so the root coverage.py files at HEAD are not known");
    expect(fake.out).toBe("");
  });

  it("does not list HEAD at all when the change touches no root coverage.py file", async () => {
    const fake = fakeDeps(coverage, { "ls-tree": new Error("fatal: not a valid object name HEAD") });
    expect(await main(args, fake)).not.toBe(EXIT_ERROR);
    expect(fake.err).not.toContain("git ls-tree HEAD failed, so the root coverage.py files");
  });
});
