import { type DiffFile, isRootCoverageFile, touchesRootCoverage } from "@pharn-guard/core";

/**
 * The tracked-file list with its root coverage.py names (`.coveragerc`, `.coveragerc.toml`, `setup.cfg`, `tox.ini`,
 * `pyproject.toml`) taken from HEAD, for a list read from the index (the CLI's `git ls-files`). The index can differ
 * from HEAD: a staged `git rm` hides a committed root file that coverage.py still reads at HEAD, and a staged new file
 * shows one that HEAD lacks. TI09 decides which root file coverage.py reads from this list, so an untouched committed
 * root file left out of it would read as absent at both sides and could hide a lowered setting (CORE-614).
 *
 * Only when the diff touches a root coverage.py file (otherwise TI09 reads none) is HEAD listed, with the same
 * `ls-tree` form `gatherSources` uses. A failed listing is thrown, never swallowed: the index list could hide the file
 * coverage.py reads, so the caller fails closed (the CLI exits 2, as for a failed `git ls-files`). When the root names
 * already agree the list is returned unchanged. Every other path is kept as the index lists it; a changed list is
 * re-sorted bytewise, as git sorts.
 */
export async function alignRootCoverageFiles(
  deps: { git(args: string[]): Promise<string> },
  repoFiles: readonly string[],
  diff: readonly DiffFile[],
): Promise<readonly string[]> {
  if (!touchesRootCoverage(diff)) return repoFiles;
  const tree = await deps.git(["ls-tree", "-r", "-l", "-z", "--full-tree", "HEAD"]);
  const atHead = new Set<string>();
  for (const entry of tree.split("\0")) {
    const tab = entry.indexOf("\t");
    const path = tab === -1 ? "" : entry.slice(tab + 1);
    if (isRootCoverageFile(path)) atHead.add(path);
  }
  const listed = new Set(repoFiles.filter(isRootCoverageFile));
  if (listed.size === atHead.size && [...listed].every((name) => atHead.has(name))) return repoFiles;
  return [...repoFiles.filter((path) => !isRootCoverageFile(path)), ...atHead].sort((a, b) =>
    Buffer.compare(Buffer.from(a), Buffer.from(b)),
  );
}
