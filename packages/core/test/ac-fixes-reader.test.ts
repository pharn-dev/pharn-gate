import { readFileSync } from "node:fs";
import { Ajv2020 } from "ajv/dist/2020.js";
import { describe, expect, it } from "vitest";
import type { AgentPrFacts } from "../src/agents.js";
import type { Report, ReportMeta } from "../src/report.js";
import { fixture } from "./helpers.js";
import { expectValidReport } from "./schema.js";
import type { TextCheckInput } from "./text-coverage.js";

// CORE-469 (L3.2): the incident ids a pull request names, from its head commits' `Pharn-Incident:` trailers and its
// `pharn/incident-<id>` labels, into `meta.fixes` of the report and the upload's `meta.json`. The commit messages are
// fixtures/fixes/*.txt. The modules are loaded inside each test body, like the other AC tests.

type Commit = NonNullable<NonNullable<AgentPrFacts["pr"]>["commits"]>[number];
type Pr = NonNullable<AgentPrFacts["pr"]>;

const load = async () => await import("../src/fixes.js");

const ROOT = new URL("../../../", import.meta.url);
const message = (name: string) => fixture(`fixes/${name}`);
const commit = (text: string): Commit => ({ authorLogin: "octocat", committerLogin: "octocat", message: text });
const pr = (messages: string[], labels: string[] = []): Pr => ({
  author: { login: "octocat", type: "User" },
  labels,
  commits: messages.map(commit),
});

/** An Anthropic-key-shaped value, assembled at run time so no secret shape sits in this file. */
const SECRET_SHAPED = ["sk", "ant", "Zq7Rk2Lm9Xc4Vb8Nw3Pt6Hy"].join("-");

const META: ReportMeta = {
  event: "pull_request",
  repository: "acme/widgets",
  repositoryId: 42,
  prNumber: 7,
  headSha: "b".repeat(40),
  baseSha: "a".repeat(40),
  scope: "ci/check",
  runId: 9,
  runAttempt: 1,
  actor: "octocat",
  upload: { status: "skipped" },
};

const EXTRA = { version: "9.8.7-test", createdAt: "2026-12-16T12:00:00.000Z", commentUrl: null };

/** fixtures/golden as check() reports it, with `META` or, for `"none"`, with no meta (a CLI run). Built once each. */
const golden = new Map<string, Report>();
async function goldenReport(which: "meta" | "none" = "meta"): Promise<Report> {
  const cached = golden.get(which);
  if (cached !== undefined) return structuredClone(cached);
  const meta = which === "meta" ? META : undefined;
  const { check } = await import("./text-coverage.js");
  const input: TextCheckInput = {
    version: "0.1.0",
    coverage: { text: fixture("golden/coverage.info"), format: "lcov" },
    diff: { text: fixture("golden/pr.diff") },
    repoRoot: "/home/runner/work/demo/demo",
    threshold: 80,
    repoFiles: fixture("golden/files.txt").trim().split("\n"),
    ...(meta === undefined ? {} : { meta }),
  };
  const report = check(input);
  golden.set(which, report);
  return structuredClone(report);
}

const uploadMetaValidator = () =>
  new Ajv2020({ strict: true, allErrors: true, validateFormats: false }).compile(
    JSON.parse(readFileSync(new URL("schema/upload-meta.v1.json", ROOT), "utf8")),
  );

// The first test of a file loads core cold, which can take seconds on a loaded host.
describe("meta.fixes: the Pharn-Incident trailer reader", { timeout: 60_000 }, () => {
  it("one-id.txt names INC-42", async () => {
    const { parseIncidentTrailers } = await load();
    expect(parseIncidentTrailers(message("one-id.txt"))).toEqual(["INC-42"]);
  });

  it("several-ids.txt names three ids in order, the key in any case after spaces or tabs", async () => {
    const { parseIncidentTrailers } = await load();
    expect(parseIncidentTrailers(message("several-ids.txt"))).toEqual(["inc_7", "INC-108", "INC-9"]);
  });

  it("duplicate.txt reads the same id three times (made distinct later)", async () => {
    const { parseIncidentTrailers } = await load();
    expect(parseIncidentTrailers(message("duplicate.txt"))).toEqual(["INC-42", "INC-42", "INC-42"]);
  });

  it("malformed.txt drops every value outside the grammar and keeps the one valid id", async () => {
    const { parseIncidentTrailers } = await load();
    expect(parseIncidentTrailers(message("malformed.txt"))).toEqual(["INC-77"]);
  });

  it("no-id.txt names no incident, and a Pharn-Fix-Task trailer is not an incident", async () => {
    const { parseIncidentTrailers } = await load();
    expect(message("no-id.txt")).toContain("Pharn-Fix-Task: FT-12");
    expect(parseIncidentTrailers(message("no-id.txt"))).toEqual([]);
  });

  it("an id shaped like a secret is dropped, never recorded", async () => {
    const { parseIncidentTrailers, incidentIdOfLabel } = await load();
    expect(/^[A-Za-z0-9_-]{1,64}$/.test(SECRET_SHAPED), "control: the value is in the grammar").toBe(true);
    expect(parseIncidentTrailers(`Fix\n\nPharn-Incident: ${SECRET_SHAPED}\nPharn-Incident: INC-1\n`)).toEqual([
      "INC-1",
    ]);
    expect(incidentIdOfLabel(`pharn/incident-${SECRET_SHAPED}`)).toBeNull();
  });

  it("CRLF line ends are read", async () => {
    const { parseIncidentTrailers } = await load();
    expect(parseIncidentTrailers("Fix\r\n\r\nPharn-Incident: INC-42\r\n")).toEqual(["INC-42"]);
  });

  it("a message of 60 trailers returns the first 50", async () => {
    const { parseIncidentTrailers } = await load();
    const ids = Array.from({ length: 60 }, (_, i) => `INC-${i + 1}`);
    const text = `Many fixes\n\n${ids.map((id) => `Pharn-Incident: ${id}`).join("\n")}\n`;
    expect(parseIncidentTrailers(text)).toEqual(ids.slice(0, 50));
  });

  it("a message at the length bound: a line that ends at unit 65,536 is read, a line the bound cuts is not", async () => {
    const { parseIncidentTrailers } = await load();
    const trailer = "Pharn-Incident: INC-42";
    // Exactly 65,536 units, the trailer ending at the last one.
    const atBound = `${"x".repeat(65_536 - trailer.length - 1)}\n${trailer}`;
    expect(atBound.length).toBe(65_536);
    expect(parseIncidentTrailers(atBound)).toEqual(["INC-42"]);
    // Longer, with the trailer's line ending exactly at the bound: its `\n` is unit 65,537.
    expect(parseIncidentTrailers(`${atBound}\nPharn-Incident: INC-43\n`)).toEqual(["INC-42"]);
    // The bound cuts the trailer after `INC-4`: neither INC-42 nor the shorter INC-4 is read.
    const cut = `${"x".repeat(65_536 - trailer.length)}\n${trailer}\n`;
    expect(cut.indexOf(trailer) + trailer.length).toBeGreaterThan(65_536);
    expect(cut.slice(0, 65_536).endsWith("INC-4")).toBe(true);
    expect(parseIncidentTrailers(cut)).toEqual([]);
    // The Action keeps 65,537 units of a message, so a cut it made is still seen as one.
    expect(parseIncidentTrailers(cut.slice(0, 65_537))).toEqual([]);
    // A trailer that starts after the bound is not read; one before it is.
    const late = `Fix\n\nPharn-Incident: INC-1\n${"y".repeat(66_000)}\nPharn-Incident: INC-2\n`;
    expect(late.indexOf("INC-2")).toBeGreaterThan(65_536);
    expect(parseIncidentTrailers(late)).toEqual(["INC-1"]);
  });

  it("readTrailerLines with completeLines: a CRLF line whose \\n is past the bound, or one line longer than it, is cut", async () => {
    const { readTrailerLines, parseCoAuthorTrailers } = await import("../src/agents.js");
    const { parseIncidentTrailers } = await load();
    const trailer = message("one-id.txt")
      .split("\n")
      .find((line) => line.startsWith("Pharn-Incident:")) as string;
    expect(trailer, "control: the fixture names INC-42").toBe("Pharn-Incident: INC-42");
    // CRLF: the trailer's content ends at unit 65,535, its `\r` is unit 65,536 and its `\n` the next one, past the bound.
    const crlf = `${"x".repeat(65_536 - trailer.length - 2)}\r\n${trailer}\r\nPharn-Incident: INC-43\r\n`;
    expect(crlf.indexOf(trailer) + trailer.length).toBe(65_536);
    expect(crlf.charAt(65_536)).toBe("\r");
    expect(parseIncidentTrailers(crlf)).toEqual([]);
    // The same line with LF ends at the bound and is whole.
    expect(parseIncidentTrailers(crlf.replaceAll("\r\n", "\n").replace("x", "xx"))).toEqual(["INC-42"]);
    // One line longer than the bound, with no line end before it: nothing is read, not even a valid-looking prefix.
    const oneLine = `${trailer}${" ".repeat(70_000)}`;
    expect(parseIncidentTrailers(oneLine)).toEqual([]);
    expect(readTrailerLines(oneLine, (_t, from, to) => (to > from ? "line" : null), { completeLines: true })).toEqual(
      [],
    );
    expect(
      readTrailerLines(oneLine, (_t, from, to) => (to > from ? "line" : null)),
      "without completeLines the cut line is read",
    ).toEqual(["line"]);
    // The Co-authored-by reader keeps its bound as it was: it reads the first 65,536 units, cut line included.
    const coAuthor = `${"x".repeat(65_536 - 40)}\nCo-authored-by: Claude <noreply@anthropic.com>\n`;
    expect(coAuthor.indexOf("Co-authored-by") + 46).toBeGreaterThan(65_536);
    expect(parseCoAuthorTrailers(coAuthor)).toEqual([]);
    expect(parseCoAuthorTrailers(`Fix\n\nCo-authored-by: Claude <noreply@anthropic.com>\n${coAuthor}`)).toEqual([
      { name: "Claude", email: "noreply@anthropic.com" },
    ]);
  });

  it("the package entry point exports the two functions the Action calls", async () => {
    const core = await import("../src/index.js");
    const fixes = await load();
    expect(core.incidentIdsOf).toBe(fixes.incidentIdsOf);
    expect(core.withFixesMeta).toBe(fixes.withFixesMeta);
  });

  it("the empty string and 1 MiB of hostile input return no id without throwing", async () => {
    const { parseIncidentTrailers, incidentIdsOf, incidentIdOfLabel } = await load();
    const mib = 1024 * 1024;
    const hostile = [
      "",
      "<".repeat(mib),
      "\n".repeat(mib),
      `Pharn-Incident: ${"a".repeat(mib)}`,
      `Pharn-Incident: ${"a".repeat(mib)}\n`,
      "Pharn-Incident:".repeat(mib / 16),
      "Pharn-Incident: -\n".repeat(mib / 18).replaceAll("-", " "),
      `Pharn-Incident: ${" ".repeat(mib)}x`,
    ];
    for (const text of hostile) {
      let ids: string[] | undefined;
      expect(() => {
        ids = parseIncidentTrailers(text);
      }).not.toThrow();
      expect(ids).toEqual([]);
    }
    expect(incidentIdOfLabel(`pharn/incident-${"a".repeat(mib)}`)).toBeNull();
    expect(incidentIdsOf(pr(hostile, [`pharn/incident-${"<".repeat(mib)}`]))).toEqual([]);
  });
});

describe("meta.fixes: the ids of a pull request", { timeout: 60_000 }, () => {
  it("no pull request and a pull request that names none give []", async () => {
    const { incidentIdsOf } = await load();
    expect(incidentIdsOf(null)).toEqual([]);
    expect(incidentIdsOf(undefined)).toEqual([]);
    expect(incidentIdsOf(pr([message("no-id.txt")], ["agent", "incident-INC-7"]))).toEqual([]);
    expect(incidentIdsOf({ author: null, labels: [], commits: null })).toEqual([]);
  });

  it("one id, from one commit", async () => {
    const { incidentIdsOf } = await load();
    expect(incidentIdsOf(pr([message("one-id.txt")]))).toEqual(["INC-42"]);
  });

  it("several ids from several commits are distinct and sorted by code unit", async () => {
    const { incidentIdsOf } = await load();
    const ids = incidentIdsOf(pr([message("several-ids.txt"), message("one-id.txt"), message("duplicate.txt")]));
    expect(ids).toEqual(["INC-108", "INC-42", "INC-9", "inc_7"]);
  });

  it("a duplicate, within one message, across commits and between a trailer and a label, is kept once", async () => {
    const { incidentIdsOf } = await load();
    const ids = incidentIdsOf(
      pr([message("duplicate.txt"), message("one-id.txt")], ["pharn/incident-INC-42", "Pharn/Incident-INC-42"]),
    );
    expect(ids).toEqual(["INC-42"]);
  });

  it("a malformed id is dropped and the valid one kept", async () => {
    const { incidentIdsOf } = await load();
    expect(incidentIdsOf(pr([message("malformed.txt")], ["pharn/incident-bad id", "pharn/incident-"]))).toEqual([
      "INC-77",
    ]);
  });

  it("labels are a source: pharn/incident-<id>, the prefix in any case, and nothing else", async () => {
    const { incidentIdsOf } = await load();
    const labels = [
      "pharn/incident-INC-5",
      "PHARN/INCIDENT-INC-6",
      "pharn/incident-",
      "pharn/incident-INC 8",
      "pharn/incident-INC-9/x",
      "pharn/incidents-INC-10",
      "incident-INC-11",
      "agent",
    ];
    expect(incidentIdsOf(pr(["Fix\n"], labels))).toEqual(["INC-5", "INC-6"]);
    expect(incidentIdsOf({ author: null, labels: ["pharn/incident-INC-5"], commits: null })).toEqual(["INC-5"]);
  });

  it("only the first 100 labels are read", async () => {
    const { incidentIdsOf } = await load();
    const labels = [...Array.from({ length: 100 }, (_, i) => `label-${i}`), "pharn/incident-INC-101"];
    expect(incidentIdsOf(pr(["Fix\n"], labels))).toEqual([]);
    expect(incidentIdsOf(pr(["Fix\n"], labels.slice(1)))).toEqual(["INC-101"]);
  });

  it("more ids than the cap keep the first 10 after sorting, whatever the order of the commits", async () => {
    const { incidentIdsOf, MAX_FIXES } = await load();
    expect(MAX_FIXES).toBe(10);
    const ids = ["k", "c", "l", "a", "j", "b", "i", "d", "h", "e", "g", "f"].map((s) => `INC-${s}`);
    const messages = ids.map((id) => `Fix ${id}\n\nPharn-Incident: ${id}\n`);
    const expected = [...ids].sort().slice(0, 10);
    expect(expected).toEqual(["a", "b", "c", "d", "e", "f", "g", "h", "i", "j"].map((s) => `INC-${s}`));
    expect(incidentIdsOf(pr(messages))).toEqual(expected);
    expect(incidentIdsOf(pr([...messages].reverse()))).toEqual(expected);
    // Split between trailers and labels: the same ten.
    expect(
      incidentIdsOf(
        pr(
          messages.slice(0, 6),
          ids.slice(6).map((id) => `pharn/incident-${id}`),
        ),
      ),
    ).toEqual(expected);
  });

  it("label ids are kept first: ten low-sorting trailer ids never push out an id a label names", async () => {
    const { incidentIdsOf } = await load();
    const forged = Array.from({ length: 10 }, (_, i) => `A-${i}`);
    const text = `Fix\n\n${forged.map((id) => `Pharn-Incident: ${id}`).join("\n")}\n`;
    const ids = incidentIdsOf(pr([text], ["pharn/incident-ZZ-1"]));
    expect(ids).toEqual([...forged.slice(0, 9), "ZZ-1"]);
    // Twelve label ids: the first ten in code-unit order, and no trailer id.
    const labels = Array.from({ length: 12 }, (_, i) => `pharn/incident-L-${String(11 - i).padStart(2, "0")}`);
    const fromLabels = Array.from({ length: 10 }, (_, i) => `L-${String(i).padStart(2, "0")}`);
    expect(incidentIdsOf(pr([text], labels))).toEqual(fromLabels);
    expect(incidentIdsOf(pr([text], [...labels].reverse()))).toEqual(fromLabels);
    // An id both a label and a trailer name counts once, as a label id.
    expect(incidentIdsOf(pr([`${text}Pharn-Incident: ZZ-1\n`], ["pharn/incident-ZZ-1"]))).toEqual(ids);
  });

  it("the 50-trailer cap applies per message before the sort: ids past the 50th trailer are never seen", async () => {
    const { incidentIdsOf } = await load();
    const late = Array.from({ length: 10 }, (_, i) => `A-${i}`);
    const early = Array.from({ length: 50 }, (_, i) => `B-${String(i).padStart(2, "0")}`);
    const text = `Fix\n\n${[...early, ...late].map((id) => `Pharn-Incident: ${id}`).join("\n")}\n`;
    expect(incidentIdsOf(pr([text]))).toEqual(early.slice(0, 10));
    // The same late ids in their own commit are read, and sort first.
    expect(incidentIdsOf(pr([text, late.map((id) => `Pharn-Incident: ${id}`).join("\n")]))).toEqual(late);
  });
});

describe("meta.fixes in the report and the upload", { timeout: 60_000 }, () => {
  it("no id: the report is returned as it is, with no fixes key, and the upload meta has none", async () => {
    const { withFixesMeta, incidentIdsOf } = await load();
    const { buildUploadMeta } = await import("../src/upload/meta.js");
    const report = await goldenReport();
    const same = withFixesMeta(report, incidentIdsOf(pr([message("no-id.txt")])));
    expect(same).toBe(report);
    expect(Object.hasOwn(same.meta as ReportMeta, "fixes")).toBe(false);
    expect(JSON.stringify(same)).toBe(JSON.stringify(await goldenReport()));
    const meta = buildUploadMeta(same, EXTRA);
    expect(Object.hasOwn(meta as object, "fixes")).toBe(false);
    // A report without meta (the CLI's) never gains one.
    const cli = await goldenReport("none");
    expect(cli.meta).toBeUndefined();
    expect(withFixesMeta(cli, ["INC-42"])).toBe(cli);
  });

  it("the ids reach meta.fixes of the report, meta.json and the bundle, and every document validates", async () => {
    const { withFixesMeta, incidentIdsOf } = await load();
    const { buildUploadMeta } = await import("../src/upload/meta.js");
    const { buildUploadBundle } = await import("../src/upload/bundle.js");
    const { renderMarkdown } = await import("../src/render/markdown.js");
    const validateMeta = uploadMetaValidator();
    const sources: Array<[string, Pr]> = [
      ["one id", pr([message("one-id.txt")])],
      ["several ids", pr([message("several-ids.txt")])],
      ["a duplicate", pr([message("duplicate.txt")])],
      ["a malformed id", pr([message("malformed.txt")])],
      ["a label", pr(["Fix\n"], ["pharn/incident-INC-5"])],
      ["more than the cap", pr(Array.from({ length: 12 }, (_, i) => `Fix\n\nPharn-Incident: INC-${100 + i}\n`))],
    ];
    for (const [name, facts] of sources) {
      const ids = incidentIdsOf(facts);
      expect(ids.length, name).toBeGreaterThan(0);
      expect(ids.length, name).toBeLessThanOrEqual(10);
      const report = withFixesMeta(await goldenReport(), ids);
      expect(report.meta?.fixes, name).toEqual(ids);
      expectValidReport(report);
      const meta = buildUploadMeta(report, EXTRA);
      expect(meta?.fixes, name).toEqual(ids);
      expect(Object.keys(meta as object).slice(-2), name).toEqual(["fixes", "commentUrl"]);
      expect(validateMeta(meta), `${name}: ${JSON.stringify(validateMeta.errors)}`).toBe(true);
      const bundle = buildUploadBundle(report, meta as NonNullable<typeof meta>);
      const bundledReport = JSON.parse(bundle.reportJson) as Report;
      const bundledMeta = JSON.parse(bundle.metaJson);
      expect(bundledReport.meta?.fixes, name).toEqual(ids);
      expect(bundledMeta.fixes, name).toEqual(ids);
      expectValidReport(bundledReport);
      expect(validateMeta(bundledMeta), `${name}: ${JSON.stringify(validateMeta.errors)}`).toBe(true);
      // Not in the rendered comment or summary, nor in the verdict or messages.
      const markdown = renderMarkdown(report);
      for (const id of ids) expect(markdown, `${name}: ${id}`).not.toContain(id);
      expect(JSON.stringify(report.messages)).toBe(JSON.stringify((await goldenReport()).messages));
      expect(report.verdict).toBe((await goldenReport()).verdict);
    }
  });

  it("withFixesMeta re-checks what it is given: distinct, sorted, valid and at most 10", async () => {
    const { withFixesMeta } = await load();
    const report = await goldenReport();
    const ids = ["z", "b", "b", "bad id", SECRET_SHAPED, ...Array.from({ length: 12 }, (_, i) => `c${i + 10}`)];
    const fixes = withFixesMeta(report, ids).meta?.fixes;
    expect(fixes).toEqual(["b", "c10", "c11", "c12", "c13", "c14", "c15", "c16", "c17", "c18"]);
    expect(withFixesMeta(report, ["bad id", ""])).toBe(report);
  });

  it("both schemas refuse a fixes list that is empty, too long, repeated or malformed", async () => {
    const { validateReport } = await import("./schema.js");
    const { buildUploadMeta } = await import("../src/upload/meta.js");
    const validateMeta = uploadMetaValidator();
    const report = await goldenReport();
    const base = buildUploadMeta(report, EXTRA) as object;
    const bad: Array<[string, unknown]> = [
      ["empty", []],
      ["eleven", Array.from({ length: 11 }, (_, i) => `INC-${i}`)],
      ["repeated", ["INC-1", "INC-1"]],
      ["a space", ["INC 1"]],
      ["65 characters", ["a".repeat(65)]],
      ["empty string", [""]],
      ["not a list", "INC-1"],
      ["a number", [42]],
    ];
    for (const [name, fixes] of bad) {
      expect(validateReport({ ...report, meta: { ...report.meta, fixes } }), `report: ${name}`).toBe(false);
      expect(validateMeta({ ...base, fixes }), `meta.json: ${name}`).toBe(false);
    }
    expect(validateReport({ ...report, meta: { ...report.meta, fixes: ["a".repeat(64), "INC_1", "x"] } })).toBe(true);
    expect(validateMeta({ ...base, fixes: ["a".repeat(64), "INC_1", "x"] })).toBe(true);
  });
});
