/**
 * A reader for the one attribute Pharn Guard honours in a repository's root `.gitattributes`: `linguist-vendored`. It is
 * pure: it gets the text and builds no regular expression from it, so it runs in time linear in the text (the adapters
 * read at most 1 MiB).
 *
 * It accepts only the five pattern forms below and four exact spellings of the marker, and it fails closed: a line it
 * cannot interpret never grants an exemption, and a line that could unset the marker and cannot be read makes the
 * reader exempt no path at all. The text is untrusted input (THREAT-MODEL A10).
 */

/** What a line that names `linguist-vendored` says about it. */
type MarkerState = "set" | "unset" | "unspecified" | "other" | "malformed";

/** One interpretable line that names the marker: how it matches a path and what it says. */
interface VendoredRule {
  match: (path: string) => boolean;
  set: boolean;
}

/** The parsed marker lines, in file order. Opaque to callers: ask `isVendoredPath`. */
export interface VendoredAttributes {
  /** The interpretable lines that name the marker, in file order. */
  readonly rules: readonly VendoredRule[];
  /** An uninterpretable line that does not set the marker, or any line with a malformed token, was seen. */
  readonly poisoned: boolean;
}

const MARKER = "linguist-vendored";

/** The state of one attribute token, or null when it does not name the marker. Compares whole tokens only. */
function tokenState(token: string): MarkerState | null {
  if (token === MARKER || token === `${MARKER}=true`) return "set";
  if (token === `-${MARKER}`) return "unset";
  if (token === `!${MARKER}`) return "unspecified";
  if (token.startsWith(`${MARKER}=`)) return "other";
  const bare = token.startsWith("-") || token.startsWith("!") ? token.slice(1) : token;
  if (bare === MARKER || bare.startsWith(`${MARKER}=`)) return "malformed";
  return null;
}

/** The basename of a repo path. */
function basenameOf(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

/**
 * The matcher for a pattern in one of the five forms, or null when the pattern is not interpretable. Case-sensitive.
 */
function patternMatcher(pattern: string): ((path: string) => boolean) | null {
  if (pattern === "" || /[?[\\"]/.test(pattern)) return null;
  if (pattern.startsWith("!") || pattern.startsWith("/") || pattern.endsWith("/")) return null;
  const segments = pattern.split("/");
  if (segments.some((segment) => segment === "")) return null;
  const last = segments[segments.length - 1] ?? "";
  const stars = (text: string): boolean => text.includes("*");

  // `**/name`
  if (segments.length === 2 && segments[0] === "**") {
    const name = last;
    if (stars(name)) return null;
    return (path) => basenameOf(path) === name;
  }
  // `dir/**`
  if (segments.length >= 2 && last === "**") {
    const dir = segments.slice(0, -1);
    if (dir.some(stars)) return null;
    const prefix = `${dir.join("/")}/`;
    return (path) => path.length > prefix.length && path.startsWith(prefix);
  }
  // `*.ext`
  if (segments.length === 1 && pattern.startsWith("*.")) {
    const suffix = pattern.slice(1);
    if (suffix.length < 2 || stars(suffix)) return null;
    return (path) => basenameOf(path).endsWith(suffix);
  }
  if (stars(pattern)) return null;
  // A bare name
  if (segments.length === 1) return (path) => basenameOf(path) === pattern;
  // A path with a slash and no `*`
  return (path) => path === pattern;
}

/** git's attribute blanks (attr.c): a space, a tab or a carriage return; lines are already split on `\n`. */
function isBlank(ch: string | undefined): boolean {
  return ch === " " || ch === "\t" || ch === "\r";
}

/** Strip leading and trailing blanks with index scans (no regular expression, linear time). */
function trimBlanks(text: string): string {
  let start = 0;
  let end = text.length;
  while (start < end && isBlank(text[start])) start++;
  while (end > start && isBlank(text[end - 1])) end--;
  return text.slice(start, end);
}

/** Split a trimmed line into tokens at runs of blanks, with one index scan (linear time). */
function splitBlanks(line: string): string[] {
  const tokens: string[] = [];
  let start = -1;
  for (let i = 0; i <= line.length; i++) {
    if (i === line.length || isBlank(line[i])) {
      if (start >= 0) tokens.push(line.slice(start, i));
      start = -1;
    } else if (start < 0) {
      start = i;
    }
  }
  return tokens;
}

/**
 * Whether a token's attribute name is one git accepts (attr.c `attr_name_valid`): after one leading `-` or `!` and
 * before any `=value`, one or more of `A-Z a-z 0-9 _ . -`, not starting with `-`. git drops a line with any invalid name.
 */
function attrNameValid(token: string): boolean {
  let name = token.startsWith("-") || token.startsWith("!") ? token.slice(1) : token;
  const eq = name.indexOf("=");
  if (eq >= 0) name = name.slice(0, eq);
  if (name === "" || name.startsWith("-")) return false;
  for (const ch of name) {
    const ok = (ch >= "a" && ch <= "z") || (ch >= "A" && ch <= "Z") || (ch >= "0" && ch <= "9");
    if (!ok && ch !== "_" && ch !== "." && ch !== "-") return false;
  }
  return true;
}

/** Parse the root `.gitattributes` text for `linguist-vendored`. One pass; never throws. */
export function parseVendoredAttributes(text: string): VendoredAttributes {
  const rules: VendoredRule[] = [];
  let poisoned = false;
  for (const rawLine of text.split("\n")) {
    const line = trimBlanks(rawLine);
    if (line === "" || line.startsWith("#")) continue;
    const tokens = splitBlanks(line);
    const pattern = tokens[0] ?? "";
    let state: MarkerState | null = null;
    let malformed = false;
    for (const token of tokens.slice(1)) {
      const tokenResult = tokenState(token);
      if (tokenResult === null) continue;
      if (tokenResult === "malformed") malformed = true;
      state = tokenResult;
    }
    if (state === null) continue;
    if (malformed) {
      poisoned = true;
      continue;
    }
    // git drops the whole line when any attribute name on it is invalid: it grants nothing, and one that would unset
    // or negate the marker leaves no path exempt (fail closed, as for an uninterpretable pattern).
    if (!tokens.slice(1).every(attrNameValid)) {
      if (state !== "set") poisoned = true;
      continue;
    }
    const match = patternMatcher(pattern);
    if (match === null) {
      if (state !== "set") poisoned = true;
      continue;
    }
    rules.push({ match, set: state === "set" });
  }
  return { rules, poisoned };
}

/**
 * Whether a repo-relative path is vendored: the last interpretable line that matches it and names the marker sets it.
 * A reader that saw an uninterpretable unsetting line (or a malformed token) exempts no path.
 */
export function isVendoredPath(attributes: VendoredAttributes, path: string): boolean {
  if (attributes.poisoned) return false;
  for (let i = attributes.rules.length - 1; i >= 0; i--) {
    const rule = attributes.rules[i];
    if (rule?.match(path)) return rule.set;
  }
  return false;
}
