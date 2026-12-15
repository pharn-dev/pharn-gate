// Release smoke test: runs the built Action bundle against a throwaway git repository and checks what it did.
// It builds the repository from fixtures/smoke/ (a base commit, then the head files copied over it), runs
// <action-dir>/packages/action/dist/index.js with a fresh environment (no token, no event, only the six inputs and
// four runner paths below), and checks, in order and stopping at the first failure:
//   exit     the bundle exits 0
//   verdict  the `verdict` output is `pass`
//   summary  every line of fixtures/smoke/expected-summary.txt is a whole line of the job summary
//   footer   the summary footer names `pharn-guard <version>`, the version in <action-dir>/packages/action/package.json
//   offline  a second run of the same bundle in the same repository, with the network forbidden, ends the same but
//            for the failed token: the OIDC request variables are set (the token URL is a closed 127.0.0.1 port), a
//            run context (a synthetic event file with a repository name, a run id and the head SHA) lets the org
//            policy and the upload reach their token request, and a preload makes the global fetch throw. It must
//            exit as the first run did, with the verdict `warn` (an offered token request that fails is one
//            POLICY_UNAVAILABLE warning, CORE-122), log the policy's failed-token line and that the upload found no
//            OIDC token, and write a report.json equal to the first run's except `meta` (only this run has a run
//            context, and `meta.upload` must be `skipped`), the verdict, the `policy` object (source none, version
//            null; the first run has none) and exactly one POLICY_UNAVAILABLE warning naming no-oidc-token.
//   push     a third run of the same bundle, as a run on the default branch (CORE-463): the event `push` with a
//            synthetic event file whose `before` is the base commit, no base-ref input, comments on and the network
//            forbidden. It must exit as the first run did with the same verdict, call no GitHub API (with no token any
//            call, a comment included, logs that the github-token input is empty), and write a report.json whose
//            `meta` records the event `push`, a null prNumber, HEAD as headSha and the base commit as baseSha, equal
//            to the first run's beyond `meta`.
// Node built-ins only, no network. Needs git on PATH. The temporary directory (under TMPDIR) is removed on every exit.
// Run from the repo root:
//   node scripts/smoke-release.mjs <action-dir>
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";

const RUN_TIMEOUT_MS = 90_000;
/** The OIDC token URL of the offline run: port 1 of the loopback address, where nothing listens. */
const DEAD_TOKEN_URL = "http://127.0.0.1:1/token";
/** A preload for the offline run: every call of the global fetch rejects, as it does with no network. */
const NO_FETCH_PRELOAD =
  "data:text/javascript,globalThis.fetch = async () => { throw new TypeError('smoke: the network is forbidden'); };";
/** The line the upload logs when it asked for an OIDC token and got none. */
const UPLOAD_NO_TOKEN_LINE = "pharn-guard: the run is not uploaded to pharn.dev: no OIDC token is available";
/** What every GitHub API call of a run without a token rejects with, and so what its warning names. */
const NO_TOKEN_API_ERROR = "the github-token input is empty";
/** The start of the line the org policy logs when the runner offered an OIDC token and the request failed. */
const POLICY_TOKEN_FAILED_LINE =
  "pharn-guard: the job grants `id-token: write`, but the OIDC token request for the org policy failed (";
const GIT_TIMEOUT_MS = 30_000;
const FIXTURES = fileURLToPath(new URL("../fixtures/smoke/", import.meta.url));

const args = process.argv.slice(2);
if (args.length !== 1) {
  process.stderr.write("usage: node scripts/smoke-release.mjs <action-dir>\n");
  process.exit(2);
}

const actionDir = resolve(process.cwd(), args[0]);
const bundle = join(actionDir, "packages/action/dist/index.js");
const baseEnv = { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "" };

/** Run git in `cwd` with a fixed identity and no signing; `env` has only PATH and HOME. */
function git(cwd, ...gitArgs) {
  execFileSync(
    "git",
    [
      "-c",
      "user.name=pharn-guard-smoke",
      "-c",
      "user.email=smoke@invalid",
      "-c",
      "commit.gpgsign=false",
      "-c",
      "init.defaultBranch=main",
      ...gitArgs,
    ],
    { cwd, env: baseEnv, stdio: "pipe", timeout: GIT_TIMEOUT_MS },
  );
}

/** The commit id `rev` names in `repo`. */
function revParse(repo, rev) {
  return execFileSync("git", ["rev-parse", rev], {
    cwd: repo,
    env: baseEnv,
    encoding: "utf8",
    timeout: GIT_TIMEOUT_MS,
  }).trim();
}

/** Parse a GITHUB_OUTPUT file: `name=value` lines and `name<<DELIM` blocks that end at a line equal to DELIM. */
function parseOutputs(text) {
  const outputs = new Map();
  const lines = text.split("\n").map((line) => line.replace(/\r$/, ""));
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const block = /^([^=<\n]+)<<(.+)$/.exec(line);
    if (block) {
      const value = [];
      i++;
      while (i < lines.length && lines[i] !== block[2]) value.push(lines[i++]);
      outputs.set(block[1], value.join("\n"));
      continue;
    }
    const eq = line.indexOf("=");
    if (eq > 0) outputs.set(line.slice(0, eq), line.slice(eq + 1));
  }
  return outputs;
}

/** The package version of the action under test, or null when it cannot be read. */
function readVersion() {
  try {
    const version = JSON.parse(readFileSync(join(actionDir, "packages/action/package.json"), "utf8")).version;
    return typeof version === "string" && version !== "" ? version : null;
  } catch {
    return null;
  }
}

/** Build the throwaway repository: the base fixture committed, then the head fixture copied over it and committed. */
function buildRepository(repo) {
  mkdirSync(repo, { recursive: true });
  cpSync(join(FIXTURES, "base"), repo, { recursive: true });
  git(repo, "init", "-q");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "base");
  cpSync(join(FIXTURES, "head"), repo, { recursive: true });
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "head");
  mkdirSync(join(repo, "coverage"), { recursive: true });
  cpSync(join(FIXTURES, "coverage.lcov"), join(repo, "coverage/lcov.info"));
}

/** Returns { check, detail, bundleOutput } for the first failing check, or { ok: line } when every check passes. */
function smoke(tmp) {
  const version = readVersion();
  if (version === null)
    return { check: "version", detail: `no readable version in ${join(actionDir, "packages/action/package.json")}` };
  if (!existsSync(bundle)) return { check: "exit", detail: `no bundle at ${bundle}` };

  const repo = join(tmp, "repo");
  buildRepository(repo);

  const first = runBundle(repo, join(tmp, "online"));
  const fail = (check, detail) => ({ check, detail, bundleOutput: first.output });

  if (first.status !== 0) return fail("exit", `${exitText(first)}, expected 0`);

  const verdict = first.verdict();
  if (verdict !== "pass") return fail("verdict", `verdict "${verdict ?? ""}", expected "pass"`);

  const summaryLines = readFileSync(first.summaryPath, "utf8")
    .split("\n")
    .map((line) => line.replace(/\r$/, ""));
  const expected = readFileSync(join(FIXTURES, "expected-summary.txt"), "utf8")
    .split("\n")
    .map((line) => line.replace(/\r$/, ""))
    .filter((line) => line.trim() !== "");
  const missing = expected.find((line) => !summaryLines.includes(line));
  if (missing !== undefined) return fail("summary", `the job summary has no line "${missing}"`);

  const footer = new RegExp(`pharn-guard ${version.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![0-9.])`);
  if (!summaryLines.some((line) => footer.test(line))) {
    return fail("footer", `footer: no "pharn-guard ${version}" in the job summary`);
  }

  const offline = offlineCheck(repo, join(tmp, "offline"), first);
  if (offline !== null) return offline;

  const push = pushCheck(repo, join(tmp, "push"), first);
  if (push !== null) return push;

  return {
    ok: `ok pharn-guard ${version}: exit 0, verdict pass, ${expected.length} summary lines, footer, offline run matches, push run records push`,
  };
}

/**
 * Runs the bundle once in `repo` with the six inputs and four runner paths (under `dir`), plus `extraEnv`, and node
 * flags `nodeArgs`. Returns the exit, the output, and readers of the `verdict` output and of report.json.
 */
function runBundle(repo, dir, extraEnv = {}, nodeArgs = []) {
  const summaryPath = join(dir, "summary.md");
  const outputPath = join(dir, "output.txt");
  const runnerTemp = join(dir, "runner-temp");
  mkdirSync(runnerTemp, { recursive: true });
  writeFileSync(summaryPath, "");
  writeFileSync(outputPath, "");
  const run = spawnSync(process.execPath, [...nodeArgs, bundle], {
    cwd: repo,
    encoding: "utf8",
    timeout: RUN_TIMEOUT_MS,
    env: {
      ...baseEnv,
      "INPUT_COVERAGE-FILE": "coverage/lcov.info",
      INPUT_THRESHOLD: "80",
      "INPUT_BASE-REF": "HEAD~1",
      "INPUT_TEST-INTEGRITY": "block",
      INPUT_COMMENT: "false",
      "INPUT_GITHUB-TOKEN": "",
      GITHUB_WORKSPACE: repo,
      GITHUB_STEP_SUMMARY: summaryPath,
      GITHUB_OUTPUT: outputPath,
      RUNNER_TEMP: runnerTemp,
      ...extraEnv,
    },
  });
  return {
    status: run.status,
    signal: run.signal,
    output: `${run.stdout ?? ""}${run.stderr ?? ""}`,
    summaryPath,
    verdict: () => parseOutputs(readFileSync(outputPath, "utf8")).get("verdict"),
    /** The parsed report.json, or null when it is missing or not JSON. */
    report: () => {
      try {
        return JSON.parse(readFileSync(join(runnerTemp, "pharn-guard/report.json"), "utf8"));
      } catch {
        return null;
      }
    },
  };
}

function exitText(run) {
  return run.status === null ? `signal ${run.signal ?? "unknown"}` : `exit code ${run.status}`;
}

/**
 * The offline run (see the header): null when it ends as `first` did, else the failure. The run context is what lets
 * the policy and the upload get as far as the token request; without a repository name the policy stops earlier.
 */
function offlineCheck(repo, dir, first) {
  mkdirSync(dir, { recursive: true });
  const eventPath = join(dir, "event.json");
  writeFileSync(eventPath, `${JSON.stringify({ repository: { full_name: "pharn-guard-smoke/repo" } })}\n`);
  const headSha = revParse(repo, "HEAD");
  const run = runBundle(
    repo,
    dir,
    {
      ACTIONS_ID_TOKEN_REQUEST_URL: DEAD_TOKEN_URL,
      ACTIONS_ID_TOKEN_REQUEST_TOKEN: "smoke-not-a-token",
      GITHUB_EVENT_PATH: eventPath,
      GITHUB_RUN_ID: "1",
      GITHUB_RUN_ATTEMPT: "1",
      GITHUB_SHA: headSha,
    },
    [`--import=${NO_FETCH_PRELOAD}`],
  );
  const fail = (detail) => ({ check: "offline", detail, bundleOutput: run.output });

  if (run.status !== first.status) return fail(`${exitText(run)}, expected ${exitText(first)} as the first run`);
  const verdict = run.verdict();
  const firstVerdict = first.verdict();
  // The first run is a pass (checked before); the policy's one warning makes this run a warn, never a fail.
  const expectedVerdict = firstVerdict === "pass" ? "warn" : firstVerdict;
  if (verdict !== expectedVerdict) {
    return fail(`verdict "${verdict ?? ""}", expected "${expectedVerdict}" (the first run's plus the policy warning)`);
  }
  const lines = run.output.split("\n").map((line) => line.replace(/\r$/, ""));
  if (!lines.some((line) => line.startsWith(POLICY_TOKEN_FAILED_LINE))) {
    return fail(`no line starting "${POLICY_TOKEN_FAILED_LINE}": the policy did not report its failed token request`);
  }
  if (!lines.includes(UPLOAD_NO_TOKEN_LINE)) {
    return fail(`no line "${UPLOAD_NO_TOKEN_LINE}": the upload did not reach its token request`);
  }
  const report = run.report();
  const firstReport = first.report();
  if (report === null || firstReport === null) return fail("a run wrote no readable report.json");
  if (report.meta?.upload?.status !== "skipped") return fail("report.json meta.upload is not skipped");
  if ("meta" in firstReport) return fail("the first run's report.json has meta, expected none");
  const messages = Array.isArray(report.messages) ? report.messages : [];
  const unavailable = messages.filter((message) => message?.code === "POLICY_UNAVAILABLE");
  if (
    unavailable.length !== 1 ||
    unavailable[0].level !== "warn" ||
    typeof unavailable[0].text !== "string" ||
    !unavailable[0].text.includes("(no-oidc-token)")
  ) {
    return fail("report.json does not hold exactly one POLICY_UNAVAILABLE warning naming no-oidc-token");
  }
  if ("policy" in firstReport) return fail("the first run's report.json has a policy, expected none");
  if (report.policy?.source !== "none" || report.policy?.version !== null) {
    return fail("report.json policy is not source none with version null");
  }
  const { meta: _meta, verdict: _verdict, policy: _policy, ...rest } = report;
  rest.messages = messages.filter((message) => message?.code !== "POLICY_UNAVAILABLE");
  const { verdict: _firstVerdict, ...firstRest } = firstReport;
  if (report.verdict !== expectedVerdict || firstReport.verdict !== firstVerdict) {
    return fail("report.json verdicts do not match the verdict outputs");
  }
  if (!isDeepStrictEqual(rest, firstRest)) {
    const keys = [...new Set([...Object.keys(rest), ...Object.keys(firstRest)])].filter(
      (key) => !isDeepStrictEqual(rest[key], firstRest[key]),
    );
    return fail(`report.json differs from the first run's beyond meta, verdict and the policy, in: ${keys.join(", ")}`);
  }
  return null;
}

/**
 * The push run (see the header): null when it records a run on the default branch, else the failure. Comments are on,
 * so a run that took the push for a pull request would try to comment, and with no token that attempt logs a warning.
 */
function pushCheck(repo, dir, first) {
  mkdirSync(dir, { recursive: true });
  const before = revParse(repo, "HEAD~1");
  const headSha = revParse(repo, "HEAD");
  const eventPath = join(dir, "event.json");
  const event = { ref: "refs/heads/main", before, after: headSha, repository: { full_name: "pharn-guard-smoke/repo" } };
  writeFileSync(eventPath, `${JSON.stringify(event)}\n`);
  const run = runBundle(
    repo,
    dir,
    {
      "INPUT_BASE-REF": "",
      INPUT_COMMENT: "true",
      GITHUB_EVENT_NAME: "push",
      GITHUB_EVENT_PATH: eventPath,
      GITHUB_REF: "refs/heads/main",
      GITHUB_RUN_ID: "2",
      GITHUB_RUN_ATTEMPT: "1",
      GITHUB_SHA: headSha,
    },
    [`--import=${NO_FETCH_PRELOAD}`],
  );
  const fail = (detail) => ({ check: "push", detail, bundleOutput: run.output });

  if (run.status !== first.status) return fail(`${exitText(run)}, expected ${exitText(first)} as the first run`);
  const verdict = run.verdict();
  const firstVerdict = first.verdict();
  if (verdict !== firstVerdict) {
    return fail(`verdict "${verdict ?? ""}", expected "${firstVerdict ?? ""}" as the first run`);
  }
  if (run.output.includes(NO_TOKEN_API_ERROR)) {
    return fail(`the run called the GitHub API (a comment or a pull request read): "${NO_TOKEN_API_ERROR}"`);
  }
  const report = run.report();
  const firstReport = first.report();
  if (report === null || firstReport === null) return fail("a run wrote no readable report.json");
  const meta = report.meta ?? {};
  const expectedMeta = { event: "push", prNumber: null, headSha, baseSha: before };
  for (const [key, value] of Object.entries(expectedMeta)) {
    if (meta[key] !== value) {
      return fail(`report.json meta.${key} is ${JSON.stringify(meta[key])}, expected ${JSON.stringify(value)}`);
    }
  }
  const { meta: _meta, ...rest } = report;
  if (!isDeepStrictEqual(rest, firstReport)) {
    const keys = [...new Set([...Object.keys(rest), ...Object.keys(firstReport)])].filter(
      (key) => !isDeepStrictEqual(rest[key], firstReport[key]),
    );
    return fail(`report.json differs from the first run's beyond meta, in: ${keys.join(", ")}`);
  }
  return null;
}

const tmp = mkdtempSync(join(tmpdir(), "pharn-guard-smoke-"));
let result;
try {
  result = smoke(tmp);
} catch (error) {
  result = { check: "setup", detail: error instanceof Error ? error.message : String(error) };
} finally {
  rmSync(tmp, { recursive: true, force: true });
}

if (result.ok) {
  process.stdout.write(`${result.ok}\n`);
} else {
  let message = `smoke failed: ${result.check}: ${result.detail}\n`;
  if (result.bundleOutput) {
    const indented = result.bundleOutput.replace(/\n$/, "").replaceAll(/^/gm, "  ");
    message += `--- bundle output ---\n${indented}\n`;
  }
  process.stderr.write(message);
  process.exitCode = 1;
}
