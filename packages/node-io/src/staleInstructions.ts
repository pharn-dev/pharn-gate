import {
  byCodeUnit,
  type DiffFile,
  decodeTestSourceText,
  type StaleInstructionSources,
  scanAgentSetup,
  staleInstructionPaths,
  staleSettingsPaths,
} from "@pharn-guard/core";
import { readAgentConfigSources } from "./agentConfigSources.js";
import { batchCheck, batchRead, type GitBatchDeps } from "./gitBlobs.js";
import type { RunRevisions } from "./revisions.js";

/** The git call the stale-instruction reader makes: blobs by `cat-file` (the merge base comes from the run's revisions). */
export type StaleInstructionGitDeps = GitBatchDeps;

/** The largest root package.json or Makefile that is read; a larger one counts as unreadable. */
const MAX_MANIFEST_BYTES = 512 * 1024;
/** The root manifests SI01 compares commands with. */
const MANIFESTS = ["package.json", "Makefile"] as const;

/**
 * The text of each `<rev>:<path>` blob, or null when it is absent, too large, not a blob or binary. One
 * `cat-file --batch-check` and one `cat-file --batch`; a git failure throws.
 */
async function readBlobs(
  deps: GitBatchDeps,
  requests: readonly { rev: string; path: string }[],
): Promise<(string | null)[]> {
  const checked = await batchCheck(
    deps,
    requests.map((request) => ({ oid: request.rev, path: request.path })),
  );
  const wanted = checked.flatMap((result) =>
    result !== null && result.object.type === "blob" && result.object.size <= MAX_MANIFEST_BYTES ? [result.oid] : [],
  );
  const contents = await batchRead(deps, [...new Set(wanted)].sort(byCodeUnit));
  return checked.map((result) => {
    if (result === null) return null;
    const bytes = contents.get(result.oid);
    return bytes === undefined ? null : decodeTestSourceText(bytes);
  });
}

/**
 * What the stale-instruction signals (SI01 to SI03) read, or undefined when the repository has no instruction file and
 * no agent settings file: the instruction files at HEAD (the inventory's instruction kinds, at most 50, through
 * `readAgentConfigSources` and its caps), the agent settings files at HEAD for their command hooks (CORE-627:
 * `staleSettingsPaths`, at most 50, in a batch call of their own with the same reader and caps, and only when the
 * change touches a settings file or a root manifest or deletes or renames a file; `settings` is absent otherwise, and
 * when none is tracked), and the root `package.json` and `Makefile` at HEAD and, when the change touches them and the
 * run's `revisions` are given, at their merge base. Every read is of committed objects, never the working tree, and a
 * tracked symlink is read as its link text, never followed; no commit time is read (SI04, which needed `git log`, is
 * not emitted since CORE-144). A failed manifest read leaves the manifests out (no command is checked); an unreadable
 * instruction or settings set is returned as `{ unavailable }`, which core reads as nothing. Never throws.
 */
export async function readStaleInstructionSources(
  deps: StaleInstructionGitDeps,
  options: { repoFiles: readonly string[]; diff: readonly DiffFile[]; revisions?: RunRevisions | undefined },
): Promise<StaleInstructionSources | undefined> {
  const agentSetup = scanAgentSetup(options.repoFiles);
  const paths = staleInstructionPaths(agentSetup);
  // The settings files are read only when the change can make one of their hooks stale (core reports a hook only
  // then): it touches a settings file or a root manifest, or deletes or renames a file.
  const allSettings = staleSettingsPaths(options.repoFiles);
  const settingsSet = new Set(allSettings);
  const hookCanGoStale = options.diff.some(
    (file) =>
      file.status === "deleted" ||
      file.status === "renamed" ||
      settingsSet.has(file.path) ||
      (MANIFESTS as readonly string[]).includes(file.path),
  );
  const settingsPaths = hookCanGoStale ? allSettings : [];
  if (paths.length === 0 && settingsPaths.length === 0) return undefined;
  const instructions =
    paths.length === 0 ? { files: [], dropped: [] } : await readAgentConfigSources({ gitBatch: deps.gitBatch }, paths);
  if ("unavailable" in instructions) return { instructions };

  const sources: StaleInstructionSources = { instructions };
  if (settingsPaths.length > 0) {
    sources.settings = await readAgentConfigSources({ gitBatch: deps.gitBatch }, settingsPaths);
  }
  const tracked = new Set(options.repoFiles);
  const touched = (path: string) => options.diff.some((file) => file.path === path || file.oldPath === path);
  try {
    // The base side is read at the merge base of the base and HEAD, as the diff is, and only for a touched manifest.
    let mergeBase: string | null = null;
    const { revisions } = options;
    if (revisions !== undefined && !revisions.base.startsWith("-") && MANIFESTS.some(touched)) {
      const resolved = await revisions.resolve();
      // Not found: the manifests are left out, as for any failed read.
      if ("unresolved" in resolved) throw new Error(resolved.unresolved);
      mergeBase = resolved.mergeBase;
    }
    const requests: { rev: string; path: string; side: "head" | "base"; manifest: (typeof MANIFESTS)[number] }[] = [];
    for (const manifest of MANIFESTS) {
      if (tracked.has(manifest)) requests.push({ rev: "HEAD", path: manifest, side: "head", manifest });
      if (mergeBase !== null && touched(manifest)) {
        requests.push({ rev: mergeBase, path: manifest, side: "base", manifest });
      }
    }
    const texts = await readBlobs(deps, requests);
    const sides: Record<(typeof MANIFESTS)[number], { head: string | null; base?: string | null }> = {
      "package.json": { head: null },
      Makefile: { head: null },
    };
    requests.forEach((request, i) => {
      sides[request.manifest][request.side] = texts[i] ?? null;
    });
    sources.packageJson = sides["package.json"];
    sources.makefile = sides.Makefile;
  } catch {
    // The manifests could not be read: no command is checked.
  }
  return sources;
}
