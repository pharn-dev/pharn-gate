import { testStem } from "../testFiles.js";
import type { TestBlock } from "../testIndex/types.js";
import { byCodeUnit } from "../text.js";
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

/**
 * A function that writes both stems of a stem rename one way: each whole-part spelling of the old or the new stem
 * becomes the new stem's spelling of the same case (`stemFold`).
 */
export type StemFold = (text: string) => string;

/** The case of a stem spelling: starting lower-case (kebab, camel, snake), Pascal, or upper snake. */
type SpellingCase = "lower" | "pascal" | "upper";

interface Spelling {
  text: string;
  case: SpellingCase;
}

/**
 * The words of a test stem, lower-cased: split at `-`, `_` and `.`, where a lower-case letter or a digit meets an
 * upper-case letter (`cartTotal`), and where an upper-case run meets a capitalized word (`HTMLParser`). Null when the
 * stem holds anything but ASCII letters, digits and those three separators, or does not start with a letter, so the
 * fold never reads a number literal or a stem written with regex or other syntax.
 */
function stemWords(stem: string): string[] | null {
  if (!/^[A-Za-z][A-Za-z0-9._-]*$/.test(stem)) return null;
  return stem
    .split(/[-_.]+/)
    .flatMap((part) => part.split(/(?<=[a-z0-9])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])/))
    .filter((word) => word !== "")
    .map((word) => word.toLowerCase());
}

const capitalized = (word: string): string => word.charAt(0).toUpperCase() + word.slice(1);

/** The five spellings of a stem's words, in this order: kebab, camel, snake, Pascal, upper snake. */
function spellingsOf(words: readonly string[]): Spelling[] {
  const [first = "", ...rest] = words;
  return [
    { text: words.join("-"), case: "lower" },
    { text: first + rest.map(capitalized).join(""), case: "lower" },
    { text: words.join("_"), case: "lower" },
    { text: words.map(capitalized).join(""), case: "pascal" },
    { text: words.join("_").toUpperCase(), case: "upper" },
  ];
}

/** A letter or a digit. */
const WORD_CHARACTER = "[\\p{L}\\p{N}]";
/** A letter that is not upper-case, or a digit: what continues a word part that ends in a lower-case letter. */
const PART_CONTINUES = "[^\\P{L}\\p{Lu}]|\\p{N}";

/**
 * One spelling as a whole part of a word. Before it: a lower-case or upper-snake spelling may not follow a letter or a
 * digit, a Pascal spelling may not follow an upper-case letter (`myCart` holds `Cart`, `XCart` does not). After it: an
 * upper-snake spelling, or one that ends in an upper-case letter, may not be followed by a letter or a digit; any other
 * may not be followed by a digit or a letter that is not upper-case (`cartOf` holds `cart`, `carts` does not).
 */
function spellingPattern(spelling: Spelling): string {
  const before = spelling.case === "pascal" ? "(?<!\\p{Lu})" : `(?<!${WORD_CHARACTER})`;
  const endsUpper = /[A-Z]$/.test(spelling.text);
  const after = spelling.case === "upper" || endsUpper ? `(?!${WORD_CHARACTER})` : `(?!${PART_CONTINUES})`;
  return `${before}${spelling.text}${after}`;
}

/**
 * The fold of a stem rename, for comparing a body before and after it. Each stem gives five spellings of its words
 * (`stemWords`): kebab (`pharn-ci`), camel (`pharnCi`), snake (`pharn_ci`), Pascal (`PharnCi`) and upper snake
 * (`PHARN_CI`). The fold replaces every whole-part occurrence (`spellingPattern`) of any spelling of either stem, the
 * longest first, with the new stem's spelling of its case: a lower-case one with the new camel spelling, a Pascal one
 * with the new Pascal spelling, an upper-snake one with the new upper-snake spelling. A body that only renamed the stem
 * therefore folds to the same text as its old self, whichever of its names kept the old stem. Null when `stemWords`
 * reads no words in either stem. Each spelling holds only ASCII letters, digits, `-` and `_`, so the pattern needs no
 * escaping, and it is at most ten fixed strings: it runs in time linear in the text.
 */
export function stemFold(rename: StemRename): StemFold | null {
  const from = stemWords(rename.from);
  const to = stemWords(rename.to);
  if (from === null || to === null) return null;
  const target = spellingsOf(to);
  const replacement: Record<SpellingCase, string> = {
    lower: (target[1] as Spelling).text,
    pascal: (target[3] as Spelling).text,
    upper: (target[4] as Spelling).text,
  };
  const byText = new Map<string, Spelling>();
  for (const spelling of [...spellingsOf(from), ...target]) {
    if (!byText.has(spelling.text)) byText.set(spelling.text, spelling);
  }
  const longestFirst = [...byText.values()].sort((a, b) => b.text.length - a.text.length || byCodeUnit(a.text, b.text));
  const pattern = new RegExp(longestFirst.map(spellingPattern).join("|"), "gu");
  return (text) => text.replace(pattern, (found) => replacement[(byText.get(found) as Spelling).case]);
}

/**
 * The fold (`stemFold`) of the stem rename between a pair's base and head paths (`stemRenameOf`), or null when the
 * pair keeps its stem. One fold per path pair.
 */
export function stemFolds(): (basePath: string, headPath: string) => StemFold | null {
  const memo = new Map<string, StemFold | null>();
  return (basePath, headPath) => {
    const key = `${basePath}\u0000${headPath}`;
    let fold = memo.get(key);
    if (fold === undefined) {
      const rename = stemRenameOf(basePath, headPath);
      fold = rename === null ? null : stemFold(rename);
      memo.set(key, fold);
    }
    return fold;
  };
}
