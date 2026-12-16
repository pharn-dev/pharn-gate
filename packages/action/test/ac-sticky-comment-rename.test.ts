import { describe, expect, it } from "vitest";
import { COMMENT_MARKER, commentScopeLine, ownComments, run } from "../src/run.js";
import { harness } from "./harness.js";

// CORE-788 Scope 7 / AC 6: a pull request that already has a pharn-ci comment gets that comment updated in place by
// Pharn Guard rather than receiving a second comment.

const BOT = { login: "github-actions[bot]" };
const LEGACY_MARKER = "<!-- pharn-ci -->";
const LEGACY_SCOPE = "<!-- pharn-ci scope: CI/ci -->";
const LEGACY_OTHER_SCOPE = "<!-- pharn-ci scope: CI/lint -->";
const NEW_SCOPE = commentScopeLine("CI", "ci");

describe("CORE-788: sticky PR comment updates across the pharn-ci to pharn-gate rename", () => {
  it("updates an existing scoped pharn-ci comment in place without creating a second comment", async () => {
    const h = harness({
      existingComments: [{ id: 42, body: `${LEGACY_MARKER}\n${LEGACY_SCOPE}\n## 🛡️ pharn-ci · ✅ Pass`, user: BOT }],
    });
    h.deps.context.workflow = "CI";
    h.deps.context.job = "ci";

    await run(h.deps);

    expect(h.comments).toHaveLength(1);
    expect(h.comments[0]?.id).toBe(42);
    expect(h.comments[0]?.body?.startsWith(`${COMMENT_MARKER}\n${NEW_SCOPE}\n`)).toBe(true);
    expect(h.comments[0]?.body).toContain("## 🛡️ Pharn Guard ·");
    expect(h.infos).toContain("updated Pharn Guard comment 42");
  });

  it("updates an existing unscoped legacy pharn-ci comment in place", async () => {
    const h = harness({
      existingComments: [{ id: 17, body: `${LEGACY_MARKER}\nold report before scopes`, user: BOT }],
    });
    h.deps.context.workflow = "CI";
    h.deps.context.job = "ci";

    await run(h.deps);

    expect(h.comments).toHaveLength(1);
    expect(h.comments[0]?.id).toBe(17);
    expect(h.comments[0]?.body?.startsWith(`${COMMENT_MARKER}\n${NEW_SCOPE}\n`)).toBe(true);
  });

  it("leaves a pharn-ci comment from another workflow/job scope untouched and creates a comment for this scope", async () => {
    const otherBody = `${LEGACY_MARKER}\n${LEGACY_OTHER_SCOPE}\n## 🛡️ pharn-ci · ✅ Pass`;
    const h = harness({
      existingComments: [{ id: 9, body: otherBody, user: BOT }],
    });
    h.deps.context.workflow = "CI";
    h.deps.context.job = "ci";

    await run(h.deps);

    expect(h.comments).toHaveLength(2);
    expect(h.comments[0]?.id).toBe(9);
    expect(h.comments[0]?.body).toBe(otherBody);
    expect(h.comments[1]?.body?.startsWith(`${COMMENT_MARKER}\n${NEW_SCOPE}\n`)).toBe(true);
  });

  it("recognizes both the legacy pharn-ci marker and the current marker in ownComments for the same scope", () => {
    const matched = ownComments(
      [
        { id: 1, body: `${LEGACY_MARKER}\n${LEGACY_SCOPE}\nold`, user: BOT },
        { id: 2, body: `${COMMENT_MARKER}\n${NEW_SCOPE}\nnew`, user: BOT },
        { id: 3, body: `${LEGACY_MARKER}\n${LEGACY_OTHER_SCOPE}\nother`, user: BOT },
      ],
      null,
      NEW_SCOPE,
      null,
    );
    expect(matched.map((c) => c.id)).toEqual([1, 2]);
  });
});
