import { BINARY_CHANGES_DETAIL } from "../binaryDetails.js";
import { parseConfig, parseExcludePattern } from "../config.js";
import type { DiffFile, DiffLineText } from "../diff/unified.js";
import { configRepoPath } from "../gateInputs.js";
import type { TestIntegritySignal } from "../report.js";
import { byCodeUnit, cutCodeUnits } from "../text.js";
import { flowItems, indentOf, keyValue, listItem, scalarText } from "./yamlLines.js";

export interface TI14Options {
  /** The `configPath` the check was given; absent means `.pharn/ci.yml`. */
  configPath?: string | undefined;
  repoRoot?: string | undefined;
  /** The exclusion patterns the check was given, from every source. */
  exclude: readonly string[];
  /** The effective mode; the block rules take it as their severity. */
  mode: "block" | "warn";
  /**
   * The `coverage.exclude` lists of the config's copy at the merge base (`base`, `[]` for a config the change adds) and
   * of the copy the change leaves (`head`). Absent when either is not known, then only the diff lines decide.
   */
  copies?: { base: readonly string[]; head: readonly string[] } | undefined;
  /**
   * The config's committed text at the merge base and at HEAD (CORE-426), `null` for a revision that has no entry at the
   * path. When both are given and parse, they decide the threshold and exclusion findings; otherwise the diff lines do.
   * Unlike `copies` (the exclusion list of the working tree's copy), the head side is HEAD's committed copy.
   */
  committed?: { base: string | null; head: string | null } | undefined;
}

/** What a committed copy says: its `coverage.threshold` (absent when it has none) and its `coverage.exclude` patterns. */
interface ParsedCopy {
  threshold: number | undefined;
  exclude: readonly string[];
}

/** A copy's threshold and exclusions; a missing copy (`null`) is an empty config; null when the text does not parse. */
function parsedCopy(text: string | null): ParsedCopy | null {
  if (text === null) return { threshold: undefined, exclude: [] };
  try {
    const coverage = parseConfig(text).coverage;
    return { threshold: coverage?.threshold, exclude: coverage?.exclude ?? [] };
  } catch {
    return null;
  }
}

/** The longest threshold a TI14 detail quotes as written. */
const MAX_SHOWN_THRESHOLD = 40;

/**
 * A threshold as a TI14 detail shows it: as written when it is at most 40 characters; otherwise the number the config
 * reads, in plain decimal form, when that fits; otherwise the written value cut to 40 with `…`. A plain number can be
 * written with hundreds of digits (`70.000…0`), which would take the detail past the schema's 300 characters (CORE-1257).
 */
function shownThreshold(written: string): string {
  if (written.length <= MAX_SHOWN_THRESHOLD) return written;
  const n = Number(written);
  const plain = Number.isFinite(n) ? plainDecimal(n) : "";
  return plain !== "" && plain.length <= MAX_SHOWN_THRESHOLD ? plain : cutCodeUnits(written, MAX_SHOWN_THRESHOLD);
}

/**
 * A number in plain decimal form, never JavaScript's exponent form (`1e-7` is `0.0000001`). It is the shortest decimal
 * that reads back as the same number, so trailing zeros are dropped and a value with more than about 17 significant digits
 * is written rounded.
 */
function plainDecimal(n: number): string {
  const text = String(n);
  const match = /^(-?)(\d)(?:\.(\d+))?e([+-]\d+)$/.exec(text);
  if (match === null) return text;
  const digits = `${match[2]}${match[3] ?? ""}`;
  const exponent = Number(match[4]);
  const sign = match[1] ?? "";
  if (exponent < 0) return `${sign}0.${"0".repeat(-exponent - 1)}${digits}`;
  const integerLength = exponent + 1;
  return digits.length <= integerLength
    ? `${sign}${digits}${"0".repeat(integerLength - digits.length)}`
    : `${sign}${digits.slice(0, integerLength)}.${digits.slice(integerLength)}`;
}

/**
 * A threshold written as a plain decimal number: the form `parseThreshold` accepts from the config text, with any
 * number of decimals. No overlapping quantifiers, so it is linear on a long run of digits.
 */
const PLAIN_NUMBER = /^\d+(?:\.\d+)?$/;

/** A pattern in the form the exclusion list compares it in: normalized when valid, as written otherwise. */
function normalizedPattern(item: string): string {
  try {
    return parseExcludePattern(item);
  } catch {
    return item;
  }
}

/**
 * The plain number of a `threshold:` line, null when the line is another key, "" when its value is not a plain number.
 * The key and the value are read as the config reads them: either may be quoted, and a quoted value is decoded.
 */
function thresholdOf(text: string): string | null {
  const kv = keyValue(text);
  if (kv === null || kv.key !== "threshold") return null;
  const value = scalarText(kv.value);
  return PLAIN_NUMBER.test(value) ? value : "";
}

interface Candidate {
  value: string;
  line: number;
  /** Whether an `exclude:` key owns it (a flow list, or block items after an added key), not a known pattern alone. */
  owned: boolean;
}

/**
 * The exclusion patterns the added lines of this file introduce, in file order. An item is read as the config reads it
 * (`scalarText`: a double-quoted item decoded), so `"gen/\u002a\u002a"` and `gen/**` are one pattern.
 */
function addedExclusions(hunks: ReadonlyArray<{ added: DiffLineText[] }>, known: ReadonlySet<string>): Candidate[] {
  const found: Candidate[] = [];
  for (const hunk of hunks) {
    let owner: { indent: number } | null = null;
    let previous = -1;
    for (const entry of hunk.added) {
      const consecutive = entry.line === previous + 1;
      previous = entry.line;
      const kv = keyValue(entry.text);
      const item = kv === null ? listItem(entry.text, scalarText) : null;
      if (kv !== null) {
        owner = null;
        if (kv.key !== "exclude") continue;
        const flow = flowItems(kv.value, scalarText);
        if (flow !== null) for (const value of flow) found.push({ value, line: entry.line, owned: true });
        else if (kv.value === "") owner = { indent: kv.indent };
      } else if (item !== null) {
        if (owner !== null && consecutive && indentOf(entry.text) >= owner.indent) {
          found.push({ value: item, line: entry.line, owned: true });
        } else if (known.has(normalizedPattern(item))) {
          // A bare list item cannot be tied to its key without context lines; the patterns the check was given say
          // which items are exclusions.
          found.push({ value: item, line: entry.line, owned: false });
          owner = null;
        }
      } else {
        owner = null;
      }
    }
  }
  return found;
}

/**
 * The exclusion-shaped values the removed lines of this file held: list items and `exclude: [..]` items, read as the
 * config reads them (a double-quoted item decoded), as the added ones are.
 */
function removedValues(hunks: ReadonlyArray<{ removed: DiffLineText[] }>): Set<string> {
  const values = new Set<string>();
  for (const hunk of hunks) {
    for (const entry of hunk.removed) {
      const kv = keyValue(entry.text);
      if (kv !== null) {
        const flow = kv.key === "exclude" ? flowItems(kv.value, scalarText) : null;
        if (flow !== null) for (const value of flow) values.add(normalizedPattern(value));
        continue;
      }
      const item = listItem(entry.text, scalarText);
      if (item !== null) values.add(normalizedPattern(item));
    }
  }
  return values;
}

const EXCLUSION_ADDED_DETAIL =
  "A coverage exclusion was added to the check config, so changed files it matches leave diff coverage.";

/** Whether the head list holds a pattern (normalized) that the base list does not. */
function widened(copies: { base: readonly string[]; head: readonly string[] }): boolean {
  const base = new Set(copies.base.map(normalizedPattern));
  return copies.head.some((item) => !base.has(normalizedPattern(item)));
}

/** The line of the first added `exclude:` key, else of the first added line, else null (no added line kept). */
function firstExcludeLine(hunks: ReadonlyArray<{ added: DiffLineText[] }>): number | null {
  let first: number | null = null;
  for (const hunk of hunks) {
    for (const entry of hunk.added) {
      if (keyValue(entry.text)?.key === "exclude") return entry.line;
      first ??= entry.line;
    }
  }
  return first;
}

/** The line of the last `threshold:` key in these lines, whether its value was read or the line was cut; null when none. */
function lastThresholdKeyLine(lines: readonly DiffLineText[]): number | null {
  let found: number | null = null;
  for (const entry of lines) if (keyValue(entry.text)?.key === "threshold") found = entry.line;
  return found;
}

/** The line of the last `threshold:` key in a copy's text, as a diff that deletes the copy shows it; null when none. */
function copyThresholdLine(text: string | null): number | null {
  if (text === null) return null;
  return lastThresholdKeyLine(text.split("\n").map((line, index) => ({ line: index + 1, text: line })));
}

/**
 * TI14, the diff-coverage exclusions widened or the threshold lowered in the Pharn Guard config in use. When
 * `options.committed` gives the config's committed text at the merge base and at HEAD and both parse (CORE-426), the two
 * parsed copies decide: a threshold the head copy lowers or drops, and a `coverage.exclude` pattern only the head copy has
 * (normalized), are the findings, whatever the length or the form of the lines that wrote them. The diff lines then only
 * say where a finding sits, and a finding the diff lines give that the copies do not (a lowered or removed threshold, a
 * pattern added under an `exclude:` key) is kept too: the copies never drop one. A config renamed off the path with
 * nothing in its place is compared with no head copy, as a deleted one. Without them (no copies given, one that does not
 * parse, a config renamed onto the path or renamed off it while another file takes its place) the diff lines decide, as
 * below.
 *
 * It reads the added and removed lines of that file and, when `options.copies` is given, the `coverage.exclude` lists of
 * the config's two copies. A `threshold:` line removed with a smaller one added, with one whose value it
 * cannot read as a plain number, or with none added (a deleted or renamed-away config included), is one finding; an exclusion pattern the base did not have (an
 * `exclude: [..]` flow list, block items after an added `exclude:` key, or an added list item that is one of the
 * patterns the check was given) is another. Both take the effective mode as their severity. One signal per rule, on its
 * first matching line; the detail is a fixed sentence plus, for the threshold, the two numbers.
 *
 * The comparison of the two copies (CORE-406) finds an exclusion whatever the length of its line, because it does not
 * depend on the kept-line cap: when the head list holds a pattern the base list lacks, and the diff lines found none,
 * it is the one exclusion finding. There is at most one exclusion finding per config, the diff-line one when both fire.
 *
 * A config that git shows as binary (a `-diff` or `binary` attribute, or non-text content; CORE-50) and that the change
 * modifies, renames or deletes has no line to read: it is one signal at the mode's severity, at the config's own path,
 * with line null and a fixed sentence. An added binary config gives nothing: a text diff of an added config can never
 * give a finding here either (there is no base threshold or exclusion list to compare).
 */
export function detectTI14(diff: readonly DiffFile[], options: TI14Options): TestIntegritySignal[] {
  const config = configRepoPath(options.configPath, options.repoRoot);
  if (config === null) return [];
  const known = new Set(options.exclude.map(normalizedPattern));
  const signals: TestIntegritySignal[] = [];

  // The committed copies decide only when both are given and parse, no file is renamed onto the config path, and a config
  // renamed off the path leaves nothing in its place (its head copy is then no entry, as for a deleted config). A file
  // renamed onto the path, or another file at the path beside a config renamed away, is not the base copy's successor:
  // then `copies` is null and the diff lines decide, unchanged.
  const renamedOnto = diff.some((f) => f.status === "renamed" && f.path === config && f.oldPath !== config);
  const renamedOff = diff.some((f) => f.status === "renamed" && f.oldPath === config && f.path !== config);
  const replaced = diff.some((f) => f.path === config && f.status !== "deleted");
  const committed = renamedOnto || (renamedOff && replaced) ? undefined : options.committed;
  const baseCopy = committed === undefined ? null : parsedCopy(committed.base);
  const headCopy = committed === undefined ? null : parsedCopy(committed.head);
  const copies = baseCopy !== null && headCopy !== null ? { base: baseCopy, head: headCopy } : null;

  for (const file of diff) {
    if (file.path !== config && file.oldPath !== config) continue;
    const path = file.path === config ? file.path : file.oldPath;
    if (file.binary === true) {
      if (file.status !== "added") {
        signals.push({ id: "TI14", severity: options.mode, path, line: null, detail: BINARY_CHANGES_DETAIL });
      }
      continue;
    }
    if (file.hunks === undefined) continue;

    const removedNumbers: Array<{ value: string; line: number }> = [];
    const addedNumbers: Array<{ value: string; line: number }> = [];
    // The last added `threshold:` line, read or not: the config keeps the last value it reads.
    let lastAdded: { value: string; line: number } | undefined;
    let addedThresholdLine = false;
    for (const hunk of file.hunks) {
      for (const entry of hunk.removed) {
        const value = thresholdOf(entry.text);
        if (value !== null && value !== "") removedNumbers.push({ value, line: entry.line });
      }
      for (const entry of hunk.added) {
        const value = thresholdOf(entry.text);
        if (value === null) continue;
        addedThresholdLine = true;
        lastAdded = { value, line: entry.line };
        if (value !== "") addedNumbers.push({ value, line: entry.line });
      }
    }
    const before = removedNumbers[removedNumbers.length - 1];
    const after = addedNumbers[addedNumbers.length - 1];
    // The threshold finding the diff lines give, and which rule gave it.
    let lineFinding: { signal: TestIntegritySignal; rule: "lowered" | "removed" | "cannot-compare" } | undefined;
    if (before !== undefined && after !== undefined && Number(after.value) < Number(before.value)) {
      lineFinding = {
        rule: "lowered",
        signal: {
          id: "TI14",
          severity: options.mode,
          path,
          line: after.line,
          detail: `Coverage threshold lowered from ${shownThreshold(before.value)} to ${shownThreshold(after.value)}.`,
        },
      };
    } else if (before !== undefined && lastAdded !== undefined && lastAdded.value === "") {
      // A threshold replaced by a value this line reader cannot compare (cut at the kept-line cap, an empty value, a
      // form it does not read) fails closed: the config may still read it as a lower number.
      lineFinding = {
        rule: "cannot-compare",
        signal: {
          id: "TI14",
          severity: options.mode,
          path,
          line: lastAdded.line,
          detail: `Coverage threshold changed from ${shownThreshold(before.value)} to a value this check cannot compare.`,
        },
      };
    } else if (before !== undefined && !addedThresholdLine) {
      lineFinding = {
        rule: "removed",
        signal: {
          id: "TI14",
          severity: options.mode,
          path,
          line: before.line,
          detail: `Coverage threshold removed (it was ${shownThreshold(before.value)}).`,
        },
      };
    }

    const removed = removedValues(file.hunks);
    const fresh = addedExclusions(file.hunks, known).find(
      (candidate) => !removed.has(normalizedPattern(candidate.value)),
    );
    // At most one exclusion finding per config: the diff-line one, else the one the comparison of the two copies gives.
    // Only the entry at the config path is the head copy the comparison reads; a config renamed away is not.
    const lineExclusion =
      fresh !== undefined
        ? fresh.line
        : file.path === config && options.copies !== undefined && widened(options.copies)
          ? firstExcludeLine(file.hunks)
          : undefined;

    if (copies === null) {
      if (lineFinding !== undefined) signals.push(lineFinding.signal);
      if (lineExclusion !== undefined) {
        signals.push({
          id: "TI14",
          severity: options.mode,
          path,
          line: lineExclusion,
          detail: EXCLUSION_ADDED_DETAIL,
        });
      }
      continue;
    }

    // The committed copies decide. The diff lines only say where a finding sits, and today's finding is kept as it is
    // whenever it says what the copies say.
    const thresholdStart = signals.length;
    const base = copies.base.threshold;
    const head = copies.head.threshold;
    const read = (entry: { value: string } | undefined, n: number): string =>
      shownThreshold(entry !== undefined && Number(entry.value) === n ? entry.value : plainDecimal(n));
    if (base !== undefined && head !== undefined && head < base) {
      if (
        lineFinding?.rule === "lowered" &&
        before !== undefined &&
        after !== undefined &&
        Number(before.value) === base &&
        Number(after.value) === head
      ) {
        signals.push(lineFinding.signal);
      } else {
        const readAfter = after !== undefined && Number(after.value) === head;
        signals.push({
          id: "TI14",
          severity: options.mode,
          path,
          line: readAfter ? after.line : (lastAdded?.line ?? null),
          detail: `Coverage threshold lowered from ${read(before, base)} to ${read(after, head)}.`,
        });
      }
    } else if (base !== undefined && head === undefined) {
      if (lineFinding?.rule === "removed" && before !== undefined && Number(before.value) === base) {
        signals.push(lineFinding.signal);
      } else {
        const readBefore = before !== undefined && Number(before.value) === base;
        const removedLines = file.hunks.flatMap((hunk) => hunk.removed);
        signals.push({
          id: "TI14",
          severity: options.mode,
          path,
          // A config renamed away with no edit to its threshold shows no removed line: the line it had at the merge base.
          line: readBefore
            ? before.line
            : (lastThresholdKeyLine(removedLines) ??
              (file.path === config ? null : copyThresholdLine(committed?.base ?? null))),
          detail: `Coverage threshold removed (it was ${read(before, base)}).`,
        });
      }
    }

    // The union: a lowered or removed threshold the diff lines read that the copies do not give (copies that do not match
    // the diff) is kept. A threshold the line reader cannot compare is not: the copies settle it.
    if (signals.length === thresholdStart && (lineFinding?.rule === "lowered" || lineFinding?.rule === "removed")) {
      signals.push(lineFinding.signal);
    }

    const baseSet = new Set(copies.base.exclude.map(normalizedPattern));
    const newPatterns = new Set(copies.head.exclude.map(normalizedPattern).filter((item) => !baseSet.has(item)));
    if (newPatterns.size === 0) {
      // The union again: a pattern the diff lines add under an `exclude:` key that the copies do not show is kept. A bare
      // list item that only a known pattern makes an exclusion (a `coverage.file` item, say) is not: the copies settle it.
      const owned = addedExclusions(file.hunks, known).find(
        (candidate) => candidate.owned && !removed.has(normalizedPattern(candidate.value)),
      );
      if (owned !== undefined) {
        signals.push({ id: "TI14", severity: options.mode, path, line: owned.line, detail: EXCLUSION_ADDED_DETAIL });
      }
      continue;
    }
    const added = addedExclusions(file.hunks, newPatterns).find(
      (candidate) =>
        newPatterns.has(normalizedPattern(candidate.value)) && !removed.has(normalizedPattern(candidate.value)),
    );
    const exclusionLine =
      fresh !== undefined && newPatterns.has(normalizedPattern(fresh.value))
        ? fresh.line
        : (added?.line ?? firstExcludeLine(file.hunks));
    signals.push({ id: "TI14", severity: options.mode, path, line: exclusionLine, detail: EXCLUSION_ADDED_DETAIL });
  }
  return signals.sort((a, b) => byCodeUnit(a.path, b.path) || (a.line ?? 0) - (b.line ?? 0));
}
