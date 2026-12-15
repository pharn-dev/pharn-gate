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
 * becomes one spelling of the new stem (`stemFold`).
 */
export type StemFold = (text: string) => string;

/** Both folds of one stem rename: `body` for a whole test body (`stemFold`), `literal` for a literal's value. */
export interface StemFolds {
  body: StemFold;
  literal: (a: string, b: string) => boolean;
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

/** A letter of an ASCII word in either case, as a pattern (`[cC]`); the literal reading uses no `i` flag. */
const eitherCase = (word: string): string =>
  [...word].map((c) => (/[a-z]/.test(c) ? `[${c}${c.toUpperCase()}]` : escaped(c))).join("");

/**
 * The case class of a stem occurrence in a literal: by its letters, and whether the first is upper-case. An occurrence
 * of a stem of several words written with no run between them, its first word lower-case and each later word
 * capitalized at the stem's own word boundaries (`userProfile` for `user-profile`), is `camel` (`sameReading`).
 */
function letterCaseOf(text: string, words: readonly string[], gaps: readonly string[]): string {
  if (words.length > 1 && gaps.every((gap) => gap === "")) {
    let at = 0;
    const parts = words.map((word, i) => {
      const part = i === words.length - 1 ? text.slice(at) : text.slice(at, at + word.length);
      at += word.length;
      return part;
    });
    const [first, ...rest] = parts;
    if (/^[a-z0-9]+$/.test(first as string) && rest.every((part) => /^[A-Z][a-z0-9]*$/.test(part))) return "camel";
  }
  if (!/[A-Z]/.test(text)) return "lower";
  if (!/[a-z]/.test(text)) return "upper";
  return /^[^a-zA-Z]*[A-Z]/.test(text) ? "capitalized" : "mixed";
}

/**
 * One stem as a pattern for the literal reading: its words in either case, each two joined by a run of `gap` units
 * (a group that matches one separator: a character, or an escape such as `\n`), then a plural (`s` or `es`; `ys` or `ies` for a last word ending in `y`: `keys`, `policies`). Groups: one per gap, then the
 * plural ending. `bounded`: the occurrence may neither follow nor be followed by a letter or a digit.
 */
function literalStemPattern(words: readonly string[], gap: string, bounded: boolean): RegExp {
  const last = words[words.length - 1] as string;
  const ending =
    last.length > 1 && last.endsWith("y")
      ? `${eitherCase(last.slice(0, -1))}([yY][sS]?|[iI][eE][sS])`
      : `${eitherCase(last)}([eE]?[sS])?`;
  // No occurrence starts right after a backslash: the letter of an escape (`\n`, `\t`, `\s`) is never a stem's first
  // letter (`n-gram`), so a match cannot start inside a run of escapes, each value is scanned in linear time, and
  // `"\name"` is not read as the stem `name`.
  const body =
    String.raw`(?<!\\)` + [...words.slice(0, -1).map((word) => `${eitherCase(word)}(${gap}*)`), ending].join("");
  return new RegExp(bounded ? `(?<!${WORD_CHARACTER})${body}(?!${WORD_CHARACTER})` : body, "gu");
}

/** A literal read as the text around each stem occurrence (`texts`, one more than `shapes`) and each one's shape. */
interface LiteralReading {
  texts: string[];
  shapes: { letterCase: string; plural: boolean; gap: string | null }[];
}

/**
 * `value` read for either stem's occurrences: the leftmost first, the longer of the two at one place. An occurrence's
 * shape is its case class (`letterCaseOf`), whether it ends in a plural, and its gap: null for a one-word stem, else
 * the run between its words when every gap is the same, or every run joined.
 */
/** One stem's literal pattern, with the stem's words (`letterCaseOf` splits an occurrence at their lengths). */
interface StemPattern {
  pattern: RegExp;
  words: readonly string[];
}

function readLiteral(value: string, patterns: readonly StemPattern[]): LiteralReading {
  const texts: string[] = [];
  const shapes: LiteralReading["shapes"] = [];
  const next: (RegExpExecArray | null | undefined)[] = patterns.map(() => undefined);
  let at = 0;
  for (;;) {
    let best: RegExpExecArray | null = null;
    let bestWords: readonly string[] = [];
    patterns.forEach(({ pattern, words }, i) => {
      let found = next[i];
      if (found === undefined || (found !== null && found.index < at)) {
        pattern.lastIndex = at;
        found = pattern.exec(value);
        next[i] = found;
      }
      if (
        found !== null &&
        (best === null || found.index < best.index || (found.index === best.index && found[0].length > best[0].length))
      ) {
        best = found;
        bestWords = words;
      }
    });
    const found = best as RegExpExecArray | null;
    if (found === null || found[0] === "") break;
    texts.push(value.slice(at, found.index));
    const groups = found.slice(1);
    const ending = groups[groups.length - 1];
    const gaps = groups.slice(0, -1).map((gap) => gap ?? "");
    shapes.push({
      letterCase: letterCaseOf(found[0], bestWords, gaps),
      plural: ending !== undefined && ending.toLowerCase() !== "y",
      gap: gaps.length === 0 ? null : gaps.every((gap) => gap === gaps[0]) ? (gaps[0] as string) : gaps.join("\u0000"),
    });
    at = found.index + found[0].length;
  }
  texts.push(value.slice(at));
  return { texts, shapes };
}

/**
 * Whether two readings differ only by which stem each occurrence names: the same text around, the same shapes. A
 * `camel` occurrence has the case of a `lower` one only when either is of a one-word stem (`"userProfile"` and
 * `"account"`); between two stems of several words, `"userProfile"` and `"memberprofile"` differ.
 */
function sameReading(a: LiteralReading, b: LiteralReading): boolean {
  if (a.shapes.length === 0 || a.shapes.length !== b.shapes.length) return false;
  if (a.texts.some((text, i) => text !== b.texts[i])) return false;
  const lowerOrCamel = (letterCase: string) => letterCase === "lower" || letterCase === "camel";
  return a.shapes.every((shape, i) => {
    const other = b.shapes[i] as LiteralReading["shapes"][number];
    const oneWord = shape.gap === null || other.gap === null;
    const sameCase =
      shape.letterCase === other.letterCase ||
      (oneWord && lowerOrCamel(shape.letterCase) && lowerOrCamel(other.letterCase));
    if (!sameCase || shape.plural !== other.plural) return false;
    return shape.gap === null || other.gap === null || shape.gap === other.gap;
  });
}

/**
 * One separator between a stem's words in a string literal's value, as written: a space, `.`, `-` or `_`, or the escape
 * `\n` or `\t`.
 */
const STRING_GAP = String.raw`(?:[ ._-]|\\[nt])`;

/** One separator in a regex literal: a space, `-` or `_`, or the escape `\s`, `\t` or `\n`, with an optional `+` or `*`. */
const REGEX_GAP = String.raw`(?:[ _-]|\\[snt][+*]?)`;

/** Whether `outer` holds `inner` as a run of its words (`cart-item` holds `cart`), compared in lower case. */
function holds(outer: readonly string[], inner: readonly string[]): boolean {
  const o = outer.map((word) => word.toLowerCase());
  const i = inner.map((word) => word.toLowerCase());
  if (i.length >= o.length) return false;
  for (let at = 0; at + i.length <= o.length; at++) if (i.every((word, k) => o[at + k] === word)) return true;
  return false;
}

/** The fewest letters a stem needs for the unbounded reading (`viewcart`, `cart2`). */
const MIN_UNBOUNDED_LETTERS = 3;

/**
 * The looser reading of a stem rename, for two values of a string or a regex literal (`s:` or `r:`, as TI07 writes
 * them) that differ: whether they differ only by which stem they name, in prose (`"2 carts"` and `"2 baskets"`,
 * `"Pharn CI"` and `"Pharn Gate"`). Each value is read for occurrences of either stem's words in either case
 * (`readLiteral`), joined by runs of space, `-`, `_` or `.` (in a regex, no `.`) and of the escapes `\n`, `\t` (in a
 * regex also `\s`, each with an optional `+` or `*`), or by none, with an optional plural.
 * The two values are the same when the text around the occurrences is identical and each pair of occurrences has the
 * same shape: the same case class (all lower-case, camelCase, all upper-case, capitalized or other; camelCase and
 * lower-case are one class when either stem has one word), both plural or both not, and the same gap when both stems
 * have more than one word. So `"1 cart"` and `"1 baskets"`, `"Your Cart"` and
 * `"Your BASKET"`, `/pharn-ci/` and `/pharn|gate/` differ. Occurrences are read first as whole words, then, when each
 * stem has at least `MIN_UNBOUNDED_LETTERS` letters, anywhere (`"/shop/viewcart"`, `"cart2"`). When one stem's words
 * hold the other's, the first value (the base's) is also read for the old stem only and the second for the new stem
 * only. Null when either stem is not foldable. Every pattern is fixed words and gap runs whose units (`STRING_GAP`,
 * `REGEX_GAP`) each start with a different character and cannot start a word: each runs in time linear in the text.
 */
export function stemLiteralSame(rename: StemRename): ((a: string, b: string) => boolean) | null {
  const words = wordsOf(rename);
  if (words === null) return null;
  const unbounded = [words.from, words.to].every((list) => list.join("").length >= MIN_UNBOUNDED_LETTERS);
  const patternsFor = (gap: string, bounded: boolean): StemPattern[] =>
    [words.from, words.to].map((list) => ({ pattern: literalStemPattern(list, gap, bounded), words: list }));
  const kinds = {
    s: { bounded: patternsFor(STRING_GAP, true), anywhere: patternsFor(STRING_GAP, false) },
    r: { bounded: patternsFor(REGEX_GAP, true), anywhere: patternsFor(REGEX_GAP, false) },
  };
  // When one stem's words hold the other's (`cart` to `cart-item`), the longer reading can take the wrong stem in a
  // value (`"cart item"` to `"cart item item"`): read the base value for the old stem only and the head for the new.
  const nested = holds(words.from, words.to) || holds(words.to, words.from);
  const directed = (a: string, b: string, patterns: readonly StemPattern[]) =>
    sameReading(readLiteral(a, patterns.slice(0, 1)), readLiteral(b, patterns.slice(1)));
  return (a, b) => {
    const kind = a.slice(0, 2);
    if (kind !== b.slice(0, 2) || (kind !== "s:" && kind !== "r:")) return false;
    const patterns = kinds[kind === "s:" ? "s" : "r"];
    if (sameReading(readLiteral(a, patterns.bounded), readLiteral(b, patterns.bounded))) return true;
    if (unbounded && sameReading(readLiteral(a, patterns.anywhere), readLiteral(b, patterns.anywhere))) return true;
    if (!nested) return false;
    return directed(a, b, patterns.bounded) || (unbounded && directed(a, b, patterns.anywhere));
  };
}

/**
 * Whether a pair's head file is new to it: the diff adds the head file, or renames the pair's own base file to it. A
 * test that moved into a file that existed at base, under its path or renamed from another file, meets that file's
 * own names, which are not renamed copies of the moved test's.
 */
export function headNewToPair(diff: readonly DiffFile[]): (basePath: string, headPath: string) => boolean {
  const added = new Set<string>();
  const renamedFrom = new Map<string, string>();
  for (const file of diff) {
    if (file.status === "added") added.add(file.path);
    else if (file.status === "renamed") renamedFrom.set(file.path, file.oldPath);
  }
  return (basePath, headPath) => added.has(headPath) || renamedFrom.get(headPath) === basePath;
}

/**
 * The folds (`stemFold`, `stemLiteralSame`) of the stem rename between a pair's base and head paths (`stemRenameOf`),
 * or null when the pair keeps its stem, either stem is not foldable, or its head file is not new to it (`isNew`,
 * from `headNewToPair`). One entry per path pair.
 */
export function stemFolds(
  isNew: (basePath: string, headPath: string) => boolean,
): (basePath: string, headPath: string) => StemFolds | null {
  const memo = new Map<string, StemFolds | null>();
  return (basePath, headPath) => {
    if (!isNew(basePath, headPath)) return null;
    const key = `${basePath}\u0000${headPath}`;
    let folds = memo.get(key);
    if (folds === undefined) {
      const rename = stemRenameOf(basePath, headPath);
      const body = rename === null ? null : stemFold(rename);
      const literal = rename === null ? null : stemLiteralSame(rename);
      folds = body === null || literal === null ? null : { body, literal };
      memo.set(key, folds);
    }
    return folds;
  };
}
