import {
  ConfigError,
  type ConfigSource,
  configDiffState,
  configRepoPath,
  type DiffFile,
  decodeTestSourceText,
  isUnsafeTestSourcePath,
  type PharnConfig,
  parseConfig,
} from "@pharn-guard/core";
import { batchCheck, batchRead, type GitBatchDeps } from "./gitBlobs.js";
import { isUsableRevision } from "./policyFile.js";
import type { RunRevisions } from "./revisions.js";

/** The largest Pharn Guard config read from git objects, in bytes, judged by the blob's size before it is read. */
export const CONFIG_FILE_MAX_BYTES = 1_048_576;

/** The git call the reader makes: bytes out for a call given stdin. */
export type ConfigFileGitDeps = GitBatchDeps;

/**
 * The Pharn Guard config as it is at the merge base: its text, `absent` when no entry has that path there, or
 * `unreadable` when it could not be read as a regular file of UTF-8 text.
 */
export type ConfigFileBase = { kind: "text"; text: string } | { kind: "absent" } | { kind: "unreadable" };

/** The tree entry modes of a regular file (`100644`, `100755`); a symbolic link is `120000`. */
const REGULAR_FILE_MODES: ReadonlySet<string> = new Set(["100644", "100755"]);

/** The mode and object id of the entry named `name` in a git tree object's bytes, or null when it has none. */
function treeEntry(tree: Uint8Array, name: string, oidBytes: number): { mode: string; oid: string } | null {
  let at = 0;
  while (at < tree.length) {
    const space = tree.indexOf(0x20, at);
    const nul = space === -1 ? -1 : tree.indexOf(0x00, space + 1);
    if (space === -1 || nul === -1 || nul + 1 + oidBytes > tree.length) return null;
    const mode = Buffer.from(tree.subarray(at, space)).toString("latin1");
    const entryName = Buffer.from(tree.subarray(space + 1, nul)).toString("utf8");
    const oid = Buffer.from(tree.subarray(nul + 1, nul + 1 + oidBytes)).toString("hex");
    if (entryName === name) return { mode, oid };
    at = nul + 1 + oidBytes;
  }
  return null;
}

/** What `cat-file --batch-check` printed for one `<revision>:<path>` line: null for `missing`. */
type CheckedObject = { oid: string; object: { type: string; size: number } } | null | undefined;

/**
 * The tail both reads share: the file `name` in the folder's tree, which `object` says is a blob of at most 1 MiB, read
 * as a regular file (the tree entry's mode, so no link is followed) and decoded as UTF-8.
 */
async function readRegularFile(
  deps: ConfigFileGitDeps,
  folderOid: string,
  object: { oid: string; object: { type: string; size: number } },
  name: string,
): Promise<ConfigFileBase> {
  const unreadable: ConfigFileBase = { kind: "unreadable" };
  if (object.object.type !== "blob" || object.object.size > CONFIG_FILE_MAX_BYTES) return unreadable;
  const trees = await batchRead(deps, [folderOid], "tree");
  const tree = trees.get(folderOid);
  if (tree === undefined) return unreadable;
  const entry = treeEntry(tree, name, folderOid.length / 2);
  // The tree's own entry decides: a symbolic link (120000) is never read as the file it names.
  if (entry === null || !REGULAR_FILE_MODES.has(entry.mode) || entry.oid !== object.oid) return unreadable;

  const contents = await batchRead(deps, [object.oid]);
  const bytes = contents.get(object.oid);
  if (bytes === undefined) return unreadable;
  const text = decodeTestSourceText(bytes);
  return text === null ? unreadable : { kind: "text", text };
}

/**
 * The read at HEAD: one `cat-file --batch-check` asks for HEAD's root and every prefix of the path. A directory on the
 * way that is present but not a tree (a link or a file) makes the copy `unreadable`. The first
 * prefix reported missing is `absent` only when its parent tree, which has been read as a tree, is read and holds no entry
 * of that name: a submodule entry, or an object the clone does not hold, is `unreadable`, never "no entry".
 */
async function readConfigAtHead(deps: ConfigFileGitDeps, head: string, path: string): Promise<ConfigFileBase> {
  const unreadable: ConfigFileBase = { kind: "unreadable" };
  const segments = path.split("/");
  const prefixes = segments.map((_, at) => segments.slice(0, at + 1).join("/"));
  const checked: CheckedObject[] = await batchCheck(deps, [
    { oid: head, path: "" },
    ...prefixes.map((prefix) => ({ oid: head, path: prefix })),
  ]);
  const root = checked[0];
  if (root === null || root === undefined || root.object.type !== "tree") return unreadable;
  for (let at = 1; at <= segments.length; at++) {
    const found = checked[at];
    const parent = checked[at - 1];
    if (parent === null || parent === undefined) return unreadable;
    if (found === null || found === undefined) {
      const trees = await batchRead(deps, [parent.oid], "tree");
      const tree = trees.get(parent.oid);
      if (tree === undefined) return unreadable;
      return treeEntry(tree, segments[at - 1] as string, parent.oid.length / 2) === null
        ? { kind: "absent" }
        : unreadable;
    }
    if (at < segments.length && found.object.type !== "tree") return unreadable;
  }
  const folder = checked[segments.length - 1];
  const object = checked[segments.length];
  if (folder === null || folder === undefined || object === null || object === undefined) return unreadable;
  return readRegularFile(deps, folder.oid, object, segments[segments.length - 1] as string);
}

/**
 * The Pharn Guard config at `path` as it is at the merge base of the run's base and HEAD, read from committed objects only,
 * never the working tree (CORE-95). The run's revisions find the commit (see `RunRevisions`); one
 * `cat-file --batch-check` asks for the merge base's tree, the directory that holds the file and the file itself; one
 * `cat-file --batch` reads that directory's tree, so the entry's mode is known; one more reads the blob. No symbolic link
 * is followed: a link at the path, or on the way to it, is `unreadable` or `absent`, never its target. A path git has no
 * entry for is `absent`. Anything else that is not a regular file of at most 1 MiB holding UTF-8 text is `unreadable`, as
 * is a merge base that cannot be found (no common history, a shallow clone) or any git failure. A path with a control
 * character or a `.` or `..` segment, and a revision git could read as an option or a range, never reach git. This never
 * rejects and never returns error text; the text is not parsed here.
 *
 * With `at: "head"` the copy is read at HEAD, the commit the run's revisions resolved, with the same bounds (committed
 * objects, no link followed, 1 MiB, UTF-8). It is stricter about what `absent` means: a link, a file or a submodule on the
 * way to the path is `unreadable`, and the answer is `absent` only when a tree at HEAD that was read holds no entry of
 * the next name, so a copy that could not be read is never taken for a deleted config.
 */
export async function readConfigFileAt(
  deps: ConfigFileGitDeps,
  options: { revisions: RunRevisions; path: string; at?: "merge-base" | "head" },
): Promise<ConfigFileBase> {
  const unreadable: ConfigFileBase = { kind: "unreadable" };
  try {
    const { revisions, path } = options;
    if (isUnsafeTestSourcePath(path) || !isUsableRevision(revisions.base)) return unreadable;
    const resolved = await revisions.resolve();
    if ("unresolved" in resolved) return unreadable;
    if (options.at === "head") return await readConfigAtHead(deps, resolved.head, path);
    const { mergeBase } = resolved;

    const slash = path.lastIndexOf("/");
    const dir = slash === -1 ? "" : path.slice(0, slash);
    const name = path.slice(slash + 1);
    const [root, folder, object] = await batchCheck(deps, [
      { oid: mergeBase, path: "" },
      { oid: mergeBase, path: dir },
      { oid: mergeBase, path },
    ]);
    if (root === null || root === undefined || root.object.type !== "tree") return unreadable;
    // A directory on the way that is missing, or is a link or a file, holds no entry for the path.
    if (folder === null || folder === undefined || folder.object.type !== "tree") return { kind: "absent" };
    if (object === null || object === undefined) return { kind: "absent" };
    return await readRegularFile(deps, folder.oid, object, name);
  } catch {
    return unreadable;
  }
}

/**
 * Which copy of the Pharn Guard config in use a check runs with (CORE-95): the working tree's, the text of its copy at the
 * merge base (with its repo path, for error messages), none because the change adds it (`absent`), or none because the
 * copy at the merge base could not be read (`unreadable`).
 */
export type ConfigCopy =
  | { source: "working-tree" }
  | { source: "merge-base"; path: string; text: string }
  | { source: "absent" }
  | { source: "unreadable" };

/**
 * The copy of the config in use a check runs with, decided by the change's diff (CORE-95), the same way for the CLI
 * and the Action. No diff (`null`): the working tree. A change that does not touch the config: the working tree. One
 * that adds it (or renames a file to it): `absent`, so the defaults and the inputs apply. One that modifies or deletes
 * it (or renames it away): its copy at the merge base of the run's base and HEAD, read from git objects by
 * `readConfigFileAt`; with no `revisions`, or a copy that cannot be read or is not there, `unreadable`. The text is not parsed
 * here: a copy that does not parse fails the run where the caller parses it.
 */
export async function configCopyInUse(
  deps: ConfigFileGitDeps,
  options: {
    diff: readonly DiffFile[] | null;
    revisions: RunRevisions | undefined;
    configPath: string | undefined;
    repoRoot: string;
  },
): Promise<ConfigCopy> {
  if (options.diff === null) return { source: "working-tree" };
  const state = configDiffState(options.diff, options.configPath, options.repoRoot);
  if (state === "untouched") return { source: "working-tree" };
  if (state === "added") return { source: "absent" };
  const path = configRepoPath(options.configPath, options.repoRoot);
  if (path === null || options.revisions === undefined) return { source: "unreadable" };
  const copy = await readConfigFileAt(deps, { revisions: options.revisions, path });
  return copy.kind === "text" ? { source: "merge-base", path, text: copy.text } : { source: "unreadable" };
}

/** Where the config in use is and how errors name it; the same for the CLI and the Action. */
export interface ConfigFileLocation {
  /** The absolute path of the config file. */
  path: string;
  /** How an error names the file (the CLI: the absolute path; the Action: the path as the input or the default writes it). */
  name: string;
  /** Named by a flag or an input: a missing file is then an error, so a typo cannot drop a threshold held only there. */
  explicit: boolean;
}

/** The config a check runs with, which copy it is when not the working tree's, and that copy's exclusions for TI14. */
export interface ConfigInUse {
  config: PharnConfig;
  configSource?: ConfigSource;
  headConfigExclude?: string[];
  /** The `coverage.exclude` patterns of the merge-base copy (`[]` for an added config); TI14 compares them with the head's. */
  baseConfigExclude?: string[];
  /**
   * The text of the config at the merge base and the text the change leaves (the working tree's copy), only when the
   * check runs with the merge-base copy and the head copy could be read (CORE-415). Core re-reads both to set the level of
   * `CONFIG_CHANGED_IN_DIFF`; it never reaches a gate.
   */
  configCopies?: { base: string; head: string };
  /**
   * The config's committed copies at the merge base and at HEAD (CORE-426), `null` for a revision that has no entry at
   * the path. Only TI14 reads them. The head side is HEAD's committed copy, read from git objects; `configCopies` holds
   * the working tree's copy instead, so the two are not the same text. Set only when both sides are known: an unreadable
   * copy, a run with no revisions and a working-tree run leave it out, and an unknown copy is never sent as `null`.
   */
  committedConfigCopies?: { base: string | null; head: string | null };
}

/**
 * The working tree's config: a missing default file is no config; a missing file a flag or an input names, or one that
 * does not parse, is a `ConfigError`.
 */
export async function loadConfig(
  deps: { readFile(path: string): Promise<string | null> },
  location: ConfigFileLocation,
): Promise<PharnConfig> {
  const text = await deps.readFile(location.path);
  if (text === null) {
    if (location.explicit) throw new ConfigError(`config file not found: ${location.name}`);
    return {};
  }
  try {
    return parseConfig(text);
  } catch (err) {
    throw new ConfigError(`${location.name}: ${errorText(err)}`);
  }
}

/**
 * The config the check runs with, and which copy it is (CORE-95), the same for the CLI and the Action: a change that
 * edits the config in use is checked with its copy at the merge base (`configCopyInUse`), one that adds it with none;
 * with no diff, or a diff that leaves it alone, the working tree's copy is read as `loadConfig` reads it. A copy at the
 * merge base that cannot be read runs with none, and core says so; one that does not parse is a `ConfigError`. When the
 * check does not run with the working tree's copy, that copy's exclusions are kept for TI14 alone (`headConfigExclude`);
 * a copy that does not parse gives none. TI14 compares them with the merge-base copy's (`baseConfigExclude`, CORE-406):
 * `[]` for a config the change adds, none for an unreadable base copy or the working tree's copy. TI14 also gets the two
 * committed copies when both are known (`committedConfigCopies`, CORE-426).
 */
export async function loadConfigInUse(
  deps: ConfigFileGitDeps & { readFile(path: string): Promise<string | null> },
  location: ConfigFileLocation & {
    /** The config path as check() is given it (`CheckInput.configPath`); undefined for the default file. */
    configPath: string | undefined;
    repoRoot: string;
    diff: readonly DiffFile[] | null;
    revisions: RunRevisions | undefined;
  },
): Promise<ConfigInUse> {
  const copy = await configCopyInUse(deps, {
    diff: location.diff,
    revisions: location.revisions,
    configPath: location.configPath,
    repoRoot: location.repoRoot,
  });
  if (copy.source === "working-tree") return { config: await loadConfig(deps, location) };
  const headText = await deps.readFile(location.path);
  const headConfigExclude = headExclusions(headText);
  const head = headConfigExclude === undefined ? {} : { headConfigExclude };
  // An added config has an empty base list; an unreadable base copy has none, so TI14 falls back to the diff lines.
  if (copy.source === "absent") {
    // The change adds the config: its base copy is "no entry", its head copy is read from HEAD's objects (CORE-426).
    const path = configRepoPath(location.configPath, location.repoRoot);
    const headCopy =
      path === null || location.revisions === undefined
        ? undefined
        : await readConfigFileAt(deps, { revisions: location.revisions, path, at: "head" });
    const committed = headCopy?.kind === "text" ? { committedConfigCopies: { base: null, head: headCopy.text } } : {};
    return { config: {}, configSource: "absent", baseConfigExclude: [], ...head, ...committed };
  }
  if (copy.source !== "merge-base") return { config: {}, configSource: copy.source, ...head };
  let parsed: PharnConfig;
  try {
    parsed = parseConfig(copy.text);
  } catch (err) {
    throw new ConfigError(`${copy.path} at the merge base: ${errorText(err)}`);
  }
  const baseConfigExclude = parsed.coverage?.exclude ?? [];
  const copies = headText === null ? {} : { configCopies: { base: copy.text, head: headText } };
  const committed = await committedCopies(deps, location, copy);
  return { config: parsed, configSource: "merge-base", baseConfigExclude, ...head, ...copies, ...committed };
}

/**
 * The committed copies of a config the change modifies, deletes or renames away (CORE-426): the merge-base text and
 * HEAD's text. A head copy that is `absent` counts as a deleted config only when the diff also says it is deleted; one
 * that is `unreadable` leaves the field out, so TI14 keeps reading the diff lines.
 */
async function committedCopies(
  deps: ConfigFileGitDeps,
  location: {
    configPath: string | undefined;
    repoRoot: string;
    diff: readonly DiffFile[] | null;
    revisions: RunRevisions | undefined;
  },
  copy: { path: string; text: string },
): Promise<{ committedConfigCopies?: { base: string | null; head: string | null } }> {
  if (location.revisions === undefined) return {};
  const headCopy = await readConfigFileAt(deps, { revisions: location.revisions, path: copy.path, at: "head" });
  if (headCopy.kind === "text") return { committedConfigCopies: { base: copy.text, head: headCopy.text } };
  if (
    headCopy.kind === "absent" &&
    location.diff !== null &&
    configDiffState(location.diff, location.configPath, location.repoRoot) === "deleted"
  ) {
    return { committedConfigCopies: { base: copy.text, head: null } };
  }
  return {};
}

/** The `coverage.exclude` patterns of a config's text, or undefined when there is no text or it does not parse. */
function headExclusions(text: string | null): string[] | undefined {
  if (text === null) return undefined;
  try {
    return parseConfig(text).coverage?.exclude;
  } catch {
    return undefined;
  }
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
