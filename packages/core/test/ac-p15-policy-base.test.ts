import { describe, expect, it } from "vitest";
import { parseUnifiedDiff } from "../src/diff/unified.js";
import type { PolicyFileBase } from "../src/policy/agents.js";
import {
  P15_BASE_UNREADABLE_DETAIL,
  P15_PATH_DETAIL,
  P15_SOURCES_UNAVAILABLE_DETAIL,
  P15_STRICTEST,
  policyFileBaseUnknown,
} from "../src/policy/rules/p15.js";
import type { PolicyDocument } from "../src/policy/types.js";
import { appPolicy, filePolicy, p15, p15Messages, runP15 } from "./p15-run.js";

// CORE-470, the gap PR #408's second review left open: a fix pull request that edits the `file:` policy whose merge-base
// copy cannot be read (no local diff, as in PR-number mode or with a compare-API diff, or a copy that cannot be parsed)
// could delete `policy.rules.P15` from its own copy, and nothing named the change. P15 now fails closed: it judges the
// pull request at its strictest level (P15_STRICTEST) whatever the head copy sets, and names why. The cases edit
// `.pharn/policy.json` (the head copy deletes P15) and `src/cart.ts`; `edits-policy-file` adds no test,
// `edits-policy-file-tested` modifies a test that imports src/cart.ts and adds an assertion. Every report is validated
// against schema/report.v2.json.

const FIX = ["INC-42"];
const UNREADABLE: PolicyFileBase = { kind: "unreadable" };
const document = (P15?: string): PolicyDocument =>
  (P15 === undefined ? { version: 1 } : { version: 1, policy: { rules: { P15 } } }) as PolicyDocument;
const sorted = <T extends { detail: string }>(violations: T[]) =>
  [...violations].sort((a, b) => (a.detail < b.detail ? -1 : a.detail > b.detail ? 1 : 0));

const FAILS_CLOSED = sorted([
  { id: "P15", severity: P15_STRICTEST, path: "src/cart.ts", line: null, detail: P15_PATH_DETAIL },
  { id: "P15", severity: P15_STRICTEST, path: null, line: null, detail: P15_BASE_UNREADABLE_DETAIL },
]);
const SENTENCE =
  "This pull request edits the policy file, and its version at the merge base could not be read, so P15 was applied at its strictest level whatever the pull request's version sets.";

describe("P15 fails closed when a fix pull request edits a file: policy whose merge-base copy was not read", () => {
  it("must trigger: the head copy deletes P15 and the base copy is unreadable or not read; P15 judges at its strictest and says why", () => {
    for (const [name, base] of [
      ["unreadable", UNREADABLE],
      ["not read", undefined],
    ] as const) {
      const report = runP15({
        case: "edits-policy-file",
        policy: filePolicy(document()),
        ...(base === undefined ? {} : { base }),
        fixes: FIX,
      });
      expect(sorted(p15(report)), name).toEqual(FAILS_CLOSED);
      const messages = p15Messages(report);
      expect(messages, name).toHaveLength(1);
      expect(messages[0]?.level, name).toBe("warn");
      expect(messages[0]?.text, name).toContain(SENTENCE);
    }
  });

  it("must trigger: a head copy that sets P15 lower than the strictest level does not lower it", () => {
    for (const value of ["off", "info", "warn"]) {
      const report = runP15({
        case: "edits-policy-file",
        policy: filePolicy(document(value)),
        base: UNREADABLE,
        fixes: FIX,
      });
      expect(sorted(p15(report)), value).toEqual(FAILS_CLOSED);
    }
    // A head copy above the strictest level is capped to it, as without the edit, and the message says so too.
    const capped = runP15({
      case: "edits-policy-file",
      policy: filePolicy(document("block")),
      base: UNREADABLE,
      fixes: FIX,
    });
    expect(sorted(p15(capped))).toEqual(FAILS_CLOSED);
    expect(p15Messages(capped)[0]?.text).toContain("The policy sets P15 to block;");
  });

  it("must trigger: with no local test sources (a compare-API diff) it fails closed on the sources and names the base", () => {
    const report = runP15({
      case: "edits-policy-file",
      policy: filePolicy(document()),
      base: UNREADABLE,
      fixes: FIX,
      extra: { testSources: undefined },
    });
    expect(sorted(p15(report))).toEqual(
      sorted([
        { id: "P15", severity: P15_STRICTEST, path: null, line: null, detail: P15_SOURCES_UNAVAILABLE_DETAIL },
        { id: "P15", severity: P15_STRICTEST, path: null, line: null, detail: P15_BASE_UNREADABLE_DETAIL },
      ]),
    );
  });

  it("must not trigger: a base copy read as a document that never set P15, or a base the pull request adds, leaves P15 off", () => {
    for (const [name, base] of [
      ["base read, no P15", { kind: "document", document: document() }],
      ["file added by the pull request", { kind: "absent" }],
    ] as Array<[string, PolicyFileBase]>) {
      const report = runP15({ case: "edits-policy-file", policy: filePolicy(document()), base, fixes: FIX });
      expect(p15(report), name).toEqual([]);
      expect(p15Messages(report), name).toEqual([]);
    }
  });

  it("must not trigger: a pull request that names no incident, or does not edit the policy file, is judged as before", () => {
    const unnamed = runP15({ case: "edits-policy-file", policy: filePolicy(document()), base: UNREADABLE });
    expect(p15(unnamed), "no incident named").toEqual([]);
    const untouched = runP15({ case: "no-test", policy: filePolicy(document()), base: UNREADABLE, fixes: FIX });
    expect(p15(untouched), "the diff does not edit .pharn/policy.json").toEqual([]);
    const app = runP15({ case: "edits-policy-file", policy: appPolicy(document()), base: UNREADABLE, fixes: FIX });
    expect(p15(app), "an app policy is not the file the pull request edits").toEqual([]);
  });

  it("must not trigger: a fix pull request whose changed test exercises the change gets nothing, the base finding included", () => {
    const report = runP15({
      case: "edits-policy-file-tested",
      policy: filePolicy(document()),
      base: UNREADABLE,
      fixes: FIX,
    });
    expect(p15(report)).toEqual([]);
    expect(p15Messages(report)).toEqual([]);
  });

  // The second review of #410, finding 6: the diff names the policy file as the new or the old path of a rename.
  it("policyFileBaseUnknown: a rename onto the policy path or away from it is an edit of the policy file", () => {
    const rename = (from: string, to: string) =>
      parseUnifiedDiff(
        [`diff --git a/${from} b/${to}`, "similarity index 90%", `rename from ${from}`, `rename to ${to}`, ""].join(
          "\n",
        ),
      );
    const policy = filePolicy(document());
    expect(policyFileBaseUnknown(policy, rename(".pharn/old.json", ".pharn/policy.json"), UNREADABLE), "onto").toBe(
      true,
    );
    expect(policyFileBaseUnknown(policy, rename(".pharn/policy.json", ".pharn/old.json"), UNREADABLE), "away").toBe(
      true,
    );
    expect(policyFileBaseUnknown(policy, rename(".pharn/a.json", ".pharn/b.json"), UNREADABLE), "another file").toBe(
      false,
    );
    expect(policyFileBaseUnknown(policy, null, UNREADABLE), "no diff").toBe(false);
    expect(
      policyFileBaseUnknown(appPolicy(document()), rename(".pharn/old.json", ".pharn/policy.json"), UNREADABLE),
    ).toBe(false);
  });
});
