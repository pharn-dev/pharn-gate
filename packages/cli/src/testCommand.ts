import { rm } from "node:fs/promises";
import { constants } from "node:os";
import { parseArgs } from "node:util";
import {
  ConfigError,
  failuresAllQuarantined,
  JUNIT_MAX_TOTAL_BYTES,
  type JunitCase,
  type JunitResults,
  type JunitSources,
  junitReport,
  parseExcludePattern,
  parseJunitSources,
  parseQuarantineList,
  QUARANTINE_FILE_MAX_BYTES,
  type SwapCheck,
  type SwapMode,
  swapCheckSummary,
  tallyJunit,
  utf8ByteLength,
} from "@pharn-guard/core";
import {
  type FileStamp,
  fileStamp,
  matchJunitFiles,
  readJunitFiles,
  swapReportParentsReal,
  writeFileReplacing,
} from "@pharn-guard/node-io";
import type { CliDeps } from "./main.js";
import { resolveSwapBase, runSwapCheck, type SwapBase } from "./swapCheck.js";

export const TEST_HELP = `Usage:
  pharn-guard test [options] -- <command> [args...]

Runs the test command (without a shell, with this terminal's input and output), then reads its JUnit XML and prints a
short summary. Exits 0 when the command failed only because of tests on the quarantine list, in JUnit files this run
wrote; otherwise exits with the command's own code (128 + n when a signal n stopped it). A matched file whose content
and modification time are both unchanged since before the command started is stale and keeps the command's code.
Never makes a network call.

Options:
  --junit <file|glob>      JUnit XML the command writes, relative to here (repeatable)
  --quarantine-file <path> A JSON array of test ids (<classname>::<name>) to treat as quarantined
  --dry-run                Print what would run and be read, without running anything
  -h, --help               Show this help

Swap check (off unless --swap-check is given; nothing in the repository can turn it on or off):
  --swap-check             After the command, run the changed test files again on the base code: a temporary git
                           worktree at the merge base of --swap-base and HEAD, with the added or changed test and
                           support files written in from HEAD, the installed node_modules linked in, and the same
                           command with those files appended (vitest, jest and pytest only). Needs --swap-base,
                           --swap-report and --junit. The exit code stays the command's own
  --swap-base <ref>        The base the pull request is measured against (its merge base with HEAD is used)
  --swap-report <path>     Write the result here as JSON (the report's swapCheck), and print a one-line summary; a
                           file already there is removed before the command runs
  --swap-head-junit <glob> Base-only mode: the JUnit files of your own head run (repeatable); the command runs once,
                           on the base only, and the exit code is 0 once the report is written. It trusts these files
                           to say which tests passed on the head; the Action does not offer it
  --swap-timeout <seconds> How long the base run may take (default 900, or twice the head run when that is longer)

A proof means a changed test that passed on the head failed on the base. It is evidence for a reviewer, not a pass: a
test can be written to fail on the base without exercising the change.
`;

/** Reads a `--quarantine-file`: a JSON array of test ids, at most 1 MiB. Every problem is a ConfigError (exit 2). */
export async function readQuarantineFile(deps: CliDeps, path: string): Promise<string[]> {
  const absolute = deps.resolvePath(deps.cwd, path);
  const text = await deps.readFile(absolute);
  if (text === null) throw new ConfigError(`--quarantine-file: file not found: ${absolute}`);
  if (utf8ByteLength(text) > QUARANTINE_FILE_MAX_BYTES) {
    throw new ConfigError(`--quarantine-file: ${absolute} is larger than 1 MiB`);
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new ConfigError(`--quarantine-file: ${absolute} is not valid JSON`);
  }
  const list = parseQuarantineList(value);
  if (!list.ok) throw new ConfigError(`--quarantine-file: ${absolute} ${list.error}`);
  return list.ids;
}

/** Reads and parses the JUnit files of `--junit` patterns, relative to the working directory. */
export async function readJunit(deps: CliDeps, patterns: readonly string[]): Promise<JunitResults> {
  return parseJunitSources(await readJunitFiles(deps, { patterns, label: "--junit", baseDir: deps.cwd }));
}

/** The most stale paths one stderr line names; the rest are counted. */
const NAMED_STALE_PATHS = 10;

/**
 * The stamp (modification time and sha256) of every file the `--junit` patterns match before the command starts, by
 * path relative to the working directory, or null when that could not be recorded in full (the walk hit its limit, or a
 * file could not be stamped): then no file can be shown to be fresh. Files are hashed in match order within the 25 MiB
 * the reader reads at most; a file past that budget is stamped with its time alone (`sha256: null`).
 */
export async function recordJunitFiles(
  deps: CliDeps,
  patterns: readonly string[],
): Promise<Map<string, FileStamp> | null> {
  const stamp = deps.fileStamp ?? fileStamp;
  try {
    const matches = await matchJunitFiles(deps, { patterns, label: "--junit", baseDir: deps.cwd });
    if (matches.walkLimit) return null;
    const stamps = new Map<string, FileStamp>();
    let budget = JUNIT_MAX_TOTAL_BYTES;
    for (const path of matches.paths) {
      const found = await stamp(deps.resolvePath(deps.cwd, path), budget);
      if (found === null) continue;
      stamps.set(path, found);
      if (found.sha256 !== null) budget = Math.max(0, budget - found.size);
    }
    return stamps;
  } catch {
    return null;
  }
}

/**
 * The matched `paths` (as read after the command ended) this run did not write: each was there before the command started and still has the
 * same modification time, and its bytes are the same too (or could not be compared: a file past the hash budget, gone
 * or unreadable now). A file that was not there before, or whose time or bytes changed, is fresh.
 */
export async function staleJunitFiles(
  deps: CliDeps,
  before: ReadonlyMap<string, FileStamp>,
  paths: readonly string[],
): Promise<string[]> {
  const stamp = deps.fileStamp ?? fileStamp;
  const stale: string[] = [];
  const seen = new Set<string>();
  for (const path of paths) {
    if (seen.has(path)) continue;
    seen.add(path);
    const old = before.get(path);
    if (old === undefined) continue;
    let now: FileStamp | null;
    try {
      now = await stamp(deps.resolvePath(deps.cwd, path), old.sha256 === null ? 0 : JUNIT_MAX_TOTAL_BYTES);
    } catch {
      now = null;
    }
    if (now !== null && now.mtimeNs !== old.mtimeNs) continue;
    if (now !== null && old.sha256 !== null && now.sha256 !== null && now.sha256 !== old.sha256) continue;
    stale.push(path);
  }
  return stale;
}

/** Up to 10 paths, then `+N more`. */
function namedStale(paths: readonly string[]): string {
  const named = paths.slice(0, NAMED_STALE_PATHS).join(", ");
  return paths.length > NAMED_STALE_PATHS ? `${named}, +${paths.length - NAMED_STALE_PATHS} more` : named;
}

/** One argument as the dry run prints it: as it is when it holds only safe characters, else JSON-quoted. */
function shown(arg: string): string {
  return /^[A-Za-z0-9_./:=@%+,-]+$/.test(arg) ? arg : JSON.stringify(arg);
}

/** The exit code of a command that a signal stopped: 128 + the signal's number (1 when the name is unknown). */
function signalExitCode(signal: string): number {
  const n = (constants.signals as Record<string, number | undefined>)[signal];
  return n === undefined ? 1 : 128 + n;
}

/** The lines the wrapper prints about the JUnit results (stderr): the counts, then each JUnit message. */
function summaryLines(results: JunitResults, quarantine: readonly string[] | undefined): string[] {
  const lines: string[] = [];
  if (results.parsed > 0) {
    const tally = tallyJunit(results, quarantine);
    const failures =
      tally.failed === 0
        ? "none failed"
        : `${tally.failed} failed (${tally.quarantinedFailures} quarantined, ${tally.unquarantinedFailures} not quarantined)`;
    lines.push(`pharn-guard: JUnit: ${tally.testCount} test(s) in ${results.parsed} file(s), ${failures}`);
  }
  for (const message of junitReport(results, quarantine).messages) {
    lines.push(`pharn-guard: ${message.code}: ${message.text}`);
  }
  return lines;
}

/**
 * `pharn-guard test [options] -- <command> [args...]`: `argv` is what follows `test`. Stamps the files the `--junit`
 * patterns match, runs the command without a shell, reads the `--junit` files once it ended, and decides the exit code:
 * the command's own (0 stays 0; 128 + n for a signal, with no JUnit read), or 0 when it failed and the JUnit results show
 * at least one failed test, every failed test on the `--quarantine-file` list, every matched file read whole, and no
 * matched file stale (unchanged since before the command started, so this run did not write it). Usage and file
 * problems exit 2.
 */
export async function runTestCommand(argv: string[], deps: CliDeps): Promise<number> {
  const at = argv.indexOf("--");
  const own = at === -1 ? argv : argv.slice(0, at);
  const command = at === -1 ? [] : argv.slice(at + 1);
  let values: {
    junit?: string[];
    "quarantine-file"?: string;
    "dry-run"?: boolean;
    help?: boolean;
    "swap-check"?: boolean;
    "swap-base"?: string;
    "swap-report"?: string;
    "swap-head-junit"?: string[];
    "swap-timeout"?: string;
  };
  try {
    values = parseArgs({
      args: own,
      allowPositionals: false,
      strict: true,
      options: {
        junit: { type: "string", multiple: true },
        "quarantine-file": { type: "string" },
        "dry-run": { type: "boolean" },
        help: { type: "boolean", short: "h" },
        "swap-check": { type: "boolean" },
        "swap-base": { type: "string" },
        "swap-report": { type: "string" },
        "swap-head-junit": { type: "string", multiple: true },
        "swap-timeout": { type: "string" },
      },
    }).values;
  } catch (err) {
    deps.stderr(`pharn-guard: ${err instanceof Error ? err.message : String(err)}\n\n${TEST_HELP}`);
    return 2;
  }
  if (values.help === true) {
    deps.stdout(TEST_HELP);
    return 0;
  }
  const [program, ...args] = command;
  if (program === undefined || program === "") {
    deps.stderr(`pharn-guard: pharn-guard test needs the test command after --\n\n${TEST_HELP}`);
    return 2;
  }
  const patterns = values.junit ?? [];
  let quarantine: string[] | undefined;
  let swap: SwapFlags | null;
  try {
    for (const pattern of patterns) parseExcludePattern(pattern, "--junit");
    swap = swapFlags(values, patterns);
    const file = values["quarantine-file"];
    if (file !== undefined) quarantine = await readQuarantineFile(deps, file);
  } catch (err) {
    deps.stderr(`pharn-guard: ${err instanceof Error ? err.message : String(err)}\n`);
    return 2;
  }

  if (values["dry-run"] === true) {
    deps.stdout(`pharn-guard test (dry run): would run: ${[program, ...args].map(shown).join(" ")}\n`);
    deps.stdout(
      `pharn-guard test (dry run): would read JUnit from: ${patterns.length === 0 ? "nothing (no --junit)" : patterns.map(shown).join(", ")}\n`,
    );
    deps.stdout(
      `pharn-guard test (dry run): quarantine list: ${quarantine === undefined ? "none" : `${quarantine.length} test id(s)`}\n`,
    );
    if (swap !== null) {
      deps.stdout(
        `pharn-guard test (dry run): swap check: ${swap.headJunit === undefined ? "two-run" : "base-only"} mode against the merge base of ${shown(swap.base)} and HEAD, report to ${shown(swap.report)}\n`,
      );
    }
    return 0;
  }

  if (deps.runCommand === undefined) {
    deps.stderr("pharn-guard: running a command is not available here\n");
    return 2;
  }
  // The swap base is resolved before anything runs: a base that does not resolve is a usage error, not a result.
  let swapBase: SwapBase | null = null;
  if (swap !== null) {
    try {
      swapBase = await resolveSwapBase(deps, swap.base);
    } catch (err) {
      deps.stderr(`pharn-guard: --swap-base: ${err instanceof Error ? err.message.trim() : String(err)}\n`);
      return 2;
    }
    // A swap report already at the path (committed, or left by an earlier run) is removed before anything runs, so a
    // run that ends before it writes one (the command stopped by a signal, a failed step) leaves no report to be read
    // as this run's. A link there is removed, never followed.
    const problem = await clearSwapReport(deps, swap.report);
    if (problem !== null) {
      deps.stderr(`pharn-guard: --swap-report: ${problem}\n`);
      return 2;
    }
  }
  if (swap !== null && swapBase !== null && swap.headJunit !== undefined) {
    // Base-only mode: the caller ran the head; its JUnit files are read now, before the base run starts.
    let headCases: JunitCase[];
    let headJunitSourcePaths: string[] = [];
    try {
      const sources = await readJunitFiles(deps, {
        patterns: swap.headJunit,
        label: "--swap-head-junit",
        baseDir: deps.cwd,
      });
      headCases = parseJunitSources(sources, { details: true }).cases;
      headJunitSourcePaths = sources.files.map((file) => file.path);
    } catch (err) {
      deps.stderr(
        `pharn-guard: could not read --swap-head-junit: ${err instanceof Error ? err.message : String(err)}\n`,
      );
      return 2;
    }
    const headFiles = headJunitPaths(deps, swap.headJunit === undefined ? [] : headJunitSourcePaths);
    return (await finishSwap(deps, swap, swapBase, "base-only", [program, ...args], headCases, null, headFiles))
      ? 0
      : 2;
  }
  const started = Date.now();
  // Before the command starts: what every matched JUnit file looks like now, to tell later which ones it wrote.
  const before = patterns.length === 0 ? undefined : await recordJunitFiles(deps, patterns);
  let ended: { code: number | null; signal: string | null };
  try {
    ended = await deps.runCommand(program, args);
  } catch (err) {
    deps.stderr(`pharn-guard: could not run ${shown(program)}: ${err instanceof Error ? err.message : String(err)}\n`);
    return 2;
  }
  if (ended.signal !== null) {
    const code = signalExitCode(ended.signal);
    deps.stderr(`pharn-guard: the command was stopped by ${ended.signal}, so pharn-guard exits ${code}\n`);
    if (swap !== null) deps.stderr("pharn-guard: swap check: not run, because the command was stopped\n");
    return code;
  }
  const code = ended.code ?? 1;
  const headMs = Date.now() - started;
  if (patterns.length === 0) return code;

  let results: JunitResults;
  let matched: string[];
  let sources: JunitSources;
  try {
    sources = await readJunitFiles(deps, { patterns, label: "--junit", baseDir: deps.cwd });
    matched = sources.files.map((file) => file.path);
    results = parseJunitSources(sources);
  } catch (err) {
    deps.stderr(`pharn-guard: could not read the JUnit files: ${err instanceof Error ? err.message : String(err)}\n`);
    if (swap !== null && swapBase !== null) await finishSwap(deps, swap, swapBase, "two-run", command, [], headMs, []);
    return code;
  }
  for (const line of summaryLines(results, quarantine)) deps.stderr(`${line}\n`);
  if (swap !== null && swapBase !== null) {
    // The head cases come from the JUnit files this run wrote: a stale file (unchanged since before the command) is left out.
    const stale = before === undefined || before === null ? matched : await staleJunitFiles(deps, before, matched);
    const fresh: JunitSources = { files: sources.files.filter((file) => !stale.includes(file.path)) };
    const headCases = parseJunitSources(fresh, { details: true }).cases;
    await finishSwap(deps, swap, swapBase, "two-run", command, headCases, headMs, headJunitPaths(deps, matched));
  }
  if (code === 0) return 0;
  if (before === null) {
    deps.stderr(
      `pharn-guard: could not record the JUnit files before the command ran, so no file can be shown to be this run's; pharn-guard keeps exit ${code}\n`,
    );
    return code;
  }
  if (before !== undefined) {
    const stale = await staleJunitFiles(deps, before, matched);
    if (stale.length > 0) {
      deps.stderr(
        `pharn-guard: stale JUnit file(s), unchanged since before the command ran, so this run did not write them: ${namedStale(stale)}; pharn-guard keeps exit ${code}\n`,
      );
      return code;
    }
  }
  if (failuresAllQuarantined(results, tallyJunit(results, quarantine))) {
    deps.stderr(
      `pharn-guard: the command exited ${code} and every failed test is quarantined, so pharn-guard exits 0\n`,
    );
    return 0;
  }
  return code;
}

/** The swap check flags, checked together. */
interface SwapFlags {
  base: string;
  /** The `--junit` patterns: the base run writes its JUnit there too, relative to the base tree. */
  junit: readonly string[];
  report: string;
  headJunit: string[] | undefined;
  timeoutMs: number | undefined;
}

/** The most seconds `--swap-timeout` takes (one day). */
const MAX_SWAP_TIMEOUT_S = 86_400;
/** The base run's timeout when `--swap-timeout` is not given: 15 minutes, or twice the head run when that is longer. */
const DEFAULT_SWAP_TIMEOUT_MS = 900_000;

/**
 * The swap flags, or null without `--swap-check`. A swap flag without `--swap-check`, `--swap-check` without
 * `--swap-base`, `--swap-report` or `--junit`, a base starting with "-", or a timeout that is not a whole number of
 * seconds from 1 to 86,400 is a ConfigError (exit 2). Every `--swap-head-junit` pattern is checked like `--junit`.
 */
function swapFlags(
  values: {
    "swap-check"?: boolean;
    "swap-base"?: string;
    "swap-report"?: string;
    "swap-head-junit"?: string[];
    "swap-timeout"?: string;
  },
  junit: readonly string[],
): SwapFlags | null {
  const named = (["swap-base", "swap-report", "swap-head-junit", "swap-timeout"] as const).filter(
    (flag) => values[flag] !== undefined,
  );
  if (values["swap-check"] !== true) {
    if (named.length > 0) throw new ConfigError(`--${named[0]} needs --swap-check`);
    return null;
  }
  const base = values["swap-base"];
  const report = values["swap-report"];
  if (base === undefined || base === "") throw new ConfigError("--swap-check needs --swap-base <ref>");
  if (base.startsWith("-")) throw new ConfigError(`--swap-base "${base}" must not start with "-"`);
  if (report === undefined || report.trim() === "") throw new ConfigError("--swap-check needs --swap-report <path>");
  if (junit.length === 0) throw new ConfigError("--swap-check needs --junit: the swap check reads the test cases");
  const headJunit = values["swap-head-junit"];
  for (const pattern of headJunit ?? []) parseExcludePattern(pattern, "--swap-head-junit");
  let timeoutMs: number | undefined;
  const timeout = values["swap-timeout"];
  if (timeout !== undefined) {
    const seconds = /^\d{1,5}$/.test(timeout) ? Number(timeout) : Number.NaN;
    if (!(seconds >= 1 && seconds <= MAX_SWAP_TIMEOUT_S)) {
      throw new ConfigError(`--swap-timeout must be a whole number of seconds from 1 to ${MAX_SWAP_TIMEOUT_S}`);
    }
    timeoutMs = seconds * 1000;
  }
  return { base, junit: [...junit], report, headJunit, timeoutMs };
}

/** The head JUnit files as absolute paths (they are read relative to the working directory). */
const headJunitPaths = (deps: CliDeps, paths: readonly string[]): string[] =>
  paths.map((path) => deps.resolvePath(deps.cwd, path));

/**
 * Removes whatever is at the `--swap-report` path (a link itself, never what it points to), or says why it could not:
 * a directory there, or a directory of the path that is a symbolic link below the working directory. Null when the
 * path is clear.
 */
async function clearSwapReport(deps: CliDeps, report: string): Promise<string | null> {
  const absolute = deps.resolvePath(deps.cwd, report);
  if (!(await swapReportParentsReal(deps.lstat, deps.resolvePath(deps.cwd), absolute))) {
    return "a directory of the path is a symbolic link";
  }
  const stat = await deps.lstat(absolute);
  if (stat === null) return null;
  if (stat.kind === "directory") return "the path is a directory";
  try {
    await rm(absolute, { force: true });
    return null;
  } catch (err) {
    return `could not remove the file there: ${err instanceof Error ? err.message : String(err)}`;
  }
}

/**
 * Runs the swap check, writes its JSON to `--swap-report` (replacing a link there, never writing through it) and prints
 * its one-line summary. True when the report was written. A failure is printed, never thrown: the wrapper's exit code
 * stays the command's in two-run mode.
 */
async function finishSwap(
  deps: CliDeps,
  swap: SwapFlags,
  base: SwapBase,
  mode: SwapMode,
  command: readonly string[],
  headCases: readonly JunitCase[],
  headMs: number | null,
  headJunitFiles: readonly string[],
): Promise<boolean> {
  const log = (line: string) => deps.stderr(`pharn-guard: ${line}\n`);
  let check: SwapCheck;
  try {
    check = await runSwapCheck(deps, {
      mode,
      mergeBase: base.mergeBase,
      repoRoot: base.repoRoot,
      prefix: base.prefix,
      command,
      junit: swap.junit,
      headCases,
      headJunitFiles,
      timeoutMs: swap.timeoutMs ?? Math.max(DEFAULT_SWAP_TIMEOUT_MS, 2 * (headMs ?? 0)),
      log,
    });
  } catch (err) {
    log(`swap check failed: ${err instanceof Error ? err.message : String(err)}`);
    return false;
  }
  try {
    const absolute = deps.resolvePath(deps.cwd, swap.report);
    if (!(await swapReportParentsReal(deps.lstat, deps.resolvePath(deps.cwd), absolute))) {
      throw new Error("a directory of the path is a symbolic link");
    }
    await writeFileReplacing(absolute, `${JSON.stringify(check, null, 2)}\n`);
  } catch (err) {
    log(`could not write --swap-report: ${err instanceof Error ? err.message : String(err)}`);
    return false;
  }
  log(swapCheckSummary(check));
  return true;
}
