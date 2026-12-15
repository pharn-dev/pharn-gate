import { describe, expect, it } from "vitest";

// CORE-589: the accept label is stale after a push. decideAcceptLabel is loaded inside the test body: the AC tests are
// written before the push rule exists, so nothing the build adds may run while the file loads. The push input is typed
// here through a local signature, because the target's own type gains it only with the build.

const LABEL = "pharn/accepted";
const AUTHOR = "octo-author";
const LABELLED_AT = "2026-10-20T12:00:00Z";

type Decision = { honoured: true; by: string } | { honoured: false; reason: string };
type Decide = (input: { label: string; authorLogin: string; events: unknown; push?: { at?: unknown } }) => Decision;

/** An earlier `bug` label by the author, then the accept label applied by `login` at noon. */
function eventsBy(login: string): unknown[] {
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
      actor: { login, type: "User" },
      label: { name: LABEL, color: "0e8a16" },
      created_at: LABELLED_AT,
    },
  ];
}

async function loadDecide(): Promise<Decide> {
  const core = await import("@pharn-guard/core");
  return core.decideAcceptLabel as unknown as Decide;
}

describe("the push rule of the accept label", () => {
  it("AC-1: a push at or after the newest labeling event makes the label stale, an earlier push leaves it honoured, and the author's label stays `author`", async () => {
    const decide = await loadDecide();
    const pushedAt = (events: unknown[], at: string) =>
      decide({ label: LABEL, authorLogin: AUTHOR, events, push: { at } });
    const reviewer = eventsBy("Reviewer-1");
    const author = eventsBy(AUTHOR);

    // A push one second after the label, and a push in the same second: the label is not strictly later, so stale.
    expect(pushedAt(reviewer, "2026-10-20T12:00:01Z")).toEqual({ honoured: false, reason: "stale" });
    expect(pushedAt(reviewer, LABELLED_AT)).toEqual({ honoured: false, reason: "stale" });

    // A push one second before the label: the sign-off came after it and counts.
    expect(pushedAt(reviewer, "2026-10-20T11:59:59Z")).toEqual({ honoured: true, by: "Reviewer-1" });

    // The author's own label keeps its reason, whatever the push time.
    expect(pushedAt(author, "2026-10-20T12:00:01Z")).toEqual({ honoured: false, reason: "author" });
  });
});
