import { decideAcceptLabel, ignoreAcceptLabel, withAcceptLabel } from "@pharn-guard/core";
import { describe, expect, it } from "vitest";
import { fixture } from "./helpers.js";
import { expectValidReport } from "./schema.js";
import { check } from "./text-coverage.js";

const LABEL = "pharn/accepted";
const AUTHOR = "octo-author";
const events = (name: string): unknown => JSON.parse(fixture(`accept-label/${name}.json`));
const decide = (name: string, push?: { at?: unknown }) =>
  decideAcceptLabel({ label: LABEL, authorLogin: AUTHOR, events: events(name), ...(push ? { push } : {}) });

describe("the accept label after a push (fixtures)", () => {
  it("is stale when the push is not earlier than the label, honoured when it is", () => {
    expect(decide("events-reviewer-noon", { at: "2026-10-20T13:00:00Z" })).toEqual({
      honoured: false,
      reason: "stale",
    });
    expect(decide("events-reviewer-noon", { at: "2026-10-20T12:00:00Z" })).toEqual({
      honoured: false,
      reason: "stale",
    });
    expect(decide("events-reviewer-noon", { at: "2026-10-20T11:00:00Z" })).toEqual({
      honoured: true,
      by: "Reviewer-1",
    });
  });

  it("is stale after a later force push, honoured after an earlier one, with no push", () => {
    expect(decide("events-force-pushed-after")).toEqual({ honoured: false, reason: "stale" });
    expect(decide("events-force-pushed-before")).toEqual({ honoured: true, by: "Reviewer-1" });
    expect(decide("events-force-pushed-before", { at: "2026-10-20T11:00:00Z" })).toEqual({
      honoured: true,
      by: "Reviewer-1",
    });
  });

  it("reads no time when no push started the run and the list holds no force push", () => {
    const noTimes = [{ event: "labeled", actor: { login: "Reviewer-1", type: "User" }, label: { name: LABEL } }];
    expect(decideAcceptLabel({ label: LABEL, authorLogin: AUTHOR, events: noTimes })).toEqual({
      honoured: true,
      by: "Reviewer-1",
    });
    expect(
      decideAcceptLabel({ label: LABEL, authorLogin: AUTHOR, events: noTimes, push: { at: "2026-10-20T13:00:00Z" } }),
    ).toEqual({
      honoured: false,
      reason: "unreadable",
    });
  });

  it("keeps the earlier reasons: an author's label is never stale", () => {
    const byAuthor = [
      {
        event: "labeled",
        actor: { login: AUTHOR, type: "User" },
        label: { name: LABEL },
        created_at: "2026-10-20T12:00:00Z",
      },
    ];
    expect(
      decideAcceptLabel({ label: LABEL, authorLogin: AUTHOR, events: byAuthor, push: { at: "2026-10-20T13:00:00Z" } }),
    ).toEqual({ honoured: false, reason: "author" });
  });

  it("an unreadable time beats stale", () => {
    expect(decide("events-reviewer-noon", { at: "soon" })).toEqual({ honoured: false, reason: "unreadable" });
    expect(decide("events-reviewer-noon", {})).toEqual({ honoured: false, reason: "unreadable" });
  });

  it("the stale message validates against the schema", () => {
    const block = withAcceptLabel(
      check({
        version: "0.1.0",
        coverage: { text: fixture("golden/coverage.info"), format: "lcov" },
        diff: { text: fixture("accept-label/block.diff") },
        repoRoot: "/home/runner/work/demo/demo",
        threshold: 80,
        repoFiles: fixture("accept-label/files.txt").split("\n").filter(Boolean),
        testIntegrityMode: { input: "block" },
      }),
      LABEL,
    );
    const stale = ignoreAcceptLabel(block, LABEL, "stale");
    expect(stale.messages.find((m) => m.code === "TEST_INTEGRITY_ACCEPT_IGNORED")?.text).toBe(
      `The accept label "${LABEL}" was ignored: commits were pushed after the label was applied, so the label must be applied again.`,
    );
    expectValidReport(stale);
  });
});
