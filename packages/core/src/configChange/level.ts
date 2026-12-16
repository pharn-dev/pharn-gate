import type { DiffFile } from "../diff/unified.js";
import type { ConfigSource } from "../gateInputs.js";
import type { OmittedSignals, TestIntegrityMode, TestIntegritySignal } from "../report.js";
import { isWorkflowFile } from "../signals/signalFiles.js";
import type { TestSources } from "../testSources.js";
import { configOnlyTightens } from "./configTightening.js";
import { copiesMatchDiff, modifiedInPlace } from "./diffCopies.js";
import { workflowEditIsHarmless } from "./workflowEdit.js";

// The level of CONFIG_CHANGED_IN_DIFF (CORE-415): a note (`info`) when every file the message names is edited in a way the
// owner treats as harmless, else a warning. The rules are the owner's four workflow conditions and three config
// tightenings, read as narrowly as the readers can read them: every shape they do not read keeps the warning.

/** What the level rules read; `check()` builds it once. */
export interface ConfigChangeFacts {
  /** `changedConfigPaths(...)`: the paths the message names. */
  changedPaths: readonly string[];
  /** The repo path of the config in use, or null when it is outside the repo. */
  configPath: string | null;
  diff: readonly DiffFile[];
  configSource: ConfigSource | undefined;
  /** The config's text at the merge base and the text the change leaves. */
  configCopies: { base: string; head: string } | undefined;
  /** The resolved test-integrity mode. */
  mode: TestIntegrityMode;
  testSources: TestSources | undefined;
  /** The detector output, before org-policy overrides. */
  signals: readonly TestIntegritySignal[];
  omitted: readonly OmittedSignals[];
  /** No `linguist-vendored` entry was split off the diff the signals read. */
  signalsReadWholeDiff: boolean;
  /** The files a signal reads that were cut by the changed-line cap or the line-length cap. */
  cutFiles: readonly string[];
}

/**
 * The signals that read a workflow's commands, a test script and the Pharn Guard config: TI10, TI11 and TI14. Any of them in
 * the run keeps the warning. Written as one pattern, not a list of ids: the registry (`signals/registry.ts`) is the one
 * place core lists the signal ids.
 */
const WORKFLOW_SIGNALS = /^TI(?:10|11|14)$/;

function configEditIsInfo(facts: ConfigChangeFacts, path: string): boolean {
  const { configCopies } = facts;
  if (facts.configSource !== "merge-base" || configCopies === undefined) return false;
  const entry = modifiedInPlace(facts.diff, path);
  if (entry === null) return false;
  if (!copiesMatchDiff(entry, configCopies.base, configCopies.head)) return false;
  return configOnlyTightens(configCopies.base, configCopies.head);
}

/** Whether the run's state lets any workflow edit be read: signals ran over the whole diff and none flagged a workflow. */
function workflowRunIsClean(facts: ConfigChangeFacts): boolean {
  if (facts.mode === "off" || !facts.signalsReadWholeDiff || facts.cutFiles.length > 0) return false;
  if (facts.signals.some((signal) => WORKFLOW_SIGNALS.test(signal.id))) return false;
  return !facts.omitted.some((omitted) => WORKFLOW_SIGNALS.test(omitted.id));
}

function workflowEditIsInfo(facts: ConfigChangeFacts, path: string): boolean {
  if (!isWorkflowFile(path)) return false;
  const entry = modifiedInPlace(facts.diff, path);
  if (entry === null) return false;
  const sources = facts.testSources;
  if (sources === undefined || "unavailable" in sources.base || "unavailable" in sources.head) return false;
  const base = sources.base.files.find((file) => file.path === path);
  const head = sources.head.files.find((file) => file.path === path);
  if (base === undefined || head === undefined) return false;
  if (!copiesMatchDiff(entry, base.text, head.text)) return false;
  return workflowEditIsHarmless(entry, base.text, head.text);
}

/**
 * Whether every path the message names meets its rule: the config in use when the change only tightens it, every other
 * path (a workflow) when the edit is read as harmless. False for no path, and false on any error while reading a copy,
 * which gives today's level and never fails the run.
 */
export function configChangeIsInfo(facts: ConfigChangeFacts): boolean {
  try {
    if (facts.changedPaths.length === 0) return false;
    let runChecked: boolean | undefined;
    for (const path of facts.changedPaths) {
      if (facts.configPath !== null && path === facts.configPath) {
        if (!configEditIsInfo(facts, path)) return false;
        continue;
      }
      runChecked ??= workflowRunIsClean(facts);
      if (!runChecked || !workflowEditIsInfo(facts, path)) return false;
    }
    return true;
  } catch {
    return false;
  }
}
