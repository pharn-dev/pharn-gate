import { gzipSync } from "node:zlib";
import {
  buildJunitResultsXml,
  buildUploadBundle,
  buildUploadMeta,
  buildUploadTar,
  type JunitResults,
  type Report,
  UPLOAD_JUNIT_MAX_BYTES,
  UPLOAD_JUNIT_NAME,
  UPLOAD_REFUSAL_CODES,
  UPLOAD_REPORT_MAX_BYTES,
  type UploadOutcome,
  type UploadRefusal,
  type UploadRefusalCode,
  VERSION,
} from "@pharn-guard/core";
import { type AppResult, appRequest, errorClassOf, requestAppToken } from "./app-client.js";
import type { ActionDeps, IssueComment } from "./run.js";
import type { UploadChoice } from "./upload-input.js";

/**
 * The info line when the run cannot be uploaded for lack of an OIDC token. It is the line `requestAppToken` logs, so
 * the one line a run that reached the token request prints about its upload.
 */
export const UPLOAD_NO_TOKEN_LINE = "pharn-guard: the run is not uploaded to pharn.dev: no OIDC token is available";

const NO_INSTALLATION_LINE =
  "pharn-guard: the run is not uploaded to pharn.dev: the Pharn GitHub App is not installed for this repository";
/** The info line of a `pull_request_target` run, which never uploads. */
export const PULL_REQUEST_TARGET_LINE =
  "pharn-guard: the run is not uploaded to pharn.dev: a pull_request_target run is never uploaded";
const NO_COMMENT_LINE = "pharn-guard: could not read the pull request comments, so the upload carries no comment link";

/** The PUT of the bundle is cut off after this long when `deps.timeoutMs` is not set. */
const PUT_TIMEOUT_MS = 120_000;
/** The upload-url and runs requests are each cut off after this long when `deps.timeoutMs` is not set. */
const REQUEST_TIMEOUT_MS = 60_000;
/**
 * The whole upload ends within this long of its start (`deps.uploadDeadlineMs` when set): the token, the comment
 * lookup, every request with its retry and the PUT. Each request and the PUT is cut off at the smaller of its own
 * timeout and the time left, a step with no time left does not start, and running out is `failed` with a reason that
 * ends in `:deadline`. It keeps a slow app inside a job's `timeout-minutes: 5`.
 */
export const UPLOAD_DEADLINE_MS = 90_000;

const JSON_CONTENT_TYPE = /^application\/json\s*(?:;|$)/i;
const OBJECT_KEY = /^[A-Za-z0-9/_.=-]{1,512}$/;
/** The PUT statuses that mean storage took the bundle. */
const PUT_OK = [200, 201, 204];
/**
 * The `code`s a 403 from the app may carry that the reason names (CORE-443; the app's list is in its
 * ACTION-APP-CONTRACT.md). Any other code, or none, keeps the old reason `<step>:repo_not_in_installation`.
 */
const KNOWN_403_CODES: ReadonlySet<string> = new Set([
  "repo_not_in_installation",
  "run_mismatch",
  "object_key_mismatch",
  ...UPLOAD_REFUSAL_CODES,
]);
/**
 * The `code`s a 429 from the app may carry that the reason names (CORE-448; the app's list is in its
 * ACTION-APP-CONTRACT.md, "Limits: the 429 codes"). `rate_limited`, any other code, or none keeps the old reason
 * `<step>:rate-limited`.
 */
const KNOWN_429_CODES = ["workspace_daily_budget_exhausted", "run_scope_limit_reached"] as const;
type LimitCode = (typeof KNOWN_429_CODES)[number];
/** What the log line says each named limit means (CORE-448). Fixed words. */
const LIMIT_LOG_REASON: Record<LimitCode, string> = {
  workspace_daily_budget_exhausted:
    "the workspace stored its daily upload budget on pharn.dev; uploads resume after midnight UTC",
  run_scope_limit_reached: "this workflow run already uploaded the most jobs pharn.dev records for one run",
};
/** A workspace's repository list on the app origin: `/<slug>/repos`, the slug of unreserved characters. */
const REPOSITORIES_PATH = /^\/[A-Za-z0-9._~-]{1,100}\/repos$/;
/** What the log line says each refusal means and what to do (CORE-443). Fixed words. */
const REFUSAL_LOG_REASON: Record<UploadRefusalCode, string> = {
  repo_not_enabled: "this repository is not checked by Pharn; turn it on at",
  repo_over_plan_limit: "this repository is over the workspace plan's repository limit; see",
  installation_suspended: "the Pharn GitHub App installation is suspended; see",
};

/** What `runUpload` reads from the Action's deps: the app client's, the clock and the upload's deadline. */
export type UploadDeps = Pick<
  ActionDeps,
  | "fetch"
  | "getIDToken"
  | "setSecret"
  | "hasOidcEnv"
  | "now"
  | "timeoutMs"
  | "uploadDeadlineMs"
  | "sleep"
  | "info"
  | "warning"
>;

export interface UploadInput {
  choice: UploadChoice;
  /** True on a `pull_request_target` event: the checkout is the base branch, so the run measured nothing to upload. */
  pullRequestTarget?: boolean;
  report: Report;
  appOrigin: URL;
  /** From the org's policy response of this run; only lowers the 2048-byte cap on a message or signal detail. */
  messageMaxBytes?: number;
  /** The head commit the run was asked to measure (the `head-sha` input in pr-number mode); the report's otherwise. */
  prHeadShaExpected?: string;
  /** Finds this run's own pull request comment, when the run may have one. A rejection means no comment link. */
  findOwnComment?: () => Promise<IssueComment | undefined>;
  /**
   * The run's JUnit results, when at least one file was parsed and the org's `settings.uploadJunit` is not false: the
   * archive then also holds `junit/results.xml`, rebuilt from them (`buildJunitResultsXml`), never the files themselves.
   */
  junit?: JunitResults;
}

/** An outcome with the request id of the app answer that decided it, for the log line. */
interface Step {
  outcome: UploadOutcome;
  requestId?: string;
  /** For an `internal` failure: the class of what was thrown (never its message), for the log line. */
  errorClass?: string;
  /** For a 429 whose `code` is one of `KNOWN_429_CODES`: that code, for the log line that explains it (CORE-448). */
  limit?: LimitCode;
}

/**
 * Uploads the run to pharn.dev and says how it went. It never throws and never fails the check, under debug logging
 * (`RUNNER_DEBUG=1`) too (CORE-123): whatever goes wrong is an outcome (and one log line), and an exception is `failed`
 * with the reason `internal`, its class named in the log line (`errorClassOf`, never its message). Nothing here puts
 * the token, the signed URL or what the app answered into a log line, an error or the outcome.
 */
export async function runUpload(deps: UploadDeps, input: UploadInput): Promise<UploadOutcome> {
  let step: Step;
  try {
    const clock = () => (deps.now?.() ?? new Date()).getTime();
    const deadlineAt = clock() + (deps.uploadDeadlineMs ?? UPLOAD_DEADLINE_MS);
    step = await uploadSteps(deps, input, () => deadlineAt - clock());
  } catch (err) {
    step = { outcome: { status: "failed", reason: "internal" }, errorClass: errorClassOf(err) };
  }
  logOutcome(deps, step);
  return step.outcome;
}

/**
 * The one log line of an outcome that reached the token request, or of a `pull_request_target` run; the other outcomes
 * log nothing here.
 */
function logOutcome(deps: UploadDeps, step: Step): void {
  const { outcome } = step;
  const id = step.requestId;
  if (outcome.status === "ok") {
    deps.info(`pharn-guard: the run was uploaded to pharn.dev${id === undefined ? "" : ` (request id ${id})`}`);
  } else if (outcome.status === "skipped") {
    if (outcome.reason === "no-installation") deps.info(NO_INSTALLATION_LINE);
    else if (outcome.reason === "pull-request-target") deps.info(PULL_REQUEST_TARGET_LINE);
  } else if (outcome.status === "failed") {
    const detail =
      (step.errorClass === undefined ? "" : `, ${step.errorClass}`) + (id === undefined ? "" : `, request id ${id}`);
    deps.warning(
      `pharn-guard: the run was not uploaded to pharn.dev (failed: ${outcome.reason}${detail}); the check is not affected`,
    );
    if (outcome.refusal !== undefined) {
      const { code, url } = outcome.refusal;
      deps.info(`pharn-guard: pharn.dev refused the run with ${code}: ${REFUSAL_LOG_REASON[code]} ${url}`);
    }
    if (step.limit !== undefined) {
      deps.info(`pharn-guard: pharn.dev refused the run with ${step.limit}: ${LIMIT_LOG_REASON[step.limit]}`);
    }
  } else {
    deps.warning("pharn-guard: the run was not uploaded to pharn.dev (too_large); the check is not affected");
  }
}

/** `remainingMs` is the time left of the upload's deadline (see UPLOAD_DEADLINE_MS). */
async function uploadSteps(deps: UploadDeps, input: UploadInput, remainingMs: () => number): Promise<Step> {
  if (input.choice === "never") return { outcome: { status: "skipped", reason: "input-never" } };
  // Before the token is asked for: a pull_request_target run sends nothing, so the app records no run for it.
  if (input.pullRequestTarget === true) return { outcome: { status: "skipped", reason: "pull-request-target" } };
  if (input.report.meta === undefined) return { outcome: { status: "skipped", reason: "no-meta" } };

  // Not offered and offered-but-failed are both `no-oidc`: an upload never fails the check, so a failed token request
  // stays out of the verdict and the one info line `requestAppToken` logs is all the job says about it.
  const tokenResult = await requestAppToken(deps, UPLOAD_NO_TOKEN_LINE);
  if (tokenResult.kind !== "token") return { outcome: { status: "skipped", reason: "no-oidc" } };
  const { token } = tokenResult;

  const commentUrl = await findCommentUrl(deps, input.findOwnComment);
  const createdAt = (deps.now?.() ?? new Date()).toISOString();
  const meta = buildUploadMeta(input.report, { version: VERSION, createdAt, commentUrl });
  if (meta === null) return { outcome: { status: "skipped", reason: "no-meta" } };
  const junit = input.junit !== undefined && input.junit.parsed > 0 ? input.junit : undefined;
  const bundleOptions = {
    ...(input.messageMaxBytes === undefined ? {} : { messageMaxBytes: input.messageMaxBytes }),
    ...(junit === undefined ? {} : { junit: true }),
  };
  let { reportJson, metaJson } = buildUploadBundle(input.report, meta, bundleOptions);
  let changesOmitted = false;
  if (Buffer.byteLength(reportJson, "utf8") > UPLOAD_REPORT_MAX_BYTES) {
    // Over the limit: the changed-files list is the one section left out to make the copy fit, when the report has one.
    if (!Object.hasOwn(input.report, "changes")) {
      return { outcome: { status: "too_large", maxBytes: UPLOAD_REPORT_MAX_BYTES } };
    }
    ({ reportJson, metaJson } = buildUploadBundle(input.report, meta, { ...bundleOptions, omitChanges: true }));
    if (Buffer.byteLength(reportJson, "utf8") > UPLOAD_REPORT_MAX_BYTES) {
      return { outcome: { status: "too_large", maxBytes: UPLOAD_REPORT_MAX_BYTES } };
    }
    changesOmitted = true;
  }
  const junitXml =
    junit === undefined
      ? undefined
      : buildJunitResultsXml(
          junit,
          input.messageMaxBytes === undefined ? undefined : { messageMaxBytes: input.messageMaxBytes },
        );
  if (junitXml !== undefined && Buffer.byteLength(junitXml, "utf8") > UPLOAD_JUNIT_MAX_BYTES) {
    return { outcome: { status: "too_large", maxBytes: UPLOAD_JUNIT_MAX_BYTES } };
  }
  const gz = gzipSync(
    buildUploadTar([
      { name: "report.json", text: reportJson },
      { name: "meta.json", text: metaJson },
      ...(junitXml === undefined ? [] : [{ name: UPLOAD_JUNIT_NAME, text: junitXml }]),
    ]),
    { level: 9 },
  );
  // The JUnit share of the archive, as the app's size check reads it: the results compressed on their own.
  const junitBytes = junitXml === undefined ? 0 : gzipSync(junitXml, { level: 9 }).byteLength;
  // The redacted metadata is what the app is told, so nothing the bundle redacted is sent beside it.
  const m = JSON.parse(metaJson) as Record<string, unknown>;

  // 1. The signed URL.
  if (remainingMs() <= 0) return failed("upload-url:deadline", {});
  const urlResult = await appRequest(deps, {
    url: new URL("/api/v1/runs/upload-url", input.appOrigin),
    token,
    method: "POST",
    timeoutMs: REQUEST_TIMEOUT_MS,
    remainingMs,
    readRefusalBody: true,
    body: JSON.stringify({
      repository: m.repository,
      headSha: m.headSha,
      runId: m.runId,
      runAttempt: m.runAttempt,
      scope: m.scope,
      sizes: { report: gz.byteLength, junit: junitBytes },
    }),
  });
  const urlId = requestIdOf(urlResult);
  if (urlResult.kind === "response" && urlResult.status === 404) {
    return { outcome: { status: "skipped", reason: "no-installation" }, ...urlId };
  }
  // A 413's body is not read for the app's limit: the app's API (v1) defines no body for a 413, only for the 200 answer,
  // and a number read from an undefined shape would be a guess reported as the limit. `maxBytes` stays null.
  if (urlResult.kind === "response" && urlResult.status === 413) {
    return { outcome: { status: "too_large", maxBytes: null }, ...urlId };
  }
  if (urlResult.kind !== "response" || urlResult.status !== 200) {
    return failedRequest("upload-url", urlResult, remainingMs(), urlId, input.appOrigin);
  }
  const urlAnswer = readUploadUrlAnswer(urlResult);
  if (urlAnswer === null) return failed("upload-url:malformed", urlId);
  if (gz.byteLength > urlAnswer.maxBytes) {
    return { outcome: { status: "too_large", maxBytes: urlAnswer.maxBytes }, ...urlId };
  }

  // 2. The bundle, to storage. The signed URL is a secret from here on, and the PUT is never retried.
  deps.setSecret?.(urlAnswer.uploadUrl);
  if (remainingMs() <= 0) return failed("put:deadline", {});
  const putFailure = await putBundle(deps, urlAnswer.uploadUrl, gz, remainingMs);
  if (putFailure !== null) return failed(putFailure, {});

  // 3. The run is registered.
  if (remainingMs() <= 0) return failed("runs:deadline", {});
  const runsResult = await appRequest(deps, {
    url: new URL("/api/v1/runs", input.appOrigin),
    token,
    method: "POST",
    timeoutMs: REQUEST_TIMEOUT_MS,
    remainingMs,
    readRefusalBody: true,
    body: JSON.stringify({
      objectKey: urlAnswer.objectKey,
      repository: m.repository,
      repositoryId: m.repositoryId ?? null,
      prNumber: m.prNumber ?? null,
      headSha: m.headSha,
      baseSha: m.baseSha ?? null,
      scope: m.scope,
      runId: m.runId,
      runAttempt: m.runAttempt,
      event: m.event,
      prHeadShaExpected: input.prHeadShaExpected ?? m.headSha,
    }),
  });
  const runsId = requestIdOf(runsResult);
  if (runsResult.kind !== "response" || ![200, 201, 202].includes(runsResult.status)) {
    return failedRequest("runs", runsResult, remainingMs(), runsId, input.appOrigin);
  }
  const runs = readRunsAnswer(runsResult, input.appOrigin);
  if (runs === null) return failed("runs:malformed", runsId);
  return {
    outcome: {
      status: "ok",
      runUrl: runs.runUrl,
      ...(junitXml === undefined ? {} : { junit: true }),
      ...(runs.appCommented ? { appCommented: true } : {}),
      ...(changesOmitted ? { changesOmitted: true as const } : {}),
    },
    ...runsId,
  };
}

const failed = (reason: string, id: { requestId?: string }): Step => ({ outcome: { status: "failed", reason }, ...id });

function requestIdOf(result: AppResult): { requestId?: string } {
  return result.kind === "response" && result.requestId !== undefined ? { requestId: result.requestId } : {};
}

/**
 * A request that did not end in an answer the step accepts, as a failed step: its reason, and for a 403 whose `code` is
 * one of `UPLOAD_REFUSAL_CODES` the refusal the comment explains (CORE-443), or for a 429 whose `code` is one of
 * `KNOWN_429_CODES` the limit the log explains (CORE-448).
 */
function failedRequest(
  step: "upload-url" | "runs",
  result: AppResult,
  remaining: number,
  id: { requestId?: string },
  origin: URL,
): Step {
  const code = result.kind === "response" && result.status === 403 ? forbiddenCode(result) : undefined;
  const refusal = code === undefined ? undefined : refusalOf(code, result, origin);
  const limit = result.kind === "response" && result.status === 429 ? limitCode(result) : undefined;
  return {
    outcome: {
      status: "failed",
      reason: failReason(step, result, remaining, code ?? limit),
      ...(refusal ? { refusal } : {}),
    },
    ...id,
    ...(limit === undefined ? {} : { limit }),
  };
}

/** A 429 answer's `code` when it is one the reason may name (`KNOWN_429_CODES`); any other, missing or unreadable: none. */
function limitCode(result: Extract<AppResult, { kind: "response" }>): LimitCode | undefined {
  const code = jsonObject(result)?.code;
  return typeof code === "string" && (KNOWN_429_CODES as readonly string[]).includes(code)
    ? (code as LimitCode)
    : undefined;
}

/** A 403 answer's `code` when it is one the reason may name (`KNOWN_403_CODES`); unknown, missing or unreadable: none. */
function forbiddenCode(result: Extract<AppResult, { kind: "response" }>): string | undefined {
  const code = jsonObject(result)?.code;
  return typeof code === "string" && KNOWN_403_CODES.has(code) ? code : undefined;
}

/**
 * The refusal of a 403 whose code the comment explains, with the link: the answer's `url` when it is an https URL of
 * printable ASCII on the app origin whose path is a workspace's repository list (`/<slug>/repos`, no query or
 * fragment), else the app origin's root. Never quoted from the answer otherwise.
 */
function refusalOf(code: string, result: AppResult, origin: URL): UploadRefusal | undefined {
  if (!(UPLOAD_REFUSAL_CODES as readonly string[]).includes(code)) return undefined;
  const fallback = `${origin.origin}/`;
  const raw = result.kind === "response" ? jsonObject(result)?.url : undefined;
  const url = typeof raw === "string" ? httpsUrl(raw, 2048) : null;
  const usable =
    url !== null && url.origin === origin.origin && url.search === "" && REPOSITORIES_PATH.test(url.pathname);
  return { code: code as UploadRefusalCode, url: usable ? url.href : fallback };
}

/**
 * The reason of a request that did not end in an answer the step accepts: the status, or timeout and network. A
 * timeout with none of the upload's deadline left (`remaining`) is `deadline`. A 403 names the answer's known `code`
 * (`forbiddenCode`), else `repo_not_in_installation` as before CORE-443. A 429 names the answer's known `code`
 * (`limitCode`, CORE-448), else `rate-limited` as before.
 */
function failReason(step: "upload-url" | "runs", result: AppResult, remaining: number, code?: string): string {
  if (result.kind === "timeout") return remaining <= 0 ? `${step}:deadline` : `${step}:timeout`;
  if (result.kind === "network") return `${step}:network`;
  switch (result.status) {
    case 401:
      return `${step}:token_invalid`;
    case 403:
      return `${step}:${code ?? "repo_not_in_installation"}`;
    case 429:
      return `${step}:${code ?? "rate-limited"}`;
    case 409:
      if (step === "runs") return "runs:pr_head_mismatch";
      break;
    case 422:
      if (step === "runs") return "runs:report_invalid";
      break;
    default:
  }
  return `${step}:status-${result.status}`;
}

/**
 * The URL in `text` when it is an https URL of printable ASCII (no space or control character) of at most `maxChars`
 * characters, with no user name or password and a host, and no fragment unless `fragment` allows one (a comment's link
 * ends in `#issuecomment-<id>`); otherwise null.
 */
function httpsUrl(text: string, maxChars: number, fragment = false): URL | null {
  if (text.length > maxChars || !/^https:\/\/[!-~]+$/.test(text) || (!fragment && text.includes("#"))) return null;
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.username !== "" || url.password !== "") return null;
  return url.hostname === "" ? null : url;
}

/** The parsed JSON object of a 200 answer, or null when it is not JSON, not that content type or not an object. */
function jsonObject(result: Extract<AppResult, { kind: "response" }>): Record<string, unknown> | null {
  if (result.tooLarge === true || result.contentType === null || !JSON_CONTENT_TYPE.test(result.contentType)) {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(result.body ?? "");
  } catch {
    return null;
  }
  return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)
    ? (parsed as Record<string, unknown>)
    : null;
}

interface UploadUrlAnswer {
  uploadUrl: string;
  objectKey: string;
  maxBytes: number;
}

/** The signed URL, object key and size limit of an upload-url answer; unknown keys are ignored. Null when malformed. */
function readUploadUrlAnswer(result: Extract<AppResult, { kind: "response" }>): UploadUrlAnswer | null {
  const answer = jsonObject(result);
  if (answer === null) return null;
  const { uploadUrl, objectKey, maxBytes, expiresAt } = answer;
  if (typeof uploadUrl !== "string" || httpsUrl(uploadUrl, 8192) === null) return null;
  if (typeof objectKey !== "string" || !OBJECT_KEY.test(objectKey)) return null;
  if (typeof maxBytes !== "number" || !Number.isSafeInteger(maxBytes) || maxBytes < 1) return null;
  if (typeof expiresAt !== "string" || expiresAt.length < 1 || expiresAt.length > 64) return null;
  return { uploadUrl, objectKey, maxBytes };
}

interface RunsAnswer {
  runUrl: string;
  /** The answer's `commentUrl` is a usable URL: the App posted or edited the pull request comment before answering. */
  appCommented: boolean;
}

/**
 * The run's page URL of a runs answer (an https URL on the app's own origin, as the URL class writes it), or null when
 * there is none, and whether the App commented. `commentUrl` counts only as a string that is an https URL of at most
 * 2048 characters (`httpsUrl`, a fragment allowed); null, absent (an older app), another type, `http:` or a longer
 * string all read as "the App did not comment", so the Action comments itself. Only that yes or no is kept: the value
 * never reaches a log line, the report, the comment or an output.
 */
function readRunsAnswer(result: Extract<AppResult, { kind: "response" }>, origin: URL): RunsAnswer | null {
  const answer = jsonObject(result);
  if (answer === null || typeof answer.url !== "string") return null;
  const url = httpsUrl(answer.url, 2048);
  if (url === null || url.origin !== origin.origin) return null;
  const { commentUrl } = answer;
  return {
    runUrl: url.href,
    appCommented: typeof commentUrl === "string" && httpsUrl(commentUrl, 2048, true) !== null,
  };
}

/**
 * One PUT of the gzip bytes to the signed URL: exactly `Content-Type` and `User-Agent`, never an `Authorization` header
 * (the OIDC token goes to the app origin only), no redirect, a timeout (the smaller of its own and what is left of the
 * upload's deadline) and no retry. Null when storage answered 200, 201 or 204, else the reason. The URL never reaches a
 * log line or the reason.
 */
async function putBundle(
  deps: UploadDeps,
  url: string,
  bytes: Uint8Array,
  remainingMs: () => number,
): Promise<string | null> {
  const signal = AbortSignal.timeout(Math.min(deps.timeoutMs ?? PUT_TIMEOUT_MS, remainingMs()));
  let response: Response;
  try {
    response = await deps.fetch(url, {
      method: "PUT",
      headers: { "Content-Type": "application/gzip", "User-Agent": `pharn-guard/${VERSION}` },
      body: bytes as unknown as NonNullable<RequestInit["body"]>,
      redirect: "error",
      signal,
    });
  } catch {
    if (!signal.aborted) return "put:network";
    return remainingMs() <= 0 ? "put:deadline" : "put:timeout";
  }
  await response.body?.cancel().catch(() => {});
  return PUT_OK.includes(response.status) ? null : `put:status-${response.status}`;
}

/** The https `html_url` of this run's own pull request comment, or null (no finder, no comment, or a bad URL). */
async function findCommentUrl(
  deps: UploadDeps,
  findOwnComment: (() => Promise<IssueComment | undefined>) | undefined,
): Promise<string | null> {
  if (findOwnComment === undefined) return null;
  let comment: IssueComment | undefined;
  try {
    comment = await findOwnComment();
  } catch {
    deps.info(NO_COMMENT_LINE);
    return null;
  }
  const url = comment?.html_url;
  return typeof url === "string" && httpsUrl(url, 2048, true) !== null ? url : null;
}
