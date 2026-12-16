import { describe, expect, it } from "vitest";
import { fixture } from "./helpers.js";
import { expectValidReport } from "./schema.js";

// CORE-426 follow-up (second review of PR 362). (1) A config renamed off the config path with nothing in its place is
// compared with no head copy, as a deleted config: Pharn Guard reads only the config path, so a threshold it had is a
// removed threshold. (2) When the committed copies and the diff lines disagree, a lowered or removed threshold, or a
// pattern added under an `exclude:` key, that the diff lines read is kept: the copies never drop a finding. Inputs are
// fixtures/ti14-committed-copies/ (read, never edited) and the inline diffs below.

const CONFIG = ".pharn/ci.yml";
const REPO_ROOT = "/home/runner/work/demo/demo";
const copy = (name: string) => fixture(`ti14-committed-copies/${name}`);

const REMOVED = "Coverage threshold removed (it was 90).";
const LOWERED = "Coverage threshold lowered from 90 to 50.";
const EXCLUSION =
  "A coverage exclusion was added to the check config, so changed files it matches leave diff coverage.";

type Copies = { base: string | null; head: string | null };

async function ti14(diff: string, options: { committed?: Copies; exclude?: string[] } = {}) {
  const { check } = await import("./text-coverage.js");
  const report = check({
    version: "0.1.0",
    coverage: { text: fixture("test-files-deleted/coverage.info"), format: "lcov" },
    diff: { text: diff },
    repoRoot: REPO_ROOT,
    threshold: 80,
    repoFiles: fixture("test-files-deleted/files.txt").trim().split("\n"),
    testIntegrityMode: { input: "block" },
    ...(options.exclude === undefined ? {} : { exclude: options.exclude }),
    ...(options.committed === undefined ? {} : { committedConfigCopies: options.committed }),
  });
  expectValidReport(report);
  return report.testIntegrity.signals
    .filter((signal) => String(signal.id) === "TI14")
    .map((signal) => ({ severity: signal.severity, path: signal.path, line: signal.line, detail: signal.detail }));
}

const signal = (line: number | null, detail: string) => ({ severity: "block", path: CONFIG, line, detail });

/** The config renamed to `target` with no edits, as `git diff --find-renames` shows it. */
const pureRename = (target: string) =>
  [
    `diff --git a/${CONFIG} b/${target}`,
    "similarity index 100%",
    `rename from ${CONFIG}`,
    `rename to ${target}`,
    "",
  ].join("\n");

/** A whole file added at the config path. */
const addedAtConfig = (text: string) => {
  const lines = text.trimEnd().split("\n");
  return [
    `diff --git a/${CONFIG} b/${CONFIG}`,
    "new file mode 100644",
    "index 0000000..4444444",
    "--- /dev/null",
    `+++ b/${CONFIG}`,
    `@@ -0,0 +1,${lines.length} @@`,
    ...lines.map((line) => `+${line}`),
    "",
  ].join("\n");
};

describe("a config renamed off the config path with nothing in its place", () => {
  for (const target of [".pharn/ci.yaml", ".pharn/CI.yml", "other/ci.yml"]) {
    it(`to ${target} is a removed threshold, on the line it had at the merge base`, async () => {
      const committed = { base: copy("base.yml"), head: null };
      expect(await ti14(pureRename(target), { committed })).toEqual([signal(4, REMOVED)]);
      // Without the copies the diff shows no line to read: the gap the committed copies close.
      expect(await ti14(pureRename(target))).toEqual([]);
    });
  }

  it("gives nothing when the config had no threshold and no exclusion", async () => {
    const committed = { base: "coverage:\n  file: coverage/lcov.info\n  format: lcov\n", head: null };
    expect(await ti14(pureRename(".pharn/ci.yaml"), { committed })).toEqual([]);
  });

  it("gives nothing for a config with exclusions only, as for a deleted one: dropping exclusions narrows nothing", async () => {
    const committed = { base: "coverage:\n  exclude:\n    - dist/**\n", head: null };
    expect(await ti14(pureRename(".pharn/ci.yaml"), { committed })).toEqual([]);
  });

  it("a rename that also edits the threshold is a removed threshold, on its removed line", async () => {
    const diff = [
      `diff --git a/${CONFIG} b/.pharn/ci.yaml`,
      "similarity index 85%",
      `rename from ${CONFIG}`,
      "rename to .pharn/ci.yaml",
      "index 3333333..4444444 100644",
      `--- a/${CONFIG}`,
      "+++ b/.pharn/ci.yaml",
      "@@ -4 +4 @@ coverage:",
      "-  threshold: 90",
      "+  threshold: 50",
      "",
    ].join("\n");
    expect(await ti14(diff, { committed: { base: copy("base.yml"), head: null } })).toEqual([signal(4, REMOVED)]);
    // The diff lines alone read the new file's 50 as a lowering, though Pharn Guard never reads `.pharn/ci.yaml`.
    expect(await ti14(diff)).toEqual([signal(4, LOWERED)]);
  });

  it("beside another file added at the config path, the diff lines decide, as without the copies", async () => {
    const diff = `${pureRename("config/old.yml")}${addedAtConfig(copy("lowered.yml"))}`;
    const committed = { base: copy("base.yml"), head: copy("lowered.yml") };
    expect(await ti14(diff, { committed })).toEqual(await ti14(diff));
  });
});

describe("the copies never drop a finding the diff lines give", () => {
  it("a lowering the diff shows is kept when the copies say 90 on both sides", async () => {
    const committed = { base: copy("base.yml"), head: copy("base.yml") };
    expect(await ti14(copy("lowered.diff"), { committed })).toEqual([signal(4, LOWERED)]);
  });

  it("a lowering the diff shows is kept when the copies have no base copy, beside their exclusion finding", async () => {
    const committed = { base: null, head: copy("base.yml") };
    expect(await ti14(copy("lowered.diff"), { committed })).toEqual([signal(4, EXCLUSION), signal(4, LOWERED)]);
  });

  it("a pattern added in an `exclude: [..]` list is kept when the copies show no new exclusion", async () => {
    const diff = [
      `diff --git a/${CONFIG} b/${CONFIG}`,
      "index 3333333..4444444 100644",
      `--- a/${CONFIG}`,
      `+++ b/${CONFIG}`,
      "@@ -5,3 +5 @@ coverage:",
      "-  exclude:",
      "-    - dist/**",
      "-    - src/gen/**",
      '+  exclude: ["dist/**", "src/gen/**", "src/legacy/**"]',
      "",
    ].join("\n");
    const committed = { base: copy("base.yml"), head: copy("base.yml") };
    expect(await ti14(diff, { committed })).toEqual([signal(5, EXCLUSION)]);
  });

  it("a bare list item that only a known pattern makes an exclusion is not kept: the copies settle it", async () => {
    const base = copy("mixed-base.yml");
    const head = base.replace("    - coverage/lcov.info\n", "    - coverage/lcov.info\n    - src/gen/**\n");
    expect(head).not.toBe(base);
    const diff = [
      `diff --git a/${CONFIG} b/${CONFIG}`,
      "index 3333333..4444444 100644",
      `--- a/${CONFIG}`,
      `+++ b/${CONFIG}`,
      "@@ -3,0 +4 @@ coverage:",
      "+    - src/gen/**",
      "",
    ].join("\n");
    const exclude = ["src/gen/**"];
    // The diff lines alone read the `coverage.file` item as an exclusion; the copies show it is not one.
    expect(await ti14(diff, { exclude })).toEqual([signal(4, EXCLUSION)]);
    expect(await ti14(diff, { exclude, committed: { base, head } })).toEqual([]);
  });
});
