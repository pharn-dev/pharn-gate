/**
 * The base a run diffs against when `--base` is not given (CORE-418): `origin/main` first, then `origin/master`, `main`
 * and `master`. Each one is asked of the local repository only, with the arguments `runRevisions` itself uses, so
 * nothing is fetched and a ref that resolves here resolves the same commit as `--base <ref>` would.
 */

/**
 * The `git rev-parse` call that resolves `ref` to a commit, with the arguments `runRevisions` itself uses, so its output
 * can stand in for that call: for each default base here, and for a `--base` the caller names (main.ts).
 */
export const commitProbe = (ref: string): string[] => [
  "rev-parse",
  "--verify",
  "--quiet",
  "--end-of-options",
  `${ref}^{commit}`,
];

/** The default bases, in the order they are tried. */
export const DEFAULT_BASES = ["origin/main", "origin/master", "main", "master"] as const;

/**
 * The first of `DEFAULT_BASES` that git resolves to a commit, with the output of that call (which `runRevisions` takes as
 * its `printedBase`), or `null` when none does. A failed call, whatever the cause, moves on to the next ref.
 */
export async function findDefaultBase(
  git: (args: string[]) => Promise<string>,
): Promise<{ ref: string; printed: string } | null> {
  for (const ref of DEFAULT_BASES) {
    try {
      const printed = await git(commitProbe(ref));
      return { ref, printed };
    } catch {
      // This ref does not resolve; try the next one.
    }
  }
  return null;
}

/** The message of the run that has no `--base` and none of the default bases resolves. */
export function noDefaultBaseMessage(): string {
  return `no base to diff against: none of ${DEFAULT_BASES[0]}, ${DEFAULT_BASES[1]}, ${DEFAULT_BASES[2]} or ${DEFAULT_BASES[3]} resolves to a commit in this repository; fetch the base branch, or pass --base <branch>`;
}

/** The stderr line naming the base a run took in place of `origin/main`. */
export function fallbackLine(ref: string): string {
  return `base: ${ref} (origin/main not found)`;
}
