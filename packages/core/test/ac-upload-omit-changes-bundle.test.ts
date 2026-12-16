import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { Message, Report, ReportMeta } from "../src/report.js";
import type { UploadMeta } from "../src/upload/meta.js";
import { expectValidReport } from "./schema.js";

// upload-drop-changes-2, AC-1: buildUploadBundle() with the new option `omitChanges: true` uploads a copy of the report
// without its top-level `changes` and with one UPLOAD_CHANGES_OMITTED info message added at the end of `messages`; the
// verdict does not move and the input keeps its `changes`. @pharn-guard/core and check() (through text-coverage.ts) are
// loaded inside the test body: the test is written before the build adds the option.

const ROOT = new URL("../../../", import.meta.url);
const read = (path: string) => readFileSync(new URL(path, ROOT), "utf8");

const TEXT =
  "The changed-files list (`changes`) was left out of the report uploaded to pharn.dev: with it the report is larger than the upload limit (5242880 bytes). The check ran in full; only the run on pharn.dev lacks the list.";
const HINT = "No action is needed; the check ran in full and the job's report.json keeps the list.";
const OMITTED: Message = {
  level: "info",
  // The code joins the MessageCode union in the build; it is read through a string first.
  code: "UPLOAD_CHANGES_OMITTED" as string as Message["code"],
  text: TEXT,
  fix: { kind: "none", hint: HINT },
};

type Json = Record<string, unknown>;

/** The run metadata of fixtures/upload/report.json, which buildUploadMeta() accepts. */
const fixtureMeta = (): ReportMeta => (JSON.parse(read("fixtures/upload/report.json")) as Report).meta as ReportMeta;

// Core's index loads cold, which can take seconds on a loaded host.
describe("the upload bundle without the changed-files list (upload-drop-changes-2)", { timeout: 60_000 }, () => {
  it("AC-1: buildUploadBundle with omitChanges uploads the report without changes, with UPLOAD_CHANGES_OMITTED after the no-option messages, the same verdict, a valid report, and the input keeps its changes", async () => {
    const { buildUploadBundle, buildUploadMeta } = await import("@pharn-guard/core");
    const { check } = await import("./text-coverage.js");

    const report = check({
      version: "0.1.0",
      coverage: { text: read("fixtures/changes/math.info"), format: "lcov" },
      diff: { text: read("fixtures/changes/two-files.diff") },
      threshold: null,
      repoFiles: read("fixtures/changes/files.txt").trim().split("\n"),
      meta: fixtureMeta(),
    });
    expectValidReport(report);
    expect(Object.hasOwn(report, "changes"), "control: the input has a top-level changes").toBe(true);
    expect(report.meta, "control: the input has run metadata").toBeDefined();
    const before = structuredClone(report);

    const meta = buildUploadMeta(report, {
      version: "0.13.0",
      createdAt: "2026-12-09T00:00:00.000Z",
      commentUrl: null,
    });
    expect(meta, "control: the upload metadata is built").not.toBeNull();

    // The option is new; it is passed through the options parameter's own type.
    const omit = { omitChanges: true } as unknown as Parameters<typeof buildUploadBundle>[2];
    const plain = JSON.parse(buildUploadBundle(report, meta as UploadMeta).reportJson) as Json;
    const uploaded = JSON.parse(buildUploadBundle(report, meta as UploadMeta, omit).reportJson) as Json;

    expect(Object.hasOwn(plain, "changes"), "control: the no-option copy keeps changes").toBe(true);
    expect(Object.hasOwn(uploaded, "changes"), "the copy has no changes key").toBe(false);
    expect(uploaded.messages, "the no-option messages, then exactly the one added message").toEqual([
      ...(plain.messages as Message[]),
      OMITTED,
    ]);
    expect(uploaded.verdict, "the verdict does not move").toBe(report.verdict);
    expectValidReport(uploaded);

    // Nothing else of the upload copy changes: it is the no-option copy less changes, plus the one message.
    const { changes: _changes, messages: _plainMessages, ...plainRest } = plain;
    const { messages: _uploadedMessages, ...uploadedRest } = uploaded;
    expect(uploadedRest, "the rest of the copy is the no-option copy's").toEqual(plainRest);

    // The input is not changed: it still has its changes, and nothing else moved.
    expect(Object.hasOwn(report, "changes"), "the input still has changes").toBe(true);
    expect(report).toEqual(before);
  });
});
