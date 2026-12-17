import { isAbsolutePath, joinCoverageRoot, normalizePath } from "../paths.js";
import { literalBackslashKey } from "./match.js";
import type { CoverageMap, LineHits, ParseCoverageOptions } from "./types.js";

/**
 * Parse an lcov tracefile into a CoverageMap.
 *
 * Only `SF`, `DA` and `end_of_record` matter; every other record (TN, FN, BRDA,
 * LF, LH, ...) is ignored. A file appearing in several records is merged by
 * summing hits per line. Malformed `DA` lines are skipped and counted (see
 * `createLcovReader`). A file appears in
 * the map only when it has a valid `DA` line, as in the Cobertura parser, so a
 * report whose records carry no line data (a crashed or truncated reporter) is
 * an empty map and is reported as empty rather than passing.
 */
export function parseLcov(text: string, options: ParseCoverageOptions = {}): CoverageMap {
  return parseLcovLines(text.split(/\r?\n/), options);
}

/** Parse the lines of an lcov tracefile (already cut at line ends); same result as `parseLcov` of the joined text. */
export function parseLcovLines(lines: Iterable<string>, options: ParseCoverageOptions = {}): CoverageMap {
  const reader = createLcovReader(options);
  for (const line of lines) reader.push(line);
  return reader.finish();
}

/**
 * An lcov tracefile read one line at a time: `push` each line (without its line end), then `finish` for the map.
 * Memory holds the coverage map, never the text. `skipped` is the number of `DA` records dropped so far: one read
 * while no `SF` is open, and one under an open `SF` whose line number is not an integer >= 1 or whose hit count is
 * not a finite number >= 0. A missing, empty or whitespace-only field is not a number (`numberField`), so `DA:2`,
 * `DA:2,` and `DA:2, ,<checksum>` are dropped while `DA:2,0` is an uncovered line. Each dropped record counts once.
 */
export function createLcovReader(options: ParseCoverageOptions = {}): {
  push(line: string): void;
  finish(): CoverageMap;
  skipped(): number;
} {
  const map: CoverageMap = new Map();
  let current: LineHits | undefined;
  let skipped = 0;
  const resolve = (raw: string): string =>
    options.coverageRoot !== undefined && !isAbsolutePath(raw.trim())
      ? normalizePath(joinCoverageRoot(raw, options.coverageRoot), options.repoRoot)
      : normalizePath(raw, options.repoRoot);

  return {
    push(raw: string): void {
      const line = raw.trim();
      if (line.startsWith("SF:")) {
        const raw = line.slice(3);
        const separated = resolve(raw);
        const path = options.literalBackslashes === true ? literalBackslashKey(raw, separated, resolve) : separated;
        current = map.get(path);
        if (!current) {
          current = new Map();
          map.set(path, current);
        }
      } else if (line.startsWith("DA:")) {
        if (!current) {
          skipped++;
          return;
        }
        const [lineNo, hits] = line.slice(3).split(",");
        const n = numberField(lineNo);
        const h = numberField(hits);
        if (!Number.isInteger(n) || n < 1 || !Number.isFinite(h) || h < 0) {
          skipped++;
          return;
        }
        current.set(n, (current.get(n) ?? 0) + h);
      } else if (line === "end_of_record") {
        current = undefined;
      }
    },
    skipped(): number {
      return skipped;
    },
    finish(): CoverageMap {
      for (const [path, hits] of map) {
        if (hits.size === 0) map.delete(path);
      }
      return map;
    },
  };
}

/**
 * A numeric `DA` field: NaN when it is missing, empty or only whitespace, else `Number(field)`. `Number` reads a blank
 * string as 0, which made `DA:2,` an uncovered line instead of a malformed record (CORE-1255). `trim` removes the same
 * whitespace `Number` skips, so every other field reads as before.
 */
function numberField(field: string | undefined): number {
  return field === undefined || field.trim() === "" ? Number.NaN : Number(field);
}
