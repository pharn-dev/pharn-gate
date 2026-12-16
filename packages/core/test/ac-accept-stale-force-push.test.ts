import { describe, expect, it } from "vitest";

// CORE-589: a force push after the sign-off makes the accept label stale on every run, with no push time.
// decideAcceptLabel is loaded inside the test body: the AC tests are written before the force-push rule exists, so
// nothing the build adds may run while the file loads.

const LABEL = "pharn/accepted";
const AUTHOR = "octo-author";

type Decision = { honoured: true; by: string } | { honoured: false; reason: string };
type Decide = (input: { label: string; authorLogin: string; events: unknown; push?: { at?: unknown } }) => Decision;

/** An earlier `bug` label by the author, the accept label applied by Reviewer-1 at noon, then a force push. */
function eventsWithForcePush(forcePushedAt: string): unknown[] {
  return [
    {
      id: 1001,
      event: "labeled",
      actor: { login: AUTHOR, type: "User" },
      label: { name: "bug", color: "d73a4a" },
      created_at: "2026-10-20T09:00:00Z",
    },
    {
      id: 1002,
      event: "labeled",
      actor: { login: "Reviewer-1", type: "User" },
      label: { name: LABEL, color: "0e8a16" },
      created_at: "2026-10-20T12:00:00Z",
    },
    {
      id: 1003,
      event: "head_ref_force_pushed",
      actor: { login: AUTHOR, type: "User" },
      created_at: forcePushedAt,
    },
  ];
}

async function loadDecide(): Promise<Decide> {
  const core = await import("@pharn-guard/core");
  return core.decideAcceptLabel as unknown as Decide;
}

describe("the force-push rule of the accept label", () => {
  it("AC-2: a force push at or after the newest labeling event makes the label stale with no push time; an earlier one leaves it honoured", async () => {
    const decide = await loadDecide();
    const decideWith = (forcePushedAt: string) =>
      decide({ label: LABEL, authorLogin: AUTHOR, events: eventsWithForcePush(forcePushedAt) });

    expect(decideWith("2026-10-20T12:00:01Z")).toEqual({ honoured: false, reason: "stale" });
    expect(decideWith("2026-10-20T12:00:00Z")).toEqual({ honoured: false, reason: "stale" });
    expect(decideWith("2026-10-20T11:59:59Z")).toEqual({ honoured: true, by: "Reviewer-1" });
  });
});
