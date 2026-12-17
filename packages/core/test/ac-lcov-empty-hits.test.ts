import { describe, expect, it } from "vitest";
import { check as checkParsed } from "../src/check.js";
import { readCoverageChunks } from "../src/chunkInputs.js";
import { parseCoverageCounted } from "../src/coverage/index.js";
import { createLcovReader } from "../src/coverage/lcov.js";
import type { CoverageMap } from "../src/coverage/types.js";
import type { Message, Report } from "../src/report.js";
import { fixture } from "./helpers.js";
import { expectValidReport } from "./schema.js";
import { check as checkText } from "./text-coverage.js";

// CORE-1255: an lcov DA record with an empty or whitespace-only hit count (`DA:2,`) was read as 0 hits, so the line
// counted as uncovered. It is a malformed record now, skipped and counted as `DA:2` without the comma already was. Each
// case runs on the whole text (check() on the coverage text) and streamed (readCoverageChunks on chunked input, then
// check() on the parsed entry, as node-io's readCoverageFiles passes it), and both give the same report.

const SKIPPED = "COVERAGE_LINES_SKIPPED";
const FILE = "coverage/lcov.info";

/** A diff that adds lines 1 and 2 of the new file src/math.ts. */
const DIFF = fixture("diff/new-two-lines.diff");

const base = (threshold: number | null) => ({
  version: "0.1.0",
  diff: { text: DIFF },
  repoFiles: ["src/math.ts"],
  threshold,
});

/** The report for the coverage text, parsed whole. */
const wholeText = (text: string, threshold: number | null): Report =>
  checkText({ ...base(threshold), coverage: { text, file: FILE, format: "auto" } });

async function* asAsync(items: Iterable<string>): AsyncGenerator<string> {
  for (const item of items) yield item;
}

function cut(text: string, size: number): string[] {
  const chunks: string[] = [];
  for (let at = 0; at < text.length; at += size) chunks.push(text.slice(at, at + size));
  return chunks;
}

/** Two chunks at every position, and chunks of 1, 2, 3 and 7 characters; each as written and with CRLF. */
function* chunkings(text: string): Generator<[string, string[]]> {
  for (const [ending, body] of [
    ["LF", text],
    ["CRLF", text.replace(/\n/g, "\r\n")],
  ] as const) {
    for (let at = 0; at <= body.length; at++) yield [`${ending} cut at ${at}`, [body.slice(0, at), body.slice(at)]];
    for (const size of [1, 2, 3, 7]) yield [`${ending} chunks of ${size}`, cut(body, size)];
  }
}

/** The report for the coverage text read as a stream of `chunks`, with the parsed map and the skipped count. */
async function streamed(
  chunks: string[],
  threshold: number | null,
): Promise<{ report: Report; parsed: CoverageMap; skipped: number }> {
  const { choice, parsed, skipped } = await readCoverageChunks(asAsync(chunks), "auto", { literalBackslashes: true });
  if (choice.format === "empty" || choice.format === "unknown") throw new Error(`not lcov: ${choice.format}`);
  const report = checkParsed({
    ...base(threshold),
    coverage: { files: [{ parsed, format: choice.format, file: FILE, ...(skipped > 0 ? { skipped } : {}) }] },
  });
  return { report, parsed, skipped };
}

const toObject = (map: CoverageMap) =>
  Object.fromEntries([...map].map(([path, hits]) => [path, Object.fromEntries(hits)]));

const codes = (report: Report) => (report.messages as readonly Message[]).map((message) => message.code);
const skippedMessages = (report: Report) =>
  (report.messages as readonly Message[]).filter((message) => message.code === SKIPPED);

/** Every chunking of `text`, streamed, gives `map`, `skipped` and the whole-text report. */
async function expectStreamedSame(
  text: string,
  threshold: number | null,
  map: Record<string, Record<number, number>>,
  skipped: number,
): Promise<void> {
  const whole = wholeText(text, threshold);
  expect(parseCoverageCounted(text, "lcov").skipped).toBe(skipped);
  for (const [name, chunks] of chunkings(text)) {
    const read = await streamed(chunks, threshold);
    expect(toObject(read.parsed), name).toEqual(map);
    expect(read.skipped, name).toBe(skipped);
    expectValidReport(read.report);
    expect(read.report, name).toEqual(whole);
  }
}

describe("CORE-1255: lcov DA records with an empty hit count", () => {
  it("AC-1: DA:1,1 and DA:2, give 100% on one coverable line, one skipped record and COVERAGE_LINES_SKIPPED", async () => {
    const text = fixture("lcov/empty-hits-mixed.info");
    const report = wholeText(text, 80);
    expectValidReport(report);
    expect(report.diffCoverage).toMatchObject({ coverableLines: 1, coveredLines: 1, percent: 100 });
    expect(report.verdict).toBe("pass");
    expect(codes(report)).not.toContain("DIFF_COVERAGE_BELOW_THRESHOLD");
    const skipped = skippedMessages(report);
    expect(skipped).toHaveLength(1);
    expect(skipped[0]?.level).toBe("info");
    expect(skipped[0]?.text).toMatch(/^1 malformed coverage record was skipped/);

    await expectStreamedSame(text, 80, { "src/math.ts": { 1: 1 } }, 1);
  });

  it("AC-2: a report whose DA records all have an empty count is COVERAGE_FILE_EMPTY", async () => {
    const text = fixture("lcov/empty-hits-only.info");
    const gated = wholeText(text, 80);
    expectValidReport(gated);
    expect(gated.diffCoverage).toBeNull();
    expect(gated.verdict).toBe("fail");
    const empty = (gated.messages as readonly Message[]).filter((message) => message.code === "COVERAGE_FILE_EMPTY");
    expect(empty).toHaveLength(1);
    expect(empty[0]?.level).toBe("error");
    expect(codes(gated)).not.toContain(SKIPPED);

    const ungated = wholeText(text, null);
    expectValidReport(ungated);
    expect(ungated.diffCoverage).toBeNull();
    expect(
      (ungated.messages as readonly Message[]).find((message) => message.code === "COVERAGE_FILE_EMPTY")?.level,
    ).toBe("warn");

    await expectStreamedSame(text, 80, {}, 2);
    await expectStreamedSame(text, null, {}, 2);
  });

  it("AC-3: an explicit DA:2,0 is still an uncovered line, also beside a DA:2, for the same line", async () => {
    for (const [path, skipped] of [
      ["lcov/empty-hits-explicit-zero.info", 0],
      ["lcov/empty-hits-beside-zero.info", 1],
    ] as const) {
      const text = fixture(path);
      const report = wholeText(text, 80);
      expectValidReport(report);
      expect(report.diffCoverage, path).toMatchObject({ coverableLines: 2, coveredLines: 1, percent: 50 });
      expect(report.verdict, path).toBe("fail");
      expect(codes(report), path).toContain("DIFF_COVERAGE_BELOW_THRESHOLD");
      expect(skippedMessages(report), path).toHaveLength(skipped);

      await expectStreamedSame(text, 80, { "src/math.ts": { 1: 1, 2: 0 } }, skipped);
    }
  });
});

describe("CORE-1255: createLcovReader on blank fields", () => {
  const read = (line: string) => {
    const reader = createLcovReader();
    for (const each of ["SF:a.ts", "DA:1,1", line, "end_of_record"]) reader.push(each);
    return { map: toObject(reader.finish()), skipped: reader.skipped() };
  };

  /** `line` as JSON with every character outside printable ASCII as \uXXXX, so U+00A0 does not show as a space. */
  const shown = (line: string) =>
    JSON.stringify(line).replace(/[^\x20-\x7e]/g, (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`);

  it.each(
    [
      "DA:2,",
      "DA:2, ",
      "DA:2,\t",
      "DA:2,,",
      "DA:2,,0f3a9c",
      "DA:2, ,0f3a9c",
      "DA:2,\t,0f3a9c",
      "DA:2,\u00a0,0f3a9c",
      "DA:2",
      "DA:,1",
      "DA: ,1",
    ].map((line): [string, string] => [shown(line), line]),
  )("%s is a skipped record, not 0 hits", (_shown, line) => {
    expect(read(line)).toEqual({ map: { "a.ts": { 1: 1 } }, skipped: 1 });
  });

  it.each([
    ["DA:2,0", 0],
    ["DA:2,0,0f3a9c", 0],
    ["DA:2,3", 3],
  ] as const)("%j is a valid record with %i hits", (line, hits) => {
    expect(read(line)).toEqual({ map: { "a.ts": { 1: 1, 2: hits } }, skipped: 0 });
  });

  it("an orphan DA:2, before any SF counts once", () => {
    const reader = createLcovReader();
    for (const line of ["DA:2,", "SF:a.ts", "DA:1,1", "end_of_record"]) reader.push(line);
    expect(toObject(reader.finish())).toEqual({ "a.ts": { 1: 1 } });
    expect(reader.skipped()).toBe(1);
  });

  it("the forms fixture, pushed line by line, skips 8 records and keeps the explicit zeros", () => {
    const reader = createLcovReader();
    for (const line of fixture("lcov/empty-hits-forms.info").split("\n")) reader.push(line);
    expect(toObject(reader.finish())).toEqual({ "src/math.ts": { 1: 1, 2: 0, 7: 0, 8: 0 } });
    expect(reader.skipped()).toBe(8);
  });
});
