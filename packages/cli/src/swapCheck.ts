/**
 * SPIKE PROTOTYPE (CORE-471, L3.4). Not product code: no tests, no schema, no report section. It exists so L3.5
 * (CORE-786) can start from something that ran on three repositories. See docs/spikes/swap-check.md on the docs branch.
 *
 * The swap check: check out the merge base into a temporary git worktree, lay the pull request's added or changed test
 * files (as committed at HEAD) over it, run the same test command there, read the per-test JUnit cases and classify:
 *
 * - `proof`: a changed test that passed on the head failed an assertion on the base.
 * - `tests-do-not-detect-change`: the changed tests ran on the base and none failed an assertion.
 * - `no-proof`: no changed test could load on the base (each such test is `cannot-run`).
 * - `not-applicable`: the change touched no test file.
 *
 * Base-only mode (`--head-junit`): the caller already ran the head and passes its JUnit files; only the base side runs.
 * The head files only decide which changed tests passed on the head; they can never make a base run in which no changed
 * test failed an assertion into `proof`.
 */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { isTestFile } from "@pharn-guard/core";

export interface SwapOptions {
  /** The base revision; the merge base of it and HEAD is what runs. */
  base: string;
  /** JUnit globs, relative to the command's working directory (the same as `--junit`). */
  junit: string[];
  /** Base-only mode: JUnit files of the caller's own head run (absolute or relative to cwd). */
  headJunit?: string[];
  /** Paths (relative to the repository root) of the head tree to symlink into the base tree, e.g. node_modules. */
  links: string[];
  /** A command to run in the base tree before the test command (split on spaces, no shell). */
  setup?: string;
  /** Append the changed test files (relative to cwd) to the command, so only they run on the base. */
  onlyChanged: boolean;
  /** Also lay over added or changed files under test directories that are not test files by name (fixtures, helpers). */
  support: boolean;
}

export type CaseOutcome = "passed" | "skipped" | "assertion" | "load-error" | "missing-api" | "crash";

export interface SwapCase {
  file: string;
  classname: string;
  name: string;
  outcome: CaseOutcome;
  type: string;
  message: string;
}

export type SwapResult = "proof" | "tests-do-not-detect-change" | "no-proof" | "not-applicable";

export interface SwapReport {
  result: SwapResult;
  mergeBase: string;
  changedTests: string[];
  laidOver: string[];
  /** Changed test files with no case in the base JUnit at all. */
  silent: string[];
  base: SwapCase[];
  headPassed: number | null;
  timings: Record<string, number>;
}

interface RawCase {
  classname: string;
  name: string;
  file: string;
  status: "passed" | "failed" | "error" | "skipped";
  type: string;
  message: string;
}

function run(
  cwd: string,
  program: string,
  args: readonly string[],
  inherit: boolean,
): Promise<{ code: number; out: string }> {
  return new Promise((done, fail) => {
    const child = spawn(program, [...args], {
      cwd,
      stdio: inherit ? ["inherit", "inherit", "inherit"] : ["ignore", "pipe", "pipe"],
      shell: false,
    });
    let out = "";
    let err = "";
    child.stdout?.on("data", (d: Buffer) => {
      out += d.toString("utf8");
    });
    child.stderr?.on("data", (d: Buffer) => {
      err += d.toString("utf8");
    });
    child.once("error", fail);
    child.once("close", (code) => {
      if (!inherit && code !== 0 && program === "git") fail(new Error(`git ${args.join(" ")}: ${err.trim()}`));
      else done({ code: code ?? 1, out });
    });
  });
}

const git = async (cwd: string, ...args: string[]): Promise<string> => (await run(cwd, "git", args, false)).out;

function attr(tag: string, name: string): string {
  const m = new RegExp(`\\s${name}="([^"]*)"`).exec(tag);
  if (m === null) return "";
  return (m[1] ?? "")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

/** A minimal JUnit reader that keeps what core's JunitCase drops today: the `type` and `file` attributes. */
export function readCases(xml: string): RawCase[] {
  const cases: RawCase[] = [];
  const re = /<testcase\b([^>]*?)(\/>|>([\s\S]*?)<\/testcase>)/g;
  for (const m of xml.matchAll(re)) {
    const open = `<testcase${m[1] ?? ""}>`;
    const body = m[3] ?? "";
    const child = /<(failure|error|skipped)\b([^>]*?)\/?>([\s\S]*?)(<\/\1>|$)/.exec(body);
    const kind = child?.[1];
    const childTag = child === null ? "" : `<x${child[2] ?? ""}>`;
    const text = (child?.[3] ?? "").trim();
    cases.push({
      classname: attr(open, "classname"),
      name: attr(open, "name"),
      file: attr(open, "file"),
      status: kind === "failure" ? "failed" : kind === "error" ? "error" : kind === "skipped" ? "skipped" : "passed",
      type: attr(childTag, "type"),
      message: (attr(childTag, "message") || text).slice(0, 300),
    });
  }
  return cases;
}

/** The changed test file a case belongs to: vitest/jest classname is the path; pytest is a dotted module. */
function fileOf(c: RawCase, changed: readonly string[], prefix: string): string | null {
  for (const path of changed) {
    const rel = prefix === "" ? path : path.startsWith(`${prefix}/`) ? path.slice(prefix.length + 1) : path;
    if (c.file === rel || c.classname === rel || c.name === rel) return path;
    if (rel.endsWith(".py")) {
      const mod = rel.slice(0, -3).replace(/\//g, ".");
      const short = mod.replace(/^.*?\btests?\./, "tests.");
      for (const m of [mod, short]) {
        if (c.classname === m || c.classname.startsWith(`${m}.`)) return path;
        if (c.classname === "" && c.name === m) return path;
      }
    }
  }
  return null;
}

/** The per-runner rules that tell an assertion from a load error. See the spike doc, "Assertion or load error". */
export function outcomeOf(c: RawCase, file: string, prefix: string): CaseOutcome {
  if (c.status === "passed") return "passed";
  if (c.status === "skipped") return "skipped";
  const rel = prefix === "" ? file : file.slice(prefix.length + 1);
  const msg = c.message;
  // vitest: a file that failed to load is one synthetic case named after the file.
  if (c.name === rel && (c.classname === rel || c.classname === "")) return "load-error";
  // pytest: a collection failure is an <error> with this message.
  if (c.status === "error" && /^collection failure/.test(msg)) return "load-error";
  // pytest: an error in setup or teardown (a fixture) did not reach the test body.
  if (c.status === "error") return "load-error";
  // vitest / jest / node:assert / chai
  if (c.type === "AssertionError" || c.type === "AssertionError [ERR_ASSERTION]") return "assertion";
  // pytest: a rewritten `assert`, an AssertionError, pytest.fail / pytest.raises (DID NOT RAISE)
  if (/^(assert |AssertionError\b|Failed: |E\s+assert )/.test(msg)) return "assertion";
  // The code the test calls does not exist on the base: a missing export, attribute or parameter.
  if (/^(ImportError|ModuleNotFoundError|NameError)\b/.test(msg)) return "missing-api";
  if (
    /^AttributeError: (module|type object) /.test(msg) ||
    /^AttributeError: '[^']+' object has no attribute/.test(msg)
  )
    return "missing-api";
  if (/^TypeError: .*(unexpected keyword argument|takes \d+ positional|missing \d+ required)/.test(msg))
    return "missing-api";
  if (c.type === "TypeError" && /is not a (function|constructor)/.test(msg)) return "missing-api";
  if (/does not provide an export named|Cannot find module|ERR_MODULE_NOT_FOUND/.test(msg)) return "missing-api";
  // A fixture or helper file the change adds and the base does not have (lay it over with --swap-support).
  if (/\bENOENT\b|FileNotFoundError/.test(msg)) return "missing-api";
  return "crash";
}

function changedFiles(nameStatus: string): string[] {
  const out: string[] = [];
  for (const line of nameStatus.split("\n")) {
    if (line === "") continue;
    const parts = line.split("\t");
    const status = parts[0] ?? "";
    const path = status.startsWith("R") || status.startsWith("C") ? parts[2] : parts[1];
    if ((status === "A" || status === "M" || status.startsWith("R") || status.startsWith("C")) && path) out.push(path);
  }
  return out;
}

const SUPPORT_DIRS = new Set([
  "test",
  "tests",
  "__tests__",
  "fixtures",
  "__fixtures__",
  "test-utils",
  "testdata",
  "__mocks__",
]);

function isSupport(path: string): boolean {
  if (/(^|\/)conftest\.py$/.test(path)) return true;
  return path
    .split("/")
    .slice(0, -1)
    .some((s) => SUPPORT_DIRS.has(s));
}

async function readJunitGlob(dir: string, patterns: readonly string[]): Promise<RawCase[]> {
  const { glob, readFile } = await import("node:fs/promises");
  const cases: RawCase[] = [];
  for (const pattern of patterns) {
    for await (const path of glob(pattern, { cwd: dir })) {
      cases.push(...readCases(await readFile(join(dir, path), "utf8")));
    }
  }
  return cases;
}

/** Runs the swap check. `cwd` is where the test command runs (the repository root or a directory below it). */
export async function runSwapCheck(
  cwd: string,
  command: readonly string[],
  options: SwapOptions,
  log: (line: string) => void,
): Promise<SwapReport> {
  const timings: Record<string, number> = {};
  const t = (label: string, since: number) => {
    timings[label] = Math.round(performance.now() - since);
  };
  const root = (await git(cwd, "rev-parse", "--show-toplevel")).trim();
  const prefix = relative(await realpath(root), await realpath(cwd))
    .split("\\")
    .join("/");
  const mergeBase = (await git(root, "merge-base", options.base, "HEAD")).trim();
  const all = changedFiles(await git(root, "diff", "--name-status", "-M", mergeBase, "HEAD"));
  const changedTests = all.filter(
    (p) => isTestFile(p) && !/\.(snap|json|txt|md)$/.test(p) && /\.(m?[jt]sx?|c[jt]s|py)$/.test(p),
  );
  const laidOver = all.filter((p) => changedTests.includes(p) || (options.support && isSupport(p)));
  const report: SwapReport = {
    result: "not-applicable",
    mergeBase,
    changedTests,
    laidOver,
    silent: [],
    base: [],
    headPassed: null,
    timings,
  };
  if (changedTests.length === 0) return report;

  // Head side: in two-run mode the wrapper ran the command already and reads its JUnit; in base-only mode the caller's files.
  let t0 = performance.now();
  const headCases = await readJunitGlob(cwd, options.headJunit ?? options.junit);
  t("headJunitRead", t0);
  const headPassedIds = new Set<string>();
  for (const c of headCases) {
    const file = fileOf(c, changedTests, prefix);
    if (file !== null && c.status === "passed") headPassedIds.add(`${file}::${c.classname}::${c.name}`);
  }
  report.headPassed = headPassedIds.size;

  t0 = performance.now();
  const tree = await mkdtemp(join(tmpdir(), "pharn-swap-"));
  await git(root, "worktree", "add", "--detach", "--quiet", tree, mergeBase);
  t("worktreeAdd", t0);
  try {
    t0 = performance.now();
    for (const path of laidOver) {
      const text = await run(root, "git", ["show", `HEAD:${path}`], false);
      await mkdir(dirname(join(tree, path)), { recursive: true });
      await writeFile(join(tree, path), text.out);
    }
    for (const link of options.links) {
      if (existsSync(join(root, link)) && !existsSync(join(tree, link))) {
        await mkdir(dirname(join(tree, link)), { recursive: true });
        await symlink(join(root, link), join(tree, link));
      }
    }
    t("layOver", t0);
    const baseCwd = join(tree, prefix);
    if (options.setup !== undefined) {
      t0 = performance.now();
      const [p, ...a] = options.setup.split(" ");
      const end = await run(baseCwd, p ?? "true", a, true);
      t("setup", t0);
      log(`swap: setup exited ${end.code}`);
    }
    const [program, ...args] = command;
    const extra = options.onlyChanged ? changedTests.map((p) => (prefix === "" ? p : relative(prefix, p))) : [];
    t0 = performance.now();
    const end = await run(baseCwd, program ?? "true", [...args, ...extra], true);
    t("baseRun", t0);
    log(`swap: base run exited ${end.code}`);
    const baseCases = await readJunitGlob(baseCwd, options.junit);
    const seen = new Set<string>();
    for (const c of baseCases) {
      const file = fileOf(c, changedTests, prefix);
      if (file === null) continue;
      seen.add(file);
      const outcome = outcomeOf(c, file, prefix);
      report.base.push({
        file,
        classname: c.classname,
        name: c.name,
        outcome,
        type: c.type,
        message: c.message.split("\n")[0] ?? "",
      });
    }
    report.silent = changedTests.filter((f) => !seen.has(f));
    // A base case counts only when the same test passed on the head (a test that fails everywhere proves nothing).
    // A load error is file-level on vitest and pytest, so it never matches a head case: it counts as cannot-run.
    const counts = (o: CaseOutcome) =>
      report.base.filter(
        (c) =>
          c.outcome === o &&
          (o === "load-error" || o === "missing-api" || headPassedIds.has(`${c.file}::${c.classname}::${c.name}`)),
      ).length;
    const assertion = counts("assertion");
    // An exception other than an assertion (a crash of the base code) is reported per case but is not proof, and a
    // change whose changed tests only crashed is not "do not detect" either: see the spike doc, "Crashes".
    if (assertion > 0) report.result = "proof";
    else if (counts("passed") > 0 && counts("crash") === 0) report.result = "tests-do-not-detect-change";
    else report.result = "no-proof";
  } finally {
    t0 = performance.now();
    await rm(tree, { recursive: true, force: true });
    await git(root, "worktree", "prune");
    t("cleanup", t0);
  }
  return report;
}
