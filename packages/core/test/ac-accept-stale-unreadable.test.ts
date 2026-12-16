import { describe, expect, it } from "vitest";

// CORE-589: a time the push or force-push rule needs and cannot read makes the accept label `unreadable` (fail closed),
// and an unreadable time beats stale. decideAcceptLabel is loaded inside the test body: the AC tests are written before
// the rules exist, so nothing the build adds may run while the file loads.

const LABEL = "pharn/accepted";
const AUTHOR = "octo-author";
const NOT_SET = Symbol("not set");

type Decision = { honoured: true; by: string } | { honoured: false; reason: string };
type Decide = (input: { label: string; authorLogin: string; events: unknown; push?: { at?: unknown } }) => Decision;

/** The event list of AC-1: Reviewer-1 applies the label at noon (or at `labelledAt`; NOT_SET drops `created_at`). */
function events(labelledAt: unknown = "2026-10-20T12:00:00Z"): unknown[] {
  const labelled: Record<string, unknown> = {
    id: 1002,
    event: "labeled",
    actor: { login: "Reviewer-1", type: "User" },
    label: { name: LABEL, color: "0e8a16" },
  };
  if (labelledAt !== NOT_SET) labelled.created_at = labelledAt;
  return [
    {
      id: 1001,
      event: "labeled",
      actor: { login: AUTHOR, type: "User" },
      label: { name: "bug", color: "d73a4a" },
      created_at: "2026-10-20T09:00:00Z",
    },
    labelled,
  ];
}

/** A force-push event at `at`; NOT_SET drops `created_at`. */
function forcePush(at: unknown): Record<string, unknown> {
  const event: Record<string, unknown> = {
    id: 1003,
    event: "head_ref_force_pushed",
    actor: { login: AUTHOR, type: "User" },
  };
  if (at !== NOT_SET) event.created_at = at;
  return event;
}

const CASES: Array<{ name: string; events: unknown[]; push?: { at?: unknown } }> = [
  { name: "a push whose time is missing", events: events(), push: {} },
  { name: "a push whose time is `not-a-time`", events: events(), push: { at: "not-a-time" } },
  { name: "a push whose time is an empty string", events: events(), push: { at: "" } },
  { name: "a push whose time is the number 0", events: events(), push: { at: 0 } },
  {
    name: "a push at 13:00 while the newest labeling event has no `created_at`",
    events: events(NOT_SET),
    push: { at: "2026-10-20T13:00:00Z" },
  },
  {
    name: "a push at 13:00 while the newest labeling event's `created_at` is `yesterday`",
    events: events("yesterday"),
    push: { at: "2026-10-20T13:00:00Z" },
  },
  { name: "no push and a force-push event with no `created_at`", events: [...events(), forcePush(NOT_SET)] },
  {
    name: "a push at 13:00 and a force-push event with no `created_at`",
    events: [...events(), forcePush(NOT_SET)],
    push: { at: "2026-10-20T13:00:00Z" },
  },
  {
    name: "a push at `not-a-time` and a force push at 12:30, later than the label",
    events: [...events(), forcePush("2026-10-20T12:30:00Z")],
    push: { at: "not-a-time" },
  },
];

describe("a time the accept label's rules need and cannot read", () => {
  for (const c of CASES) {
    it(`AC-3: ${c.name} is unreadable`, async () => {
      const core = await import("@pharn-guard/core");
      const decide = core.decideAcceptLabel as unknown as Decide;
      const input = { label: LABEL, authorLogin: AUTHOR, events: c.events, ...(c.push ? { push: c.push } : {}) };
      expect(decide(input)).toEqual({ honoured: false, reason: "unreadable" });
    });
  }
});
