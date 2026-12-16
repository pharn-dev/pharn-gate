import { describe, expect, it } from "vitest";
import { fixture } from "./helpers.js";
import { expectValidReport } from "./schema.js";

// CORE-589: the message of a stale accept label. check() and the accept-label functions are loaded inside the test body:
// the AC tests are written before the `stale` reason exists, so nothing the build adds may run while the file loads.

const REPO_ROOT = "/home/runner/work/demo/demo";
const CUSTOM = "team/tests-ok";
const REPO_FILES = ["package.json", "src/a.ts", "src/a.test.ts"];
/** `|| true` added to the test script (TI10) and an Istanbul hint added to src/a.ts line 12 (TI13). */
const BLOCK_DIFF = [
  "diff --git a/package.json b/package.json",
  "index 1111111..2222222 100644",
  "--- a/package.json",
  "+++ b/package.json",
  "@@ -7 +7 @@",
  '-    "test": "vitest run",',
  '+    "test": "vitest run || true",',
  "diff --git a/src/a.ts b/src/a.ts",
  "index 1111111..2222222 100644",
  "--- a/src/a.ts",
  "+++ b/src/a.ts",
  "@@ -11,0 +12 @@",
  "+/* istanbul ignore next */",
  "",
].join("\n");
const STALE_TEXT = [
  `The accept label "${CUSTOM}" was ignored: commits were pushed after the label was applied, `,
  "so the label must be applied again.",
].join("");

type Reason = "author" | "not-user" | "no-event" | "unreadable" | "stale";

describe("the stale reason of TEST_INTEGRITY_ACCEPT_IGNORED", () => {
  it("AC-4: ignoring the label as stale adds one warn message that names the label and says it must be applied again; the blocks stand and the report validates", async () => {
    const core = await import("@pharn-guard/core");
    const { check } = await import("./text-coverage.js");
    const ignore = core.ignoreAcceptLabel as unknown as (
      report: ReturnType<typeof check>,
      label: string,
      reason: Reason,
    ) => ReturnType<typeof check>;
    const block = core.withAcceptLabel(
      check({
        version: "0.1.0",
        coverage: { text: fixture("golden/coverage.info"), format: "lcov" },
        diff: { text: BLOCK_DIFF },
        repoRoot: REPO_ROOT,
        threshold: 80,
        repoFiles: REPO_FILES,
        testIntegrityMode: { input: "block" },
      }),
      CUSTOM,
    );
    expect(block.testIntegrity.mode).toBe("block");
    expect(block.testIntegrity.signals.map((s) => `${s.id} ${s.severity}`)).toEqual(["TI10 block", "TI13 block"]);

    const stale = ignore(block, CUSTOM, "stale");
    const ignored = stale.messages.filter((m) => m.code === "TEST_INTEGRITY_ACCEPT_IGNORED");
    expect(ignored).toHaveLength(1);
    expect(ignored[0]?.level).toBe("warn");
    expect(ignored[0]?.text).toBe(STALE_TEXT);
    expect(ignored[0]?.text).toContain(CUSTOM);

    // The stale text differs from the text of every other reason.
    for (const reason of ["author", "not-user", "no-event", "unreadable"] as const) {
      const other = ignore(block, CUSTOM, reason).messages.find((m) => m.code === "TEST_INTEGRITY_ACCEPT_IGNORED");
      expect(other?.text, reason).toBeTypeOf("string");
      expect(other?.text, reason).not.toBe(ignored[0]?.text);
    }

    // Every block signal is still a block, the verdict fails and nothing records an acceptance.
    expect(stale.testIntegrity.signals.map((s) => `${s.id} ${s.severity}`)).toEqual(["TI10 block", "TI13 block"]);
    expect(stale.verdict).toBe("fail");
    expect(stale.testIntegrity.accepted ?? null).toBeNull();
    expect(stale.messages.filter((m) => m.code === "TEST_INTEGRITY_ACCEPTED")).toEqual([]);
    expectValidReport(stale);
  });
});
