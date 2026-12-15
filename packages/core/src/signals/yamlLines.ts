/** Longest part of one line the helpers read; the diff reader already cuts kept lines at this length. */
const MAX_LINE = 400;

/**
 * Where a YAML comment starts on one line: the first `#` outside quotes that starts the line or follows a space or a
 * tab (YAML's only white space; a Unicode space such as U+00A0 is text). `start` is its index, -1 when there is none.
 * `lookalike` is the index of the first `#` before it that follows any other `\s` character (a no-break space, an
 * ideographic space, U+FEFF), -1 when there is none: text to YAML, but easy to read as a comment. This is the one
 * comment rule: the Pharn Guard config reader and the test-integrity readers both call it, so they cannot disagree on
 * where a value ends.
 */
export function findComment(line: string): { start: number; lookalike: number } {
  let quote: string | null = null;
  let lookalike = -1;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quote !== null) {
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === "#") {
      const before = line[i - 1];
      if (before === undefined || before === " " || before === "\t") return { start: i, lookalike };
      if (lookalike === -1 && /\s/.test(before)) lookalike = i;
    }
  }
  return { start: -1, lookalike };
}

/** The whole line without a trailing `# comment` (see `findComment`), trimmed: no cut at `MAX_LINE`. */
export function stripCommentWhole(line: string): string {
  const { start } = findComment(line);
  return (start === -1 ? line : line.slice(0, start)).trim();
}

/** The line without a trailing `# comment` (see `findComment`), cut at `MAX_LINE` and trimmed. */
export function stripComment(line: string): string {
  return stripCommentWhole(line.slice(0, MAX_LINE));
}

/** A scalar without one pair of matching surrounding quotes, trimmed. */
export function unquote(value: string): string {
  const text = value.trim();
  if (text.length >= 2) {
    const first = text[0];
    if ((first === '"' || first === "'") && text[text.length - 1] === first) return text.slice(1, -1).trim();
  }
  return text;
}

/**
 * A scalar value as the config reader turns it into a string: a double-quoted value is decoded as a JSON string (so
 * `"\u0033\u0030"` is `30`), a single-quoted one has `''` read as `'`, anything else is the text as written. Trimmed.
 * A double-quoted value that is not a valid JSON string is returned as written.
 */
export function scalarText(value: string): string {
  const text = value.trim();
  if (text.length >= 2 && text.startsWith('"') && text.endsWith('"')) {
    try {
      const decoded: unknown = JSON.parse(text);
      return typeof decoded === "string" ? decoded.trim() : text;
    } catch {
      return text;
    }
  }
  if (text.length >= 2 && text.startsWith("'") && text.endsWith("'"))
    return text.slice(1, -1).replace(/''/g, "'").trim();
  return text;
}

/** The leading space count of a line. */
export function indentOf(line: string): number {
  let n = 0;
  while (n < line.length && line[n] === " ") n++;
  return n;
}

/**
 * `key: value` on one comment-free line (an optional `- ` before the key); the value is "" when the key stands alone.
 * The key may be quoted (`"threshold": 30`, `'exclude':`), as the config reader allows; it is returned unquoted.
 */
export function keyValue(line: string): { key: string; value: string; indent: number } | null {
  return keyValueOf(stripComment(line), line);
}

/** `keyValue` over the whole line, with no cut at `MAX_LINE`. For a line of at most `MAX_LINE` characters it is `keyValue`. */
export function keyValueWhole(line: string): { key: string; value: string; indent: number } | null {
  return keyValueOf(stripCommentWhole(line), line);
}

/** The characters `.` does not match in a regular expression without the `s` flag. */
const LINE_TERMINATOR = /[\n\r\u2028\u2029]/;

/**
 * Reads `text` as `/^(-\s+)?(KEY)\s*:(?:\s+(.*))?$/` did, in linear time. That pattern was polynomial (CodeQL
 * js/polynomial-redos): `\s+` and `(.*)` could both take the white space after the colon, so a value cut by a line
 * terminator retried every split of it. The key and the colon are matched alone; the rest is read by hand with the same
 * rule: nothing, or white space and then a value with no line terminator in it (the white space before it may hold one).
 */
function keyValueOf(text: string, line: string): { key: string; value: string; indent: number } | null {
  const match = /^(-\s+)?([A-Za-z0-9_.-]+|"[^"]*"|'[^']*')\s*:/.exec(text);
  if (match === null) return null;
  const rest = text.slice(match[0].length);
  if (rest !== "" && !/^\s/.test(rest)) return null;
  if (LINE_TERMINATOR.test(rest.trimStart())) return null;
  const rawKey = match[2] as string;
  return {
    key: rawKey.startsWith('"') || rawKey.startsWith("'") ? rawKey.slice(1, -1) : rawKey,
    value: rest.trim(),
    indent: indentOf(line) + (match[1] === undefined ? 0 : match[1].length),
  };
}

/**
 * The scalar of a `- item` line (comment stripped, read by `decode`: unquoted by default, `scalarText` to read it as the
 * config reader does), or null when the line is not a list item.
 */
export function listItem(line: string, decode: (value: string) => string = unquote): string | null {
  return listItemOf(stripComment(line), decode);
}

/** `listItem` over the whole line, with no cut at `MAX_LINE`. */
export function listItemWhole(line: string, decode: (value: string) => string = unquote): string | null {
  return listItemOf(stripCommentWhole(line), decode);
}

function listItemOf(text: string, decode: (value: string) => string): string | null {
  if (!/^-\s+\S/.test(text)) return null;
  return decode(text.slice(1));
}

/**
 * The items of a one-line flow list `[a, "b"]` as trimmed strings read by `decode` (unquoted by default, `scalarText` to
 * read them as the config reader does), or null when the text is not one.
 */
export function flowItems(value: string, decode: (value: string) => string = unquote): string[] | null {
  const text = value.trim();
  if (!text.startsWith("[") || !text.endsWith("]")) return null;
  const items: string[] = [];
  let current = "";
  let quote: string | null = null;
  for (const ch of text.slice(1, -1)) {
    if (quote !== null) {
      current += ch;
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      current += ch;
    } else if (ch === ",") {
      items.push(decode(current));
      current = "";
    } else {
      current += ch;
    }
  }
  items.push(decode(current));
  return items.filter((item) => item !== "");
}
