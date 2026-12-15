import { COV_FLAG, JS_COVERAGE_SWITCHES } from "./coverageFlags.js";
import { type CoverageScope, narrowsScope, sameFamilies } from "./coverageScope.js";
import { namesTestFile } from "./scriptPositionals.js";
import { workflowCoverage } from "./ti11Coverage.js";
import { PY_WRAPPER } from "./ti11Keys.js";
import { unquote } from "./yamlLines.js";

/**
 * What TI11 compares test keys and reads conditions by, for both of its readings of a changed workflow (the diff lines
 * and the parsed copies): the report-flag allow-list, the key comparison, the fixed sentences and the `if:` test. These
 * are the helpers `ti11.ts` held, moved here without a change; `ifExpressionWhole` is the one addition.
 */

/**
 * Report flags spelled exactly: they turn coverage or CI output on and never narrow which tests run or what coverage
 * measures. `--cov=<value>` is read beside them.
 */
const REPORT_FLAGS: ReadonlySet<string> = new Set([...JS_COVERAGE_SWITCHES, COV_FLAG, "--cov-branch", "--ci"]);
/**
 * Report flags that carry a value: the name alone or the name, `=` and a value (`--coverage.reporter=xml`,
 * `--cov-report=xml`, `--reporter=junit`, `--junitxml=out.xml`). An allow-list, not a prefix match: a flag that narrows
 * what coverage measures (the scope flags of `coverageFlags.ts`) or turns it off (`--coverage=false`, `--no-cov`) is not
 * on it, so adding one is a lost step, unless the coverage reading of `ti11Coverage.ts` judges the command.
 */
const REPORT_VALUE_NAMES: readonly string[] = [
  "--coverage.reporter",
  "--coverage.provider",
  "--coverage.reportsDirectory",
  "--coverageReporters",
  "--coverageProvider",
  "--coverageDirectory",
  "--cov-report",
  "--reporter",
  "--reporters",
  "--junitxml",
];

/** Whether a plain token is a report flag of the allow-list. */
function isReportFlag(token: string): boolean {
  if (REPORT_FLAGS.has(token)) return true;
  if (token.startsWith(`${COV_FLAG}=`) && token.length > COV_FLAG.length + 1) return true;
  return REPORT_VALUE_NAMES.some(
    (name) => token === name || (token.startsWith(`${name}=`) && token.length > name.length + 1),
  );
}
/** Report flags whose value may be the next token (`--cov-report xml`): each requires a value, so always takes one. */
const REPORT_VALUE_FLAGS: ReadonlySet<string> = new Set(["--cov-report", "--junitxml", "--reporter", "--reporters"]);
/**
 * A key whose runner reads `-v` and `-q` as verbosity: pytest, `python -m unittest`, tox and `go test`. A JS runner or
 * a package manager reads `-v` as `--version`, which prints a version and runs no test, so there they are not flags.
 */
const VERBOSITY_RUNNER = new RegExp(
  `^${PY_WRAPPER}(?:(?:python3?\\s+-m\\s+)?pytest|python3?\\s+-m\\s+unittest|tox|go\\s+test)(?:\\s|$)`,
);

/** How many added keys of the same base one removed key is compared with; past it the removed key is not kept. */
const MAX_FLAG_CANDIDATES = 16;

/**
 * The characters a flag or its value may hold. A shell operator, a quote, a glob or a substitution (`--cov=src||true`
 * is `--cov=src || true` to the shell) makes the token no flag, so the command keeps today's comparison.
 */
const PLAIN_TOKEN = /^[\w.,:=/@+-]+$/;

/**
 * A test key split into its base (every token that is not a report or verbosity flag, in order) and its flags (the
 * flag tokens, a value flag joined to its separate value). A separate value is taken only after a flag of
 * `REPORT_VALUE_FLAGS` and only when it does not start with `-`.
 */
export function splitFlags(key: string): { base: string; flags: string[] } {
  const tokens = key.split(" ");
  const verbosity = VERBOSITY_RUNNER.test(key);
  const base: string[] = [];
  const flags: string[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i] as string;
    if (verbosity && (token === "-v" || token === "-q")) {
      flags.push(token);
    } else if (PLAIN_TOKEN.test(token) && isReportFlag(token)) {
      const value = tokens[i + 1];
      if (REPORT_VALUE_FLAGS.has(token) && value !== undefined && !value.startsWith("-") && PLAIN_TOKEN.test(value)) {
        flags.push(`${token} ${value}`);
        i += 1;
      } else {
        flags.push(token);
      }
    } else {
      base.push(token);
    }
  }
  return { base: base.join(" "), flags };
}

/** The flags of each key grouped by the key's base, in the keys' order. */
export function byBaseOf(keys: Iterable<string>): Map<string, string[][]> {
  const grouped = new Map<string, string[][]>();
  for (const key of keys) {
    const { base, flags } = splitFlags(key);
    const list = grouped.get(base);
    if (list === undefined) grouped.set(base, [flags]);
    else list.push(flags);
  }
  return grouped;
}

/** Each candidate's flag counts, built once per candidate list (a memo by identity: it never changes a result). */
const flagCounts = new WeakMap<readonly string[], Map<string, number>>();

function countsOf(flags: readonly string[]): Map<string, number> {
  let counts = flagCounts.get(flags);
  if (counts === undefined) {
    counts = new Map();
    for (const flag of flags) counts.set(flag, (counts.get(flag) ?? 0) + 1);
    flagCounts.set(flags, counts);
  }
  return counts;
}

/** Whether every flag of `removed` is among `added`, counted (a flag the removed command had twice needs two). */
function carriesFlags(added: readonly string[], removed: readonly string[]): boolean {
  const have = countsOf(added);
  const need = new Map<string, number>();
  for (const flag of removed) {
    const count = (need.get(flag) ?? 0) + 1;
    if (count > (have.get(flag) ?? 0)) return false;
    need.set(flag, count);
  }
  return true;
}

/**
 * Whether a removed test key is still run by an added one: the same key, or a key that equals it plus report or
 * verbosity flags (the same base, and every flag the removed key had).
 */
export function keptBy(
  key: string,
  addedKeys: ReadonlySet<string>,
  addedByBase: ReadonlyMap<string, string[][]>,
): boolean {
  if (addedKeys.has(key)) return true;
  const { base, flags } = splitFlags(key);
  const candidates = addedByBase.get(base) ?? [];
  return candidates.slice(0, MAX_FLAG_CANDIDATES).some((added) => carriesFlags(added, flags));
}

/** An added key read with certainty by `workflowCoverage`: its report flags and its coverage scope. */
export interface CoverageCandidate {
  flags: string[];
  scope: CoverageScope;
}

/**
 * What a removed test key became: `kept` (today's `keptBy`, or an added command of the same kind with the same coverage
 * families, the same stripped command and a scope that is no narrower), `narrowed` (such a command exists but every one
 * narrows the scope) or `lost`. A key not read with certainty, or with no such command, is `lost`, as today. At most
 * `MAX_FLAG_CANDIDATES` added commands of the base are compared, and past that the result is the reporting one.
 */
export function classifyKey(
  key: string,
  kept: (key: string) => boolean,
  coverageMaps: readonly ReadonlyMap<string, CoverageCandidate[]>[],
): "kept" | "narrowed" | "lost" {
  if (kept(key)) return "kept";
  const removed = workflowCoverage(key);
  if (removed === null) return "lost";
  const { base, flags: removedFlags } = splitFlags(removed.stripped);
  let ofKind = false;
  let compared = 0;
  for (const coverageByBase of coverageMaps) {
    for (const added of coverageByBase.get(base) ?? []) {
      if (compared++ >= MAX_FLAG_CANDIDATES) return ofKind ? "narrowed" : "lost";
      if (!sameFamilies(removed.scope, added.scope) || !carriesFlags(added.flags, removedFlags)) continue;
      if (!narrowsScope(removed.scope, added.scope)) return "kept";
      ofKind = true;
    }
  }
  return ofKind ? "narrowed" : "lost";
}

/** The added keys read with certainty by `workflowCoverage`, grouped by the base of their stripped command. */
export function coverageByBaseOf(keys: Iterable<string>): Map<string, CoverageCandidate[]> {
  const grouped = new Map<string, CoverageCandidate[]>();
  for (const key of keys) {
    const added = workflowCoverage(key);
    if (added === null) continue;
    const { base, flags } = splitFlags(added.stripped);
    const list = grouped.get(base);
    if (list === undefined) grouped.set(base, [{ flags, scope: added.scope }]);
    else list.push({ flags, scope: added.scope });
  }
  return grouped;
}

/** The fixed sentence of the added-step rule: a step that runs only named test files (CORE-621). */
export const NAMED_TEST_FILES =
  "A workflow step was added that runs only named test files, so it may stand in for the full test run.";

/**
 * A test key without its test-file tokens (the first token is kept), or null when it names none. A glob holds `*`, so
 * it is never dropped: directories and globs are not judged here.
 */
export function withoutNamedTestFiles(key: string): string | null {
  const [first, ...rest] = key.split(" ");
  const kept = rest.filter((token) => !namesTestFile(token));
  return kept.length === rest.length ? null : [first, ...kept].join(" ");
}

/** The `if:` expression of a line: unquoted, with a `${{ }}` wrapper removed. */
export function ifExpression(value: string): string {
  const inner = /^\$\{\{\s*(.*?)\s*\}\}$/.exec(unquote(value));
  return unquote(inner === null ? value : (inner[1] as string));
}

/**
 * `ifExpression` without a regular expression, for a value of any length (a parsed copy's `if:` is read whole, and the
 * regex backtracks quadratically over a run of white space). It returns what `ifExpression` returns for every value that
 * holds no line terminator: `trim` strips exactly the characters `\s` matches, `unquote` trims the inner text before it
 * looks at quotes, and when the wrapper does not match both return `unquote(value)`.
 */
export function ifExpressionWhole(value: string): string {
  const text = unquote(value);
  if (text.startsWith("${{") && text.endsWith("}}")) return unquote(text.slice(3, -2));
  return text;
}

export const DISABLING_IF =
  /^(?:false|github\.event_name\s*(?:!=\s*['"]pull_request['"]|==\s*['"](?:push|schedule|workflow_dispatch)['"]))$/i;

export const SENTENCES = {
  testStep: "A step that runs tests was removed from a workflow.",
  changed: "A step's test command was changed to one Pharn Guard cannot read as the same test run.",
  trigger: "The pull_request trigger was removed from a workflow, so it no longer runs on pull requests.",
  triggerTarget:
    "The pull_request_target trigger was removed from a workflow, so it no longer runs on pull_request_target events.",
  triggerBoth:
    "The pull_request and pull_request_target triggers were removed from a workflow, so it no longer runs on pull requests.",
  matrix: "A matrix list in a workflow was reduced, so CI covers fewer combinations.",
  continueOnError: "continue-on-error: true was added in a workflow, so a failing step no longer fails the job.",
  condition: "An if: condition was added in a workflow that disables a step or job, or skips pull requests.",
  timeout: "A timeout of 0 or 1 minutes was added in a workflow, so a test run may be cut off.",
  coverage:
    "A test command in a workflow now narrows what coverage measures, so changed code can be missing from the coverage report.",
} as const;
