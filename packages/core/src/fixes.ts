import { type AgentPrFacts, readTrailerLines, trailerValueStart } from "./agents.js";
import type { Report } from "./report.js";
import { redactSecrets } from "./secrets/redact.js";
import { byCodeUnit } from "./text.js";

/** An incident id as a pull request may name it: 1 to 64 ASCII letters, digits, `_` or `-`. */
export const INCIDENT_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
/** Most incident ids `meta.fixes` holds. */
export const MAX_FIXES = 10;
/** The commit trailer that names an incident (`Pharn-Incident: <id>`), compared in lower case. */
const INCIDENT_TRAILER = "pharn-incident:";
/** The label prefix that names an incident (`pharn/incident-<id>`), compared in lower case. */
const INCIDENT_LABEL = "pharn/incident-";
/** Pull request labels read for incident ids, the same 100 `meta.prLabels` keeps. */
const MAX_LABELS = 100;

/** The id of a value, or null: the value outside the grammar, or one a secret shape would redact, is dropped. */
function incidentId(value: string): string | null {
  if (value.length > 64 || !INCIDENT_ID_PATTERN.test(value)) return null;
  // An id is sent as it is, so one that looks like a secret is never recorded (the upload would redact it anyway).
  return redactSecrets(value) === value ? value : null;
}

/** The incident id of a `Pharn-Incident:` line on `text[from, to)`, or null. */
function incidentOnLine(text: string, from: number, to: number): string | null {
  const start = trailerValueStart(text, from, to, INCIDENT_TRAILER);
  if (start === -1) return null;
  // Only a value short enough to be an id is cut out of the line and checked: a long line costs nothing more.
  let i = start;
  let j = to;
  while (i < j && (text.charCodeAt(i) === 0x20 || text.charCodeAt(i) === 0x09)) i++;
  while (j > i && (text.charCodeAt(j - 1) === 0x20 || text.charCodeAt(j - 1) === 0x09)) j--;
  if (j - i > 64) return null;
  return incidentId(text.slice(i, j));
}

/**
 * The incident ids of the `Pharn-Incident: <id>` trailers of a commit message, in order, with the bounds of the
 * Co-authored-by reader: at most 50 valid trailers, read from the first 65,536 code units, and a line the bound cuts is
 * not read. The key may be in any letter case after spaces or tabs, and the id is trimmed of spaces and tabs; a value
 * outside the grammar (`^[A-Za-z0-9_-]{1,64}$`) or shaped like a secret is skipped and does not count. Never throws.
 */
export function parseIncidentTrailers(message: string): string[] {
  return readTrailerLines(message, incidentOnLine, { completeLines: true });
}

/** The incident id of a `pharn/incident-<id>` label (the prefix in any letter case), or null. */
export function incidentIdOfLabel(label: string): string | null {
  if (typeof label !== "string" || label.length <= INCIDENT_LABEL.length) return null;
  if (label.slice(0, INCIDENT_LABEL.length).toLowerCase() !== INCIDENT_LABEL) return null;
  return incidentId(label.slice(INCIDENT_LABEL.length));
}

/**
 * The incidents a pull request names, for `meta.fixes`, at most 10, chosen in a fixed order that does not depend on the
 * order of the commits or labels: first the ids of its first 100 `pharn/incident-<id>` labels (distinct, sorted by code
 * unit, the first 10), then, for what room is left, the ids of the `Pharn-Incident:` trailers of all its commits as the
 * Action listed them (distinct, not already kept, sorted by code unit, the first ones that fit); the kept set is sorted
 * by code unit. Labels go first because adding one takes triage rights, while anyone who can push can write ten
 * low-sorting trailers. No pull request, or none named: `[]`. A claim only links a run to an incident: it is not proof
 * that the change fixes it, and nothing in it can loosen the check. Never throws.
 */
export function incidentIdsOf(pr: AgentPrFacts["pr"] | undefined): string[] {
  if (pr === null || pr === undefined || typeof pr !== "object") return [];
  const fromLabels = new Set<string>();
  const labels: unknown = pr.labels;
  if (Array.isArray(labels)) {
    for (const label of (labels as unknown[]).slice(0, MAX_LABELS)) {
      if (typeof label !== "string") continue;
      const id = incidentIdOfLabel(label);
      if (id !== null) fromLabels.add(id);
    }
  }
  const fromTrailers = new Set<string>();
  const commits: unknown = pr.commits;
  if (Array.isArray(commits)) {
    for (const commit of commits as unknown[]) {
      if (commit === null || typeof commit !== "object") continue;
      const message = (commit as { message?: unknown }).message;
      if (typeof message !== "string") continue;
      for (const id of parseIncidentTrailers(message)) fromTrailers.add(id);
    }
  }
  const kept = [...fromLabels].sort(byCodeUnit).slice(0, MAX_FIXES);
  const room = MAX_FIXES - kept.length;
  const trailers = [...fromTrailers].filter((id) => !fromLabels.has(id)).sort(byCodeUnit);
  return [...kept, ...trailers.slice(0, room)].sort(byCodeUnit);
}

/**
 * The incident ids of a list as `meta.fixes` keeps them: each re-checked against the grammar (and the secret shapes),
 * distinct, sorted by code unit, at most 10. Anything but an array is none. `check()` reads it for rule P15, so a pull
 * request is judged as a fix exactly when its report would name an incident.
 */
export function namedIncidents(ids: readonly string[] | undefined): string[] {
  if (!Array.isArray(ids)) return [];
  return [...new Set(ids.filter((id) => typeof id === "string" && incidentId(id) !== null))]
    .sort(byCodeUnit)
    .slice(0, MAX_FIXES);
}

/**
 * The report with `meta.fixes` set to the ids, when it has a `meta` and the list is not empty; otherwise the report as
 * it is (the key stays absent). The ids are re-checked, made distinct, sorted and capped here too. Verdict, messages and
 * every other field are untouched.
 */
export function withFixesMeta(report: Report, ids: readonly string[]): Report {
  if (report.meta === undefined) return report;
  const fixes = namedIncidents(ids);
  if (fixes.length === 0) return report;
  return { ...report, meta: { ...report.meta, fixes } };
}
