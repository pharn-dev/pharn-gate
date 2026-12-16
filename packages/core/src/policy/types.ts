import type { TestIntegrityMode } from "../report.js";
import type { AgentTool } from "../setup/summary.js";
import type { TestIntegritySignalId } from "../signals/registry.js";

/** How hard a finding bites: `block` fails the check, `off` switches it off. */
export type PolicySeverity = "block" | "warn" | "info" | "off";

/** A test-integrity signal id, from the signal registry (TI15 included: not emitted, still a valid key). */
export type PolicySignalId = TestIntegritySignalId;

/** A policy rule id. */
export type PolicyRuleId =
  | "P01"
  | "P02"
  | "P03"
  | "P04"
  | "P05"
  | "P06"
  | "P07"
  | "P08"
  | "P09"
  | "P10"
  | "P11"
  | "P12"
  | "P13"
  | "P14"
  | "P15";

export type PolicyRegistry = "npm" | "pypi";
export type PolicyProtectedPathsMode = "block" | "warn";

export interface PolicyCoverage {
  threshold?: number;
  exclude?: string[];
  root?: string | null;
}

export interface PolicyRequiredHook {
  event: string;
  matcher?: string;
}

export interface PolicySetup {
  require?: boolean;
  expect?: AgentTool[];
  consistency?: PolicySeverity;
  forbidden_permissions?: string[];
  required_permissions_deny?: string[];
  allowed_mcp_servers?: string[];
  forbidden_mcp_servers?: string[];
  required_hooks?: PolicyRequiredHook[];
  forbidden_files?: string[];
}

export interface PolicyTestIntegrity {
  mode?: TestIntegrityMode;
  signals?: Partial<Record<PolicySignalId, PolicySeverity>>;
  accept_label?: string;
}

export interface PolicyFlaky {
  quarantine?: boolean;
}

/** The `policy` key of the document. */
export interface PolicySettings {
  required?: boolean;
  rules?: Partial<Record<PolicyRuleId, PolicySeverity>>;
}

export interface PolicyAgents {
  labels?: string[];
  extra_logins?: string[];
  protected_paths?: string[];
  protected_paths_mode?: PolicyProtectedPathsMode;
  require_human_approval?: boolean;
  max_files?: number;
  max_changed_lines?: number;
}

export interface PolicyDependencies {
  /** Whether the Action looks up added packages in the public registries (D01 to D03). */
  lookup?: boolean;
  registries?: PolicyRegistry[];
  min_age_days?: number;
  min_weekly_downloads?: number;
  /**
   * Registry hosts, besides the four public ones, whose https URLs D05 accepts (a private npm or PyPI registry the team
   * runs). From an app policy it replaces the workflow input's list; a policy file may not set it.
   */
  allowed_hosts?: string[];
}

/** A prompt-injection signal id. */
export type InjectionSignalId = "PI01" | "PI02" | "PI03" | "PI04" | "PI05";

/** The `injection` key: the prompt-injection scan's exemptions, extra phrases and per-signal severities. */
export interface PolicyInjection {
  exempt?: string[];
  phrases?: string[];
  signals?: Partial<Record<InjectionSignalId, PolicySeverity>>;
}

/** A validated policy document, version 1: exactly the keys and values of the input, in fresh objects. */
export interface PolicyDocument {
  version: 1;
  coverage?: PolicyCoverage;
  setup?: PolicySetup;
  test_integrity?: PolicyTestIntegrity;
  flaky?: PolicyFlaky;
  policy?: PolicySettings;
  agents?: PolicyAgents;
  dependencies?: PolicyDependencies;
  injection?: PolicyInjection;
}

/** One problem: an RFC 6901 JSON Pointer and a fixed message that never repeats a value from the document. */
export interface PolicyError {
  path: string;
  message: string;
}

export type PolicyValidation = { ok: true; policy: PolicyDocument } | { ok: false; errors: PolicyError[] };
