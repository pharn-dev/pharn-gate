import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const FIXTURES = fileURLToPath(new URL("../../../fixtures/", import.meta.url));

export function fixture(path: string): string {
  return readFileSync(FIXTURES + path, "utf8");
}

/**
 * Fold the verdict callout back into the bare overview sentence it replaced: the `> [!TIP|WARNING|CAUTION]`
 * line and the `> **<Label>** · <sentence>` line become `<sentence>`. Throws if either line is missing, so a
 * hash taken after folding still means "the output before the callout" and proves the callout is the only change.
 */
export function foldCallout(markdown: string): string {
  const lines = markdown.split("\n");
  const marker = lines.findIndex((l) => /^> \[!(TIP|WARNING|CAUTION)\]$/.test(l));
  if (marker === -1) throw new Error("foldCallout: no alert marker line");
  const content = /^> \*\*(Pass|Warn|Fail)\*\* · (.*)$/.exec(lines[marker + 1] ?? "");
  if (content === null) throw new Error("foldCallout: no callout content line after the marker");
  lines.splice(marker, 2, content[2] as string);
  return lines.join("\n");
}

/** The diff-coverage bar line the comment-coverage-bar change added: 20 cells of `▰`/`▱`, then the percentage. */
const COVERAGE_BAR = /^`[▰▱]{20}` \d+(\.\d+)?%$/;

/**
 * Fold the diff-coverage bar (added by the comment-coverage-bar change on purpose) back out: the bar line and the empty
 * line under it are removed. Throws unless there is exactly one bar line followed by an empty line, so a hash taken
 * after folding still means "the output before the bar" and proves the bar is the only change.
 */
export function foldCoverageBar(markdown: string): string {
  const lines = markdown.split("\n");
  const at = lines.findIndex((l) => COVERAGE_BAR.test(l));
  if (at === -1) throw new Error("foldCoverageBar: no coverage bar line");
  if (lines.findIndex((l, i) => i > at && COVERAGE_BAR.test(l)) !== -1) {
    throw new Error("foldCoverageBar: more than one coverage bar line");
  }
  if (lines[at + 1] !== "") throw new Error("foldCoverageBar: no empty line under the coverage bar");
  lines.splice(at, 2);
  return lines.join("\n");
}

/** The logo line's raw URL before CORE-124 (it followed `main`) and after (pinned to a commit), under the repository's current name. */
const LOGO_URL_MAIN = "https://raw.githubusercontent.com/pharn-dev/pharn-guard/main/docs/assets/pharn-logo.svg";
const LOGO_URL_PINNED =
  "https://raw.githubusercontent.com/pharn-dev/pharn-guard/515998146a22a1886341d94236e4138e1777c13a/docs/assets/pharn-logo.svg";

/**
 * Fold the CORE-124 logo pin back out: the pinned logo URL becomes the `main` URL it was. Throws unless the markdown
 * holds the pinned URL exactly once and no `main` URL, so output compared after folding still means "the output
 * before the pin" and proves the URL is the only change.
 */
export function foldLogoPin(markdown: string): string {
  const parts = markdown.split(LOGO_URL_PINNED);
  if (parts.length !== 2) throw new Error(`foldLogoPin: the pinned logo URL appears ${parts.length - 1} times`);
  if (markdown.includes(LOGO_URL_MAIN)) throw new Error("foldLogoPin: the main logo URL is still there");
  return parts.join(LOGO_URL_MAIN);
}

/** The summary table header and separator the comment-layout change gave the PR comment. */
const INTEGRITY_HEADER = "| Verdict | Diff coverage | Test integrity | Agent setup |";
const INTEGRITY_SEPARATOR = "| --- | --- | --- | --- |";

/**
 * Fold the summary table's Test integrity column (added by the comment-layout change on purpose) back out: the four
 * column header, separator and value row become the three-column table they were. Throws if the table is missing or
 * the value row does not have four cells, so a hash taken after folding still means "the output before the column".
 */
export function foldIntegrityColumn(markdown: string): string {
  const lines = markdown.split("\n");
  const at = lines.indexOf(INTEGRITY_HEADER);
  if (at === -1 || lines[at + 1] !== INTEGRITY_SEPARATOR) throw new Error("foldIntegrityColumn: no four-column table");
  const cells = (lines[at + 2] ?? "").split(" | ");
  if (cells.length !== 4) throw new Error(`foldIntegrityColumn: the value row has ${cells.length} cells`);
  lines.splice(
    at,
    3,
    "| Verdict | Diff coverage | Agent setup |",
    "| --- | --- | --- |",
    [cells[0], cells[1], cells[3]].join(" | "),
  );
  return lines.join("\n");
}

/**
 * Fold the product renames (CORE-788 `pharn-ci` → `pharn-gate`, then CORE-1222 → `pharn-guard`, "Pharn Guard" in prose)
 * back out of a golden markdown render so hashes pinned before them still verify every other byte. Throws unless the
 * new name appears and neither earlier name does.
 */
export function foldRenameToBase(markdown: string): string {
  if (!/Pharn Guard|pharn-guard/.test(markdown)) throw new Error("foldRenameToBase: no Pharn Guard text");
  if (markdown.includes("pharn-ci")) throw new Error("foldRenameToBase: legacy pharn-ci text is still there");
  if (markdown.includes("pharn-gate")) throw new Error("foldRenameToBase: legacy pharn-gate text is still there");
  return markdown.replaceAll(/Pharn Guard|pharn-guard/g, "pharn-ci");
}

/**
 * Fold the renames back out of a report object's `tool.name` (CORE-788 `"pharn-ci"` → `"pharn-gate"`, then CORE-1223
 * → `"pharn-guard"`) to `"pharn-ci"`, asserting the report actually emits `"pharn-guard"`. Nothing else in the report
 * is touched.
 */
export function foldToolNameToBase<T extends { tool?: { name?: unknown } }>(report: T): T {
  if (report.tool?.name !== "pharn-guard") {
    throw new Error(`foldToolNameToBase: expected tool.name "pharn-guard", got ${String(report.tool?.name)}`);
  }
  return { ...report, tool: { ...report.tool, name: "pharn-ci" } };
}

/** A report.json text with `tool.name` folded back to `"pharn-ci"`, written the way the goldens are written. */
export function foldToolNameJsonToBase(text: string): string {
  return `${JSON.stringify(foldToolNameToBase(JSON.parse(text) as { tool?: { name?: unknown } }), null, 2)}\n`;
}
