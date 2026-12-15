import {
  type AgentConfigSources,
  agentConfigSecretPaths,
  agentInstructionPaths,
  type CheckInput,
  consistencySeverity,
  DEPENDENCY_SOURCE_LIMITS,
  type DependencySettingsLayers,
  type DiffFile,
  mergeWorkflowSources,
  type PolicyFileBase,
  type PolicySettingsSources,
  type PythonSourceFile,
  type PythonTestIndex,
  parseLsTreeSizes,
  parseLsTreeSymlinks,
  policySettingsPaths,
  pythonNotFoundStopsComparison,
  pythonTestSourceFiles,
  type ResolvedPolicy,
  resolveDependencySettings,
  resolveTestIntegrityMode,
  SOURCE_COPY_LIMITS,
  type StaleInstructionSources,
  scanAgentSetup,
  selectDependencyPaths,
  selectPythonSourcePaths,
  selectSelfModificationPaths,
  selectSourceCopyPaths,
  selectSubjectSourcePaths,
  selectWorkflowReadPaths,
  type TestIntegrityModeSettings,
  type TestSources,
  unavailableTestSources,
} from "@pharn-guard/core";
import { readAgentConfigSources, readPolicySettingsSources } from "./agentConfigSources.js";
import { readConfigFileAt } from "./configFile.js";
import { firstLine } from "./gitBlobs.js";
import { readPolicyFileAt } from "./policyFile.js";
import { defaultPythonIndexer, indexPythonSources, type PythonIndexer } from "./pythonSources.js";
import { diffEnds, type RunRevisions } from "./revisions.js";
import { readStaleInstructionSources } from "./staleInstructions.js";
import { readTestSources } from "./testSources.js";

/** The git calls `gatherSources` makes, and the Python test index it runs. */
export interface GatherSourcesDeps {
  /** Runs git with args; resolves stdout, rejects with stderr on failure. */
  git(args: string[]): Promise<string>;
  /** Runs git with `input` on its stdin and resolves its stdout as bytes. */
  gitBatch(args: string[], input: string): Promise<Uint8Array>;
  /**
   * Indexes `.py` test files and, as a second argument only when a changed Python source file was read, those files.
   * Absent: `indexPythonTests`, which runs the interpreter found on PATH.
   */
  indexPython?: PythonIndexer | undefined;
}

/**
 * Whether the checkout's HEAD is the head under review: `head` when it is (the CLI always; the Action whenever the base
 * resolved in the checkout or there is no base); `unknown` when it may not be (the Action with a compare-API diff, a
 * failed compare, or a `pull_request_target` checkout of the base); `pr-number` when it is not (the Action's PR-number
 * mode). Only `head` lets the committed files at HEAD be read.
 */
export type HeadCheckout = "head" | "unknown" | "pr-number";

export interface GatherSourcesOptions {
  diff: CheckInput["diff"];
  /**
   * The run's base (the revision a parsed diff was taken against in local git) and HEAD, resolved once for every reader;
   * undefined when the diff did not come from local git.
   */
  revisions: RunRevisions | undefined;
  checkout: HeadCheckout;
  repoFiles: readonly string[];
  testIntegrityMode: TestIntegrityModeSettings | undefined;
  dependencySettings: DependencySettingsLayers | undefined;
  policy: ResolvedPolicy | undefined;
  /** The caller's normal log channel (CLI stderr, Action `info`): one line each, never the text of a file. */
  log(line: string): void;
  /** The caller's warning channel (CLI stderr, Action `warning`). */
  warn(line: string): void;
}

/** The optional `CheckInput` fields read from the repository: absent means not gathered. */
export interface GatheredSources {
  repoFileBytes?: Map<string, number>;
  testSources?: TestSources;
  subjectSources?: TestSources;
  sourceCopies?: TestSources;
  pythonTestIndex?: PythonTestIndex;
  agentConfigSources?: AgentConfigSources;
  agentInstructionSources?: AgentConfigSources;
  policySettingsSources?: PolicySettingsSources;
  selfModificationSources?: TestSources;
  staleInstructionSources?: StaleInstructionSources;
  dependencySources?: TestSources;
  baseGitattributes?: string;
}

/**
 * The optional `CheckInput` fields that come from the repository, the diff and the settings, decided once for the CLI
 * and the Action (CORE-136). Every read is of committed git objects (or `git ls-tree` of HEAD), never the working tree,
 * and nothing read is logged: a log line names a reason, never file text. Each field is gathered only when the check
 * that reads it can run:
 *
 * - `repoFileBytes` (empty agent setup files): `git ls-tree` of HEAD, unless HEAD is not the head (PR-number mode).
 * - `testSources` and `pythonTestIndex` (test integrity): unless the mode is off; read at the base and at HEAD from a
 *   local diff only, otherwise an unavailable marker that says why. The changed workflow files are read too, for TI11's
 *   path-filter rule, in a read of their own with a budget of their own, and merged into the test sources. That read also
 *   takes the root `package.json` at HEAD when it selects a workflow, for TI11's in-place rule. When a Python test file
 *   is indexed, the changed Python source files (not test files) are read at HEAD in a read of their own too, and indexed
 *   in the same interpreter run, for TI12's lookup of the patched definition.
 * - `subjectSources` (TI02's subject-gone rule): unless the mode is off, the JS/TS source modules the change modifies
 *   beside a JS/TS test file it removes a line of (`selectSubjectSourcePaths`), read at the base and at HEAD from a local
 *   diff only, in a read of their own with a budget of their own; absent otherwise, which softens nothing.
 * - `sourceCopies` (TI13, CORE-426): unless the mode is off, the JS/TS and Python source files the change adds, modifies or
 *   renames (`selectSourceCopyPaths`), read at the base and at HEAD from a local diff only, in a read of their own with
 *   the test files' caps; absent otherwise, and TI13 then reads the kept diff lines.
 * - `agentConfigSources` (secret scan A7), `agentInstructionSources` (P07, under a policy with P07 in effect) and
 *   `policySettingsSources` (P02 to P06, under an app or file policy): read at HEAD when the checkout is the head,
 *   whether or not there is a diff; otherwise an unavailable marker.
 * - `selfModificationSources` (P13, under an app or file policy) and `dependencySources` (A13, unless the mode is
 *   `never`): read at the base and at HEAD from a local diff only; empty when the diff touches none of their files.
 * - `staleInstructionSources` (SI01 to SI03; the instruction files and, for their command hooks, the agent settings
 *   files): only with a local diff.
 * - `baseGitattributes` (the `linguist-vendored` exemption of the test-integrity signals): the root `.gitattributes` at
 *   the merge base, read from committed objects (never HEAD or the working tree) unless the mode is off or the diff did
 *   not come from local git, and not when the tracked files hold no root `.gitattributes` and the diff does not touch
 *   one; absent when the file is not there or could not be read.
 *
 * The `file:` policy's merge-base copy is not read here: `gatherPolicyFileBase` reads it before `applyPolicy`, which
 * unites it with the head copy for every key a file may set.
 */
export async function gatherSources(deps: GatherSourcesDeps, options: GatherSourcesOptions): Promise<GatheredSources> {
  const out: GatheredSources = {};
  const lsTree = options.checkout === "pr-number" ? null : await readHeadTree(deps, options.warn);
  if (lsTree !== null) out.repoFileBytes = parseLsTreeSizes(lsTree);

  const testSources = await gatherTestSources(deps, options);
  if (testSources !== undefined) {
    out.testSources = testSources;
    // The Python test files of the sources, indexed by one interpreter run; nothing runs for JS/TS-only changes. The
    // changed Python source files are read and indexed in the same run, and only when a Python test file is.
    const changedPython =
      pythonTestSourceFiles(testSources).length === 0 ? undefined : await gatherChangedPythonSources(deps, options);
    const pythonTestIndex = await indexPythonSources(
      testSources,
      changedPython ?? [],
      deps.indexPython ?? defaultPythonIndexer,
    );
    if (pythonTestIndex !== undefined) {
      out.pythonTestIndex = pythonTestIndex;
      if (!pythonTestIndex.available) {
        // With a modified .py test file and no interpreter, TI02 and TI05 did not run at all (an error in mode block).
        options.log(
          "parsed" in options.diff && pythonNotFoundStopsComparison(options.diff.parsed, pythonTestIndex)
            ? "pharn-guard: no Python interpreter was found (python-not-found), so TI02 and TI05 did not run"
            : `pharn-guard: the Python test index is unavailable (${pythonTestIndex.reason}), so .py test files are not compared, which fails the run in mode block`,
        );
      }
    }
  }
  const subjectSources = await gatherSubjectSources(deps, options);
  if (subjectSources !== undefined) out.subjectSources = subjectSources;
  const sourceCopies = await gatherSourceCopies(deps, options);
  if (sourceCopies !== undefined) out.sourceCopies = sourceCopies;
  const agentConfigSources = await gatherAgentConfigSources(deps, options);
  if (agentConfigSources !== undefined) out.agentConfigSources = agentConfigSources;
  const agentInstructionSources = await gatherAgentInstructionSources(deps, options);
  if (agentInstructionSources !== undefined) out.agentInstructionSources = agentInstructionSources;
  const policySettingsSources = await gatherPolicySettingsSources(deps, options, lsTree);
  if (policySettingsSources !== undefined) out.policySettingsSources = policySettingsSources;
  const selfModificationSources = await gatherSelfModificationSources(deps, options);
  if (selfModificationSources !== undefined) out.selfModificationSources = selfModificationSources;
  const staleInstructionSources = await gatherStaleInstructionSources(deps, options);
  if (staleInstructionSources !== undefined) out.staleInstructionSources = staleInstructionSources;
  const dependencySources = await gatherDependencySources(deps, options);
  if (dependencySources !== undefined) out.dependencySources = dependencySources;
  const baseGitattributes = await gatherBaseGitattributes(deps, options);
  if (baseGitattributes !== undefined) out.baseGitattributes = baseGitattributes;
  return out;
}

/**
 * The Python source files (`.py`, not test files) the change adds, modifies or renames, at HEAD, for TI12's lookup of the
 * patched definition: committed objects, under the test files' caps but a read of their own, so no source byte counts
 * against the test files. Empty when none is selected (no git call) or when HEAD's side could not be read (TI12 then
 * reads their Python mocks without their definitions).
 */
async function gatherChangedPythonSources(
  deps: GatherSourcesDeps,
  options: GatherSourcesOptions,
): Promise<PythonSourceFile[]> {
  const sources = await readChangedSources(deps, options, {
    select: selectPythonSourcePaths,
    what: "the changed Python source files",
    effect: "TI12 read their Python mocks without their definitions",
  });
  return "unavailable" in sources.head ? [] : sources.head.files;
}

/**
 * The root `.gitattributes` at the merge base, for the `linguist-vendored` exemption; undefined when the effective
 * test-integrity mode is off, the diff did not come from local git, or the file is absent or unreadable (no file is then
 * exempt). A change that adds or edits `.gitattributes` is never read, so it cannot exempt its own files.
 */
async function gatherBaseGitattributes(
  deps: GatherSourcesDeps,
  options: GatherSourcesOptions,
): Promise<string | undefined> {
  if (resolveTestIntegrityMode(options.testIntegrityMode).mode === "off") return undefined;
  const { diff, revisions } = options;
  if (baseAndHeadUnread(options) !== null || revisions === undefined || !("parsed" in diff)) return undefined;
  // With a trustworthy list of the tracked files (not empty), a repository with no root `.gitattributes` at HEAD whose
  // change does not touch one has none at the merge base either: nothing to read, and no git call.
  const touched = diff.parsed.some((file) => file.path === ".gitattributes" || file.oldPath === ".gitattributes");
  if (options.repoFiles.length > 0 && !options.repoFiles.includes(".gitattributes") && !touched) return undefined;
  const copy = await readConfigFileAt(deps, { revisions, path: ".gitattributes" });
  if (copy.kind === "text") return copy.text;
  if (copy.kind === "unreadable") {
    options.log(
      "pharn-guard: could not read .gitattributes at the merge base, so no file is exempt as linguist-vendored",
    );
  }
  return undefined;
}

/**
 * True only when git says HEAD has no commit the base lacks: the merge base of the base and HEAD is HEAD itself, so
 * the base is HEAD or a descendant of it. Asked with `rev-parse` and `merge-base` (the run's revisions), which the
 * shared git runner allows (it refuses `rev-list`). Only two printed commit ids that are equal count; any other
 * answer, or a failed call, is unknown and false: the diff is then used as it is.
 */
export async function headIsInBase(revisions: RunRevisions): Promise<boolean> {
  const resolved = await revisions.resolve();
  return !("unresolved" in resolved) && resolved.mergeBase === resolved.head;
}

/**
 * The raw `git ls-tree` of HEAD, for the file sizes (an empty agent setup file) and the tracked symbolic links (policy
 * settings); null, with one warning, when git fails. Optional: without it the check still runs.
 */
async function readHeadTree(
  deps: Pick<GatherSourcesDeps, "git">,
  warn: (line: string) => void,
): Promise<string | null> {
  try {
    return await deps.git(["ls-tree", "-r", "-l", "-z", "--full-tree", "HEAD"]);
  } catch (err) {
    warn(`pharn-guard: git ls-tree failed, so empty agent setup files are not reported: ${firstLine(err)}`);
    return null;
  }
}

/** Why the files of the change cannot be read at the base and at HEAD, or null when they can. */
function baseAndHeadUnread(options: Pick<GatherSourcesOptions, "diff" | "checkout" | "revisions">): string | null {
  if (options.checkout === "pr-number") return "pr-number mode: the diff came from the GitHub API";
  if ("text" in options.diff) return "the diff came from the GitHub compare API";
  if ("unavailable" in options.diff) return "the diff is unavailable";
  if (options.revisions === undefined) return "reading git objects is not available";
  return null;
}

/** Why the committed files at HEAD are not read (`what` names them), or null when the checkout is the head. */
function headUnread(options: GatherSourcesOptions, what: string): string | null {
  if (options.checkout === "head") return null;
  if (options.checkout === "pr-number") {
    return `pr-number mode: the checkout is not the pull request head, so its committed ${what} were not read`;
  }
  return "text" in options.diff
    ? "the diff came from the GitHub compare API, so the checkout may not be the pull request head"
    : "the diff is unavailable, so the checkout may not be the pull request head";
}

/** An app or file policy with a document: the policy whose settings rules (P02 to P06) and P13 can run. */
function policyDocumentInForce(policy: ResolvedPolicy | undefined): boolean {
  return policy !== undefined && (policy.source === "app" || policy.source === "file") && policy.document !== null;
}

const emptySources = (): TestSources => ({ base: { files: [], dropped: [] }, head: { files: [], dropped: [] } });

/**
 * The text of the test and test-config files the change touches, for the base-and-head signals; undefined when the
 * effective test-integrity mode is off (nothing is gathered).
 */
async function gatherTestSources(
  deps: GatherSourcesDeps,
  options: GatherSourcesOptions,
): Promise<TestSources | undefined> {
  if (resolveTestIntegrityMode(options.testIntegrityMode).mode === "off") return undefined;
  const { diff, revisions } = options;
  const unread = baseAndHeadUnread(options);
  if (unread !== null || revisions === undefined || !("parsed" in diff)) {
    return unavailableTestSources(unread ?? "reading git objects is not available");
  }
  // `repoFiles` and the parsed diff are what `check()` reads, so core and node-io agree on the root coverage.py files.
  const sources = await readTestSources(deps, { revisions, diff: diff.parsed, repoFiles: options.repoFiles });
  if ("unavailable" in sources.base) {
    options.log(
      `pharn-guard: could not read the test and test-config files from git, so they are not compared: ${sources.base.unavailable}`,
    );
    return sources;
  }
  // The changed workflow files are read in a read of their own, with the same caps, so a change that touches many test
  // files cannot use up the budget of the workflow copies TI11 reads. TI11's rules (the path filters, the steps, the
  // triggers, the matrix and the gains) judge a workflow from these copies, at the merge base and at HEAD; one it cannot
  // read is judged from the diff lines. The root `package.json` at HEAD rides in this read when a workflow is selected,
  // for TI11's in-place rule (the scripts a respelled command names).
  const workflows = await readChangedSources(deps, options, {
    select: (files) => selectWorkflowReadPaths(files, options.repoFiles),
    what: "the changed workflow files",
    effect: "TI11 judged them from the diff alone",
  });
  return mergeWorkflowSources(sources, workflows);
}

/**
 * The base and head text of the JavaScript and TypeScript source modules the change modifies beside a JS/TS test file it
 * removes a line of, for TI02's subject-gone rule (CORE-413), in a read of its own with the test sources' caps, so a
 * change that edits many modules never costs a test file its place. Undefined (no git call) when the effective
 * test-integrity mode is off, when the diff did not come from local git, or when nothing is selected: nothing is then
 * softened.
 */
async function gatherSubjectSources(
  deps: GatherSourcesDeps,
  options: GatherSourcesOptions,
): Promise<TestSources | undefined> {
  if (resolveTestIntegrityMode(options.testIntegrityMode).mode === "off") return undefined;
  const { diff, revisions } = options;
  if (baseAndHeadUnread(options) !== null || revisions === undefined || !("parsed" in diff)) return undefined;
  const selected = selectSubjectSourcePaths(diff.parsed);
  if (selected.base.length === 0 && selected.head.length === 0) return undefined;
  return readChangedSources(deps, options, {
    select: selectSubjectSourcePaths,
    what: "the source modules the change edits",
    effect: "TI02 did not soften a removed test whose export the change removes",
  });
}

/**
 * The base and head text of the JS/TS and Python source files the change adds, modifies or renames, for TI13 (CORE-426),
 * in a read of its own with its own caps, so a change that edits many source files never costs a test file its place.
 * Undefined (no git call, no log) when the effective test-integrity mode is off, when the diff did not come from local
 * git, when nothing is selected, or when the revisions do not resolve (the test sources' read has said so). When a git
 * step fails after they resolved it logs one line, which names TI13 and the git step and never file text; TI13 then
 * judges the files from their diff lines.
 */
async function gatherSourceCopies(
  deps: GatherSourcesDeps,
  options: GatherSourcesOptions,
): Promise<TestSources | undefined> {
  if (resolveTestIntegrityMode(options.testIntegrityMode).mode === "off") return undefined;
  const { diff, revisions } = options;
  if (baseAndHeadUnread(options) !== null || revisions === undefined || !("parsed" in diff)) return undefined;
  const selected = selectSourceCopyPaths(diff.parsed);
  if (selected.base.length === 0 && selected.head.length === 0) return undefined;
  if ("unresolved" in (await revisions.resolve())) return undefined;
  const sources = await readTestSources(deps, {
    revisions,
    diff: diff.parsed,
    select: selectSourceCopyPaths,
    limits: SOURCE_COPY_LIMITS,
  });
  if ("unavailable" in sources.base) {
    options.log(
      `pharn-guard: could not read the changed source files from git, so TI13 judged them from their diff lines: ${sources.base.unavailable}`,
    );
  }
  return sources;
}

/**
 * The committed text of the agent config files, for the secret scan (check A7); undefined when no tracked path is a
 * scannable agent config file (nothing is read, nothing is said).
 */
async function gatherAgentConfigSources(
  deps: GatherSourcesDeps,
  options: GatherSourcesOptions,
): Promise<AgentConfigSources | undefined> {
  const paths = agentConfigSecretPaths(scanAgentSetup(options.repoFiles));
  if (paths.length === 0) return undefined;
  const unread = headUnread(options, "agent config files");
  if (unread !== null) return { unavailable: unread };
  const sources = await readAgentConfigSources(deps, paths);
  if ("unavailable" in sources) {
    options.log(
      `pharn-guard: could not read the agent config files from git, so they are not scanned for secrets: ${sources.unavailable}`,
    );
  }
  return sources;
}

/**
 * The committed text of the agent instruction files, for org-policy rule P07, in batch calls of their own so check A7
 * never sees Markdown; undefined without a policy with P07 in effect, or a directory with two instruction files.
 */
async function gatherAgentInstructionSources(
  deps: GatherSourcesDeps,
  options: GatherSourcesOptions,
): Promise<AgentConfigSources | undefined> {
  if (options.policy === undefined || consistencySeverity(options.policy).severity === null) return undefined;
  const paths = agentInstructionPaths(scanAgentSetup(options.repoFiles));
  if (paths.length === 0) return undefined;
  const unread = headUnread(options, "agent instruction files");
  if (unread !== null) return { unavailable: unread };
  const sources = await readAgentConfigSources(deps, paths);
  if ("unavailable" in sources) {
    options.log(
      `pharn-guard: could not read the agent instruction files from git, so P07 did not compare them: ${sources.unavailable}`,
    );
  }
  return sources;
}

/**
 * The committed agent settings and MCP files for the org-policy rules P02 to P06 (E3 item 23); undefined without an app
 * or file policy with a document.
 */
async function gatherPolicySettingsSources(
  deps: GatherSourcesDeps,
  options: GatherSourcesOptions,
  lsTree: string | null,
): Promise<PolicySettingsSources | undefined> {
  const { policy } = options;
  if (policy === undefined || policy.document === null) return undefined;
  if (!policyDocumentInForce(policy)) return undefined;
  const unread = headUnread(options, "agent settings files");
  if (unread !== null) return { unavailable: unread };
  const paths = policySettingsPaths(options.repoFiles, policy.document);
  if (paths.length === 0) return { files: [], dropped: [] };
  const sources = await readPolicySettingsSources(deps, paths, lsTree === null ? null : parseLsTreeSymlinks(lsTree));
  if ("unavailable" in sources) {
    options.log(
      `pharn-guard: could not read the agent settings files from git, so they are not checked against the org policy: ${sources.unavailable}`,
    );
  }
  return sources;
}

/**
 * The base and head text of the agent settings, MCP, workflow and CODEOWNERS files the change touches, for org-policy
 * rule P13; undefined without an app or file policy with a document. Without a local diff the
 * sources are unavailable (P13 then fails closed). P13 also needs a pull request, so in the CLI core reads none of it.
 */
async function gatherSelfModificationSources(
  deps: GatherSourcesDeps,
  options: GatherSourcesOptions,
): Promise<TestSources | undefined> {
  if (!policyDocumentInForce(options.policy)) return undefined;
  return readChangedSources(deps, options, {
    select: selectSelfModificationPaths,
    what: "the agent settings, MCP, workflow and CODEOWNERS files",
    effect: "rule P13 could not compare them",
  });
}

/**
 * The base and head text of the manifests and lockfiles the change touches, for dependency safety (A13), with the
 * dependency caps; undefined when the effective mode is `never`.
 */
async function gatherDependencySources(
  deps: GatherSourcesDeps,
  options: GatherSourcesOptions,
): Promise<TestSources | undefined> {
  if (resolveDependencySettings(options.dependencySettings).mode === "never") return undefined;
  return readChangedSources(deps, options, {
    select: (files) => selectDependencyPaths(files, options.repoFiles),
    what: "the manifests and lockfiles",
    effect: "dependency safety could not compare them",
    limits: DEPENDENCY_SOURCE_LIMITS,
  });
}

/** The selected files of a local diff at the base and at HEAD; empty sources, and no git call, when none is selected. */
async function readChangedSources(
  deps: GatherSourcesDeps,
  options: GatherSourcesOptions,
  read: {
    select: (files: readonly DiffFile[]) => { base: string[]; head: string[] };
    what: string;
    effect: string;
    limits?: typeof DEPENDENCY_SOURCE_LIMITS;
  },
): Promise<TestSources> {
  const { diff, revisions } = options;
  const unread = baseAndHeadUnread(options);
  if (unread !== null || revisions === undefined || !("parsed" in diff)) {
    return unavailableTestSources(unread ?? "reading git objects is not available");
  }
  const selected = read.select(diff.parsed);
  if (selected.base.length === 0 && selected.head.length === 0) return emptySources();
  const sources = await readTestSources(deps, {
    revisions,
    diff: diff.parsed,
    select: read.select,
    limits: read.limits,
  });
  if ("unavailable" in sources.base) {
    options.log(`pharn-guard: could not read ${read.what} from git, so ${read.effect}: ${sources.base.unavailable}`);
  }
  return sources;
}

/**
 * A `file:` policy as the base commit has it, read from committed objects, so a change that edits the file cannot loosen
 * any setting the file may carry (core's `applyPolicy` unites the two copies); undefined without a `file:` policy. The
 * base is the commit the local diff named (`diffEnds`). Without a local diff it is `unreadable`, and core decides from
 * the diff whether that matters. The caller reads it before `applyPolicy`, and passes it to `applyPolicy` and to
 * `check()` as `policyFileBase`.
 */
export async function gatherPolicyFileBase(
  deps: GatherSourcesDeps,
  options: Pick<GatherSourcesOptions, "policy" | "diff" | "checkout" | "revisions">,
): Promise<PolicyFileBase | undefined> {
  const { policy, revisions } = options;
  if (policy?.source !== "file") return undefined;
  if (baseAndHeadUnread(options) !== null || revisions === undefined || policy.path === undefined) {
    return { kind: "unreadable" };
  }
  return readPolicyFileAt(deps, { rev: (await diffEnds(revisions)).base, path: policy.path });
}

/**
 * What the stale-instruction signals (SI01 to SI03) read, the hook commands of the agent settings files included;
 * undefined without a local diff. The reads are of committed objects in calls of their own.
 */
async function gatherStaleInstructionSources(
  deps: GatherSourcesDeps,
  options: GatherSourcesOptions,
): Promise<StaleInstructionSources | undefined> {
  const { diff, revisions } = options;
  if (options.checkout === "pr-number" || !("parsed" in diff)) return undefined;
  const sources = await readStaleInstructionSources(deps, {
    repoFiles: options.repoFiles,
    diff: diff.parsed,
    revisions,
  });
  if (sources !== undefined && "unavailable" in sources.instructions) {
    options.log(
      `pharn-guard: could not read the agent instruction files from git, so stale instructions are not checked: ${sources.instructions.unavailable}`,
    );
  }
  if (sources?.settings !== undefined && "unavailable" in sources.settings) {
    options.log(
      `pharn-guard: could not read the agent settings files from git, so their hook commands are not checked: ${sources.settings.unavailable}`,
    );
  }
  return sources;
}
