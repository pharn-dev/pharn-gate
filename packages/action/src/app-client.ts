/**
 * The Action's one client of the pharn.dev app: an OIDC token and a single request (a GET, or a JSON POST) with a few
 * fixed headers. Besides the signed-URL PUT of the upload (upload.ts), it is the only place the Action talks to
 * anything but the GitHub API, and it is small on purpose. Two callers use it: the org policy (policy-fetch.ts, GET)
 * and the run upload (upload.ts, POST).
 *
 *   parseAppUrl(value)          the `app-url` input as an https origin, or one fixed Error that never repeats the value
 *   requestAppToken(deps, line) the OIDC token for the audience `pharn.dev`, masked; or `not-offered` (the job did not
 *                               grant `id-token: write`) or `failed` (it did, and the request failed), each with one
 *                               fixed info line (the caller's own line when it gives one)
 *   appRequest(deps, request)   one GET or POST with a timeout, no redirect, one retry on a network error or a 5xx,
 *                               and a response body read only up to a cap
 *
 * Nothing here quotes what the app answered: the status, the content type and a sanitized request id are all that
 * come back besides the body, and the callers decide what to say.
 */
import { VERSION } from "@pharn-guard/core";
import { readCapped } from "@pharn-guard/node-io";

/** The audience of the OIDC token. Fixed: the `app-url` input never changes it. */
export const APP_AUDIENCE = "pharn.dev";
/** The origin used when the `app-url` input is empty. */
export const DEFAULT_APP_URL = "https://pharn.dev";
/** One attempt is cut off after this long (the whole request, body included). */
export const APP_TIMEOUT_MS = 10_000;
/** The wait before the one retry. */
export const APP_RETRY_WAIT_MS = 1000;
/**
 * The least time the retry attempt is given. A request with `remainingMs` is not retried when less than the wait plus
 * this much is left: the first answer is final.
 */
export const APP_RETRY_MIN_MS = 1000;
/**
 * The OIDC token request is given up after this long, and the request counts as failed (`failed`, not `not-offered`).
 * `@actions/core` has no deadline of its own: it retries up to ten times, each with a three-minute socket timeout.
 */
export const APP_TOKEN_TIMEOUT_MS = 30_000;
/** The most bytes of a response body read; a longer body is refused. */
export const APP_MAX_BODY_BYTES = 1_048_576;

/** What the client reads from the Action's deps. An absent `getIDToken`, `setSecret` or `hasOidcEnv` means there is no OIDC. */
export interface AppClientDeps {
  info(message: string): void;
  fetch(input: string, init: RequestInit): Promise<Response>;
  getIDToken?: ((audience?: string) => Promise<string>) | undefined;
  setSecret?: ((secret: string) => void) | undefined;
  /** True when the runner offers an OIDC token (both request variables are set). */
  hasOidcEnv?: boolean | undefined;
  /** The timeout of one attempt, in milliseconds. */
  timeoutMs?: number | undefined;
  /** Waits for the given milliseconds. */
  sleep?: ((ms: number) => Promise<void>) | undefined;
  /** How long the OIDC token request may take, in milliseconds; `APP_TOKEN_TIMEOUT_MS` when absent. */
  tokenTimeoutMs?: number | undefined;
}

const APP_URL_ERROR =
  "the app-url input must be an https origin such as https://pharn.dev, with no credentials, path, query or fragment";

/**
 * The `app-url` input as a URL: trimmed, empty means the default. It must parse, use https, carry no user name or
 * password, no query, no fragment and no path beyond `/`. Anything else throws one fixed Error that never repeats it.
 */
export function parseAppUrl(value: string): URL {
  const trimmed = value.trim();
  if (trimmed === "") return new URL(DEFAULT_APP_URL);
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new Error(APP_URL_ERROR);
  }
  if (
    url.protocol !== "https:" ||
    url.username !== "" ||
    url.password !== "" ||
    url.search !== "" ||
    url.hash !== "" ||
    url.pathname !== "/"
  ) {
    throw new Error(APP_URL_ERROR);
  }
  return url;
}

const NO_TOKEN_LINE =
  "pharn-guard: no OIDC token is available for the org policy; grant the job `permissions: id-token: write` to use it";

/** Whether the runner offers an OIDC token and the deps can ask for one and mask it. */
export function oidcOffered(deps: AppClientDeps): boolean {
  return deps.hasOidcEnv === true && deps.getIDToken !== undefined && deps.setSecret !== undefined;
}

/**
 * `getIDToken(APP_AUDIENCE)`, or a rejection once `ms` have passed without an answer. The timer is cleared either way,
 * so it never holds the process open; a late answer or rejection of the request is ignored.
 */
async function tokenWithin(getIDToken: (audience?: string) => Promise<string>, ms: number): Promise<string> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error("the OIDC token request timed out")), ms);
  });
  try {
    return await Promise.race([getIDToken(APP_AUDIENCE), deadline]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The outcome of the OIDC token request. `not-offered`: the runner offers no OIDC (the job did not grant
 * `id-token: write`, or a fork pull request), the normal state of a repository with no account. `failed`: the runner
 * offers OIDC and the request rejected, returned no token or timed out; `errorClass` is the error's class name
 * (`Error`, `TypeError`, ...) or `empty token`, never its text.
 */
export type AppToken =
  | { kind: "token"; token: string }
  | { kind: "not-offered" }
  | { kind: "failed"; errorClass: string };

/** An error's class name when it is a plain identifier; anything else is `Error`. The message is never read. */
const ERROR_CLASS = /^[A-Za-z][A-Za-z0-9]{0,63}$/;

/** The class name of a thrown value as a log line may carry it (`ERROR_CLASS`); never its message. */
export function errorClassOf(error: unknown): string {
  const name: unknown = error instanceof Error ? error.name : undefined;
  return typeof name === "string" && ERROR_CLASS.test(name) ? name : "Error";
}

/** The default info line of a failed request: it names the error class and nothing else of the error. */
function tokenFailedLine(errorClass: string): string {
  return `pharn-guard: the job grants \`id-token: write\`, but the OIDC token request for the org policy failed (${errorClass})`;
}

/**
 * The OIDC token for the audience `pharn.dev`, registered as a secret before anything else sees it. `not-offered` when
 * the runner offers no OIDC; `failed` when `getIDToken` rejects, answers nothing or does not answer within
 * `deps.tokenTimeoutMs` (`APP_TOKEN_TIMEOUT_MS`). Either logs one info line: `noTokenLine` when the caller gives one,
 * otherwise the org policy's own line for each case. The error text is never logged; the default failed line names the
 * error class only.
 */
export async function requestAppToken(deps: AppClientDeps, noTokenLine?: string): Promise<AppToken> {
  const { getIDToken, setSecret } = deps;
  if (!oidcOffered(deps) || getIDToken === undefined || setSecret === undefined) {
    deps.info(noTokenLine ?? NO_TOKEN_LINE);
    return { kind: "not-offered" };
  }
  const failed = (errorClass: string): AppToken => {
    deps.info(noTokenLine ?? tokenFailedLine(errorClass));
    return { kind: "failed", errorClass };
  };
  let token: string;
  try {
    token = await tokenWithin(getIDToken, deps.tokenTimeoutMs ?? APP_TOKEN_TIMEOUT_MS);
  } catch (error) {
    return failed(errorClassOf(error));
  }
  if (typeof token !== "string" || token === "") return failed("empty token");
  setSecret(token);
  return { kind: "token", token };
}

export interface AppRequest {
  url: URL;
  token: string;
  /** `GET` when absent. A POST sends `body` with `Content-Type: application/json`. */
  method?: "GET" | "POST";
  /** The JSON text a POST sends; never sent by a GET. */
  body?: string;
  /** The timeout of one attempt when `deps.timeoutMs` is absent; `APP_TIMEOUT_MS` when both are. */
  timeoutMs?: number;
  /**
   * The milliseconds left of the caller's overall deadline, read before each attempt. When present, an attempt is cut
   * off at the smaller of its own timeout and what is left, no attempt starts with nothing left (that is a timeout),
   * and the retry happens only when the wait and `APP_RETRY_MIN_MS` still fit. Absent: no deadline (the policy fetch).
   */
  remainingMs?: () => number;
  /**
   * Also read the body of a 403 or a 429 (up to the same cap), for its `code` (CORE-443: the upload steps name a refusal;
   * CORE-448: and a limit). Absent: neither body is read, as every other non-2xx.
   */
  readRefusalBody?: boolean;
}

/** The outcome of one request: how it ended, or the status and what could be read of the answer. */
export type AppResult =
  | { kind: "timeout" }
  | { kind: "network" }
  | {
      kind: "response";
      status: number;
      /** The decoded body, read only for a 2xx other than 204 (and a 403 or a 429 with `readRefusalBody`), up to the cap. */
      body?: string;
      /** True when the body was longer than the cap; it was not read further. */
      tooLarge?: true;
      contentType: string | null;
      /** The `x-pharn-request-id` header, only when it is 1 to 64 letters, digits and hyphens. */
      requestId?: string;
    };

const REQUEST_ID = /^[A-Za-z0-9-]{1,64}$/;

const defaultSleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * One GET or POST of the app. Each attempt has its own timeout (`AbortSignal.timeout`), never follows a redirect (a
 * redirect rejects, which is a network error), and sends exactly the headers `Accept`, `Authorization` and
 * `User-Agent`, and for a POST `Content-Type` and the body; a GET has no body. A network error or a 5xx on the first attempt waits `APP_RETRY_WAIT_MS` and tries once more; a timeout, a 429
 * and any other answer are final. With `request.remainingMs`, the caller's deadline bounds both attempts and the retry
 * happens only when enough of it is left.
 */
export async function appRequest(deps: AppClientDeps, request: AppRequest): Promise<AppResult> {
  const first = await attempt(deps, request);
  const retry = first.kind === "network" || (first.kind === "response" && first.status >= 500);
  if (!retry) return first;
  if (request.remainingMs !== undefined && request.remainingMs() < APP_RETRY_WAIT_MS + APP_RETRY_MIN_MS) return first;
  await (deps.sleep ?? defaultSleep)(APP_RETRY_WAIT_MS);
  return attempt(deps, request);
}

async function attempt(deps: AppClientDeps, request: AppRequest): Promise<AppResult> {
  let timeoutMs = deps.timeoutMs ?? request.timeoutMs ?? APP_TIMEOUT_MS;
  if (request.remainingMs !== undefined) {
    const left = request.remainingMs();
    if (left <= 0) return { kind: "timeout" };
    timeoutMs = Math.min(timeoutMs, left);
  }
  const signal = AbortSignal.timeout(timeoutMs);
  const post = request.method === "POST";
  let response: Response;
  try {
    response = await deps.fetch(request.url.href, {
      method: post ? "POST" : "GET",
      headers: {
        Accept: "application/json",
        Authorization: `Bearer ${request.token}`,
        ...(post ? { "Content-Type": "application/json" } : {}),
        "User-Agent": `pharn-guard/${VERSION}`,
      },
      ...(post && request.body !== undefined ? { body: request.body } : {}),
      redirect: "error",
      signal,
    });
  } catch {
    return signal.aborted ? { kind: "timeout" } : { kind: "network" };
  }
  const requestIdHeader = response.headers.get("x-pharn-request-id");
  const answer = {
    kind: "response" as const,
    status: response.status,
    contentType: response.headers.get("content-type"),
    ...(requestIdHeader !== null && REQUEST_ID.test(requestIdHeader) ? { requestId: requestIdHeader } : {}),
  };
  const readable =
    (response.status >= 200 && response.status <= 299 && response.status !== 204) ||
    ((response.status === 403 || response.status === 429) && request.readRefusalBody === true);
  if (!readable) {
    await response.body?.cancel().catch(() => {});
    return answer;
  }
  try {
    const read = await readCapped(response, APP_MAX_BODY_BYTES);
    return read === null ? { ...answer, tooLarge: true as const } : { ...answer, body: read };
  } catch {
    return signal.aborted ? { kind: "timeout" } : { kind: "network" };
  }
}
