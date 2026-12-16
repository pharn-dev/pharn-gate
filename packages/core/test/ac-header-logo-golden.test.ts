import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { fixture, foldCallout, foldCoverageBar, foldIntegrityColumn, foldRenameToBase } from "./helpers.js";
import { foldHintsToBase } from "./hints-at-base.js";
import { expectValidReport } from "./schema.js";

// pr-comment-logo-2 AC-2. check() and the renderer are loaded inside the test body: the AC tests are written before the
// build, so nothing the build changes may run while the file loads.

/** The one fixed logo line, written here so the test does not reuse the renderer's own constant. */
const LOGO =
  '<img src="https://raw.githubusercontent.com/pharn-dev/pharn-guard/515998146a22a1886341d94236e4138e1777c13a/docs/assets/pharn-logo.svg" alt="pharn" width="48" height="48">';

/** U+1F6E1 U+FE0F, the brand mark, and U+00B7, the separator, as the SPEC writes them. */
const HEADING = "## \u{1F6E1}\u{FE0F} Pharn Guard · ❌ Fail";

/** sha256 of fixtures/golden/report.md as committed before this increment (no logo line), pinned here. */
const GOLDEN_MD_BEFORE_SHA256 = "a92f89d7fd9fa8c81d2a6de24df49b686becb8e4d3f84868a63ef2cde04511c9";

/** Remove the Test integrity section: its heading, an empty line, one fixed line and an empty line. */
function foldTestIntegrity(markdown: string): string {
  const lines = markdown.split("\n");
  const at = lines.indexOf("### 🔍 Test integrity");
  if (at === -1) throw new Error("foldTestIntegrity: no Test integrity heading");
  lines.splice(at, 4);
  return lines.join("\n");
}

describe("renderMarkdown(): the golden report opens with the logo line", () => {
  it("AC-2: the golden rendering is the logo line, an empty line, then the committed report.md unchanged", async () => {
    const { check } = await import("./text-coverage.js");
    const { renderMarkdown } = await import("../src/render/markdown.js");

    const report = check({
      version: "0.1.0",
      coverage: { text: fixture("golden/coverage.info"), format: "lcov" },
      diff: { text: fixture("golden/pr.diff") },
      repoRoot: "/home/runner/work/demo/demo",
      threshold: 80,
      repoFiles: fixture("golden/files.txt").trim().split("\n"),
    });
    expectValidReport(report);
    expect(report.verdict).toBe("fail");

    const lines = renderMarkdown(report).split("\n");
    expect(lines[0]).toBe(LOGO);
    expect(lines[1]).toBe("");
    expect(lines[2]).toBe(HEADING);

    // pr-comment-verdict-callout turned the overview line into a callout on purpose: lines 4 and 5 are its two lines,
    // and the hash below is taken after folding them back into the bare sentence.
    expect(lines[4]).toBe("> [!CAUTION]");
    expect(lines[5]?.startsWith("> **Fail** · ")).toBe(true);

    // Every line after the first two equals the committed golden from before this increment, byte for byte.
    // Report v2 changed the rendering in one place only, the footer's schema version, which is mapped back here.
    // test-integrity-mode added the "🔍 Test integrity" section on purpose: its four lines are folded out first.
    // The comment-layout change added the summary table's Test integrity column on purpose: it is folded out too.
    // The comment-coverage-bar change added the diff-coverage bar line on purpose: it is folded out too.
    // CORE-140 made each hint its code's fix.hint on purpose: the hint lines are folded back too.
    const rendered = foldHintsToBase(
      foldCallout(foldTestIntegrity(foldIntegrityColumn(foldCoverageBar(lines.slice(2).join("\n"))))),
    );
    expect(rendered).toContain("· report schema v2");
    // CORE-788 renamed `pharn-ci` to `pharn-gate` on purpose; fold the name back so every other byte stays pinned.
    const rest = foldRenameToBase(rendered.replace("· report schema v2", "· report schema v1"));
    expect(createHash("sha256").update(rest).digest("hex")).toBe(GOLDEN_MD_BEFORE_SHA256);
  });
});
