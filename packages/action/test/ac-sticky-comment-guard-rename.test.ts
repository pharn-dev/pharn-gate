import { describe, expect, it } from "vitest";
import { COMMENT_MARKER, commentScopeLine, ownComments, run } from "../src/run.js";
import { harness } from "./harness.js";

// CORE-1222: the sticky comment's marker is `<!-- pharn-guard -->`. A pull request that already has a comment carrying
// it, or the earlier `<!-- pharn-gate -->` (0.14.0 to 0.15.x) or `<!-- pharn-ci -->` (0.13.x and earlier), gets that
// comment updated in place, and never a second one.

const BOT = { login: "github-actions[bot]" };
const MARKERS = [
  { name: "pharn-guard", marker: "<!-- pharn-guard -->" },
  { name: "pharn-gate", marker: "<!-- pharn-gate -->" },
  { name: "pharn-ci", marker: "<!-- pharn-ci -->" },
] as const;
const NEW_SCOPE = commentScopeLine("CI", "ci");

function scopeOf(name: string, job: string): string {
  return `<!-- ${name} scope: CI/${job} -->`;
}

describe("CORE-1222: the sticky comment across the pharn-gate to pharn-guard rename", () => {
  it("writes the pharn-guard marker and scope line", async () => {
    expect(COMMENT_MARKER).toBe("<!-- pharn-guard -->");
    expect(NEW_SCOPE).toBe("<!-- pharn-guard scope: CI/ci -->");
    const h = harness({ existingComments: [] });
    h.deps.context.workflow = "CI";
    h.deps.context.job = "ci";

    await run(h.deps);

    expect(h.comments).toHaveLength(1);
    expect(h.comments[0]?.body?.startsWith("<!-- pharn-guard -->\n<!-- pharn-guard scope: CI/ci -->\n")).toBe(true);
    expect(h.comments[0]?.body).toContain("## 🛡️ Pharn Guard ·");
  });

  for (const { name, marker } of MARKERS) {
    it(`updates an existing scoped ${name} comment in place and creates no second comment, twice in a row`, async () => {
      const h = harness({
        existingComments: [{ id: 42, body: `${marker}\n${scopeOf(name, "ci")}\nold report`, user: BOT }],
      });
      h.deps.context.workflow = "CI";
      h.deps.context.job = "ci";

      await run(h.deps);
      await run(h.deps);

      expect(h.comments).toHaveLength(1);
      expect(h.comments[0]?.id).toBe(42);
      expect(h.comments[0]?.body?.startsWith(`${COMMENT_MARKER}\n${NEW_SCOPE}\n`)).toBe(true);
      expect(h.infos.filter((line) => line === "updated Pharn Guard comment 42")).toHaveLength(2);
      expect(h.infos).not.toContain("created Pharn Guard comment");
    });

    it(`updates an existing unscoped ${name} comment in place`, async () => {
      const h = harness({ existingComments: [{ id: 17, body: `${marker}\nold report before scopes`, user: BOT }] });
      h.deps.context.workflow = "CI";
      h.deps.context.job = "ci";

      await run(h.deps);

      expect(h.comments).toHaveLength(1);
      expect(h.comments[0]?.id).toBe(17);
      expect(h.comments[0]?.body?.startsWith(`${COMMENT_MARKER}\n${NEW_SCOPE}\n`)).toBe(true);
    });

    it(`leaves a ${name} comment of another workflow and job alone and creates one for this scope`, async () => {
      const otherBody = `${marker}\n${scopeOf(name, "lint")}\nother report`;
      const h = harness({ existingComments: [{ id: 9, body: otherBody, user: BOT }] });
      h.deps.context.workflow = "CI";
      h.deps.context.job = "ci";

      await run(h.deps);

      expect(h.comments).toHaveLength(2);
      expect(h.comments[0]?.body).toBe(otherBody);
      expect(h.comments[1]?.body?.startsWith(`${COMMENT_MARKER}\n${NEW_SCOPE}\n`)).toBe(true);
    });
  }

  it("adopts a comment with each of the three markers for this scope, oldest first, and no other scope", () => {
    const comments = MARKERS.flatMap(({ name, marker }, i) => [
      { id: 10 + i, body: `${marker}\n${scopeOf(name, "ci")}\nsame`, user: BOT },
      { id: 20 + i, body: `${marker}\n${scopeOf(name, "lint")}\nother`, user: BOT },
    ]);
    expect(ownComments(comments, null, NEW_SCOPE, null).map((c) => c.id)).toEqual([10, 11, 12]);
  });

  it("keeps one comment when duplicates with all three markers exist: the oldest is updated, the rest are deleted", async () => {
    const h = harness({
      existingComments: MARKERS.map(({ name, marker }, i) => ({
        id: 30 + i,
        body: `${marker}\n${scopeOf(name, "ci")}\nold`,
        user: BOT,
      })),
    });
    h.deps.context.workflow = "CI";
    h.deps.context.job = "ci";

    await run(h.deps);

    expect(h.comments).toHaveLength(1);
    expect(h.comments[0]?.id).toBe(30);
    expect(h.comments[0]?.body?.startsWith(`${COMMENT_MARKER}\n${NEW_SCOPE}\n`)).toBe(true);
  });

  it("does not adopt a comment that only mentions a marker after its first line", () => {
    const comments = [{ id: 5, body: `quoted:\n<!-- pharn-gate -->\n${scopeOf("pharn-gate", "ci")}`, user: BOT }];
    expect(ownComments(comments, null, NEW_SCOPE, null)).toEqual([]);
  });
});
