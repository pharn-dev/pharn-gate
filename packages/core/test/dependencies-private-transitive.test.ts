import { describe, expect, it } from "vitest";
import type { CheckInput } from "../src/check.js";
import { planDependencyLookups } from "../src/dependencies/check.js";
import type { DependencyLookupResult } from "../src/dependencies/lookup.js";
import { type DependencySettingsLayers, resolveDependencySettings } from "../src/dependencies/settings.js";
import { parseUnifiedDiff } from "../src/diff/unified.js";
import type { TestSources } from "../src/testSources.js";
import { dependencyCase, run } from "./dependencies-helpers.js";

// CORE-1248: a package the lockfile already installs from a private host (a transitive dependency) that the pull request
// now declares directly. fixtures/dependencies/lookups-private-transitive adds `corp-utils` to package.json and
// `corp-pyutils` to pyproject.toml, both resolved, unchanged, from npm.corp.example in package-lock.json and uv.lock, and
// the public `left-pad` and `idna`, new in both lockfiles. The private names must never be planned for a public lookup,
// whether or not the host is allowed, and must never produce D01; D05 still judges only new or moved sources.

const CASE = "lookups-private-transitive";
const HOST = "npm.corp.example";
const HEAD_TIME = Date.UTC(2026, 10, 8);
const PRIVATE_NAMES = ["corp-utils", "corp-pyutils"];

type Side = "base" | "head";

/** The case's check input, with each side's files passed through `edit` (path, text) first. */
function caseInput(
  extra: Partial<CheckInput> = {},
  edit?: (side: Side, path: string, text: string) => string,
): CheckInput {
  const input = dependencyCase(CASE, extra);
  if (edit === undefined) return input;
  const sources = input.dependencySources as TestSources;
  const side = (name: Side) => {
    const files = sources[name];
    if ("unavailable" in files) return files;
    return { ...files, files: files.files.map((file) => ({ ...file, text: edit(name, file.path, file.text) })) };
  };
  return { ...input, dependencySources: { base: side("base"), head: side("head") } };
}

function planned(input: CheckInput, layers: DependencySettingsLayers) {
  const diff = parseUnifiedDiff((input.diff as { text: string }).text);
  return planDependencyLookups(
    diff,
    input.dependencySources as TestSources,
    input.repoFiles,
    resolveDependencySettings(layers),
  );
}

/** A registry that knows none of the names: every planned package is `not-found`. */
const NOT_FOUND: DependencyLookupResult[] = [
  { ecosystem: "npm", name: "corp-utils", outcome: "not-found" },
  { ecosystem: "npm", name: "left-pad", outcome: "not-found" },
  { ecosystem: "pypi", name: "corp-pyutils", outcome: "not-found" },
  { ecosystem: "pypi", name: "idna", outcome: "not-found" },
];

const WITH_HOST: DependencySettingsLayers = { input: "lookup", allowedHosts: [HOST] };
const NO_HOST: DependencySettingsLayers = { input: "lookup" };

const PUBLIC_ONLY = {
  planned: [
    { ecosystem: "npm", name: "left-pad" },
    { ecosystem: "pypi", name: "idna" },
  ],
  overCap: 0,
};

describe("a private transitive package that becomes a direct dependency (CORE-1248)", () => {
  it("is left out of the lookup plan, and the new public packages stay in it", () => {
    expect(planned(caseInput(), WITH_HOST)).toEqual(PUBLIC_ONLY);
    expect(planned(caseInput(), NO_HOST)).toEqual(PUBLIC_ONLY);
  });

  it("produces no D01 when the registry does not know it, while the public packages do; the report validates", () => {
    for (const layers of [WITH_HOST, NO_HOST]) {
      const report = run(
        caseInput({ dependencySettings: layers, dependencyLookups: { headTime: HEAD_TIME, results: NOT_FOUND } }),
      );
      expect(report.dependencies?.lookups).toBe("done");
      expect(report.dependencies?.checked).toBe(6);
      expect(report.dependencies?.signals.map((s) => [s.id, s.ecosystem, s.path, s.name])).toEqual([
        ["D01", "npm", "package.json", "left-pad"],
        ["D01", "pypi", "pyproject.toml", "idna"],
      ]);
      expect(report.messages.filter((m) => m.code === "DEPENDENCY_D01")).toHaveLength(1);
      const text = JSON.stringify(report);
      expect(text).not.toContain(HOST);
      for (const name of PRIVATE_NAMES) expect(text).not.toContain(name);
    }
  });

  it("raises no D05 for the unchanged private entries, with or without the allowed host", () => {
    for (const layers of [{ allowedHosts: [HOST] }, {}]) {
      const report = run(caseInput({ dependencySettings: layers }));
      expect(report.dependencies?.signals.filter((s) => s.id === "D05")).toEqual([]);
    }
  });

  it("still raises D05 for a private source the pull request moves, unless the host is allowed, and never looks it up", () => {
    const moved = (side: Side, path: string, text: string) =>
      side === "head" && path === "package-lock.json"
        ? text.replace("corp-utils/-/corp-utils-2.0.0.tgz", "corp-utils/-/corp-utils-2.0.1.tgz")
        : text;
    const d05 = (layers: DependencySettingsLayers) =>
      (run(caseInput({ dependencySettings: layers }, moved)).dependencies?.signals ?? [])
        .filter((s) => s.id === "D05")
        .map((s) => [s.path, s.name]);
    expect(d05({})).toEqual([["package-lock.json", "corp-utils"]]);
    expect(d05({ allowedHosts: [HOST] })).toEqual([]);
    expect(planned(caseInput({}, moved), WITH_HOST)).toEqual(PUBLIC_ONLY);
  });

  it("leaves out a transitive package the lockfile resolves from git, with no D05 for the unchanged entry", () => {
    const git = (_side: Side, path: string, text: string) =>
      path === "package-lock.json"
        ? text.replace(
            "https://npm.corp.example/api/npm/npm/corp-utils/-/corp-utils-2.0.0.tgz",
            "git+ssh://git@github.com/corp/corp-utils.git#0123456789abcdef0123456789abcdef01234567",
          )
        : text;
    expect(planned(caseInput({}, git), NO_HOST)).toEqual(PUBLIC_ONLY);
    const report = run(caseInput({ dependencySettings: NO_HOST }, git));
    expect(report.dependencies?.signals.filter((s) => s.id === "D05")).toEqual([]);
  });

  it("leaves it out even when the merge-base copy of the lockfile cannot be parsed", () => {
    const broken = (side: Side, path: string, text: string) =>
      side === "base" && path === "package-lock.json" ? "{" : text;
    expect(planned(caseInput({}, broken), WITH_HOST)).toEqual(PUBLIC_ONLY);
    const report = run(caseInput({ dependencySettings: WITH_HOST }, broken));
    expect(report.dependencies?.unread).toEqual([{ path: "package-lock.json", reason: "unparsable" }]);
  });

  it("leaves out a name the lockfile resolves from the private host anywhere, even when another entry is public", () => {
    const nested = `    "node_modules/@corp/sdk/node_modules/left-pad": {
      "version": "1.2.0",
      "resolved": "https://npm.corp.example/api/npm/npm/left-pad/-/left-pad-1.2.0.tgz"
    },
    "node_modules/chalk": {`;
    const both = (_side: Side, path: string, text: string) =>
      path === "package-lock.json" ? text.replace(`    "node_modules/chalk": {`, nested) : text;
    expect(planned(caseInput({}, both), WITH_HOST)).toEqual({
      planned: [{ ecosystem: "pypi", name: "idna" }],
      overCap: 0,
    });
  });

  it("uses the workspace root lockfile a member manifest is read against, even when the change does not touch it", () => {
    const lock = dependencyCase(CASE).dependencySources as TestSources;
    const head = lock.head as { files: Array<{ path: string; text: string }> };
    const rootLock = (head.files.find((f) => f.path === "package-lock.json") as { text: string }).text.replace(
      `"": {`,
      `"packages/b": {
      "name": "b",
      "version": "1.0.0"
    },
    "": {`,
    );
    const member = (deps: string) => `{\n  "name": "b",\n  "version": "1.0.0",\n  "dependencies": {${deps}\n  }\n}\n`;
    const diff = [
      "diff --git a/packages/b/package.json b/packages/b/package.json",
      "index 1111111..2222222 100644",
      "--- a/packages/b/package.json",
      "+++ b/packages/b/package.json",
      "@@ -4,2 +4,3 @@",
      '   "dependencies": {',
      '+    "corp-utils": "^2.0.0"',
      "   }",
      "",
    ].join("\n");
    const input: CheckInput = {
      ...dependencyCase(CASE),
      diff: { text: diff },
      repoFiles: ["package-lock.json", "package.json", "packages/b/package.json"],
      dependencySources: {
        base: { files: [{ path: "packages/b/package.json", text: member("") }], dropped: [] },
        head: {
          files: [
            { path: "package-lock.json", text: rootLock },
            { path: "packages/b/package.json", text: member('\n    "corp-utils": "^2.0.0"') },
          ],
          dropped: [],
        },
      },
    };
    expect(planned(input, WITH_HOST)).toEqual({ planned: [], overCap: 0 });
    const report = run({
      ...input,
      dependencySettings: WITH_HOST,
      dependencyLookups: { headTime: HEAD_TIME, results: [] },
    });
    expect(report.dependencies?.signals.map((s) => [s.id, s.path])).toEqual([["D04", "packages/b/package.json"]]);
  });
});
