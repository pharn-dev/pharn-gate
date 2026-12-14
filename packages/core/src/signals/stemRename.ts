import { testStem } from "../testFiles.js";
import type { TestBlock } from "../testIndex/types.js";
import { containsAtLeast, HALF, jaccardAtLeast, MAX_SIMILARITY_PROBES, THREE_QUARTERS } from "./bodyTokens.js";
import type { Answer, FreshTest, TokensOf } from "./sameGroupRules.js";
import { fullTestName } from "./testName.js";
import { assertionChains, holdsEveryChain } from "./testSubjects.js";

/** The test stem (`testStem`) a renamed test file had at the merge base, and the one it has at HEAD. */
export interface StemRename {
  from: string;
  to: string;
}

/**
 * The stem rename of a compared test file: set only when the diff renames the file (its base path is not its head path)
 * and its test stem changes with it, both stems non-empty. `src/cart.test.ts` to `src/basket.test.ts` gives `cart` to
 * `basket`; a file moved to another directory under the same name gives null.
 */
export function stemRenameOf(basePath: string, headPath: string): StemRename | null {
  if (basePath === headPath) return null;
  const from = testStem(basePath);
  const to = testStem(headPath);
  if (from === "" || to === "" || from === to) return null;
  return { from, to };
}

/** The characters of a regular expression that `stemPattern` escapes: the syntax characters of a `u`-flag pattern. */
const SYNTAX = /[\\^$.*+?()[\]{}|/]/g;

/**
 * The old stem as a whole word: the exact stem, case-sensitive, not preceded or followed by a letter or a digit. The
 * stem is escaped, so the pattern matches it literally and in linear time.
 */
function stemPattern(stem: string): RegExp {
  return new RegExp(`(?<![\\p{L}\\p{N}])${stem.replace(SYNTAX, "\\$&")}(?![\\p{L}\\p{N}])`, "gu");
}

/**
 * The full name a test would have if the file's stem rename were applied to each of its names (its enclosing blocks'
 * and its own), or null when no name holds the old stem as a whole word.
 */
function renamedFullName(block: TestBlock, pattern: RegExp, to: string): string | null {
  let changed = false;
  const names = block.path.map((name) => {
    const renamed = name.replace(pattern, () => to);
    if (renamed !== name) changed = true;
    return renamed;
  });
  return changed ? fullTestName({ ...block, path: names }) : null;
}

/**
 * The body evidence R4 needs: the rename-in-place thresholds (a body-token Jaccard of at least 1/2, and a new body that
 * holds at least 3/4 of the old body's distinct tokens), and a new body that holds every assertion chain the old one
 * held. The chains are computed only when the tokens pass.
 */
function holdsRenamedBody(before: TestBlock, after: TestBlock, tokensOf: TokensOf): boolean {
  const old = tokensOf(before);
  const fresh = tokensOf(after);
  return (
    jaccardAtLeast(old, fresh, HALF) &&
    containsAtLeast(old, fresh, THREE_QUARTERS) &&
    holdsEveryChain(assertionChains(before), assertionChains(after))
  );
}

/**
 * R4, the renamed stem: in a test file the diff renames, a test whose names carry the file's stem keeps its place when
 * they now carry the new stem. A candidate with a static name answers to a new-at-head test of the same file when its
 * full name, with each whole-word occurrence of the old stem in its names replaced by the new stem, is the new test's
 * full name and changed (the old stem was in it), and the bodies pass `holdsRenamedBody`. Of the not-yet-paired new
 * tests of that full name, the first of the first 256 (line order) whose body passes is taken. A new test answers at
 * most one candidate. Both lists must be in line order.
 *
 * The name only says where to look; the body evidence clears the candidate. A test removed from the renamed file has
 * no new test of its renamed name and is still reported.
 */
export function stemRenames<F extends FreshTest>(
  candidates: readonly TestBlock[],
  fresh: readonly F[],
  rename: StemRename,
  tokensOf: TokensOf,
): Array<Answer<F>> {
  const byName = new Map<string, F[]>();
  for (const entry of fresh) {
    if (entry.used || entry.block.nameDynamic) continue;
    const name = fullTestName(entry.block);
    const list = byName.get(name);
    if (list === undefined) byName.set(name, [entry]);
    else list.push(entry);
  }
  if (byName.size === 0) return [];
  const pattern = stemPattern(rename.from);
  const taken = new Set<F>();
  const answers: Array<Answer<F>> = [];
  for (const candidate of candidates) {
    if (candidate.nameDynamic) continue;
    const name = renamedFullName(candidate, pattern, rename.to);
    if (name === null) continue;
    const sameName = byName.get(name);
    if (sameName === undefined) continue;
    const scan = Math.min(sameName.length, MAX_SIMILARITY_PROBES);
    for (let at = 0; at < scan; at++) {
      const entry = sameName[at] as F;
      if (!taken.has(entry) && holdsRenamedBody(candidate, entry.block, tokensOf)) {
        taken.add(entry);
        answers.push({ candidate, fresh: entry });
        break;
      }
    }
  }
  return answers;
}
