/**
 * The characters untrusted text must not carry into `report.json` or the comment, as inclusive code-unit ranges: the
 * control characters (U+0000 to U+001F, U+007F to U+009F), the zero-width and directional marks (U+200B to U+200F),
 * the line and paragraph separators and the bidirectional embeddings and overrides (U+2028 to U+202E), the
 * bidirectional isolates (U+2066 to U+2069) and the byte order mark (U+FEFF). Each is a single UTF-16 code unit.
 */
const UNSAFE_RANGES: readonly (readonly [number, number])[] = [
  [0x0000, 0x001f],
  [0x007f, 0x009f],
  [0x200b, 0x200f],
  [0x2028, 0x202e],
  [0x2066, 0x2069],
  [0xfeff, 0xfeff],
];

const unicodeEscape = (code: number) => `\\u${code.toString(16).padStart(4, "0")}`;
const classPart = ([from, to]: readonly [number, number]) =>
  from === to ? unicodeEscape(from) : `${unicodeEscape(from)}-${unicodeEscape(to)}`;

/** One character class of every range above, global. */
const UNSAFE_PATTERN = new RegExp(`[${UNSAFE_RANGES.map(classPart).join("")}]`, "g");

/** True when the UTF-16 code unit `code` is a control, invisible or bidirectional character (see `UNSAFE_RANGES`). */
export function isUnsafeCode(code: number): boolean {
  return UNSAFE_RANGES.some(([from, to]) => code >= from && code <= to);
}

/** True when the text holds a control, invisible or bidirectional character. */
export function hasUnsafeChar(text: string): boolean {
  for (let i = 0; i < text.length; i++) if (isUnsafeCode(text.charCodeAt(i))) return true;
  return false;
}

/** The text with each control, invisible or bidirectional character replaced by `replacement`. */
export function replaceUnsafeChars(text: string, replacement: string): string {
  return text.replace(UNSAFE_PATTERN, replacement);
}

/**
 * One job-log line that cannot carry a GitHub Actions workflow command, for a sink such as `core.info` or the CLI's
 * stderr, whose text the runner reads line by line and scans for commands.
 *
 * - Every control, invisible or bidirectional character (`UNSAFE_RANGES`, newlines and carriage returns included) is
 *   replaced by U+FFFD, so the text stays one line and a file name in it stays recognisable.
 * - Every `##[` becomes `##\[`: the runner honours the older command spelling `##[command]data` anywhere in a line.
 * - A line whose first non-whitespace characters are `::` gets a `\` before them: the runner honours `::command::data`
 *   when the line starts with `::` after its leading whitespace.
 *
 * Idempotent: an escaped line comes back unchanged.
 */
export function escapeLogLine(text: string): string {
  const line = replaceUnsafeChars(text, "�").replaceAll("##[", "##\\[");
  const lead = line.length - line.trimStart().length;
  return line.startsWith("::", lead) ? `${line.slice(0, lead)}\\${line.slice(lead)}` : line;
}

/**
 * Text of one or more lines for a job-log sink: split at each `\n` (a `\r\n` counts as one), each line escaped with
 * `escapeLogLine`, joined with `\n`. A lone `\r` is replaced, so it cannot start a line the runner reads apart.
 */
export function escapeLogText(text: string): string {
  return text.split(/\r?\n/).map(escapeLogLine).join("\n");
}

/**
 * Orders two strings by UTF-16 code unit, the order `Array.prototype.sort` uses without a comparator, as a three-way
 * comparator for `sort`. Never locale-aware, so the order is the same on every machine.
 */
export function byCodeUnit(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** True when the UTF-16 code unit `code` is a high (leading) surrogate. */
function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

/**
 * The text cut to at most `limit` UTF-16 code units, never inside a surrogate pair. Text that already fits (length at
 * most `limit`) comes back as it is.
 *
 * By default a cut text ends with `…` and the `…` counts inside the limit: the kept text is at most `limit - 1` units,
 * one fewer when the cut would split a pair, so the result is at most `limit` units. With `{ marker: false }` there is
 * no `…`: the kept text is at most `limit` units, one fewer when the cut would split a pair.
 *
 * `limit` is clamped to 0 when negative. A limit of 0 keeps nothing: the cut text is `…` (one unit, the one case where
 * the result is longer than the limit) with the marker, and the empty string without it.
 */
export function cutCodeUnits(text: string, limit: number, options: { marker?: boolean } = {}): string {
  const max = Math.max(0, limit);
  if (text.length <= max) return text;
  const marker = options.marker ?? true;
  let end = marker ? Math.max(0, max - 1) : max;
  if (end > 0 && isHighSurrogate(text.charCodeAt(end - 1))) end--;
  return marker ? `${text.slice(0, end)}…` : text.slice(0, end);
}

/** The number of bytes of the text's UTF-8 encoding. A lone surrogate counts as three bytes (U+FFFD), a pair as four. */
export function utf8ByteLength(text: string): number {
  let bytes = 0;
  const n = text.length;
  for (let i = 0; i < n; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x80) {
      bytes += 1;
    } else if (code < 0x800) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < n) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        i++;
      } else {
        bytes += 3;
      }
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

/** The `maxLength` of every finding `detail` in schema/report.v2.json, in the schema's characters (code points). */
export const MAX_DETAIL_CHARS = 300;

/**
 * The number of characters the schema's `maxLength` counts: Unicode code points, so a surrogate pair is one and a lone
 * surrogate is one (as Ajv's `ucs2length` counts them).
 */
export function codePointCount(text: string): number {
  let count = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (isHighSurrogate(code) && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) i++;
    }
    count++;
  }
  return count;
}

/**
 * Like `cutCodeUnits`, but counting code points as the schema's `maxLength` does: the text cut to at most `limit` code
 * points, never inside a surrogate pair. By default a cut text ends with `…`, counted inside the limit; with
 * `{ marker: false }` there is none. Text that fits comes back as it is. A limit of 0 or less keeps nothing: the cut
 * text is `…` with the marker, the empty string without it.
 */
export function cutCodePoints(text: string, limit: number, options: { marker?: boolean } = {}): string {
  const max = Math.max(0, limit);
  if (text.length <= max || codePointCount(text) <= max) return text;
  const marker = options.marker ?? true;
  const keep = marker ? Math.max(0, max - 1) : max;
  const kept = Array.from(text).slice(0, keep).join("");
  return marker ? `${kept}…` : kept;
}

/**
 * A repo path shown in at most `limit` code points, counted as the schema's `maxLength` counts them. A path that fits
 * comes back as it is. A longer one keeps its end: `…`, then as many of its last segments as fit, each whole with the
 * `/` before it (`…/a/b/package-lock.json`), so it names the file and the directories nearest it and never shows half a
 * directory name; it can be a few code points short of the limit. For a D04 lockfile the start it drops is the start of
 * the manifest path the finding shows in full. When not even `…/` and the last segment fit, or the path has no `/`, it
 * keeps half the room from each end around a `…`, exactly `limit` code points. Never splits a surrogate pair; empty for
 * a limit below 1.
 */
export function elidePath(path: string, limit: number): string {
  if (limit < 1) return "";
  const chars = Array.from(path);
  if (chars.length <= limit) return path;
  const segments = path.split("/");
  let tail = "";
  let size = 1; // the `…`
  for (let i = segments.length - 1; i > 0; i--) {
    const segment = segments[i] as string;
    const next = size + 1 + codePointCount(segment);
    if (next > limit) break;
    size = next;
    tail = `/${segment}${tail}`;
  }
  if (tail !== "") return `…${tail}`;
  const room = limit - 1;
  const end = Math.floor(room / 2);
  return `${chars.slice(0, room - end).join("")}…${end === 0 ? "" : chars.slice(chars.length - end).join("")}`;
}

/**
 * A finding detail made of fixed words around one repo path, within `max` code points (300 by default, the schema's
 * limit): the words are always kept whole and the path is shortened to the room they leave by `elidePath`, which drops
 * its start and keeps its last whole segments.
 */
export function detailWithPath(before: string, path: string, after: string, max: number = MAX_DETAIL_CHARS): string {
  return `${before}${elidePath(path, max - codePointCount(before) - codePointCount(after))}${after}`;
}
