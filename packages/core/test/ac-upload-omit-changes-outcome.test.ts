import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { Message, Report, ReportMeta } from "../src/report.js";
import { expectValidReport } from "./schema.js";

// upload-drop-changes-2, AC-2: withUploadOutcome() with an `ok` outcome that carries `changesOmitted: true` adds one
// UPLOAD_CHANGES_OMITTED info message at the end of the job's report's messages, keeps its `changes` and its verdict,
// sets meta.upload as for any ok outcome, and with `junit: true` also sets flaky.uploaded. @pharn-guard/core and check()
// (through text-coverage.ts) are loaded inside the test body: the test is written before the build adds the member.

const ROOT = new URL("../../../", import.meta.url);
const read = (path: string) => readFileSync(new URL(path, ROOT), "utf8");

const RUN_URL = "https://pharn.dev/acme/widgets/runs/9-1";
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

const FLAKY = {
  uploaded: false,
  testCount: 3,
  failed: 1,
  quarantined: [],
  quarantinedFailures: 0,
  unquarantinedFailures: 1,
};

/** The run metadata of fixtures/upload/report.json. */
const fixtureMeta = (): ReportMeta => (JSON.parse(read("fixtures/upload/report.json")) as Report).meta as ReportMeta;

// Core's index loads cold, which can take seconds on a loaded host.
describe("the job's report when the upload left the changed-files list out (upload-drop-changes-2)", {
  timeout: 60_000,
}, () => {
  it("AC-2: an ok outcome with changesOmitted sets meta.upload, keeps changes and the pass verdict, appends exactly one UPLOAD_CHANGES_OMITTED info message, leaves the input unchanged, and does the same with junit and flaky", async () => {
    const { withUploadOutcome } = await import("@pharn-guard/core");
    const { check } = await import("./text-coverage.js");
    type Outcome = Parameters<typeof withUploadOutcome>[1];

    const checked = check({
      version: "0.1.0",
      coverage: { text: read("fixtures/changes/math.info"), format: "lcov" },
      diff: { text: read("fixtures/changes/two-files.diff") },
      threshold: null,
      repoFiles: read("fixtures/changes/files.txt").trim().split("\n"),
      meta: fixtureMeta(),
    });
    const report: Report = { ...checked, verdict: "pass" };
    expectValidReport(report);
    expect(Object.hasOwn(report, "changes"), "control: the input has a top-level changes").toBe(true);
    expect(report.meta, "control: the input has run metadata").toBeDefined();

    const cases: Array<{ label: string; input: Report; outcome: Outcome; flakyUploaded: boolean | undefined }> = [
      {
        label: "ok + changesOmitted",
        input: report,
        outcome: { status: "ok", runUrl: RUN_URL, changesOmitted: true } as Outcome,
        flakyUploaded: undefined,
      },
      {
        label: "ok + changesOmitted + junit, with flaky",
        input: { ...report, flaky: structuredClone(FLAKY) } as Report,
        outcome: { status: "ok", runUrl: RUN_URL, junit: true, changesOmitted: true } as Outcome,
        flakyUploaded: true,
      },
    ];

    for (const { label, input, outcome, flakyUploaded } of cases) {
      expectValidReport(input);
      const before = structuredClone(input);
      const result = withUploadOutcome(input, outcome);

      expect(input, `${label}: the input is not changed`).toEqual(before);
      expect(result.meta?.upload, `${label}: meta.upload`).toEqual({ status: "ok", runUrl: RUN_URL });
      expect(Object.hasOwn(result, "changes"), `${label}: the job's report keeps changes`).toBe(true);
      expect((result as { changes?: unknown }).changes, `${label}: the same changes`).toEqual(
        (before as { changes?: unknown }).changes,
      );
      expect(result.verdict, `${label}: the verdict stays pass`).toBe("pass");
      expect(result.messages, `${label}: the input's messages, then exactly the one added message`).toEqual([
        ...before.messages,
        OMITTED,
      ]);
      if (flakyUploaded !== undefined) {
        expect(result.flaky?.uploaded, `${label}: flaky.uploaded`).toBe(flakyUploaded);
      }
      expectValidReport(result);
    }
  });
});
