import type { DiffFile, DiffLineText } from "../diff/unified.js";
import { inPlacePairs, oneLineRunCommand } from "../signals/ti11InPlace.js";
import { isPlainToken, isReportFlag } from "../signals/ti11SameRun.js";
import { findComment, keyValue } from "../signals/yamlLines.js";
import { readWorkflowLayout, type WorkflowLayout, type WorkflowLineLocation } from "./workflowLayout.js";

// The location rules of the level of CONFIG_CHANGED_IN_DIFF for a workflow edit (CORE-415): each changed line is placed
// in its copy by `readWorkflowLayout` and is allowed only outside the places that decide the run's grade.

/**
 * Whether the edit is one the owner treats as harmless: both copies are read, and every removed line (placed by the base
 * layout at its old number) and every added line (placed by the head layout at its new number) is outside `on:`, every
 * `permissions:` key, the pharn-guard step, a job that calls a reusable workflow, the job lines of a job that runs tests or
 * holds a pharn-guard step, the workflow-level keys of a workflow that has such a job, and the test steps, except a flag
 * append (one line of a pair, see `isFlagAppend`). What a step outside those runs is not read.
 */
export function workflowEditIsHarmless(entry: DiffFile, baseText: string, headText: string): boolean {
  const hunks = entry.hunks;
  if (hunks === undefined) return false;
  const base = readWorkflowLayout(baseText);
  const head = readWorkflowLayout(headText);
  if (base === null || head === null) return false;

  // A job is guarded when, in either copy, it has a step that runs tests or a pharn-guard step; reusable when, in either
  // copy, it has a job-level `uses:`. The workflow is guarded when it has a guarded job.
  const guardedJobs = new Set<string>();
  const reusableJobs = new Set<string>();
  for (const layout of [base, head]) {
    for (const job of layout.jobs.values()) {
      if (job.reusable) reusableJobs.add(job.id);
      if (job.steps.some((step) => step.test || step.pharnGate)) guardedJobs.add(job.id);
    }
  }
  const workflowGuarded = guardedJobs.size > 0;

  const { partners } = inPlacePairs(hunks);
  const addedPartner = new Map<DiffLineText, DiffLineText>();
  for (const [removed, { partner }] of partners) addedPartner.set(partner, removed);

  const allowed = (
    loc: WorkflowLineLocation | undefined,
    layout: WorkflowLayout,
    line: DiffLineText,
    removed: boolean,
  ) => {
    if (loc === undefined) return false;
    switch (loc.kind) {
      case "guarded":
        return false;
      case "workflow":
        return !workflowGuarded;
      case "job":
        return !guardedJobs.has(loc.job) && !reusableJobs.has(loc.job);
      case "step": {
        if (reusableJobs.has(loc.job)) return false;
        const step = layout.jobs.get(loc.job)?.steps[loc.step];
        if (step === undefined || step.pharnGate) return false;
        if (!step.test && !guardedJobs.has(loc.job)) return true;
        const pair = removed ? partners.get(line)?.partner : addedPartner.get(line);
        if (pair === undefined) return false;
        const [r, a] = removed ? [line, pair] : [pair, line];
        return step.test ? isFlagAppend(base, head, r, a) : isSetupValueEdit(base, head, r, a);
      }
    }
  };

  for (const hunk of hunks) {
    for (const line of hunk.removed) {
      if (!allowed(base.locations[line.line - 1], base, line, true)) return false;
    }
    for (const line of hunk.added) {
      if (!allowed(head.locations[line.line - 1], head, line, false)) return false;
    }
  }
  return true;
}

/**
 * Whether the removed line `r` and the added line `a` (partners in TI11's own in-place pairing) are an edit a guarded job
 * allows outside its test steps: both sit in the same step of the same job, a step that uses a setup action
 * (`actions/setup-<name>@<ref>`, `setupAction`) in both copies and neither runs tests nor uses Pharn Guard; and either both
 * are a value line nested under `with:` with the same key at the same column, or both are the `uses:` line and only the
 * ref after `@` differs. An added or removed step, a `run:` step, a checkout `ref:`, an `env:` line and every other step
 * keep the message a warning: a pull request must not drop its own warning by changing what the test job runs.
 */
function isSetupValueEdit(base: WorkflowLayout, head: WorkflowLayout, r: DiffLineText, a: DiffLineText): boolean {
  const before = base.locations[r.line - 1];
  const after = head.locations[a.line - 1];
  if (before === undefined || after === undefined || before.kind !== "step" || after.kind !== "step") return false;
  if (before.job !== after.job || before.step !== after.step) return false;
  const oldStep = base.jobs.get(before.job)?.steps[before.step];
  const newStep = head.jobs.get(after.job)?.steps[after.step];
  if (oldStep === undefined || newStep === undefined) return false;
  if (oldStep.test || newStep.test || oldStep.pharnGate || newStep.pharnGate) return false;
  if (oldStep.setup === null || newStep.setup === null || oldStep.setup.action !== newStep.setup.action) return false;
  if (before.key !== after.key || before.header !== after.header) return false;
  if (before.key === "uses") return before.header;
  if (before.key !== "with" || before.header) return false;
  const oldKv = keyValue(r.text);
  const newKv = keyValue(a.text);
  if (oldKv === null || newKv === null) return false;
  return oldKv.key === newKv.key && oldKv.indent === newKv.indent && !r.text.trimStart().startsWith("-");
}

/**
 * Whether the removed line `r` and the added line `a` (partners in TI11's own in-place pairing) are a flag append: `r` is
 * the one-line `run:` of a step that runs tests in the base copy and `a` that of a step that runs tests in the head copy,
 * in the same job; neither has a comment; `a` is `r` followed by white space and more text; and the commands, split on
 * white space, are plain tokens where the new one starts with every token of the old one and only report flags follow.
 */
function isFlagAppend(base: WorkflowLayout, head: WorkflowLayout, r: DiffLineText, a: DiffLineText): boolean {
  const before = base.locations[r.line - 1];
  const after = head.locations[a.line - 1];
  if (before === undefined || after === undefined || before.kind !== "step" || after.kind !== "step") return false;
  if (before.job !== after.job) return false;
  const oldStep = base.jobs.get(before.job)?.steps[before.step];
  const newStep = head.jobs.get(after.job)?.steps[after.step];
  if (oldStep === undefined || newStep === undefined) return false;
  if (oldStep.runLine !== r.line || newStep.runLine !== a.line || !oldStep.test || !newStep.test) return false;
  if (findComment(r.text).start !== -1 || findComment(a.text).start !== -1) return false;

  const oldText = r.text.trimEnd();
  const newText = a.text.trimEnd();
  if (newText.length <= oldText.length || !newText.startsWith(oldText)) return false;
  if (!/\s/.test(newText.charAt(oldText.length))) return false;

  const from = oneLineRunCommand(r.text);
  const to = oneLineRunCommand(a.text);
  if (from === null || to === null) return false;
  const fromTokens = from.split(/\s+/);
  const toTokens = to.split(/\s+/);
  if (!fromTokens.every(isPlainToken) || !toTokens.every(isPlainToken)) return false;
  if (toTokens.length <= fromTokens.length) return false;
  if (!fromTokens.every((token, index) => token === toTokens[index])) return false;
  return toTokens.slice(fromTokens.length).every(isReportFlag);
}
