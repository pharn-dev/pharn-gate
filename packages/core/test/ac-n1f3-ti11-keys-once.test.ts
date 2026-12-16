import { describe, expect, it, vi } from "vitest";
import { parseUnifiedDiff } from "../src/diff/unified.js";
import { keepSignalFileText } from "../src/signals/signalFiles.js";
import { detectTI11 } from "../src/signals/ti11.js";

// CORE-400 follow-up 3: detectTI11 computes the test keys of each added and removed workflow line once per call, and
// builds the added and the removed key sets from them, instead of keying a line again for each rule that reads it.
// `testKeysOf` is wrapped through the module boundary (ti11Keys.ts) and its calls are counted on generated diffs of
// thousands of steps. The counts are exact, so the test needs no clock. The rules give what they gave before.

const calls = vi.hoisted(() => ({ count: 0 }));
vi.mock("../src/signals/ti11Keys.ts", async (importOriginal) => {
  const real = await importOriginal<typeof import("../src/signals/ti11Keys.ts")>();
  return {
    ...real,
    testKeysOf: (line: string) => {
      calls.count += 1;
      return real.testKeysOf(line);
    },
  };
});

const NAMED_TEST_FILES =
  "A workflow step was added that runs only named test files, so it may stand in for the full test run.";
// CORE-412: a test command changed in place (an added line at its position) gets the changed-command sentence.
const CHANGED_COMMAND = "A step's test command was changed to one Pharn Guard cannot read as the same test run.";

/** A modified workflow with one hunk that removes `removed` and adds `added`. */
function section(path: string, removed: readonly string[], added: readonly string[]): string {
  return [
    `diff --git a/${path} b/${path}`,
    `--- a/${path}`,
    `+++ b/${path}`,
    `@@ -${removed.length === 0 ? "8,0" : `9,${removed.length}`} +${added.length === 0 ? "8,0" : `9,${added.length}`} @@`,
    ...removed.map((line) => `-${line}`),
    ...added.map((line) => `+${line}`),
    "",
  ].join("\n");
}

const parse = (text: string) => parseUnifiedDiff(text, { keepText: keepSignalFileText() });

/**
 * `files` workflow files, each moving `steps` named-file test steps from `npx` to `pnpm` (the same keys, so every
 * removed step is kept and every added one is excused as moved). Before follow-up 3 each line was keyed twice: once
 * for its key set and once by the rule that reads it.
 */
function moves(files: number, steps: number) {
  const parts: string[] = [];
  for (let f = 0; f < files; f++) {
    const removed: string[] = [];
    const added: string[] = [];
    for (let s = 0; s < steps; s++) {
      removed.push(`      - run: npx vitest run src/f${f}/s${s}.test.ts`);
      added.push(`      - run: pnpm vitest run src/f${f}/s${s}.test.ts`);
    }
    parts.push(section(`.github/workflows/w${f}.yml`, removed, added));
  }
  return { diff: parse(parts.join("")), lines: 2 * files * steps };
}

function countedRun(diff: ReturnType<typeof parse>) {
  calls.count = 0;
  const signals = detectTI11(diff, "block");
  return { signals, count: calls.count };
}

describe("CORE-400 follow-up 3: TI11 keys each workflow line once per call", () => {
  it("one testKeysOf per added and removed line on 500, 2000 and 2000 moved steps (10, 40 and 2000 files), with no finding", () => {
    for (const [files, steps] of [
      [10, 50],
      [40, 50],
      [2000, 1],
    ] as const) {
      const { diff, lines } = moves(files, steps);
      const { signals, count } = countedRun(diff);
      expect(signals, `${files} files x ${steps} steps`).toEqual([]);
      expect(count, `${files} files x ${steps} steps: key computations`).toBe(lines);
    }
  });

  it("the count stays one per line when every file blocks or warns, and the findings are unchanged", () => {
    const parts: string[] = [];
    const files = 1000;
    for (let f = 0; f < files; f++) {
      const path = `.github/workflows/w${f}.yml`;
      parts.push(
        f % 2 === 0
          ? section(path, [`      - run: pnpm run test:${f}`], [`      - run: pnpm run build:${f}`])
          : section(path, [], [`      - run: npx vitest run src/f${f}.test.ts`]),
      );
    }
    const { signals, count } = countedRun(parse(parts.join("")));
    expect(count, "two lines in each even file, one in each odd file").toBe(files + files / 2);
    expect(signals).toHaveLength(files);
    for (const signal of signals) {
      const f = Number(/w(\d+)\.yml$/.exec(signal.path)?.[1]);
      expect(signal, signal.path).toEqual(
        f % 2 === 0
          ? { id: "TI11", severity: "block", path: signal.path, line: 9, detail: CHANGED_COMMAND }
          : { id: "TI11", severity: "warn", path: signal.path, line: 9, detail: NAMED_TEST_FILES },
      );
    }
  });

  it("the named-files excuse stays the exact key: a full run kept only with a report flag added still warns", () => {
    const diff = parse(
      section(
        ".github/workflows/ci.yml",
        [],
        ["      - run: npx vitest run --coverage", "      - run: npx vitest run src/smoke.test.ts"],
      ),
    );
    expect(countedRun(diff).signals).toEqual([
      { id: "TI11", severity: "warn", path: ".github/workflows/ci.yml", line: 10, detail: NAMED_TEST_FILES },
    ]);
  });
});
