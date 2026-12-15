import { describe, expect, it } from "vitest";
import { configOnlyTightens } from "../src/configChange/configTightening.js";
import { copiesMatchDiff, modifiedInPlace } from "../src/configChange/diffCopies.js";
import { type ConfigChangeFacts, configChangeIsInfo } from "../src/configChange/level.js";
import { workflowEditIsHarmless } from "../src/configChange/workflowEdit.js";
import { readWorkflowLayout, usesPharnGate } from "../src/configChange/workflowLayout.js";
import { type DiffFile, parseUnifiedDiff } from "../src/diff/unified.js";

// CORE-415: the readers behind the level of CONFIG_CHANGED_IN_DIFF, one by one. Workflow W is the one of the SPEC's Data.

const CI = ".github/workflows/ci.yml";
const W = [
  "name: CI",
  "on:",
  "  pull_request:",
  "permissions:",
  "  contents: read",
  "jobs:",
  "  lint:",
  "    runs-on: ubuntu-latest",
  "    timeout-minutes: 30",
  "    steps:",
  "      - uses: actions/checkout@v4",
  "      - run: npx biome check .",
  "  test:",
  "    runs-on: ubuntu-latest",
  "    timeout-minutes: 30",
  "    steps:",
  "      - uses: actions/checkout@v4",
  "      - uses: actions/setup-node@v4",
  "        with:",
  "          node-version: 22",
  "      - run: npm ci",
  "      - run: npx vitest run",
  "      - uses: pharn-dev/pharn-gate@v0.12.0",
  "        with:",
  "          coverage-file: coverage/lcov.info",
  "          threshold: 80",
];
const text = (lines: readonly string[]) => `${lines.join("\n")}\n`;

/** `lines` with the first line equal to `from` replaced by `to`; throws when absent. */
function replaceLine(lines: readonly string[], from: string, to: readonly string[]): string[] {
  const at = lines.indexOf(from);
  if (at === -1) throw new Error(`not in the copy: ${from}`);
  return [...lines.slice(0, at), ...to, ...lines.slice(at + 1)];
}

/** The one diff entry of a diff text, with the text of its lines kept. */
function entryOf(diff: string): DiffFile {
  const [entry] = parseUnifiedDiff(diff, { keepText: () => true });
  if (entry === undefined) throw new Error("no entry");
  return entry;
}

const header = (path: string) =>
  [`diff --git a/${path} b/${path}`, "index 1111111..2222222 100644", `--- a/${path}`, `+++ b/${path}`].join("\n");

describe("readWorkflowLayout", () => {
  it("places the lines of W and finds its test step and its pharn-gate step", () => {
    const layout = readWorkflowLayout(text(W));
    expect(layout).not.toBeNull();
    const at = (line: number) => layout?.locations[line - 1];
    expect(at(1)).toEqual({ kind: "workflow" });
    expect(at(2)).toEqual({ kind: "guarded" });
    expect(at(3)).toEqual({ kind: "guarded" });
    expect(at(5)).toEqual({ kind: "guarded" });
    expect(at(6)).toEqual({ kind: "workflow" });
    expect(at(7)).toEqual({ kind: "job", job: "lint" });
    expect(at(9)).toEqual({ kind: "job", job: "lint" });
    expect(at(12)).toEqual({ kind: "step", job: "lint", step: 1, key: "run", header: true });
    expect(at(15)).toEqual({ kind: "job", job: "test" });
    expect(at(20)).toEqual({ kind: "step", job: "test", step: 1, key: "with", header: false });
    expect(at(26)).toEqual({ kind: "step", job: "test", step: 4, key: "with", header: false });
    const steps = layout?.jobs.get("test")?.steps ?? [];
    expect(steps.map((s) => s.test)).toEqual([false, false, false, true, false]);
    expect(steps.map((s) => s.pharnGate)).toEqual([false, false, false, false, true]);
    expect(steps[3]?.runLine).toBe(22);
    expect(layout?.jobs.get("lint")?.steps.some((s) => s.test || s.pharnGate)).toBe(false);
  });

  it("returns null for each shape it does not read, beside a readable control", () => {
    const refused: Array<[string, string[]]> = [
      ["a line over 400 characters", [...W, `# ${"x".repeat(400)}`]],
      ["a plain scalar continued", replaceLine(W, "name: CI", ["name: CI", "  continued"])],
      ["a flow list that never closes", replaceLine(W, "    runs-on: ubuntu-latest", ["    runs-on: [a, b"])],
      ["a quoted value that never closes", replaceLine(W, "name: CI", ['name: "CI'])],
      ["a block scalar item", replaceLine(W, "      - run: npx biome check .", ["      - |", "        echo hi"])],
      ["a repeated top-level key", [...W, "name: again"]],
      ["a repeated job id", [...W, "  lint:", "    runs-on: x"]],
      [
        "a repeated job key",
        replaceLine(W, "    timeout-minutes: 30", ["    timeout-minutes: 30", "    timeout-minutes: 20"]),
      ],
      ["a repeated step key", replaceLine(W, "      - run: npm ci", ["      - run: npm ci", "        run: npm test"])],
      ["a flow mapping as jobs", ["name: CI", "jobs: {a: 1}"]],
      ["a flow mapping as a job", replaceLine(W, "  lint:", ["  lint: {runs-on: x}"])],
      ["a flow list as steps", replaceLine(W, "    steps:", ["    steps: []"])],
      [
        "a line between two levels",
        replaceLine(W, "    timeout-minutes: 30", ["   odd: 1", "    timeout-minutes: 30"]),
      ],
      ["a step written as a flow mapping", replaceLine(W, "      - run: npm ci", ["      - {run: npm ci}"])],
      ["a step that is a scalar", replaceLine(W, "      - run: npm ci", ["      - npm ci"])],
      ["a bare dash step", replaceLine(W, "      - run: npm ci", ["      -"])],
      ["a run key with no value", replaceLine(W, "      - run: npm ci", ["      - run:"])],
      ["a uses key with no value", replaceLine(W, "      - uses: actions/checkout@v4", ["      - uses:"])],
      ["a uses value that is a block scalar", replaceLine(W, "      - uses: actions/checkout@v4", ["      - uses: |"])],
      [
        "a double-quoted uses value with a backslash",
        replaceLine(W, "      - uses: actions/checkout@v4", ['      - uses: "actions/check\\u006fut@v4"']),
      ],
      ["a tab in indentation", replaceLine(W, "    timeout-minutes: 30", ["\ttimeout-minutes: 30"])],
      ["an anchor", replaceLine(W, "name: CI", ["name: &n CI"])],
      ["a second document", [...W, "---", "name: other"]],
    ];
    expect(readWorkflowLayout(text(W)), "control").not.toBeNull();
    for (const [label, lines] of refused) {
      expect(readWorkflowLayout(text(lines)), label).toBeNull();
    }
  });

  it("reads steps whose dashes sit at the column of steps:, and a run: block", () => {
    const layout = readWorkflowLayout(
      text([
        "jobs:",
        "  a:",
        "    steps:",
        "    - run: |",
        "        npm ci",
        "        npx vitest run",
        "    - uses: x/y@v1",
        "    timeout-minutes: 3",
      ]),
    );
    expect(layout).not.toBeNull();
    const steps = layout?.jobs.get("a")?.steps ?? [];
    expect(steps).toHaveLength(2);
    expect(steps[0]).toMatchObject({ runBlock: true, runLine: null, test: true });
    expect(layout?.locations[4]).toEqual({ kind: "step", job: "a", step: 0, key: "run", header: true });
    expect(layout?.locations[7]).toEqual({ kind: "job", job: "a" });
  });

  it("recognises the pharn-gate action under any owner and refuses a similar name", () => {
    for (const value of [
      "pharn-dev/pharn-guard@v0.15.0",
      "pharn-dev/pharn-gate@v0.12.0",
      "pharn-dev/pharn-ci@v0.13.0",
      "my-org/pharn-gate@abc123",
      "o/pharn-gate/sub@v1",
      "./",
      "./.github/a",
    ]) {
      expect(usesPharnGate(value), value).toBe(true);
    }
    for (const value of [
      "actions/checkout@v4",
      "pharn-dev/pharn-gate-x@v1",
      "pharn-dev/pharn-guard-x@v1",
      "pharn-dev/pharn-guards@v1",
      "@a/pharn-gate",
      "pharn-gate",
      "a b/pharn-gate@v1",
    ]) {
      expect(usesPharnGate(value), value).toBe(false);
    }
    const quoted = readWorkflowLayout(
      text(["jobs:", "  a:", "    steps:", '      - uses: "pharn-dev/pharn-gate@v0.12.0"']),
    );
    expect(quoted?.jobs.get("a")?.steps[0]?.pharnGate).toBe(true);
    const renamed = readWorkflowLayout(
      text(["jobs:", "  a:", "    steps:", "      - uses: pharn-dev/pharn-guard@v0.15.0"]),
    );
    expect(renamed?.jobs.get("a")?.steps[0]?.pharnGate).toBe(true);
  });
});

describe("copiesMatchDiff and modifiedInPlace", () => {
  const base = ["a", "b", "c", "d"];
  const head = ["a", "B", "c", "d"];
  const diff = `${header("f.yml")}\n@@ -2 +2 @@\n-b\n+B\n`;

  it("accepts agreeing copies, also with CR LF line ends, and refuses each disagreement", () => {
    const entry = entryOf(diff);
    expect(copiesMatchDiff(entry, text(base), text(head))).toBe(true);
    expect(copiesMatchDiff(entry, base.join("\r\n"), head.join("\r\n"))).toBe(true);
    expect(copiesMatchDiff(entry, text(["a", "x", "c", "d"]), text(head)), "a wrong removed line").toBe(false);
    expect(copiesMatchDiff(entry, text(base), text(["a", "x", "c", "d"])), "a wrong added line").toBe(false);
    expect(copiesMatchDiff(entry, text(base), text(["a", "B", "c", "e"])), "a changed unchanged line").toBe(false);
    expect(copiesMatchDiff(entry, text(base), text(["a", "B", "c"])), "a missing line").toBe(false);
  });

  it("reads a modified file in place only", () => {
    expect(modifiedInPlace([entryOf(diff)], "f.yml")).not.toBeNull();
    expect(modifiedInPlace([entryOf(diff)], "g.yml")).toBeNull();
    const added = entryOf(
      `diff --git a/f.yml b/f.yml\nnew file mode 100644\n--- /dev/null\n+++ b/f.yml\n@@ -0,0 +1 @@\n+a\n`,
    );
    expect(modifiedInPlace([added], "f.yml")).toBeNull();
    expect(modifiedInPlace([entryOf(diff), entryOf(diff)], "f.yml"), "two entries").toBeNull();
    const bare = parseUnifiedDiff(diff)[0] as DiffFile;
    expect(modifiedInPlace([bare], "f.yml"), "no hunks kept").toBeNull();
  });
});

describe("configOnlyTightens", () => {
  const base = "coverage:\n  threshold: 80\n  exclude:\n    - a/**\n    - b/**\ntest_integrity:\n  mode: warn\n";
  const edit = (from: string, to: string) => base.replace(from, to);

  it("accepts each tightening and an edit that changes no setting", () => {
    expect(configOnlyTightens(base, edit("threshold: 80", "threshold: 90"))).toBe(true);
    expect(configOnlyTightens(base, edit("    - b/**\n", ""))).toBe(true);
    expect(configOnlyTightens(base, edit("mode: warn", "mode: block"))).toBe(true);
    expect(configOnlyTightens(base, `# note\n${base}`)).toBe(true);
    expect(configOnlyTightens(base, edit("    - a/**\n    - b/**\n", "    - b/**\n    - a/**\n"))).toBe(true);
  });

  it("refuses each loosening, a setting only one copy carries, an edit elsewhere and a copy that does not parse", () => {
    expect(configOnlyTightens(base, edit("threshold: 80", "threshold: 70"))).toBe(false);
    expect(configOnlyTightens(base, edit("    - b/**\n", "    - b/**\n    - c/**\n"))).toBe(false);
    expect(configOnlyTightens(base, edit("mode: warn", "mode: off"))).toBe(false);
    expect(configOnlyTightens("coverage:\n  file: x\n", "coverage:\n  file: x\n  threshold: 90\n")).toBe(false);
    expect(configOnlyTightens("coverage:\n  file: x\n", "coverage:\n  file: x\n  exclude:\n    - a/**\n")).toBe(false);
    expect(configOnlyTightens("coverage:\n  file: x\n", "coverage:\n  file: x\ntest_integrity:\n  mode: block\n")).toBe(
      false,
    );
    expect(configOnlyTightens(base, edit("test_integrity:", "setup:\n  require: true\ntest_integrity:"))).toBe(false);
    expect(configOnlyTightens("coverage:\n  file: x\n", "coverage:\n  file: y\n")).toBe(false);
    expect(configOnlyTightens(base, `${base}extra: 1\n`)).toBe(false);
    expect(configOnlyTightens(`${base}extra: 1\n`, base)).toBe(false);
  });

  it("refuses a key parseConfig skips because its value is null", () => {
    expect(configOnlyTightens(base, edit("  mode: warn\n", "  mode: warn\n  future_option: null\n"))).toBe(false);
    expect(configOnlyTightens(base, `${base}future_section: null\n`)).toBe(false);
    expect(configOnlyTightens(base, edit("  threshold: 80\n", "  threshold: 90\n  future_option:\n"))).toBe(false);
  });

  it("refuses an unknown null-valued key both copies carry unchanged", () => {
    const withFuture = edit("  mode: warn\n", "  mode: warn\n  future_option: null\n");
    expect(configOnlyTightens(withFuture, withFuture.replace("threshold: 80", "threshold: 90"))).toBe(false);
    const coverageFuture = edit("  threshold: 80\n", "  threshold: 80\n  future_option:\n");
    expect(configOnlyTightens(coverageFuture, coverageFuture.replace("threshold: 80", "threshold: 90"))).toBe(false);
    const noMode = "coverage:\n  threshold: 80\n";
    expect(configOnlyTightens(noMode, "coverage:\n  threshold: 90\ntest_integrity:\n  mode: null\n")).toBe(false);
    expect(configOnlyTightens(noMode, "coverage:\n  threshold: 90\n  exclude:\n")).toBe(false);
    expect(configOnlyTightens(`${noMode}  exclude: null\n`, "coverage:\n  threshold: 90\n")).toBe(false);
    const nullMode = `${noMode}test_integrity:\n  mode: null\n`;
    expect(configOnlyTightens(nullMode, nullMode.replace("threshold: 80", "threshold: 90"))).toBe(true);
    const knownNull = edit("  threshold: 80\n", "  threshold: 80\n  root:\n");
    expect(configOnlyTightens(knownNull, knownNull.replace("threshold: 80", "threshold: 90"))).toBe(true);
  });
});

describe("two separated edits of one workflow file (git's --unified=0 form and with context)", () => {
  const lint30 = "    timeout-minutes: 30";
  const edited = replaceLine(replaceLine(W, lint30, ["    timeout-minutes: 20"]), "          node-version: 22", [
    "          node-version: 24",
  ]);
  const zero = `${header(CI)}\n@@ -9 +9 @@\n-${lint30}\n+    timeout-minutes: 20\n@@ -20 +20 @@\n-          node-version: 22\n+          node-version: 24\n`;
  const context = (from: number, to: number) => W.slice(from - 1, to).map((line) => ` ${line}`);
  const withContext = `${[
    header(CI),
    "@@ -6,7 +6,7 @@",
    ...context(6, 8),
    `-${lint30}`,
    "+    timeout-minutes: 20",
    ...context(10, 12),
    "@@ -17,7 +17,7 @@",
    ...context(17, 19),
    "-          node-version: 22",
    "+          node-version: 24",
    ...context(21, 23),
  ].join("\n")}\n`;

  it("parses to two hunks, places each line in its own location and reads the pair as harmless", () => {
    for (const [label, diff] of [
      ["--unified=0", zero],
      ["with context", withContext],
    ] as const) {
      const entry = entryOf(diff);
      expect(entry.hunks, `${label}: two hunks`).toHaveLength(2);
      expect(copiesMatchDiff(entry, text(W), text(edited)), `${label}: copies agree`).toBe(true);
      const base = readWorkflowLayout(text(W));
      const head = readWorkflowLayout(text(edited));
      const [first, second] = entry.hunks ?? [];
      expect(base?.locations[(first?.removed[0]?.line ?? 0) - 1], `${label}: first hunk`).toEqual({
        kind: "job",
        job: "lint",
      });
      expect(head?.locations[(second?.added[0]?.line ?? 0) - 1], `${label}: second hunk`).toEqual({
        kind: "step",
        job: "test",
        step: 1,
        key: "with",
        header: false,
      });
      expect(workflowEditIsHarmless(entry, text(W), text(edited)), `${label}: harmless`).toBe(true);
    }
  });

  it("is not harmless when the second hunk edits the pharn-gate step, and does not match disagreeing copies", () => {
    const guarded = `${header(CI)}\n@@ -9 +9 @@\n-${lint30}\n+    timeout-minutes: 20\n@@ -26 +26 @@\n-          threshold: 80\n+          threshold: 10\n`;
    const guardedHead = replaceLine(replaceLine(W, lint30, ["    timeout-minutes: 20"]), "          threshold: 80", [
      "          threshold: 10",
    ]);
    const entry = entryOf(guarded);
    expect(copiesMatchDiff(entry, text(W), text(guardedHead))).toBe(true);
    expect(workflowEditIsHarmless(entry, text(W), text(guardedHead))).toBe(false);

    const disagreeing = replaceLine(edited, "          node-version: 24", ["          node-version: 23"]);
    expect(copiesMatchDiff(entryOf(zero), text(W), text(disagreeing))).toBe(false);
  });
});

describe("configChangeIsInfo", () => {
  const facts = (over: Partial<ConfigChangeFacts>): ConfigChangeFacts => ({
    changedPaths: [CI],
    configPath: ".pharn/ci.yml",
    diff: [],
    configSource: undefined,
    configCopies: undefined,
    mode: "warn",
    testSources: undefined,
    signals: [],
    omitted: [],
    signalsReadWholeDiff: true,
    cutFiles: [],
    ...over,
  });

  it("is false for no path and false, never a throw, when a rule fails while reading", () => {
    expect(configChangeIsInfo(facts({ changedPaths: [] }))).toBe(false);
    const throwing = facts({ diff: [entryOf(`${header(CI)}\n@@ -1 +1 @@\n-a\n+b\n`)] });
    Object.defineProperty(throwing, "testSources", {
      get(): never {
        throw new Error("boom");
      },
    });
    expect(configChangeIsInfo(throwing)).toBe(false);
  });
});
