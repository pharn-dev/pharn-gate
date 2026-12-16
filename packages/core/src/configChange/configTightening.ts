import { type PharnConfig, parseConfig, parseYamlSubset } from "../config.js";
import { isStricterMode } from "../testIntegrityMode.js";

// The config rule of the level of CONFIG_CHANGED_IN_DIFF (CORE-415): an edit of the Pharn Guard config in use is read as
// harmless only when it tightens one of three settings and leaves every other setting as it was.

/** Structural equality of two plain values: objects by key set, arrays in order, scalars by `===`. */
function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((item, index) => deepEqual(item, b[index]));
  }
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  const keys = Object.keys(left);
  if (keys.length !== Object.keys(right).length) return false;
  return keys.every((key) => Object.hasOwn(right, key) && deepEqual(left[key], right[key]));
}

/** A copy of the config without the three settings the rule compares apart, and without a section left empty. */
function withoutTightenable(config: PharnConfig): Record<string, unknown> {
  const { coverage, testIntegrity, ...rest } = config;
  const out: Record<string, unknown> = { ...rest };
  if (coverage !== undefined) {
    const { threshold: _threshold, exclude: _exclude, ...others } = coverage;
    if (Object.keys(others).length > 0) out.coverage = others;
  }
  if (testIntegrity !== undefined) {
    const { mode: _mode, ...others } = testIntegrity;
    if (Object.keys(others).length > 0) out.testIntegrity = others;
  }
  return out;
}

/**
 * The settings each section of the config knows, as `parseConfig` reads them. `parseConfig` skips a section key whose
 * value is null before it checks the name, so an unknown key written as `key: null` (or `key:`) parses. Kept here
 * rather than read from the parser: a key added to the config and missed here makes an edit a warning, never a note.
 */
const KNOWN_SECTION_KEYS: Readonly<Record<string, readonly string[]>> = {
  coverage: ["file", "format", "threshold", "exclude", "root"],
  setup: ["require", "expect"],
  test_integrity: ["mode"],
  dependencies: ["lookup", "min_age_days", "min_weekly_downloads"],
};

/** Whether every key of the raw map is a setting the config knows, null-valued keys included. */
function onlyKnownKeys(map: ReturnType<typeof parseYamlSubset>): boolean {
  for (const [section, value] of Object.entries(map)) {
    const known = KNOWN_SECTION_KEYS[section];
    if (known === undefined) return false;
    if (typeof value !== "object" || value === null || Array.isArray(value)) continue;
    for (const key of Object.keys(value)) if (!known.includes(key)) return false;
  }
  return true;
}

/**
 * The raw YAML map without the three settings the rule compares apart, and without a section left empty. Compared as
 * written, so a key `parseConfig` skips (a null value, unknown names and the three settings themselves included) still
 * counts as a difference.
 */
function rawWithoutTightenable(map: ReturnType<typeof parseYamlSubset>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...map };
  const strip = (section: string, keys: readonly string[]) => {
    const value = out[section];
    if (typeof value !== "object" || value === null || Array.isArray(value)) return;
    const rest: Record<string, unknown> = { ...value };
    // A null value stays: `parseConfig` reads it as unset, so stripping it would hide a key one copy adds or drops.
    for (const key of keys) if (rest[key] !== null) delete rest[key];
    if (Object.keys(rest).length > 0) out[section] = rest;
    else delete out[section];
  };
  strip("coverage", ["threshold", "exclude"]);
  strip("test_integrity", ["mode"]);
  return out;
}

/**
 * Whether the head copy of the config only tightens the base copy: `coverage.threshold` equal or raised,
 * `coverage.exclude` a subset of the base list (entries removed, none added), `test_integrity.mode` equal or stricter,
 * and every other setting structurally equal. A setting only one copy carries is a difference, except an exclusion
 * list that is absent on a side (read as empty). A copy that does not parse, or that carries a key the config does
 * not know (one with a null value included, unchanged or not), gives false.
 */
export function configOnlyTightens(baseText: string, headText: string): boolean {
  let base: PharnConfig;
  let head: PharnConfig;
  try {
    base = parseConfig(baseText);
    head = parseConfig(headText);
  } catch {
    return false;
  }

  const baseThreshold = base.coverage?.threshold;
  const headThreshold = head.coverage?.threshold;
  if (baseThreshold !== headThreshold) {
    if (baseThreshold === undefined || headThreshold === undefined || !(headThreshold > baseThreshold)) return false;
  }

  const baseExclude = new Set(base.coverage?.exclude ?? []);
  for (const entry of head.coverage?.exclude ?? []) if (!baseExclude.has(entry)) return false;

  const baseMode = base.testIntegrity?.mode;
  const headMode = head.testIntegrity?.mode;
  if (baseMode !== headMode) {
    if (baseMode === undefined || headMode === undefined || !isStricterMode(headMode, baseMode)) return false;
  }

  const baseRaw = parseYamlSubset(baseText);
  const headRaw = parseYamlSubset(headText);
  return (
    onlyKnownKeys(baseRaw) &&
    onlyKnownKeys(headRaw) &&
    deepEqual(withoutTightenable(base), withoutTightenable(head)) &&
    deepEqual(rawWithoutTightenable(baseRaw), rawWithoutTightenable(headRaw))
  );
}
