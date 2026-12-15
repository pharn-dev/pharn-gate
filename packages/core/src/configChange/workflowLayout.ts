import { isBlockScalarHeader } from "../signals/ti11InPlace.js";
import { testKeysOfWhole } from "../signals/ti11Keys.js";
import { readWorkflowFilters } from "../signals/workflowFilters.js";
import {
  flowItems,
  indentOf,
  keyValueWhole,
  listItemWhole,
  scalarText,
  stripCommentWhole,
  unquote,
} from "../signals/yamlLines.js";
import { copyLines } from "./diffCopies.js";

// A linear, fail-closed reader of one workflow copy for the level of CONFIG_CHANGED_IN_DIFF (CORE-415) and for TI11's
// comparison of the two copies of a changed workflow (CORE-426): it gives each line a location (a guarded place, the
// workflow, a job, a step) and records each job's steps. It returns null for every shape it does not read with certainty,
// and null keeps the message a warning. One pass over the lines, constant work per line besides the shared helpers, each
// linear in the length of what it reads; no recursion; it never throws.
//
// By default a line of more than 400 characters refuses the copy (the level rule reads what the diff reader keeps). With
// `{ wholeLines: true }` that one refusal is skipped, so a copy that holds such a line is read whole; no other refusal
// changes. It also records what TI11 compares: the events of `on:`, each job's keys and `strategy.matrix` lists, and each
// step's keys and `run` lines. Those records add no refusal.

/** Where one line of a workflow sits. `guarded` is `on:`, a top-level or job-level `permissions:`, and the lines under them. */
export type WorkflowLineLocation =
  | { kind: "guarded" }
  | { kind: "workflow" }
  | { kind: "job"; job: string }
  | {
      kind: "step";
      job: string;
      step: number;
      /** The step-level key the line belongs to (`uses`, `with`, `run`, ...). */
      key: string;
      /** The line is that key's own line, not a line nested under it. */
      header: boolean;
    };

/** The value of one `key: value` line (comment stripped, trimmed) and its 1-based line. */
export interface WorkflowKey {
  value: string;
  line: number;
}

/** One line of a step's `run:` text: a one-line `run:` is its own line, a block scalar gives its non-blank content lines. */
export interface WorkflowRunLine {
  line: number;
  text: string;
}

/** One step of a job: its first line, the line of a one-line `run:`, and whether it runs tests or uses Pharn Guard. */
export interface WorkflowStep {
  firstLine: number;
  /** The line of a one-line `run:` value, else null. */
  runLine: number | null;
  /** The step's `run:` is a block scalar. */
  runBlock: boolean;
  /** The one-line `run:` or a line of the `run:` block is read as a test command by TI11. */
  test: boolean;
  /** The step's `uses:` names a local copy of the Pharn Guard action or a repository `pharn-guard`, `pharn-gate` or `pharn-ci`. */
  pharnGate: boolean;
  /** The step's `uses:` is `actions/setup-<name>@<ref>` (see `setupAction`), else null. */
  setup: SetupAction | null;
  /** Each step-level key (`id`, `name`, `run`, `if`, ...) with its value and line. */
  keys: Map<string, WorkflowKey>;
  /** The step's `run:` text line by line (empty without a `run:`). */
  runLines: WorkflowRunLine[];
}

/** A GitHub-owned setup action a step uses: `action` is `actions/setup-<name>`, `ref` what follows the `@`. */
export interface SetupAction {
  action: string;
  ref: string;
}

/** A list directly under `strategy.matrix`: the line of its key and its number of items. */
export interface WorkflowMatrixList {
  line: number;
  items: number;
}

/** One job: whether it calls a reusable workflow (a job-level `uses:`) and its steps in order. */
export interface WorkflowJob {
  id: string;
  /** The line of the job's id. */
  line: number;
  reusable: boolean;
  steps: WorkflowStep[];
  /** Each key at the job's key column with its value and line. */
  keys: Map<string, WorkflowKey>;
  /** The lists directly under `strategy.matrix`, by key. A matrix written as a flow mapping or an expression holds none. */
  matrix: Map<string, WorkflowMatrixList>;
}

/** One event the top-level `on:` names, and the line that names it. */
export interface WorkflowEvent {
  name: string;
  line: number;
}

/** The read of one workflow copy: the location of each line (index = line number - 1), its jobs by id and its events. */
export interface WorkflowLayout {
  locations: WorkflowLineLocation[];
  jobs: Map<string, WorkflowJob>;
  events: WorkflowEvent[];
}

/** What `readWorkflowLayout` may be asked. */
export interface WorkflowLayoutOptions {
  /** Read a line of more than 400 characters instead of refusing the copy. */
  wholeLines?: boolean;
}

/** The longest line the default mode reads. */
const MAX_LINE = 400;

const GUARDED: WorkflowLineLocation = { kind: "guarded" };
const WORKFLOW: WorkflowLineLocation = { kind: "workflow" };

/**
 * Whether a `uses:` value (unquoted, any case) names the Pharn Guard action: a local copy, or a repository `pharn-guard`
 * (the repository's name since CORE-1218), `pharn-gate` or `pharn-ci`.
 */
export function usesPharnGate(value: string): boolean {
  const text = value.trim().toLowerCase();
  if (text.startsWith("./")) return true;
  const slash = text.indexOf("/");
  if (slash <= 0) return false;
  const owner = text.slice(0, slash);
  if (owner.includes("@") || owner.includes(" ")) return false;
  const rest = text.slice(slash + 1);
  const end = rest.search(/[@/]/);
  const repo = end === -1 ? rest : rest.slice(0, end);
  return repo === "pharn-guard" || repo === "pharn-gate" || repo === "pharn-ci";
}

/**
 * The setup action a `uses:` value (unquoted) names: owner exactly `actions`, a repository whose name starts `setup-`,
 * no path inside it, and a ref after `@`. Anything else is null.
 */
export function setupAction(value: string): SetupAction | null {
  const match = /^(actions\/setup-[A-Za-z0-9._-]+)@([A-Za-z0-9._/-]+)$/.exec(value.trim());
  if (match === null) return null;
  return { action: match[1] as string, ref: match[2] as string };
}

/** Whether a value's quotes and brackets close on its line (a multi-line scalar or collection is not read). */
function valueCloses(value: string): boolean {
  const first = value[0];
  if (first === "[") return value.endsWith("]");
  if (first === "{") return value.endsWith("}");
  if (first === '"' || first === "'") return value.length >= 2 && value.endsWith(first);
  return true;
}

function isBlank(line: string): boolean {
  for (let i = 0; i < line.length; i++) if (line[i] !== " " && line[i] !== "\t") return false;
  return true;
}

/** The location of every line of a workflow copy and its jobs, or null when the copy is not read with certainty. */
export function readWorkflowLayout(text: string, options: WorkflowLayoutOptions = {}): WorkflowLayout | null {
  try {
    return read(text, options.wholeLines === true);
  } catch {
    return null;
  }
}

interface BlockScalar {
  keyCol: number;
  contentCol: number | null;
  loc: WorkflowLineLocation;
  /** The step whose `run:` this block is, so a test command in it marks the step. */
  runStep: WorkflowStep | null;
}

/** The block scalar a key line opens, when its value is a block-scalar header. */
function blockFor(
  kv: { value: string; indent: number } | null,
  loc: WorkflowLineLocation,
  runStep: WorkflowStep | null,
): BlockScalar | null {
  if (kv === null || !isBlockScalarHeader(kv.value)) return null;
  return { keyCol: kv.indent, contentCol: null, loc, runStep };
}

/**
 * The events a value on the `on:` line names: a flow list's items, else the scalar. A flow mapping with content on the
 * line is refused by the path-filter reader before this runs, so the copy is not read at all.
 */
function eventNames(value: string): string[] {
  return flowItems(value) ?? [unquote(value)];
}

/** Where the reader is inside the job-level `strategy:` key, to find the lists directly under `matrix:`. */
interface MatrixState {
  active: boolean;
  strategyCol: number | null;
  inMatrix: boolean;
  matrixCol: number | null;
  list: { key: string; line: number; dashCol: number | null; seen: Set<string> } | null;
}

function freshMatrix(active: boolean): MatrixState {
  return { active, strategyCol: null, inMatrix: false, matrixCol: null, list: null };
}

/**
 * A matrix scalar as one comparable item: a quoted value without its quotes and with its inner white space kept (so
 * `' smoke'` and `'smoke'` stay two items), an unquoted one trimmed (so `22`, `'22'` and `"22"` are one).
 */
function matrixItem(raw: string): string {
  const text = raw.trim();
  const first = text[0];
  if (text.length >= 2 && (first === '"' || first === "'") && text[text.length - 1] === first) return text.slice(1, -1);
  return text;
}

/**
 * The items of a one-line flow list under `matrix:`, split only at commas outside quotes and outside a nested `{}` or
 * `[]` (so `[{node: 20, os: linux}, {node: 22, os: linux}]` is two items). A nested item is kept as its trimmed text.
 * Null when the value is no flow list or its brackets do not close.
 */
function matrixFlowItems(value: string): string[] | null {
  const text = value.trim();
  if (!text.startsWith("[") || !text.endsWith("]")) return null;
  const items: string[] = [];
  let current = "";
  let quote: string | null = null;
  let depth = 0;
  for (const ch of text.slice(1, -1)) {
    if (quote !== null) {
      current += ch;
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === "{" || ch === "[") depth += 1;
    else if (ch === "}" || ch === "]") {
      depth -= 1;
      if (depth < 0) return null;
    } else if (ch === "," && depth === 0) {
      items.push(matrixItem(current));
      current = "";
      continue;
    }
    current += ch;
  }
  if (quote !== null || depth !== 0) return null;
  items.push(matrixItem(current));
  return items.filter((item) => item !== "");
}

/**
 * One line under a job-level `strategy:` key (nested deeper than the key, or a dash at its column). Records each list that
 * stands directly under `matrix:` with its number of distinct items: a flow list's items unquoted, a block list's scalar
 * items at its first dash column unquoted, so `[22, '22', "22"]` is one item; an item that is a mapping counts once.
 */
function trackMatrix(
  job: WorkflowJob,
  state: MatrixState,
  jobKeyCol: number,
  indent: number,
  isDash: boolean,
  kv: { key: string; value: string } | null,
  lineNo: number,
  body: string,
): void {
  if (indent <= jobKeyCol) return;
  if (state.strategyCol === null) state.strategyCol = indent;
  if (indent < state.strategyCol) {
    state.inMatrix = false;
    state.list = null;
    return;
  }
  if (!isDash && kv !== null && indent === state.strategyCol) {
    state.inMatrix = kv.key === "matrix" && kv.value === "";
    state.matrixCol = null;
    state.list = null;
    return;
  }
  if (!state.inMatrix || indent <= state.strategyCol) return;
  if (state.matrixCol === null) {
    if (isDash) {
      state.inMatrix = false;
      return;
    }
    state.matrixCol = indent;
  }
  if (indent < state.matrixCol) {
    state.list = null;
    return;
  }
  if (!isDash && kv !== null && indent === state.matrixCol) {
    state.list = null;
    if (kv.value !== "") {
      const items = matrixFlowItems(kv.value);
      if (items !== null) job.matrix.set(kv.key, { line: lineNo, items: new Set(items).size });
    } else {
      state.list = { key: kv.key, line: lineNo, dashCol: null, seen: new Set() };
    }
    return;
  }
  const list = state.list;
  if (list === null) return;
  if (isDash) {
    if (list.dashCol === null) list.dashCol = indent;
    if (indent === list.dashCol) {
      // A scalar item by its unquoted text; a mapping item (`- os: linux`) is one item of its own.
      list.seen.add(kv === null ? matrixItem(body.slice(1)) : `\u0000${lineNo}`);
      job.matrix.set(list.key, { line: list.line, items: list.seen.size });
    }
  } else if (list.dashCol === null) {
    state.list = null;
  }
}

function read(text: string, wholeLines: boolean): WorkflowLayout | null {
  // Every whole-file refusal of TI11's path-filter reader applies first, without being typed again.
  if (readWorkflowFilters(text) === null) return null;
  const lines = copyLines(text);
  if (lines[0]?.charCodeAt(0) === 0xfeff) lines[0] = (lines[0] as string).slice(1);

  const locations: WorkflowLineLocation[] = [];
  const jobs = new Map<string, WorkflowJob>();
  const events: WorkflowEvent[] = [];
  const topKeys = new Set<string>();
  let top: string | null = null;
  let onCol: number | null = null;
  let jobsCol: number | null = null;
  let job: WorkflowJob | null = null;
  let jobKeys = new Set<string>();
  let jobKeyCol: number | null = null;
  let jobKey: string | null = null;
  let matrix = freshMatrix(false);
  let stepsDashCol: number | null = null;
  let step: WorkflowStep | null = null;
  let stepKeys = new Set<string>();
  let stepKeyCol = 0;
  let stepKey = "";
  let block: BlockScalar | null = null;
  let current: WorkflowLineLocation = WORKFLOW;

  const place = (loc: WorkflowLineLocation): void => {
    locations.push(loc);
    current = loc;
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] as string;
    if (!wholeLines && line.length > MAX_LINE) return null;
    const lineNo = i + 1;

    if (block !== null) {
      if (isBlank(line)) {
        locations.push(block.loc);
        continue;
      }
      const spaces = indentOf(line);
      if (block.contentCol === null && spaces > block.keyCol) block.contentCol = spaces;
      if (block.contentCol !== null && spaces >= block.contentCol) {
        if (block.runStep !== null) {
          block.runStep.runLines.push({ line: lineNo, text: line });
          if (testKeysOfWhole(line).length > 0) block.runStep.test = true;
        }
        place(block.loc);
        continue;
      }
      // Less indented than the block's first line but more than its key: not a shape YAML reads.
      if (block.contentCol !== null && spaces > block.keyCol) return null;
      block = null;
    }

    if (isBlank(line)) {
      locations.push(current);
      continue;
    }
    const indent = indentOf(line);
    if (line[indent] === "\t") return null;
    const rest = line.slice(indent);
    if (rest.startsWith("#")) {
      locations.push(current);
      continue;
    }
    if (indent === 0 && (rest === "---" || rest.startsWith("--- ") || rest.startsWith("---\t"))) {
      place(WORKFLOW);
      continue;
    }

    const body = stripCommentWhole(line);
    const isDash = body === "-" || /^-\s/.test(body);
    const kv = keyValueWhole(line);
    if (isDash && kv === null) {
      // A `- item` line that is no mapping: a bare dash, a block scalar item, an item that does not close.
      if (listItemWhole(line) === null) return null;
      const item = body.slice(1).trim();
      if (isBlockScalarHeader(item) || !valueCloses(item)) return null;
    } else if (kv === null) {
      // A line that is neither a `key: value` line nor a `- ` item: a plain scalar continued on another line.
      return null;
    } else if (!valueCloses(kv.value)) {
      return null;
    }

    if (indent === 0) {
      if (isDash || kv === null) return null;
      if (topKeys.has(kv.key)) return null;
      topKeys.add(kv.key);
      top = kv.key;
      onCol = null;
      jobsCol = null;
      job = null;
      jobKeyCol = null;
      jobKey = null;
      if (top === "jobs" && kv.value !== "") return null;
      if (top === "on" && kv.value !== "" && !isBlockScalarHeader(kv.value)) {
        for (const name of eventNames(kv.value)) events.push({ name, line: lineNo });
      }
      const loc = top === "on" || top === "permissions" ? GUARDED : WORKFLOW;
      place(loc);
      block = blockFor(kv, loc, null);
      continue;
    }

    if (top === null) return null;
    if (top !== "jobs") {
      if (top === "on") {
        // The events of a block `on:` stand at its first indented level, as keys or as `- ` items.
        if (onCol === null) onCol = indent;
        if (indent === onCol) {
          const name = kv !== null ? kv.key : listItemWhole(line);
          if (name !== null && name !== "") events.push({ name, line: lineNo });
        }
      }
      const loc = top === "on" || top === "permissions" ? GUARDED : WORKFLOW;
      place(loc);
      block = blockFor(kv, loc, null);
      continue;
    }

    // Under `jobs:`.
    if (jobsCol === null) {
      if (isDash) return null;
      jobsCol = indent;
    }
    if (indent < jobsCol) return null;
    if (indent === jobsCol) {
      if (isDash || kv === null || kv.value !== "") return null;
      if (jobs.has(kv.key)) return null;
      job = { id: kv.key, line: lineNo, reusable: false, steps: [], keys: new Map(), matrix: new Map() };
      jobs.set(kv.key, job);
      jobKeys = new Set();
      jobKeyCol = null;
      jobKey = null;
      matrix = freshMatrix(false);
      stepsDashCol = null;
      step = null;
      place({ kind: "job", job: kv.key });
      continue;
    }
    if (job === null) return null;
    if (jobKeyCol === null) {
      if (isDash) return null;
      jobKeyCol = indent;
    }
    if (indent < jobKeyCol) return null;
    const jobLoc: WorkflowLineLocation = { kind: "job", job: job.id };

    if (indent === jobKeyCol && !isDash) {
      if (kv === null || jobKeys.has(kv.key)) return null;
      jobKeys.add(kv.key);
      job.keys.set(kv.key, { value: kv.value, line: lineNo });
      jobKey = kv.key;
      matrix = freshMatrix(jobKey === "strategy" && kv.value === "");
      if (jobKey === "steps") {
        if (kv.value !== "") return null;
        stepsDashCol = null;
        step = null;
      }
      if (jobKey === "uses") job.reusable = true;
      const loc = jobKey === "permissions" ? GUARDED : jobLoc;
      place(loc);
      block = blockFor(kv, loc, null);
      continue;
    }

    if (jobKey !== "steps") {
      // A list item at the key's column, or a line nested under the job-level key.
      if (matrix.active) trackMatrix(job, matrix, jobKeyCol, indent, isDash, kv, lineNo, body);
      const loc = jobKey === "permissions" ? GUARDED : jobLoc;
      place(loc);
      block = blockFor(kv, loc, null);
      continue;
    }

    // Under `steps:`.
    if (stepsDashCol === null) {
      if (!isDash) return null;
      stepsDashCol = indent;
    }
    if (indent < stepsDashCol) return null;

    let stepKv = null as typeof kv;
    if (isDash && indent === stepsDashCol) {
      // A new step, which must be a mapping written as `- key: value`.
      if (kv === null) return null;
      step = {
        firstLine: lineNo,
        runLine: null,
        runBlock: false,
        test: false,
        pharnGate: false,
        setup: null,
        keys: new Map(),
        runLines: [],
      };
      job.steps.push(step);
      stepKeys = new Set();
      stepKeyCol = kv.indent;
      stepKv = kv;
    } else {
      if (step === null || indent < stepKeyCol) return null;
      if (!isDash && indent === stepKeyCol) stepKv = kv;
    }

    if (stepKv !== null) stepKey = stepKv.key;
    const loc: WorkflowLineLocation = {
      kind: "step",
      job: job.id,
      step: job.steps.length - 1,
      key: stepKey,
      header: stepKv !== null,
    };
    let runStep: WorkflowStep | null = null;
    if (stepKv !== null) {
      if (stepKeys.has(stepKv.key)) return null;
      stepKeys.add(stepKv.key);
      step.keys.set(stepKv.key, { value: stepKv.value, line: lineNo });
      if (stepKv.key === "run") {
        if (stepKv.value === "") return null;
        if (isBlockScalarHeader(stepKv.value)) {
          step.runBlock = true;
          runStep = step;
        } else {
          step.runLine = lineNo;
          step.runLines.push({ line: lineNo, text: line });
          step.test = testKeysOfWhole(line).length > 0;
        }
      } else if (stepKv.key === "uses") {
        if (stepKv.value === "" || isBlockScalarHeader(stepKv.value)) return null;
        // YAML's escapes are wider than the JSON decoding `scalarText` uses.
        if (stepKv.value.startsWith('"') && stepKv.value.includes("\\")) return null;
        const used = scalarText(stepKv.value);
        step.pharnGate = usesPharnGate(used);
        step.setup = setupAction(used);
      }
    }
    place(loc);
    block = blockFor(kv, loc, runStep);
  }

  return { locations, jobs, events };
}
