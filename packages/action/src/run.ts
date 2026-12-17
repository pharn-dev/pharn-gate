import {
  type AgentPrFacts,
  applyPolicy,
  type CheckInput,
  check,
  type DependencyLookups,
  type DependencySettingsLayers,
  type DiffFile,
  type DirEntry,
  detectAgentPr,
  escapeLogLine,
  gitDiffArgs,
  type InputErrorText,
  incidentIdsOf,
  type JunitResults,
  type PythonIndexRun,
  type PythonSourceFile,
  parseExcludePattern,
  parseJunitSources,
  parseUnifiedDiff,
  planDependencyLookups,
  type RawInputs,
  REGISTRY_LOOKUP_HOSTS,
  type RenderMarkdownOptions,
  type Report,
  readDiffChunks,
  renderMarkdown,
  resolveDependencySettings,
  resolveInputs,
  type TestSources,
  VERSION,
  validateAcceptLabel,
  withFixesMeta,
  withUploadOutcome,
} from "@pharn-guard/core";
import {
  diffEnds,
  gatherPolicyFileBase,
  gatherSources,
  type HeadCheckout,
  headIsInBase,
  loadConfigInUse,
  OBJECT_ID,
  type PathStat,
  type RunRevisions,
  readCoverageFiles,
  readDiscoveredCoverage,
  readJunitFiles,
  readSwapReport,
  runRevisions,
} from "@pharn-guard/node-io";
import { applyAcceptLabel } from "./accept-label.js";
import { gatherAgentPrFacts } from "./agent-pr.js";
import { parseAppUrl } from "./app-client.js";
import { parsePolicyInput } from "./policy-input.js";
import { obtainPolicy } from "./policy-source.js";
import { COMMIT_SHA, type PrNumberTarget, parsePrNumberInputs, resolvePrNumberTarget } from "./pr-number.js";
import { lookupDependencies } from "./registry-lookup.js";
import { resolveBase, runMeta } from "./run-meta.js";
import { runUpload } from "./upload.js";
import { parseUploadInput } from "./upload-input.js";

/** Identifies the single sticky comment Pharn Guard owns on a PR. */
export const COMMENT_MARKER = "<!-- pharn-guard -->";

/**
 * Earlier markers accepted when matching an existing comment, so a pull request opened before a rename keeps one
 * comment: `<!-- pharn-gate -->` (0.14.0 to 0.15.x) and `<!-- pharn-ci -->` (0.13.x and earlier).
 */
const LEGACY_COMMENT_MARKERS = ["<!-- pharn-gate -->", "<!-- pharn-ci -->"] as const;

/** Start of the second comment line, which names the workflow and job that own the comment. */
const SCOPE_LINE_PREFIX = "<!-- pharn-guard scope:";

/** Earlier scope-line prefixes accepted alongside SCOPE_LINE_PREFIX when matching an existing comment. */
const LEGACY_SCOPE_LINE_PREFIXES = ["<!-- pharn-gate scope:", "<!-- pharn-ci scope:"] as const;

function hasOwnMarker(body: string | null | undefined): boolean {
  if (body === null || body === undefined) return false;
  return body.startsWith(COMMENT_MARKER) || LEGACY_COMMENT_MARKERS.some((marker) => body.startsWith(marker));
}

/** The login of the default GITHUB_TOKEN: the one author of a pre-scope comment an unknown viewer may claim. */
const DEFAULT_TOKEN_LOGIN = "github-actions[bot]";

/**
 * The scope line of a workflow and job. Both parts are URL-encoded, so neither can close the HTML
 * comment, add a line or contain the "/" separator.
 */
export function commentScopeLine(workflow: string, job: string): string {
  return `${SCOPE_LINE_PREFIX} ${encodeURIComponent(workflow)}/${encodeURIComponent(job)} -->`;
}

export interface IssueComment {
  id: number;
  body?: string | null | undefined;
  user?: { login: string } | null | undefined;
  /** The comment's page on GitHub, as the API returns it; untrusted, so the upload checks it before using it. */
  html_url?: string | null | undefined;
}

/** The slice of the GitHub API the action uses. */
export interface GitHubApi {
  compareDiff(basehead: string): Promise<string>;
  /** Read-only: the base and head commit SHAs of a pull request (PR-number mode). */
  getPullRequest(pullNumber: number): Promise<{ baseSha: string; headSha: string }>;
  /**
   * Read-only: a pull request's author (`user`), labels and commit count (`commits`), as GitHub returned them.
   * Untrusted: the accept label code and the agent PR detection check their shape. Called when the accept label may
   * apply, and in PR-number mode for the agent PR detection.
   */
  getPullRequestSignoff(pullNumber: number): Promise<{ author: unknown; labels: unknown; commits: unknown }>;
  /**
   * Read-only: one page (100 commits, oldest first) of a pull request's commits, and whether another page follows.
   * Untrusted: the agent PR detection checks their shape and reads only logins and commit messages, in memory.
   */
  listPullRequestCommits(pullNumber: number, page: number): Promise<{ commits: unknown; hasNext: boolean }>;
  /**
   * Read-only: one page (100 events, oldest first) of a pull request's issue events, and whether another page
   * follows. Untrusted: the accept label code checks their shape. Only called after the pull request carries the label.
   */
  listIssueEvents(issueNumber: number, page: number): Promise<{ events: unknown; hasNext: boolean }>;
  /**
   * The one write the accept label makes: `DELETE /repos/{owner}/{repo}/issues/{n}/labels/{name}`, only for the
   * configured accept label and only when it is stale. Needs `pull-requests: write` or `issues: write`; rejects when the
   * token cannot. Optional in the type only so that an existing fake API without it still type-checks; the real one
   * always has it, and a fake without it makes the removal fail like any other failed request.
   */
  removeLabel?(issueNumber: number, name: string): Promise<void>;
  /** Read-only: the file paths of a commit's tree, and whether GitHub cut the listing short (PR-number mode). */
  listTree(sha: string): Promise<{ paths: string[]; truncated: boolean }>;
  /**
   * Login the token comments as. `null` when the token cannot read `GET /user` (an App installation
   * token or the default GITHUB_TOKEN): the login is then unknown and comments are matched by scope.
   */
  viewerLogin(): Promise<string | null>;
  listComments(issueNumber: number): Promise<IssueComment[]>;
  /** Resolves the created comment's author login, or null when the response names none. */
  createComment(issueNumber: number, body: string): Promise<string | null>;
  updateComment(commentId: number, body: string): Promise<void>;
  /** Only ever called on a duplicate of Pharn Guard's own marker comment (see upsertComment). */
  deleteComment(commentId: number): Promise<void>;
}

export interface ActionContext {
  eventName: string;
  sha: string;
  /** Name of the running workflow (GITHUB_WORKFLOW). */
  workflow?: string;
  /** Id of the running job (GITHUB_JOB). */
  job?: string;
  /** GITHUB_RUN_ID, GITHUB_RUN_ATTEMPT and GITHUB_ACTOR; recorded in the report's `meta`. */
  runId?: number;
  runAttempt?: number;
  actor?: string;
  payload: {
    before?: string;
    /** Untrusted: only compared with `synchronize`. */
    action?: unknown;
    repository?: { full_name?: string; id?: number };
    pull_request?: {
      number: number;
      base: { sha: string };
      head: { sha: string };
      /** Untrusted: shape-checked by the agent PR detection (`agent-pr.ts`). */
      user?: unknown;
      labels?: unknown;
      /** Untrusted: the push time of a `synchronize` run; the accept label code reads it as GitHub's time form only. */
      updated_at?: unknown;
      commits?: unknown;
    };
    merge_group?: { base_sha: string; head_sha: string };
  };
}

export interface ActionDeps {
  getInput(name: string): string;
  context: ActionContext;
  workspace: string;
  tempDir: string;
  api: GitHubApi;
  git(args: string[]): Promise<string>;
  /**
   * git's stdout as UTF-8 text chunks, without holding it whole. Iteration throws an Error whose message is git's
   * stderr (or says that git timed out) when git fails.
   */
  gitStream(args: string[]): AsyncIterable<string>;
  /**
   * Runs git with `input` on its stdin and resolves its stdout as bytes; rejects with stderr on failure. Reads the text
   * of the test files from committed git objects (`cat-file`).
   */
  gitBatch(args: string[], input: string): Promise<Uint8Array>;
  /**
   * Indexes `.py` test files with the Python test index (one run, base files then head files). Absent: node-io's
   * `indexPythonTests`, which runs the interpreter found on PATH. Only called when the test sources hold a `.py` test
   * file. The changed Python source files (HEAD) are its second argument, passed only when at least one was read.
   */
  indexPython?(files: readonly PythonSourceFile[], changed?: readonly PythonSourceFile[]): Promise<PythonIndexRun>;
  readFile(path: string): Promise<string | null>;
  /**
   * The file as UTF-8 text chunks, or null when it does not exist; any other failure rejects, or throws during
   * iteration.
   */
  readFileStream(path: string): Promise<AsyncIterable<string> | null>;
  /**
   * The entries of a directory, with symbolic links reported as such and never followed; null when the
   * directory does not exist or is not a directory. Only called to expand a coverage glob or to discover the
   * coverage file.
   */
  listDir(path: string): Promise<DirEntry[] | null>;
  writeFile(path: string, text: string): Promise<void>;
  resolvePath(...segments: string[]): string;
  info(message: string): void;
  warning(message: string): void;
  setOutput(name: string, value: string): void;
  setFailed(message: string): void;
  writeSummary(markdown: string): Promise<void>;
  /**
   * `lstat` of a path without following a symbolic link; null when it does not exist. Used to read a `file:` policy.
   */
  lstat(path: string): Promise<PathStat | null>;
  /**
   * The org policy deps (see app-client.ts). An absent `getIDToken`, `setSecret` or `hasOidcEnv` means there is no OIDC
   * and no policy is fetched. Absent `now`, `sleep` and `timeoutMs` use the clock, a timer and the default timeout.
   */
  fetch(input: string, init: RequestInit): Promise<Response>;
  getIDToken?: ((audience?: string) => Promise<string>) | undefined;
  setSecret?: ((secret: string) => void) | undefined;
  hasOidcEnv?: boolean | undefined;
  now?: (() => Date) | undefined;
  timeoutMs?: number | undefined;
  /**
   * The timeout of one registry lookup in milliseconds (registry-lookup.ts, mode `lookup` only); `REGISTRY_TIMEOUT_MS`
   * when absent. The lookups use `fetch` and `now` too.
   */
  registryTimeoutMs?: number | undefined;
  /** The upload's overall deadline in milliseconds, read with `now`; `UPLOAD_DEADLINE_MS` (upload.ts) when absent. */
  uploadDeadlineMs?: number | undefined;
  sleep?: ((ms: number) => Promise<void>) | undefined;
  /**
   * The error text of a failed load of the vendored TypeScript parser, or undefined (index.ts wires
   * `vendoredTypeScriptFailure`). Absent: no parser is vendored.
   */
  parserLoadFailure?: (() => string | undefined) | undefined;
}

/** Config file read when the config input is empty. */
const DEFAULT_CONFIG = ".pharn/ci.yml";

/** How the action names its inputs in input errors. */
const INPUT_ERRORS: InputErrorText = {
  coverageFormat: (value) => `coverage-format "${value}" is not supported (supported: lcov, cobertura, auto)`,
  threshold: "threshold",
  coverageFile: "coverage-file",
  exclude: "exclude",
  coverageRoot: "coverage-root",
  expectAgentSetup: "expect-agent-setup",
  testIntegrity: "test-integrity",
  dependencies: "dependencies",
  dependencyAllowedHosts: "dependency-allowed-hosts",
  noCoverageFile: "no coverage file: set the coverage-file input or coverage.file in .pharn/ci.yml",
};

/** GitHub rejects comments over 65,536 characters; stay below that with room for the note. */
export const MAX_COMMENT_LENGTH = 65_000;
const TRUNCATED_NOTE = "\n\n_Truncated: the full report is in the job summary and report.json._\n";
/** GitHub rejects a step summary over 1 MiB (1,048,576 bytes); stay below that with room for the note. */
export const MAX_SUMMARY_BYTES = 1_000_000;
// The summary cannot point to itself.
const SUMMARY_TRUNCATED_NOTE = "\n\n_Truncated: the full report is in report.json._\n";
/** Table rows to try, most first, when the full render does not fit. 0 is the minimal render. */
const FALLBACK_ROWS = [25, 12, 6, 3, 1, 0];

export async function run(actionDeps: ActionDeps): Promise<Report | undefined> {
  // Every message run() logs is escaped as one line, whichever `info` it is given (index.ts escapes `core.info` too): a
  // file name in it cannot start a workflow command in the job log. Escaping twice changes nothing.
  const deps: ActionDeps = { ...actionDeps, info: (message) => actionDeps.info(escapeLogLine(message)) };
  try {
    return await runUnsafe(deps);
  } catch (err) {
    deps.setFailed(`pharn-guard: ${err instanceof Error ? err.message : String(err)}`);
    return undefined;
  }
}

/**
 * Renamed Action inputs: old name -> current name. Before 1.0 an input is never removed; a renamed
 * one keeps its old name here, and declared in action.yml, for at least one minor release
 * (docs/RELEASING.md, "Inputs, outputs and message codes").
 *
 * `fail-on-threshold` became `fail-on-verdict`: it gates on the verdict, whatever made it fail (diff coverage, a
 * test-integrity block or an org policy finding), not only on the coverage threshold.
 */
export const INPUT_ALIASES: Readonly<Record<string, string>> = Object.freeze({
  "fail-on-threshold": "fail-on-verdict",
});

/**
 * The trimmed value of an input, falling back to any old name it was renamed from. An old name
 * still works but warns; when both are set, the current name wins and the old one is ignored.
 */
export function readInput(
  deps: Pick<ActionDeps, "getInput" | "warning">,
  name: string,
  aliases: Readonly<Record<string, string>> = INPUT_ALIASES,
): string {
  const value = deps.getInput(name).trim();
  for (const [oldName, current] of Object.entries(aliases)) {
    if (current !== name) continue;
    const oldValue = deps.getInput(oldName).trim();
    if (oldValue === "") continue;
    if (value !== "") {
      deps.warning(`input "${oldName}" is deprecated and ignored because "${name}" is also set; remove "${oldName}"`);
      continue;
    }
    deps.warning(`input "${oldName}" is deprecated; rename it to "${name}"`);
    return oldValue;
  }
  return value;
}

async function runUnsafe(deps: ActionDeps): Promise<Report> {
  const input = (name: string) => readInput(deps, name);
  // Validated first: in a workflow_run these come from an artifact and are attacker-controlled.
  const { prNumber, headSha } = parsePrNumberInputs(input("pr-number"), input("head-sha"));
  const pr = deps.context.payload.pull_request;
  if (pr && prNumber !== undefined && prNumber !== pr.number) {
    throw new Error(`pr-number ${prNumber} is not the pull request of this event (#${pr.number})`);
  }
  // Validated before the config is read or anything is measured; the error never repeats the value.
  const acceptLabel = validateAcceptLabel(input("accept-label"));
  if (!acceptLabel.ok) throw new Error(acceptLabel.error);
  // Also validated before the config is read or anything is fetched: the errors are fixed texts, never the values.
  const policyChoice = parsePolicyInput(input("policy"));
  const appOrigin = parseAppUrl(input("app-url"));
  const uploadChoice = parseUploadInput(input("upload"));
  // The JUnit paths are the workflow's alone (never .pharn/ci.yml); a bad pattern fails here, before anything is read.
  const junitPatterns = splitPatternList(input("junit-paths"));
  for (const pattern of junitPatterns) parseExcludePattern(pattern, "junit-paths");
  // The swap report is the workflow's alone too (never .pharn/ci.yml): a file that cannot be used is a report message.
  const swapReportPath = input("swap-report");
  // Read once: the config, the diff reader and check() all name the same file.
  const configInput = input("config");
  const baseRefInput = input("base-ref");
  // The local diff is gathered before the config is read (CORE-95): the paths it changes decide which copy of the config
  // applies. PR-number mode gets its diff later, from the API: there the checkout is not the pull request, so its config
  // holds no edit of the pull request's and is read as it is.
  const prNumberMode = !pr && prNumber !== undefined;
  const earlyDiff = prNumberMode ? undefined : await getDiff(baseRefInput, deps, undefined, configInput);
  // With no local diff (an unavailable diff, PR-number mode) or a diff that leaves it alone, the working tree's copy is
  // read; a missing file the input names fails the step (like the CLI's --config), so a typo cannot drop a threshold.
  const configName = configInput || DEFAULT_CONFIG;
  const { config, configSource, headConfigExclude, baseConfigExclude, configCopies, committedConfigCopies } =
    await loadConfigInUse(deps, {
      path: deps.resolvePath(deps.workspace, configName),
      name: configName,
      explicit: configInput !== "",
      configPath: configInput || undefined,
      repoRoot: deps.workspace,
      diff:
        earlyDiff === undefined || "unavailable" in earlyDiff.diff
          ? null
          : "parsed" in earlyDiff.diff
            ? earlyDiff.diff.parsed
            : parseUnifiedDiff(earlyDiff.diff.text),
      revisions: earlyDiff?.revisions,
    });

  // An empty input is not given: the config, then the default, applies.
  const rawInputs: RawInputs = {
    coverageFile: splitLines(input("coverage-file")),
    coverageFormat: input("coverage-format") || undefined,
    threshold: input("threshold") || undefined,
    exclude: splitPatternList(input("exclude")),
    coverageRoot: input("coverage-root") || undefined,
    requireAgentSetup: parseBool(input("require-agent-setup"), "require-agent-setup"),
    expectAgentSetup: splitPatternList(input("expect-agent-setup")),
    testIntegrity: input("test-integrity") || undefined,
    dependencies: input("dependencies") || undefined,
    dependencyAllowedHosts: splitPatternList(input("dependency-allowed-hosts")),
  };
  const resolved = resolveInputs(
    config,
    rawInputs,
    INPUT_ERRORS,
    // With no coverage path set anywhere, the report is looked for at the discovery candidates.
    { discoverCoverage: true },
  );
  if (!resolved.ok) throw resolved.errors[0];
  // The org policy is obtained after the config (and the local diff that decides which copy of it applies) and before
  // anything else is read or measured, and applied over the layers.
  // A `file:` problem throws here; an unavailable app policy never does: the check then runs with the inputs and the config.
  const { policy, uploadMessageMaxBytes, quarantine, uploadJunit } = await obtainPolicy(deps, policyChoice, appOrigin);
  // The merge-base copy of a `file:` policy is read before the policy is applied, so `applyPolicy` can unite it with the
  // head copy for every key a file may set. It comes from the early local diff; in PR-number mode, where there is none,
  // it is `unreadable` (`gatherPolicyFileBase`). Undefined for any other policy.
  const policyFileBase = await gatherPolicyFileBase(
    deps,
    earlyDiff === undefined
      ? { policy, diff: { unavailable: "pr-number mode" }, checkout: "pr-number", revisions: undefined }
      : { policy, diff: earlyDiff.diff, checkout: earlyDiff.checkout, revisions: earlyDiff.revisions },
  );
  const application =
    policy === undefined
      ? undefined
      : applyPolicy({ config, raw: rawInputs, resolved: resolved.inputs }, policy, policyFileBase);
  // The policy the rest of the run uses: the united one for a `file:` policy with a base copy.
  const appliedPolicy = application?.policy ?? policy;
  const effective = application?.inputs ?? resolved.inputs;
  const {
    coverageFile,
    coverageFormat: format,
    threshold,
    exclude,
    coverageRoot,
    requireAgentSetup,
    expectAgentSetup,
    testIntegrityMode,
    dependencies: dependencySettings,
  } = effective;
  const failOnVerdict = parseBool(input("fail-on-verdict"), failOnVerdictName(deps)) ?? true;
  const comment = parseBool(input("comment"), "comment") ?? true;

  // PR-number mode: no pull_request payload, the pr-number input names the PR. Resolved before anything is read or
  // measured, so a stale or forged target fails first.
  const target =
    prNumberMode && prNumber !== undefined ? await resolvePrNumberTarget(deps, { prNumber, headSha }) : undefined;

  let coverage: CheckInput["coverage"];
  if ("discover" in coverageFile) {
    // An ambiguity throws here, before the diff, the summary and the comment, so run() fails the step.
    coverage = await readDiscoveredCoverage(deps, {
      repoRoot: deps.workspace,
      format,
      ...(coverageRoot === undefined ? {} : { coverageRoot }),
      howToSet: "set the coverage-file input or coverage.file in .pharn/ci.yml",
      log: (line) => deps.info(line),
    });
  } else {
    // Entries are relative to the workspace, from the input and from the config alike.
    const coverageLabel = coverageFile.fromConfig ? '"coverage.file"' : "coverage-file";
    // Every entry is resolved and every file read before the check; a file reached twice is read once.
    const coverageFiles = await readCoverageFiles(deps, {
      entries: coverageFile.path,
      label: coverageLabel,
      baseDir: deps.workspace,
      format,
      repoRoot: deps.workspace,
      ...(coverageRoot === undefined ? {} : { coverageRoot }),
      // Named as written, relative to the workspace.
      name: (entry) => entry,
      log: (line) => deps.info(line),
    });
    coverage = { files: coverageFiles };
  }

  const repoFiles = await trackedFiles(target, deps);
  const { diff, revisions, checkout } = earlyDiff ?? (await getDiff(baseRefInput, deps, target, configInput));
  // The base commit the local diff named (the run's one resolution), for the fork point below.
  const localBase = revisions === undefined ? undefined : (await diffEnds(revisions)).base;
  // The sources the checks read from committed git objects, decided as in the CLI (CORE-136). In PR-number mode the
  // checkout is not the PR, so nothing at its HEAD is read (not even the file sizes); nothing read is logged.
  const gathered = await gatherSources(deps, {
    diff,
    revisions,
    checkout,
    repoFiles,
    testIntegrityMode,
    dependencySettings,
    policy: appliedPolicy,
    log: (line) => deps.info(line),
    warn: (line) => deps.warning(line),
  });
  // Dependency safety (A13): only in mode lookup, the registry lookups of the touched manifests and lockfiles.
  const dependencyLookups =
    gathered.dependencySources === undefined || !("parsed" in diff)
      ? undefined
      : await gatherDependencyLookups(deps, {
          diff: diff.parsed,
          sources: gathered.dependencySources,
          repoFiles,
          dependencySettings,
        });

  // The agent PR facts are gathered on every run, before check(): with them check() detects an agent PR once and uses it
  // for the agent fields of `meta` and for the org policy's protected paths (rule P11). The org policy's lists add to
  // the default lists inside check(); no input and no config entry changes them. The log line below uses the defaults.
  const agentPrFacts = await gatherAgentPrFacts(deps, target);
  const defaultDetection = detectAgentPr(agentPrFacts);
  if (defaultDetection.incomplete !== null) {
    deps.info(
      `pharn-guard: agent PR detection could not read all of the pull request's evidence (${defaultDetection.incomplete}), so it counts as an agent PR`,
    );
  }
  // The JUnit results the test step wrote: read from the workspace, never through a symbolic link, under the run's caps.
  const junit = junitPatterns.length === 0 ? undefined : await gatherJunit(deps, junitPatterns);
  // The swap check a test step wrote (`pharn-guard test --swap-check`), read only when the input names it.
  const swapCheck =
    swapReportPath === "" ? undefined : await readSwapReport(deps, { baseDir: deps.workspace, path: swapReportPath });
  if (swapCheck !== undefined) {
    deps.info(
      "check" in swapCheck
        ? `pharn-guard: read the swap check: ${swapCheck.check.result}`
        : `pharn-guard: the swap report could not be used (${swapCheck.unusable})`,
    );
  }

  const checkInput: CheckInput = {
    version: VERSION,
    coverage,
    diff,
    repoRoot: deps.workspace,
    threshold,
    repoFiles,
    ...gathered,
    exclude,
    requireAgentSetup,
    expectAgentSetup,
    // What the workflow inputs and .pharn/ci.yml require before the policy: P01's level never lowers it (CORE-1251).
    agentSetupBeforePolicy: application?.agentSetupBeforePolicy,
    testIntegrityMode,
    coverageRoot,
    configPath: configInput || undefined,
    configSource,
    configCopies,
    committedConfigCopies,
    headConfigExclude,
    baseConfigExclude,
    policy: appliedPolicy,
    policyFileBase,
    policyIgnored: application?.ignored,
    signalOverrides: application?.signalOverrides,
    agentPrFacts,
    junit,
    // Only the app's own answer carries a quarantine list; a pull request has no way to add one.
    quarantine,
    swapCheck,
    dependencySettings,
    dependencyLookups,
  };
  const runMetaBase = runMeta(deps.context, { baseRef: baseRefInput, ...(target === undefined ? {} : { target }) });
  if (runMetaBase === undefined) deps.info("run metadata is incomplete, so report.json carries no meta");
  // The fork point of the pull request's head commit (`meta.headSha`, not HEAD) off the base the local diff used. This is
  // a different question from `headIsInBase` (base vs HEAD): on a `pull_request` checkout HEAD is GitHub's merge commit,
  // whose merge base with the base is the base tip, so the two calls must stay two calls. It runs before check() and
  // only for a run with a local diff and a meta; a failed or odd answer leaves `mergeBase` null and changes nothing else.
  const mergeBase =
    runMetaBase === undefined || localBase === undefined ? null : await forkPoint(localBase, runMetaBase.headSha, deps);
  const meta = runMetaBase === undefined || mergeBase === null ? runMetaBase : { ...runMetaBase, mergeBase };
  // The incidents the pull request names (`meta.fixes`, L3.1): read from the facts the agent PR detection gathered, its
  // commits' `Pharn-Incident:` trailers and its `pharn/incident-<id>` labels, and only on a pull request run as
  // the accept label defines one below (a `pull_request` event with its payload, or a pr-number target). A push, a
  // merge_group or a pull_request_target run records none, even when a commit carries the trailer. The ids reach
  // `report.json` and the upload's `meta.json` only: nothing here logs them, and the comment and summary never render them.
  // The same ids are check()'s `fixes`: rule P15 judges the pull request as a fix only when the report names an incident.
  const fixesPr = (deps.context.eventName === "pull_request" && pr) || target !== undefined;
  const fixes = fixesPr ? incidentIdsOf(agentPrFacts.pr) : [];
  const checked = withFixesMeta(check({ ...checkInput, meta, fixes }), fixes);
  // The backstop of the escape path: the first read of the parser sits outside the `try` of its parse, so a load failure
  // normally throws out of check() by itself. Wherever that read ends up, a failed load must fail the step before
  // anything is written, never be refused by the test index as an ordinary parser throw (docs/THREAT-MODEL.md, G1).
  const parserFailure = deps.parserLoadFailure?.();
  if (parserFailure !== undefined) throw new Error(parserFailure);
  // The accept label is the Action's alone: check() and the CLI never see it. Only a pull_request event with its
  // payload, or a pr-number target, is a pull request run (not pull_request_target, push or merge_group).
  const signoffNumber = deps.context.eventName === "pull_request" && pr ? pr.number : target?.number;
  // An app policy's accept label replaces the input's when it passes the same check; otherwise the input's applies,
  // with one fixed warning that never names the value.
  let label = acceptLabel.label;
  if (application?.acceptLabel !== undefined) {
    const fromPolicy = validateAcceptLabel(application.acceptLabel);
    if (fromPolicy.ok) label = fromPolicy.label;
    else
      deps.warning("pharn-guard: the org policy's accept label is not usable here, so the accept-label input applies");
  }
  // A push started the run only for a `pull_request` event with payload action `synchronize`: its `updated_at` is the push
  // time, and a label applied before it is stale. A `labeled` run, a pr-number run and every other event know no push.
  const push =
    deps.context.eventName === "pull_request" && pr && deps.context.payload.action === "synchronize"
      ? { at: pr.updated_at, labels: pr.labels }
      : undefined;
  const labelled = await applyAcceptLabel(deps, checked, label, { pullNumber: signoffNumber, push });
  // The agent PR detection ran inside check() (see the facts above): its agent fields are already in `meta`.
  let report = labelled;
  // The upload is the last thing that reads the report before it is rendered and written: its outcome is part of it.
  // It never throws and never changes the step's pass or fail (a too-large report only adds a warning), under debug
  // logging too (CORE-123).
  const issueNumber = pr?.number ?? target?.number;
  const scopeLine = commentScopeLine(deps.context.workflow ?? "", deps.context.job ?? "");
  const commentNumber = comment ? issueNumber : undefined;
  // The pull request's comments and the token's login are read at most once: the upload's comment link, the pointer
  // after an ok upload and the sticky comment all start from the same listing.
  let listing: Promise<CommentListing> | undefined;
  const listOnce = (n: number) => {
    // A failed listing is not kept: the next reader asks again, as it did before the listing was shared.
    listing ??= listCommentsAndViewer(deps, n).catch((err: unknown) => {
      listing = undefined;
      throw err;
    });
    return listing;
  };
  // Who wrote the pull request, from the facts the agent PR detection read: their comments are never Pharn Guard's own.
  const writers = prWriterLogins(agentPrFacts);
  const findOwn = (n: number) =>
    listOnce(n).then(({ comments, viewer }) => ownComments(comments, viewer, scopeLine, writers)[0]);
  const outcome = await runUpload(deps, {
    choice: uploadChoice,
    ...(deps.context.eventName === "pull_request_target" ? { pullRequestTarget: true } : {}),
    report,
    appOrigin,
    ...(uploadMessageMaxBytes === undefined ? {} : { messageMaxBytes: uploadMessageMaxBytes }),
    ...(target !== undefined && headSha !== undefined ? { prHeadShaExpected: headSha } : {}),
    ...(commentNumber === undefined ? {} : { findOwnComment: () => findOwn(commentNumber) }),
    // The org can keep the JUnit results out of the upload (`settings.uploadJunit: false`); it cannot add them.
    ...(junit === undefined || junit.parsed === 0 || uploadJunit === false ? {} : { junit }),
  });
  report = withUploadOutcome(report, outcome);
  // Only a run that found the org has not installed the app gets the install hint: the policy request or the upload
  // was answered 404. Either way it is one line.
  // A refused upload (CORE-443) means the App is installed: its explanation replaces the install hint, which a
  // suspended installation's policy 404 would otherwise add.
  const refusal = outcome.status === "failed" ? outcome.refusal : undefined;
  const notInstalled =
    refusal === undefined &&
    (policy?.noInstallation === true || (outcome.status === "skipped" && outcome.reason === "no-installation"));
  const render =
    notInstalled || refusal !== undefined
      ? { render: { ...(notInstalled ? { appHint: true } : {}), ...(refusal ? { uploadRefusal: refusal } : {}) } }
      : {};
  const summary = fitMarkdown(report, {
    prefix: "",
    note: SUMMARY_TRUNCATED_NOTE,
    fits: (text) => utf8Bytes(text) <= MAX_SUMMARY_BYTES,
    ...render,
  });

  // The folder keeps its pre-rename name: `$RUNNER_TEMP/pharn-gate/report.json` is a path workflows read (CORE-1222).
  const reportPath = deps.resolvePath(deps.tempDir, "pharn-gate", "report.json");
  await deps.writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`);
  deps.setOutput("report-path", reportPath);
  deps.setOutput("verdict", report.verdict);
  deps.setOutput("diff-coverage", report.diffCoverage?.percent?.toString() ?? "");
  if (outcome.status === "ok") deps.setOutput("run-url", outcome.runUrl);

  await deps.writeSummary(summary).catch((err: unknown) => deps.warning(`could not write job summary: ${String(err)}`));

  // The App commented on the pull request for this uploaded run exactly when its answer carried a usable comment URL
  // (CORE-119); a second comment would only repeat it. Without one (null, absent, malformed) the run comments as a run
  // without an upload does, so the pull request is never left without a comment.
  if (outcome.status === "ok" && outcome.appCommented === true) {
    deps.info(
      "pharn-guard: the Pharn GitHub App comments on the pull request for this run, so Pharn Guard posts no comment",
    );
    // An own comment an earlier run left would still show its old verdict beside the app's: it becomes a pointer.
    if (commentNumber !== undefined) {
      await pointOwnComment(deps, findOwn(commentNumber), `${COMMENT_MARKER}\n${scopeLine}\n`, outcome.runUrl);
    }
  } else if (comment && issueNumber !== undefined) {
    if (outcome.status === "ok") {
      deps.info(
        "pharn-guard: the Pharn GitHub App did not comment on the pull request for this run, so Pharn Guard does",
      );
    }
    const body = fitMarkdown(report, {
      prefix: `${COMMENT_MARKER}\n${scopeLine}\n`,
      note: TRUNCATED_NOTE,
      fits: (text) => text.length <= MAX_COMMENT_LENGTH,
      ...render,
    });
    await upsertComment(deps, issueNumber, body, scopeLine, listOnce(issueNumber), writers);
  }

  deps.info(`pharn-guard verdict: ${report.verdict}`);
  if (report.verdict === "fail" && failOnVerdict) {
    const errors = report.messages.filter((m) => m.level === "error").map((m) => m.text);
    deps.setFailed(`pharn-guard: ${errors.join(" ")}`);
  }
  return report;
}

/**
 * The repo's file paths. Normally `git ls-files` of the checkout; in PR-number mode the checkout is not the PR, so
 * the paths come from the git tree of the PR head, through the GitHub API.
 *
 * A listing that fails fails the step, as the CLI does (review finding 9). An empty list would not skip the checks
 * that use it but run them on nothing: the agent setup scan, the secret scan and the org-policy rules would find no
 * file and pass, and the coverage-paths-unmatched guard would not run.
 */
async function trackedFiles(target: PrNumberTarget | undefined, deps: ActionDeps): Promise<string[]> {
  if (!target) {
    let out: string;
    try {
      // `--full-name -- :/` names the whole repository from its root, as the CLI's call does (CORE-1249).
      out = await deps.git(["ls-files", "-z", "--full-name", "--", ":/"]);
    } catch (err) {
      throw new Error(
        `git ls-files failed (${String(err)}), so the files of the repository are unknown and the agent setup, ` +
          "secret and coverage path checks cannot run; check that the workspace is a git checkout (actions/checkout)",
      );
    }
    return out.split("\0").filter((p) => p !== "");
  }
  let tree: { paths: string[]; truncated: boolean };
  try {
    tree = await deps.api.listTree(target.headSha);
  } catch (err) {
    throw new Error(
      `could not list the files of the PR head through the GitHub API (${String(err)}), so the files of the ` +
        "pull request are unknown and the agent setup, secret and coverage path checks cannot run",
    );
  }
  if (tree.truncated) {
    deps.warning(
      "the file list of the PR head is truncated by the GitHub API (very large repository); " +
        "the agent setup scan, the secret scan and the org policy's forbidden-file rule (P08) may miss files",
    );
  }
  return tree.paths;
}

/**
 * The JUnit results of the `junit-paths` patterns, read from the workspace (`readJunitFiles`) and parsed under the run's
 * caps, with one log line of counts. Only counts and fixed words reach the log; never a test name or file text.
 */
async function gatherJunit(deps: ActionDeps, patterns: readonly string[]): Promise<JunitResults> {
  const sources = await readJunitFiles(deps, { patterns, label: "junit-paths", baseDir: deps.workspace });
  const results = parseJunitSources(sources);
  deps.info(
    `pharn-guard: read ${results.parsed} JUnit XML file(s) with ${results.cases.length} test case(s)` +
      (results.invalid.length > 0 ? `; ${results.invalid.length} file(s) refused` : "") +
      (results.dropped.length > 0 ? `; ${results.dropped.length} file(s) over the limits` : ""),
  );
  return results;
}

/**
 * The registry lookups of dependency safety (D01 to D03), only in mode `lookup` and only for the packages
 * `planDependencyLookups` names (added, unscoped, on a registry): see registry-lookup.ts for what is sent. The HEAD commit
 * time comes from git (`%ct`), never the clock; a failed read leaves it null and D02 is not judged. Undefined when the
 * mode is not `lookup` or the diff touches no manifest or lockfile.
 */
async function gatherDependencyLookups(
  deps: ActionDeps,
  from: {
    diff: readonly DiffFile[];
    sources: TestSources;
    repoFiles: readonly string[];
    dependencySettings: DependencySettingsLayers | undefined;
  },
): Promise<DependencyLookups | undefined> {
  const settings = resolveDependencySettings(from.dependencySettings);
  if (settings.mode !== "lookup") return undefined;
  const plan = planDependencyLookups(from.diff, from.sources, from.repoFiles, settings);
  if (plan === null) return undefined;
  let headTime: number | null = null;
  try {
    const seconds = Number((await deps.git(["log", "-1", "--format=%ct", "HEAD"])).trim());
    headTime = Number.isSafeInteger(seconds) && seconds > 0 ? seconds * 1000 : null;
  } catch {
    headTime = null;
  }
  if (plan.planned.length > 0) {
    deps.info(
      `pharn-guard: looking up ${plan.planned.length} added ${plan.planned.length === 1 ? "package" : "packages"} in the public registries (${REGISTRY_LOOKUP_HOSTS.join(", ")}); only package names are sent`,
    );
  }
  const results = await lookupDependencies(
    { fetch: deps.fetch, now: deps.now, registryTimeoutMs: deps.registryTimeoutMs },
    plan.planned,
    settings.minWeeklyDownloads,
  );
  return { headTime, results };
}

/**
 * Diff of the change under test: base...HEAD from local git, named by the commit ids the run resolved once (`diffEnds`);
 * the GitHub compare API is used only for a base that does not resolve locally (a shallow checkout) or in PR-number
 * mode. A base that resolves but whose local diff fails fails the step. `revisions` are the revision the local git diff was taken against and HEAD, resolved once for the run; set
 * only when the diff was parsed from local git. `checkout` says whether the checkout's HEAD is the head under review (see `HeadCheckout`): it is whenever
 * the base resolved in the checkout or there is no base; it may not be with a compare-API diff (or a failed compare) or a
 * `pull_request_target` checkout of the base; it is not in PR-number mode.
 */
async function getDiff(
  baseRefInput: string,
  deps: ActionDeps,
  target?: PrNumberTarget,
  configInput = "",
): Promise<{ diff: CheckInput["diff"]; revisions?: RunRevisions; checkout: HeadCheckout }> {
  // A leading "-" would reach git as an option (e.g. --output=<file>), not a revision.
  if (baseRefInput.startsWith("-")) throw new Error(`base-ref "${baseRefInput}" must not start with "-"`);
  // PR-number mode: the checkout is not the PR, so only the GitHub API can give the diff.
  if (target) return { diff: await getTargetDiff(baseRefInput, target, deps), checkout: "pr-number" };
  const { context } = deps;
  const pr = context.payload.pull_request;
  const mergeGroup = context.payload.merge_group;
  const base = resolveBase(context, { baseRef: baseRefInput }).ref;
  if (!base) {
    // The checkout is the commit the event ran on, so its committed files are still the head's.
    return {
      diff: { unavailable: "no base to diff against (not a pull request; set the base-ref input)" },
      checkout: "head",
    };
  }

  // pull_request checks out the merge commit (context.sha); pull_request_target checks out the base;
  // merge_group checks out the merge queue's temporary commit (merge_group.head_sha).
  const head = context.eventName === "pull_request_target" && pr ? pr.head.sha : mergeGroup?.head_sha || context.sha;

  // On pull_request_target the default checkout is the base branch, so a local base...HEAD diff is
  // empty and would pass as NO_COVERABLE_CHANGES while measuring nothing of the PR.
  if (context.eventName === "pull_request_target" && pr) {
    const localHead = await deps.git(["rev-parse", "HEAD"]).then(
      (out) => out.trim(),
      () => null,
    );
    if (localHead !== null && localHead !== pr.head.sha) {
      // Never advise checking out the PR head here: that runs fork code with a write token.
      return {
        diff: {
          unavailable:
            "pull_request_target cannot be measured safely: run Pharn Guard on pull_request " +
            "(fork PRs get the job summary only); see SECURITY.md",
        },
        checkout: "unknown",
      };
    }
  }

  const revisions = await resolveLocal(base, deps);
  if (revisions !== null) {
    // The commit ids of the run's one resolution, never the base ref again: a ref that moves during the run cannot make
    // the diff and the base-is-HEAD check below judge different commits.
    const ends = await diffEnds(revisions);
    let parsed: DiffFile[];
    try {
      // The config in use decides which file's text the reader keeps, so a custom `config` input works as it does for check().
      const options = {
        configPath: configInput === "" ? undefined : configInput,
        repoRoot: deps.workspace,
        pythonSourceRanges: true,
      };
      parsed = await readDiffChunks(deps.gitStream(gitDiffArgs(ends.base, ends.head)), options);
    } catch (err) {
      // The base is in the checkout, so a failed local diff means a broken or partial checkout. Falling back to the
      // compare API would hand the test-integrity signals a diff without readable test text, so fail the step instead
      // (block-fails-closed-unavailable, review HIGH 4).
      throw new Error(
        `the local git diff against "${base}" failed (${String(err)}); ` +
          "check out full history with actions/checkout and fetch-depth: 0",
      );
    }
    // A base that is HEAD or a descendant of it (base-ref: HEAD, or ${{ github.sha }}) gives an empty diff, which would
    // pass as NO_COVERABLE_CHANGES and hide every change from the diff-based checks (review finding 13). Only an empty
    // diff can mean that, so git is asked only then.
    if (parsed.length === 0 && (await headIsInBase(revisions))) {
      const named = baseRefInput ? `base-ref "${baseRefInput}"` : `the base ${base}`;
      return {
        diff: {
          unavailable:
            `${named} resolves to HEAD or a descendant of HEAD, so there is no change to measure` +
            (baseRefInput ? "; set base-ref to the branch or commit the change is based on" : ""),
        },
        // The base is HEAD or after it, but HEAD is still the head under review: its committed files are read.
        checkout: "head",
      };
    }
    return { diff: { parsed }, revisions, checkout: "head" };
  }
  // Reached only for a base that does not resolve locally (a shallow checkout).
  try {
    return { diff: { text: await deps.api.compareDiff(`${base}...${head}`) }, checkout: "unknown" };
  } catch (err) {
    // An explicit base-ref found neither locally nor by the API is most likely a typo: fail the
    // step like the CLI does, instead of reporting DIFF_UNAVAILABLE (a warning without a threshold).
    if (baseRefInput) {
      throw new Error(
        `base-ref "${baseRefInput}" was not found in the checkout or through the GitHub API (${String(err)}); ` +
          "check the ref name, or use actions/checkout with fetch-depth: 0",
      );
    }
    deps.warning(`could not fetch the diff from the GitHub API: ${String(err)}`);
    return {
      diff: {
        unavailable: `could not get the diff for ${base}...${head} (use actions/checkout with fetch-depth: 0)`,
      },
      checkout: "unknown",
    };
  }
}

/** PR-number mode: base...head from the compare API only; no local git. An explicit base-ref replaces the PR base. */
async function getTargetDiff(
  baseRefInput: string,
  target: PrNumberTarget,
  deps: ActionDeps,
): Promise<CheckInput["diff"]> {
  const base = resolveBase(deps.context, { baseRef: baseRefInput, target }).ref;
  try {
    return { text: await deps.api.compareDiff(`${base}...${target.headSha}`) };
  } catch (err) {
    if (baseRefInput) {
      throw new Error(
        `base-ref "${baseRefInput}" was not found through the GitHub API (${String(err)}); check the ref name`,
      );
    }
    deps.warning(`could not fetch the diff from the GitHub API: ${String(err)}`);
    return { unavailable: `could not get the diff for ${base}...${target.headSha} from the GitHub API` };
  }
}

/**
 * The fork point of `head` off `base`, as `git merge-base` prints it; null for any failure (a shallow clone without the
 * base history, a head commit that is not in the checkout) or any answer that is not a full object id. Silent: the
 * verdict and the run never depend on it. `head` is `meta.headSha`, a validated full commit SHA.
 */
async function forkPoint(base: string, head: string, deps: ActionDeps): Promise<string | null> {
  try {
    const mergeBase = (await deps.git(["merge-base", "--end-of-options", base, head])).trim();
    return OBJECT_ID.test(mergeBase) ? mergeBase : null;
  } catch {
    return null;
  }
}

/**
 * The run's revisions for the first candidate ref of `base` that resolves in the checkout, or null. Its `rev-parse`
 * answer is kept, so the run does not ask git for the base again.
 */
async function resolveLocal(base: string, deps: ActionDeps): Promise<RunRevisions | null> {
  // A full commit SHA (SHA-1 or SHA-256) names one commit; anything else may be a branch the checkout has only as
  // origin/<name>.
  const candidates = COMMIT_SHA.test(base) ? [base] : [`origin/${base}`, base];
  for (const ref of candidates) {
    let printed: string;
    try {
      printed = await deps.git(["rev-parse", "--verify", "--quiet", "--end-of-options", `${ref}^{commit}`]);
    } catch {
      continue; // try the next candidate
    }
    return runRevisions(deps, ref, printed);
  }
  return null;
}

const utf8Bytes = (text: string): number => Buffer.byteLength(text, "utf8");

/**
 * Render the report so that it fits a size limit. A report that fits is returned as `renderMarkdown`
 * makes it. Otherwise the tables are re-rendered with fewer rows until it fits, so the verdict and the
 * messages (which the renderer puts before the inventory) stay; `note` is appended to say rows are
 * missing. Only when the messages alone are too long is the text cut, at a line break.
 */
export function fitMarkdown(
  report: Report,
  fit: {
    prefix: string;
    note: string;
    fits(text: string): boolean;
    render?: Pick<RenderMarkdownOptions, "appHint" | "uploadRefusal">;
  },
): string {
  const full = fit.prefix + renderMarkdown(report, { ...fit.render });
  if (fit.fits(full)) return full;

  let minimal = "";
  for (const maxRows of FALLBACK_ROWS) {
    minimal = fit.prefix + renderMarkdown(report, { ...fit.render, maxRows });
    const text = minimal + fit.note;
    if (fit.fits(text)) return text;
  }

  // Last resort: the longest prefix of the minimal render that fits with the note. A cut inside a collapsed section
  // closes that section first, or the note would be hidden inside it.
  const cutAt = (length: number) => closeOpenDetails(minimal.slice(0, length)) + fit.note;
  let low = 0;
  let high = minimal.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (fit.fits(cutAt(mid))) low = mid;
    else high = mid - 1;
  }
  // Prefer a cut at a line break; closing tags make the length not quite monotonic, so step back until it fits.
  let end = low;
  for (let lineBreak = minimal.lastIndexOf("\n", low); lineBreak > fit.prefix.length; ) {
    if (fit.fits(cutAt(lineBreak))) {
      end = lineBreak;
      break;
    }
    lineBreak = minimal.lastIndexOf("\n", lineBreak - 1);
  }
  // Do not leave half of a surrogate pair at the cut.
  if (end === low && end > 0 && /[\uD800-\uDBFF]/.test(minimal.charAt(end - 1))) end--;
  return cutAt(end);
}

const DETAILS_OPEN = /<details(?:\s[^>]*)?>/g;
const DETAILS_CLOSE = /<\/details>/g;

/** `text` with a `</details>` added for each `<details>` it opens and does not close. */
export function closeOpenDetails(text: string): string {
  const open = (text.match(DETAILS_OPEN)?.length ?? 0) - (text.match(DETAILS_CLOSE)?.length ?? 0);
  return open > 0 ? text + "\n\n</details>".repeat(open) : text;
}

/**
 * Create or update the one comment carrying COMMENT_MARKER for this scope: the oldest (lowest id)
 * own marker comment (see ownComments). Concurrent runs on one PR can each find none and create
 * one, so after creating, the comments are listed again and newer duplicates are deleted. A
 * duplicate must share the kept comment's author login and scope. Clean-up failures are only
 * warnings.
 */
export async function upsertComment(
  deps: Pick<ActionDeps, "api" | "info" | "warning">,
  issueNumber: number,
  body: string,
  scopeLine: string,
  /** The run's one listing of the comments and the login (see run()); read here when absent. */
  listed: Promise<CommentListing> = listCommentsAndViewer(deps, issueNumber),
  /** The logins that wrote the pull request (see prWriterLogins); null, the default, when they are not all known. */
  writers: ReadonlySet<string> | null = null,
) {
  try {
    const { comments, viewer } = await listed;
    const [existing, ...rest] = ownComments(comments, viewer, scopeLine, writers);
    if (existing) {
      await deps.api.updateComment(existing.id, body);
      deps.info(`updated Pharn Guard comment ${existing.id}`);
      // With an unknown viewer, own comments may come from different bots: only the kept one's login is touched.
      const scope = commentScope(existing, scopeLine);
      await deleteDuplicates(
        deps,
        rest.filter((c) => c.user?.login === existing.user?.login && commentScope(c, scopeLine) === scope),
      );
      return;
    }
    // A response without an author leaves the viewer; with neither, the clean-up cannot tell its comment apart.
    const createdLogin = (await deps.api.createComment(issueNumber, body)) ?? viewer;
    deps.info("created Pharn Guard comment");
    // With an unknown viewer, the clean-up keeps and edits the oldest comment of the created login: it runs only when
    // a comment of that login could be adopted, so a login that also wrote the pull request is never edited or deleted.
    if (createdLogin !== null && (viewer !== null || mayAdopt(createdLogin, "same", null, writers))) {
      await removeRaceDuplicates(deps, issueNumber, createdLogin, body, scopeLine);
    }
  } catch (err) {
    // Typical cause: PRs from forks get a read-only token.
    deps.warning(
      `could not post the PR comment (${errorText(err)}); ` +
        "the report is in the job summary. Grant `pull-requests: write` to enable comments.",
    );
  }
}

/**
 * How a marker comment relates to this run's scope line, read from the comment's second line:
 * "same" when it equals the scope line, "other" when it is any other scope line (compared as exact
 * text after dropping a CRLF line ending, so a malformed one is "other"), "legacy" when it is not a
 * scope line (a comment from before scopes) or the comment has no second line.
 */
function commentScope(comment: IssueComment, scopeLine: string): "same" | "other" | "legacy" {
  // A body edited in GitHub's web editor comes back with CRLF line endings.
  const second = (comment.body ?? "").split("\n")[1]?.replace(/\r$/, "");
  if (second === scopeLine) return "same";
  if (second === undefined) return "legacy";
  if (scopeLine.startsWith(SCOPE_LINE_PREFIX)) {
    const rest = scopeLine.slice(SCOPE_LINE_PREFIX.length);
    if (LEGACY_SCOPE_LINE_PREFIXES.some((prefix) => second === `${prefix}${rest}`)) return "same";
  }
  const scoped =
    second.startsWith(SCOPE_LINE_PREFIX) || LEGACY_SCOPE_LINE_PREFIXES.some((prefix) => second.startsWith(prefix));
  return scoped ? "other" : "legacy";
}

/**
 * Anyone can post a comment containing the marker; only some are Pharn Guard's, oldest first. A
 * comment of another scope never is. With a known viewer, it is the viewer's own comment of this
 * scope or from before scopes. With an unknown viewer (no readable `GET /user`), it is a comment
 * of the default GITHUB_TOKEN (`github-actions[bot]`), of this scope or from before scopes, or
 * another bot's comment of this scope (a login ending in `[bot]`, which GitHub does not allow in a
 * user login) when that bot is known not to have written the pull request (see mayAdopt).
 * Exported for tests.
 */
export function ownComments(
  comments: IssueComment[],
  viewer: string | null,
  scopeLine: string,
  writers: ReadonlySet<string> | null,
): IssueComment[] {
  return comments
    .filter((c) => {
      if (!hasOwnMarker(c.body)) return false;
      const login = c.user?.login;
      const scope = commentScope(c, scopeLine);
      if (login === undefined || scope === "other") return false;
      return mayAdopt(login, scope, viewer, writers);
    })
    .sort((a, b) => a.id - b.id);
}

/**
 * Whether a marker comment by `login` may be Pharn Guard's own. A known viewer adopts only its own login. With an unknown
 * viewer, `github-actions[bot]` is always adopted: it is the login Pharn Guard comments as on the default token, also when
 * a workflow opened the pull request or made its commits, and an agent running in Actions with that same token cannot be
 * told apart (docs/THREAT-MODEL.md, residual 36). Another bot is adopted only for a scoped comment, and only when the
 * pull request's writers are all known and the bot is not one of them: an agent that wrote the pull request must not be
 * able to post the comment Pharn Guard then fills and the agent can edit.
 */
function mayAdopt(
  login: string,
  scope: "same" | "legacy",
  viewer: string | null,
  writers: ReadonlySet<string> | null,
): boolean {
  if (viewer !== null) return login === viewer;
  if (login === DEFAULT_TOKEN_LOGIN) return true;
  if (scope !== "same" || !login.endsWith("[bot]")) return false;
  return writers !== null && !writers.has(login.toLowerCase());
}

/**
 * The lower-cased logins that wrote the pull request: its author and every commit's author and committer. Null when
 * any of them is unknown: no pull request, an unreadable author, commits that could not be read or were cut short.
 * Exported for tests.
 */
export function prWriterLogins(facts: AgentPrFacts): ReadonlySet<string> | null {
  const pr = facts.pr;
  if (pr === null || pr.author === null || pr.commits === null || pr.commitsIncomplete === true) return null;
  const logins = new Set([pr.author.login.toLowerCase()]);
  for (const commit of pr.commits) {
    if (commit.authorLogin !== null) logins.add(commit.authorLogin.toLowerCase());
    if (commit.committerLogin !== null) logins.add(commit.committerLogin.toLowerCase());
  }
  return logins;
}

/** A pull request's comments and the login the token comments as (null when unknown, see GitHubApi.viewerLogin). */
export interface CommentListing {
  comments: IssueComment[];
  viewer: string | null;
}

/**
 * The comments and the viewer login, in two parallel requests. Rejects when the comments cannot be read: the upload
 * turns that into "no link", the pointer and the sticky comment into one warning each.
 */
async function listCommentsAndViewer(deps: Pick<ActionDeps, "api">, issueNumber: number): Promise<CommentListing> {
  const [comments, viewer] = await Promise.all([deps.api.listComments(issueNumber), deps.api.viewerLogin()]);
  return { comments, viewer };
}

/** The line that replaces an earlier run's verdict in its own comment once a run is uploaded. */
export const APP_POINTER_LINE = "This run is reported by the Pharn GitHub App:";

/**
 * After an ok upload: the own comment of this scope that an earlier run left (`lookup`, the one the upload's comment
 * link came from) is updated to `prefix` plus one line with the run's page, so the pull request shows no stale verdict
 * beside the app's comment. Updated, never deleted (the upload's comment link points at it), and nothing is created
 * when there is none. A failure is one warning; the step's result does not change.
 */
async function pointOwnComment(
  deps: Pick<ActionDeps, "api" | "info" | "warning">,
  lookup: Promise<IssueComment | undefined>,
  prefix: string,
  runUrl: string,
): Promise<void> {
  try {
    const existing = await lookup;
    if (existing === undefined) return;
    await deps.api.updateComment(existing.id, `${prefix}${APP_POINTER_LINE} ${runUrl}\n`);
    deps.info(`updated Pharn Guard comment ${existing.id} to point to the run on pharn.dev`);
  } catch (err) {
    deps.warning(
      `could not update the earlier Pharn Guard comment (${errorText(err)}); it may still show an earlier run's verdict`,
    );
  }
}

/**
 * After a create: keep the oldest marker comment of the created comment's login and this scope,
 * carrying this run's report, and delete the rest. Comments from before scopes are left alone.
 */
async function removeRaceDuplicates(
  deps: Pick<ActionDeps, "api" | "info" | "warning">,
  issueNumber: number,
  createdLogin: string,
  body: string,
  scopeLine: string,
) {
  try {
    const [keep, ...duplicates] = (await deps.api.listComments(issueNumber))
      .filter((c) => hasOwnMarker(c.body) && c.user?.login === createdLogin && commentScope(c, scopeLine) === "same")
      .sort((a, b) => a.id - b.id);
    if (!keep || duplicates.length === 0) return;
    await deleteDuplicates(deps, duplicates);
    // This run's comment may have been one of the deleted duplicates.
    if (keep.body !== body) {
      await deps.api.updateComment(keep.id, body);
      deps.info(`updated Pharn Guard comment ${keep.id}`);
    }
  } catch (err) {
    deps.warning(`could not remove duplicate Pharn Guard comments: ${errorText(err)}`);
  }
}

/** Callers pass only own marker comments with the kept comment's author login and scope. */
async function deleteDuplicates(deps: Pick<ActionDeps, "api" | "info" | "warning">, duplicates: IssueComment[]) {
  for (const dup of duplicates) {
    try {
      await deps.api.deleteComment(dup.id);
      deps.info(`deleted duplicate Pharn Guard comment ${dup.id}`);
    } catch (err) {
      deps.warning(`could not delete duplicate Pharn Guard comment ${dup.id}: ${errorText(err)}`);
    }
  }
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Entries of a list input separated by commas or newlines; surrounding spaces and blank entries are dropped. */
function splitPatternList(value: string): string[] {
  return value
    .split(",")
    .flatMap((part) => part.split("\n"))
    .map((entry) => entry.trim())
    .filter((entry) => entry !== "");
}

/**
 * Entries of a list input, one per line (commas are part of a path); surrounding spaces and blank lines are
 * dropped. One entry is that string, several are a list, none is not given (undefined).
 */
function splitLines(value: string): string | string[] | undefined {
  const entries = value
    .split(/\r?\n/)
    .map((entry) => entry.trim())
    .filter((entry) => entry !== "");
  return entries.length > 1 ? entries : entries[0];
}

/** The name of the input the fail-on-verdict value came from, for its error: the old name only when it alone is set. */
function failOnVerdictName(deps: Pick<ActionDeps, "getInput">): string {
  const current = deps.getInput("fail-on-verdict").trim();
  return current === "" && deps.getInput("fail-on-threshold").trim() !== "" ? "fail-on-threshold" : "fail-on-verdict";
}

/** An empty input is not given (undefined). */
function parseBool(value: string, name: string): boolean | undefined {
  if (value === "") return undefined;
  if (/^(true|yes|on|1)$/i.test(value)) return true;
  if (/^(false|no|off|0)$/i.test(value)) return false;
  throw new Error(`${name} must be true or false, got "${value}"`);
}
