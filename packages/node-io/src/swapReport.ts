import { parseSwapReport, SWAP_REPORT_MAX_BYTES, type SwapCheckInput } from "@pharn-guard/core";
import type { PathStat } from "./policyFile.js";

/** What reading a swap report needs from the deps of the CLI or the Action. */
export interface SwapReportDeps {
  readFile(path: string): Promise<string | null>;
  resolvePath(...segments: string[]): string;
  lstat(path: string): Promise<PathStat | null>;
}

/**
 * Reads the swap report the `pharn-guard test --swap-check` step wrote (the CLI's `--swap-report`, the Action's
 * `swap-report` input) from `path`, relative to `baseDir` or absolute: the workflow or the command line names it, never
 * a file the pull request carries. The path itself must be a regular file (`lstat`, a symbolic link is refused) of at
 * most 1 MiB, and its text a swap check (`parseSwapReport`). Every problem is a fixed reason for `check()`, which turns it
 * into `SWAP_REPORT_UNUSABLE`; this never rejects and never returns the file's text or the path.
 */
export async function readSwapReport(
  deps: SwapReportDeps,
  options: { baseDir: string; path: string },
): Promise<SwapCheckInput> {
  try {
    const absolute = deps.resolvePath(options.baseDir, options.path);
    const stat = await deps.lstat(absolute);
    if (stat === null) return { unusable: "not-found" };
    if (stat.kind !== "file") return { unusable: "not-a-file" };
    if (stat.size > SWAP_REPORT_MAX_BYTES) return { unusable: "too-large" };
    const text = await deps.readFile(absolute);
    if (text === null) return { unusable: "not-found" };
    const parsed = parseSwapReport(text);
    return parsed.ok ? { check: parsed.check } : { unusable: parsed.reason };
  } catch {
    return { unusable: "unreadable" };
  }
}
