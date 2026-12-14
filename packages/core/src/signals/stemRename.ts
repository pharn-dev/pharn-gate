import type { DiffFile } from "../diff/unified.js";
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
 * becomes one spelling of the new stem (`stemFold`, `stemLiteralFold`).
 */
export type StemFold = (text: string) => string;

/** Both folds of one stem rename: `body` for a whole test body (`stemFold`), `literal` for a literal's value. */
export interface StemFolds {
  body: StemFold;
  literal: StemFold;
}

/** The case of a stem spelling: starting lower-case (kebab, camel, snake), Pascal, or upper snake. */
type SpellingCase = "lower" | "pascal" | "upper";

interface Spelling {
  text: string;
  case: SpellingCase;
}

/** The characters a test stem may hold for the folds to read it: ASCII letters, digits, `-`, `_` and `.`. */
const FOLDABLE_STEM = /^[A-Za-z][A-Za-z0-9._-]*$/;

/**
 * The words of a test stem, lower-cased: split at `-`, `_` and `.`, where a lower-case letter or a digit meets an
 * upper-case letter (`cartTotal`), and where an upper-case run meets a capitalized word (`HTMLParser`). Null when the
 * stem is not `FOLDABLE_STEM` (it holds anything but ASCII letters, digits and those three separators, or does not
 * start with a letter), so the folds never read a number literal or a stem written with regex or other syntax.
 */
function stemWords(stem: string): string[] | null {
  if (!FOLDABLE_STEM.test(stem)) return null;
  return stem
    .split(/[-_.]+/)
    .flatMap((part) => part.split(/(?<=[a-z0-9])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])/))
    .filter((word) => word !== "")
    .map((word) => word.toLowerCase());
}

const capitalized = (word: string): string => word.charAt(0).toUpperCase() + word.slice(1);

/** The case of a stem as written: lower-case when it starts lower-case, upper snake when it has no lower-case letter. */
function caseOf(text: string): SpellingCase {
  if (/^[a-z]/.test(text)) return "lower";
  return /[a-z]/.test(text) ? "pascal" : "upper";
}

/**
 * The six spellings of a stem, in this order: kebab, camel, snake, Pascal and upper snake of its words, and the stem as
 * written in the file name (`HTMLParser`, `cart.page`), of the case it starts with. Duplicates are kept here.
 */
function spellingsOf(stem: string, words: readonly string[]): Spelling[] {
  const [first = "", ...rest] = words;
  return [
    { text: words.join("-"), case: "lower" },
    { text: first + rest.map(capitalized).join(""), case: "lower" },
    { text: words.join("_"), case: "lower" },
    { text: words.map(capitalized).join(""), case: "pascal" },
    { text: words.join("_").toUpperCase(), case: "upper" },
    { text: stem, case: caseOf(stem) },
  ];
}

/** `text` as a literal part of a `u`-flag pattern (`SYNTAX`). */
const escaped = (text: string): string => text.replace(SYNTAX, "\\$&");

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
  return `${before}${escaped(spelling.text)}${after}`;
}

/** The two stems of a rename as `FOLDABLE_STEM` words, or null when either is not foldable. */
function wordsOf(rename: StemRename): { from: string[]; to: string[] } | null {
  const from = stemWords(rename.from);
  const to = stemWords(rename.to);
  return from === null || to === null ? null : { from, to };
}

/**
 * The fold of a stem rename, for comparing a test body before and after it. Each stem gives six spellings
 * (`spellingsOf`): kebab (`pharn-ci`), camel (`pharnCi`), snake (`pharn_ci`), Pascal (`PharnCi`), upper snake
 * (`PHARN_CI`) and the stem as written in the file name (`HTMLParser`). The fold replaces every whole-part occurrence
 * (`spellingPattern`) of any spelling of either stem, the longest first, with one spelling of the new stem chosen by the
 * case of the spelling found: a lower-case one (kebab, camel or snake) becomes the new camel spelling, a Pascal one the
 * new Pascal spelling, an upper-snake one the new upper-snake spelling. A body that only renamed the stem therefore
 * folds to the same text as its old self, whichever of its names kept the old stem. Null when either stem is not
 * foldable (`stemWords`). The pattern is at most twelve escaped fixed strings with fixed lookarounds: it runs in time
 * linear in the text.
 */
export function stemFold(rename: StemRename): StemFold | null {
  const words = wordsOf(rename);
  if (words === null) return null;
  const target = spellingsOf(rename.to, words.to);
  const replacement: Record<SpellingCase, string> = {
    lower: (target[1] as Spelling).text,
    pascal: (target[3] as Spelling).text,
    upper: (target[4] as Spelling).text,
  };
  const byText = new Map<string, Spelling>();
  for (const spelling of [...spellingsOf(rename.from, words.from), ...target]) {
    if (!byText.has(spelling.text)) byText.set(spelling.text, spelling);
  }
  const longestFirst = [...byText.values()].sort((a, b) => b.text.length - a.text.length || byCodeUnit(a.text, b.text));
  const pattern = new RegExp(longestFirst.map(spellingPattern).join("|"), "gu");
  return (text) => text.replace(pattern, (found) => replacement[(byText.get(found) as Spelling).case]);
}

/** What a literal fold writes for either stem: a NUL character, which source text does not hold in practice. */
const LITERAL_MARK = "\u0000";

/**
 * The looser fold of a stem rename, for the value of a string or regex literal (prose: `"# Pharn CI"`, `"2 carts"`).
 * It replaces every occurrence of either stem's words, in any case, with any run of characters that are neither letters
 * nor digits between two words, or none (`Pharn CI`, `PHARNCI`, `PHARN-CI`), and an optional plural `s` or `es` after the last, that
 * neither follows nor is followed by a letter or a digit, with the same mark, the longest first. Null when either stem
 * is not foldable. Each word is a fixed string and a gap holds no letter or digit, so a match attempt that starts at a
 * word scans at most to the next letter or digit: it runs in time linear in the text.
 */
export function stemLiteralFold(rename: StemRename): StemFold | null {
  const words = wordsOf(rename);
  if (words === null) return null;
  const phrase = (list: readonly string[]) => list.map(escaped).join("[^\\p{L}\\p{N}]*");
  const phrases = [words.from, words.to]
    .map(phrase)
    .sort((a, b) => b.length - a.length || byCodeUnit(a, b))
    .map((text) => `(?<!${WORD_CHARACTER})${text}(?:e?s)?(?!${WORD_CHARACTER})`);
  const pattern = new RegExp(phrases.join("|"), "giu");
  return (text) => text.replace(pattern, LITERAL_MARK);
}

/** The paths the diff shows as new at head: an added file, or the new path of a renamed one. */
export function pathsNewAtHead(diff: readonly DiffFile[]): Set<string> {
  return new Set(diff.filter((file) => file.status === "added" || file.status === "renamed").map((file) => file.path));
}

/**
 * The folds (`stemFold`, `stemLiteralFold`) of the stem rename between a pair's base and head paths (`stemRenameOf`),
 * or null when the pair keeps its stem, either stem is not foldable, or the head path is not in `newAtHead`
 * (`pathsNewAtHead`): a test that moved into a file that already existed meets that file's own names, which are not
 * renamed copies of its old file's, so it is not folded. One entry per path pair.
 */
export function stemFolds(newAtHead: ReadonlySet<string>): (basePath: string, headPath: string) => StemFolds | null {
  const memo = new Map<string, StemFolds | null>();
  return (basePath, headPath) => {
    if (!newAtHead.has(headPath)) return null;
    const key = `${basePath}\u0000${headPath}`;
    let folds = memo.get(key);
    if (folds === undefined) {
      const rename = stemRenameOf(basePath, headPath);
      const body = rename === null ? null : stemFold(rename);
      const literal = rename === null ? null : stemLiteralFold(rename);
      folds = body === null || literal === null ? null : { body, literal };
      memo.set(key, folds);
    }
    return folds;
  };
}
