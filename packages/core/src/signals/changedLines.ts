import type { DiffFile } from "../diff/unified.js";

/** One run of changed lines of the new file, first and last line inclusive. */
export type LineInterval = readonly [first: number, last: number];

/**
 * The lines of a diff entry the change touches, in the new file: `"all"` (an added file, or a rename with no hunk), a
 * list of merged intervals sorted by line (possibly empty: a mode change touches no line), or `"unknown"`.
 *
 * The ranges are checked before the status: an entry that carries no `newRanges`, or whose `newRangesCut` is set, or
 * that is binary, is `"unknown"` whatever its status. An entry with no ranges comes from a caller that did not ask for
 * them (`keepRanges`), and the check keeps today's warning for it, an added file included.
 *
 * Each hunk header's new-side range is read as the header gives it. A header with a count of 0 (a pure removal) is
 * read as the two lines `start` and `start + 1` (`+13,0` gives 13 and 14), so a definition that holds either side of
 * the cut counts. A count of at least 1 touches `start` to `start + count - 1`; those lines include the context lines
 * of a hunk, which the diffs Pharn Guard builds (`--unified=0`) do not have.
 */
export function changedLinesOf(file: DiffFile): "all" | "unknown" | LineInterval[] {
  if (file.binary === true || file.newRangesCut === true || file.newRanges === undefined) return "unknown";
  if (file.status === "added") return "all";
  if (file.status === "renamed" && file.newRanges.length === 0) return "all";
  const intervals: [number, number][] = file.newRanges.map((range): [number, number] =>
    range.count >= 1 ? [range.start, range.start + range.count - 1] : [Math.max(range.start, 1), range.start + 1],
  );
  intervals.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const merged: [number, number][] = [];
  for (const interval of intervals) {
    const last = merged[merged.length - 1];
    if (last !== undefined && interval[0] <= last[1] + 1) last[1] = Math.max(last[1], interval[1]);
    else merged.push([interval[0], interval[1]]);
  }
  return merged;
}

/** Whether any line from `first` to `last` is changed: binary search over merged intervals; `"all"` is true. */
export function holdsChangedLine(lines: "all" | readonly LineInterval[], first: number, last: number): boolean {
  if (lines === "all") return true;
  let low = 0;
  let high = lines.length - 1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    const interval = lines[mid] as LineInterval;
    if (interval[1] < first) low = mid + 1;
    else if (interval[0] > last) high = mid - 1;
    else return true;
  }
  return false;
}
