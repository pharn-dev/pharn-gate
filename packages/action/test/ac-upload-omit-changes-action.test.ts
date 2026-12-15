import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import type { Report } from "@pharn-guard/core";
import { describe, expect, it } from "vitest";
import type { Message } from "../../core/src/report.js";
import type { UploadMeta } from "../../core/src/upload/meta.js";
import { expectValidReport } from "../../core/test/schema.js";

// upload-drop-changes-2, AC-3: when the redacted report.json is over the 5242880-byte upload limit only because of its
// top-level `changes`, runUpload() uploads the copy built without the list. The outcome is `ok` with the app's run URL
// and `changesOmitted: true`, and the report.json in the archive sent to storage has no `changes`, ends its messages
// with UPLOAD_CHANGES_OMITTED, is at most 5242880 bytes and validates. runUpload() and @pharn-guard/core are loaded inside
// the test body: the test is written before the build adds the second attempt. A fake fetch records every request and
// answers the app and storage calls; no real network.

const ROOT = new URL("../../../", import.meta.url);
const read = (path: string) => readFileSync(new URL(path, ROOT), "utf8");

const LIMIT = 5242880;
const APP = "https://pharn.dev";
/** A fake OIDC token, assembled at run time. */
const TOKEN = ["oidc", "OMC", "c0de", "5511"].join("-");
const NOW = new Date("2026-12-09T12:00:00.000Z");
const STORAGE = `https://${["bkt-r4x", "blob-store", "example"].join(".")}`;
const SIGNED = `${STORAGE}/o/acme/om42-run.tgz?X-Sig=Lm3t8Wd2`;
const RUN_URL = `${APP}/acme/widgets/runs/123456789-1`;
const UPLOAD_URL_OK = {
  uploadUrl: SIGNED,
  objectKey: "runs/acme/widgets/123456789-1.tar.gz",
  maxBytes: 10_485_760,
  expiresAt: "2026-12-09T12:15:00Z",
};

interface FetchCall {
  url: string;
  method: string;
  body: unknown;
}
type Kind = "upload-url" | "put" | "runs" | "other";

function kindOf(call: FetchCall): Kind {
  if (call.method === "PUT") return call.url === SIGNED ? "put" : "other";
  let url: URL;
  try {
    url = new URL(call.url);
  } catch {
    return "other";
  }
  if (call.method !== "POST" || url.origin !== APP) return "other";
  if (url.pathname === "/api/v1/runs/upload-url") return "upload-url";
  if (url.pathname === "/api/v1/runs") return "runs";
  return "other";
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** A fake app and storage that accept the run: an upload URL, a stored archive, a created run. */
function fakeApp() {
  const calls: FetchCall[] = [];
  const fetch = async (input: unknown, init?: RequestInit): Promise<Response> => {
    const request = input instanceof Request ? input : undefined;
    const call: FetchCall = {
      url: request ? request.url : String(input),
      method: (init?.method ?? request?.method ?? "GET").toUpperCase(),
      body: init?.body ?? null,
    };
    calls.push(call);
    switch (kindOf(call)) {
      case "upload-url":
        return json(200, UPLOAD_URL_OK);
      case "put":
        return new Response(null, { status: 200 });
      case "runs":
        return json(201, { url: RUN_URL });
      default:
        throw new TypeError("fetch failed");
    }
  };
  return { fetch, calls };
}

function bytesOf(body: unknown): Uint8Array {
  if (body instanceof Uint8Array) return body;
  if (body instanceof ArrayBuffer) return new Uint8Array(body);
  throw new Error(`the PUT body is not bytes: ${Object.prototype.toString.call(body)}`);
}

/** The entries of a ustar archive: name and UTF-8 contents, in order, up to the first zero block. */
function untar(bytes: Uint8Array): Array<{ name: string; text: string }> {
  const entries: Array<{ name: string; text: string }> = [];
  let at = 0;
  while (at + 512 <= bytes.length) {
    const header = bytes.subarray(at, at + 512);
    if (header.every((b) => b === 0)) break;
    const name = Buffer.from(header.subarray(0, 100)).toString("latin1").replace(/\0+$/, "");
    const size = Number.parseInt(Buffer.from(header.subarray(124, 135)).toString("latin1"), 8);
    entries.push({ name, text: Buffer.from(bytes.subarray(at + 512, at + 512 + size)).toString("utf8") });
    at += 512 + Math.ceil(size / 512) * 512;
  }
  return entries;
}

const byteLength = (text: string) => Buffer.byteLength(text, "utf8");

/**
 * A schema-valid top-level `changes`: 30 modified files, each with 1000 added-line ranges and 1000 hunk headers (the
 * schema's per-file maxItems). Numbers only, so redaction and the message cap leave it whole.
 */
function bigChanges() {
  const files = [];
  for (let f = 0; f < 30; f += 1) {
    const addedLines: number[][] = [];
    const hunks: Array<{ oldStart: number; oldLines: number; newStart: number; newLines: number }> = [];
    for (let i = 0; i < 1000; i += 1) {
      const start = 1_000_000 + i * 10;
      addedLines.push([start, start + 4]);
      hunks.push({ oldStart: start - 1, oldLines: 0, newStart: start, newLines: 5 });
    }
    files.push({
      path: `src/generated/module-${String(f).padStart(2, "0")}.ts`,
      status: "modified",
      addedLines,
      hunks,
    });
  }
  return { files };
}

describe("the Action uploads the report without the changed-files list when only that makes it fit (upload-drop-changes-2)", () => {
  it("AC-3: over the limit with changes and under it without, runUpload uploads the copy without changes and returns ok with the run URL and changesOmitted", {
    timeout: 120_000,
  }, async () => {
    const { runUpload } = await import("../src/upload.js");
    const { buildUploadBundle, buildUploadMeta } = await import("@pharn-guard/core");

    const fixture = JSON.parse(read("fixtures/upload/report.json")) as Report;
    const report = { ...fixture, changes: bigChanges() } as Report;
    expectValidReport(report);
    expect(report.meta, "control: the report has run metadata").toBeDefined();

    // Controls: the redacted report.json is over the limit with changes, and at most the limit as the copy without.
    const meta = buildUploadMeta(report, { version: "0.13.0", createdAt: NOW.toISOString(), commentUrl: null });
    expect(meta, "control: the upload metadata is built").not.toBeNull();
    const omit = { omitChanges: true } as unknown as Parameters<typeof buildUploadBundle>[2];
    const full = buildUploadBundle(report, meta as UploadMeta).reportJson;
    expect(byteLength(full), "control: with changes the report.json is over the limit").toBeGreaterThan(LIMIT);
    const slim = buildUploadBundle(report, meta as UploadMeta, omit).reportJson;
    expect(Object.hasOwn(JSON.parse(slim) as object, "changes"), "control: the omitChanges copy has no changes").toBe(
      false,
    );
    expect(byteLength(slim), "control: the omitChanges copy fits").toBeLessThanOrEqual(LIMIT);

    const app = fakeApp();
    const infos: string[] = [];
    const warnings: string[] = [];
    const deps = {
      fetch: app.fetch,
      getIDToken: async () => TOKEN,
      setSecret: () => {},
      hasOidcEnv: true,
      now: () => NOW,
      sleep: async () => {},
      info: (m: string) => {
        infos.push(m);
      },
      warning: (m: string) => {
        warnings.push(m);
      },
    };
    const outcome = await runUpload(deps, { choice: "auto", report, appOrigin: new URL(APP) });

    expect(outcome.status, `the run is uploaded; warnings: ${JSON.stringify(warnings)}`).toBe("ok");
    const ok = outcome as { status: string; runUrl?: string; changesOmitted?: unknown };
    expect(ok.runUrl, "the app's run URL").toBe(RUN_URL);
    expect(ok.changesOmitted, "the outcome says the list was left out").toBe(true);

    // The archive sent to storage holds the report.json without changes.
    expect(app.calls.map(kindOf), "the same requests as any upload: upload URL, storage PUT, run record").toEqual([
      "upload-url",
      "put",
      "runs",
    ]);
    const put = app.calls.find((c) => kindOf(c) === "put") as FetchCall;
    const entries = untar(gunzipSync(bytesOf(put.body)));
    const reportEntry = entries.find((e) => e.name === "report.json");
    if (reportEntry === undefined) throw new Error(`no report.json in the archive: ${entries.map((e) => e.name)}`);
    const uploaded = JSON.parse(reportEntry.text) as Report;
    expect(Object.hasOwn(uploaded, "changes"), "the uploaded report.json has no changes key").toBe(false);
    expect(uploaded.messages.at(-1)?.code, "the last message is UPLOAD_CHANGES_OMITTED").toBe(
      "UPLOAD_CHANGES_OMITTED" as string as Message["code"],
    );
    expect(byteLength(reportEntry.text), "the uploaded report.json fits the limit").toBeLessThanOrEqual(LIMIT);
    expectValidReport(uploaded);
  });
});
