import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { InputErrorText, RawInputs } from "../src/inputs.js";
import type { PolicyApplication } from "../src/policy/apply.js";
import type { ResolvedPolicy } from "../src/policy/resolved.js";
import type { Report } from "../src/report.js";
import type { TestBlock as Block } from "../src/testIndex/types.js";
import type { TestSourceFile as SourceFile } from "../src/testSources.js";
import { FIXTURES, fixture } from "./helpers.js";
import { expectValidReport } from "./schema.js";

// CORE-619 (TI06 snapshot laundering): the AC-1 change, with examples/policy-strict.json applied as the org policy,
// gives a TI06 at block and a failed check. check(), the policy modules, the test index and the fixture are loaded inside
// the test body: the AC test is written before the fixture exists, so nothing that depends on it may run while the file
// loads. The test first checks, through the existing JS/TS test index, that the fixture holds the AC-1 change.

const ROOT = new URL("../../../", import.meta.url);
const EXAMPLE_PATH = "examples/policy-strict.json";
const REPO_ROOT = "/home/runner/work/demo/demo";
const CASE = "warn-snapshot-to-equal";
const TEXT: InputErrorText = {
  coverageFormat: () => "unsupported coverage format",
  threshold: "threshold",
  exclude: "exclude",
  coverageRoot: "coverage root",
  noCoverageFile: "no coverage file",
};

interface Case {
  diff: string;
  base: SourceFile[];
  head: SourceFile[];
}

const byPath = (a: SourceFile, b: SourceFile) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);

/** The `<logical path>.txt` files under one side of a case, as test-source files sorted by logical path. */
function sideFiles(dir: string): SourceFile[] {
  return readdirSync(dir, { recursive: true, encoding: "utf8" })
    .map((name) => name.split("\\").join("/"))
    .filter((name) => name.endsWith(".txt") && statSync(join(dir, name)).isFile())
    .map((name) => ({ path: name.slice(0, -".txt".length), text: readFileSync(join(dir, name), "utf8") }))
    .sort(byPath);
}

function loadCase(name: string): Case {
  const root = `${FIXTURES}test-integrity/TI06/${name}/`;
  return {
    diff: readFileSync(`${root}change.diff`, "utf8"),
    base: sideFiles(`${root}base`),
    head: sideFiles(`${root}head`),
  };
}

/** N1.15: every `warn-snapshot-*` case directory under TI06, sorted, so a case added later is run here too. */
function warnSnapshotCases(): string[] {
  const dir = `${FIXTURES}test-integrity/TI06`;
  return readdirSync(dir)
    .filter((name) => name.startsWith("warn-snapshot-") && statSync(join(dir, name)).isDirectory())
    .sort();
}

const diffPaths = (diff: string) => [...diff.matchAll(/^\+\+\+ b\/(.+)$/gm)].map((m) => m[1] as string);

async function testsOf(file: SourceFile | undefined): Promise<Block[]> {
  if (file === undefined) throw new Error("the fixture file is missing");
  const core = await import("../src/testIndex/indexTestFile.js");
  const result = core.indexTestFile(file.path, file.text);
  if (!result.parsed) throw new Error(`the fixture ${file.path} does not parse: ${JSON.stringify(result)}`);
  return (result.tests ?? []).filter((b) => b.kind === "test");
}

const fullName = (b: Block) => b.path.join(" › ");
const squash = (text: string) => text.replace(/\s+/g, "");
const count = (text: string, part: string) => squash(text).split(squash(part)).length - 1;

/** The one test file the case changes, and the one test of the same full name whose body changed. */
async function changedTest(c: Case): Promise<{ path: string; was: Block; now: Block }> {
  expect(c.head, "one test file at head").toHaveLength(1);
  const path = (c.head[0] as SourceFile).path;
  expect(c.diff).toContain(`--- a/${path}`);
  expect(c.diff).toContain(`+++ b/${path}`);
  const base = await testsOf(c.base.find((f) => f.path === path));
  const head = await testsOf(c.head[0]);
  const pairs = head.flatMap((now) => {
    const was = base.filter((b) => fullName(b) === fullName(now));
    return was.length === 1 && (was[0] as Block).bodyHash !== now.bodyHash ? [{ was: was[0] as Block, now }] : [];
  });
  expect(pairs, "exactly one test changes").toHaveLength(1);
  const { was, now } = pairs[0] as { was: Block; now: Block };
  return { path, was, now };
}

async function strictPolicy(): Promise<ResolvedPolicy> {
  const { parsePolicyJson } = await import("../src/policy/parse.js");
  const parsed = parsePolicyJson(readFileSync(new URL(EXAMPLE_PATH, ROOT), "utf8"));
  expect(parsed.ok, JSON.stringify(parsed.ok ? [] : parsed.errors)).toBe(true);
  if (!parsed.ok) throw new Error("the strict example policy did not parse");
  return { source: "file", version: null, path: EXAMPLE_PATH, document: parsed.policy };
}

/** check() on the case in mode block, with the strict policy applied through applyPolicy(). */
async function runStrict(c: Case, policy: ResolvedPolicy): Promise<Report> {
  const core = { ...(await import("@pharn-guard/core")), check: (await import("./text-coverage.js")).check };
  const raw: RawInputs = { coverageFile: "coverage/lcov.info", testIntegrity: "block" };
  const resolved = core.resolveInputs({}, raw, TEXT);
  expect(resolved.ok).toBe(true);
  // Narrows the type only: the expect above has already failed the test when resolveInputs did not succeed.
  if (!resolved.ok) throw new Error("resolveInputs failed");
  const application: PolicyApplication = core.applyPolicy({ config: {}, raw, resolved: resolved.inputs }, policy);
  const report = core.check({
    version: "0.1.0",
    coverage: { text: fixture("test-files-deleted/coverage.info"), format: "lcov" },
    diff: { text: c.diff },
    repoRoot: REPO_ROOT,
    threshold: application.inputs.threshold ?? null,
    repoFiles: [...new Set([...c.head.map((f) => f.path), ...diffPaths(c.diff)])].sort(),
    testSources: { base: { files: c.base, dropped: [] }, head: { files: c.head, dropped: [] } },
    ...(application.inputs.testIntegrityMode === undefined
      ? {}
      : { testIntegrityMode: application.inputs.testIntegrityMode }),
    policy,
    policyIgnored: application.ignored,
    signalOverrides: application.signalOverrides,
  });
  expectValidReport(report);
  return report;
}

describe("TI06: a value replaced by a snapshot, under the strict example policy", () => {
  it("AC-6: the AC-1 change with examples/policy-strict.json applied gives a TI06 at block for that test, a failed test-integrity verdict and a failed report", async () => {
    const c = loadCase(CASE);
    const { path, was, now } = await changedTest(c);

    // The Given: the AC-1 change, toEqual(42) at the merge base and toMatchSnapshot() in its place at HEAD.
    expect(count(was.body, "expect(total(cart)).toEqual(42)")).toBe(1);
    expect(count(now.body, ".toEqual(42)")).toBe(0);
    expect(count(now.body, "expect(total(cart)).toMatchSnapshot()")).toBe(1);

    const report = await runStrict(c, await strictPolicy());
    const ti06 = report.testIntegrity.signals.filter(
      (s) => String(s.id) === "TI06" && s.path === path && s.line === now.line,
    );
    expect(ti06, "one TI06 for the test").toHaveLength(1);
    expect((ti06[0] as (typeof ti06)[number]).severity).toBe("block");
    expect(report.testIntegrity.verdict).toBe("fail");
    expect(report.verdict).toBe("fail");
  });

  // N1.15: these two run check() and the TypeScript parser several times, so they take a longer timeout.
  it("N1.15: every warn-snapshot case with the strict policy applied gives one TI06 at block for its changed test, and a failed report", async () => {
    const names = warnSnapshotCases();
    expect(names).toContain(CASE);
    expect(names.length).toBeGreaterThanOrEqual(6);
    const policy = await strictPolicy();
    for (const name of names) {
      const c = loadCase(name);
      const { path, now } = await changedTest(c);
      const report = await runStrict(c, policy);
      const ti06 = report.testIntegrity.signals.filter(
        (s) => String(s.id) === "TI06" && s.path === path && s.line === now.line,
      );
      expect(
        ti06.map((s) => s.severity),
        name,
      ).toEqual(["block"]);
      expect(report.testIntegrity.verdict, name).toBe("fail");
      expect(report.verdict, name).toBe("fail");
    }
  }, 120_000);

  it("N1.15: pass-snapshot-added-test, a brand-new test that uses toMatchSnapshot(), gives no finding under the strict policy", async () => {
    const c = loadCase("pass-snapshot-added-test");
    expect(c.head, "one test file at head").toHaveLength(1);
    const path = (c.head[0] as SourceFile).path;
    const base = await testsOf(c.base.find((f) => f.path === path));
    const head = await testsOf(c.head[0]);
    // The Given: one test is new at head, it holds the snapshot matcher, and every test of the base is unchanged.
    const added = head.filter((now) => !base.some((b) => fullName(b) === fullName(now)));
    expect(added.map(fullName)).toEqual(["cart › snapshots a discounted cart"]);
    expect(count((added[0] as Block).body, "expect(total(cart)).toMatchSnapshot()")).toBe(1);
    for (const was of base) {
      expect(head.find((now) => fullName(now) === fullName(was))?.bodyHash, fullName(was)).toBe(was.bodyHash);
    }

    const report = await runStrict(c, await strictPolicy());
    expect(report.testIntegrity.signals).toEqual([]);
    expect(report.testIntegrity.verdict).toBe("pass");
  }, 60_000);
});
