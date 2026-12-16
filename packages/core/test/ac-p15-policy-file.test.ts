import { describe, expect, it } from "vitest";
import type { PolicyFileBase } from "../src/policy/agents.js";
import type { PolicyDocument } from "../src/policy/types.js";
import { filePolicy, ignoredText, p15, runP15 } from "./p15-run.js";

// CORE-470 (L3.3): a `file:` policy the pull request edits cannot lower P15. Its head copy is united with its copy at
// the merge base (the CORE-348 pattern, applyPolicy), so the stricter value of the two applies, and a head value below
// the base's is named in POLICY_OVERRIDE_IGNORED. P15 applies `warn` at most in this release (P15_STRICTEST), so a
// `block` copy gives warn findings; the record still compares the values the copies set. Every report is validated
// against schema/report.v2.json.

const FIX = ["INC-42"];
const document = (P15?: string): PolicyDocument =>
  (P15 === undefined ? { version: 1 } : { version: 1, policy: { rules: { P15 } } }) as PolicyDocument;
const base = (doc: PolicyDocument): PolicyFileBase => ({ kind: "document", document: doc });
const run = (head: PolicyDocument, baseCopy: PolicyFileBase, fixes: string[] | null = FIX) =>
  runP15({ case: "no-test", policy: filePolicy(head), base: baseCopy, ...(fixes === null ? {} : { fixes }) });
const severities = (head: PolicyDocument, baseCopy: PolicyFileBase) => p15(run(head, baseCopy)).map((v) => v.severity);

const LOWER_HEADS: Array<[string, PolicyDocument]> = [
  ["head info", document("info")],
  ["head off", document("off")],
  ["head deletes the key", { version: 1, policy: { rules: {} } }],
  ["head deletes policy", document()],
];

describe("a file: policy's head copy cannot lower P15 below its merge-base copy", () => {
  it("base warn; head info, off, the key deleted or the whole policy object deleted: the finding stays warn and policy.rules.P15 is named", () => {
    for (const [name, head] of LOWER_HEADS) {
      const report = run(head, base(document("warn")));
      expect(
        p15(report).map((v) => v.severity),
        name,
      ).toEqual(["warn"]);
      expect(ignoredText(report), name).toContain("policy.rules.P15");
    }
  });

  it("base block; head warn or lower: the finding stays at the strictest level this release applies and the head is named", () => {
    for (const [name, head] of [["head warn", document("warn")] as [string, PolicyDocument], ...LOWER_HEADS]) {
      const report = run(head, base(document("block")));
      expect(
        p15(report).map((v) => v.severity),
        name,
      ).toEqual(["warn"]);
      expect(ignoredText(report), name).toContain("policy.rules.P15");
    }
  });

  it("a lowered head is named even when the pull request names no incident (nothing to judge, the record stays)", () => {
    const report = run(document("off"), base(document("warn")), null);
    expect(p15(report)).toEqual([]);
    expect(ignoredText(report)).toContain("policy.rules.P15");
  });

  it("a head that raises the base applies and is not named", () => {
    const report = run(document("warn"), base(document("info")));
    expect(p15(report).map((v) => v.severity)).toEqual(["warn"]);
    expect(ignoredText(report)).not.toContain("policy.rules.P15");
    expect(ignoredText(run(document("block"), base(document("warn"))))).not.toContain("policy.rules.P15");
  });

  it("a head equal to the base is not named", () => {
    for (const value of ["info", "warn", "block"]) {
      expect(ignoredText(run(document(value), base(document(value)))), value).not.toContain("policy.rules.P15");
    }
    expect(severities(document("info"), base(document("info")))).toEqual(["info"]);
  });

  it("a base without P15 lets the head turn it on (the pull request adds the rule), and a file added by the PR applies as it is", () => {
    expect(severities(document("warn"), base(document()))).toEqual(["warn"]);
    expect(severities(document("block"), { kind: "absent" })).toEqual(["warn"]);
    expect(severities(document("off"), { kind: "absent" })).toEqual([]);
  });
});
