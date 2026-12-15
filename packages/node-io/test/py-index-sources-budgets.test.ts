import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import {
  type PythonSourceFile,
  type PythonSourceIndexResult,
  planPythonIndex,
  planPythonSources,
  pythonIndexStdin,
} from "@pharn-guard/core";
import { describe, expect, it } from "vitest";
import { pythonIndexFromRaw } from "../../core/src/testIndex/pythonRaw.js";
import { PYTHON_BOOTSTRAP, PYTHON_INDEX_SCRIPT } from "../src/pythonIndexScript.js";

// CORE-643: each of the script's two best-effort budgets is made to fire in the real python3, by replacing one pinned
// line of the script (present exactly once first), with the args, cwd, env and stdin shape `indexPythonTests` uses. The
// output is read through core's strict check. Without python3 3.9 or newer each test fails with that reason.

const PYTHON = (() => {
  const run = spawnSync("python3", ["-c", "import sys; print(sys.version_info >= (3, 9), sys.version.split()[0])"], {
    encoding: "utf8",
    timeout: 10_000,
  });
  const [ok, version] = (run.stdout ?? "").trim().split(" ");
  return { ok: run.status === 0 && ok === "True", version: version ?? "" };
})();

const TESTS: PythonSourceFile[] = [
  { path: "tests/test_a.py", text: "def test_a():\n    assert True\n" },
  { path: "tests/test_b.py", text: "def test_b():\n    assert 1\n" },
];

/** The script with each `[from, to]` line replaced, each `from` present exactly once as a line of its own. */
function patched(replacements: [string, string][]): string {
  let script = PYTHON_INDEX_SCRIPT;
  for (const [from, to] of replacements) {
    expect(script.split(`\n${from}\n`).length - 1, `${from} is present exactly once`).toBe(1);
    script = script.replace(`\n${from}\n`, `\n${to}\n`);
  }
  return script;
}

function run(script: string, sources: string[]) {
  if (!PYTHON.ok) throw new Error(`this test needs python3 3.9 or newer on PATH and found ${PYTHON.version || "none"}`);
  const tests = planPythonIndex(TESTS);
  const changed = planPythonSources(
    sources.map((text, i) => ({ path: `pkg/f${i}.py`, text })),
    tests.send.length,
  );
  const stdin = pythonIndexStdin([...tests.send, ...changed.send]);
  const env: Record<string, string> = {};
  if (process.env.PATH !== undefined) env.PATH = process.env.PATH;
  const out = spawnSync("python3", ["-I", "-S", "-B", "-c", PYTHON_BOOTSTRAP, script], {
    input: stdin,
    cwd: tmpdir(),
    env,
    timeout: 60_000,
  });
  expect(out.status, out.stderr.toString()).toBe(0);
  const stdout = out.stdout.toString("utf8");
  const mapped = pythonIndexFromRaw(stdout, tests.send.length, changed.send.length);
  expect(mapped.available, mapped.available ? "" : mapped.detail).toBe(true);
  if (!mapped.available) throw new Error("unreachable");
  return { stdout, bytes: out.stdout.length, results: mapped.results, sources: mapped.sources ?? [] };
}

const refused = (result: PythonSourceIndexResult | undefined) =>
  result !== undefined && !result.parsed && result.reason === "too-large";

/** The length in bytes of the compact JSON of the first `count` entries of an output, as the script writes them. */
const bytesOf = (stdout: string, count: number) =>
  Buffer.byteLength(JSON.stringify((JSON.parse(stdout) as unknown[]).slice(0, count)), "utf8");
/** The same in characters. */
const charsOf = (stdout: string, count: number) =>
  [...JSON.stringify((JSON.parse(stdout) as unknown[]).slice(0, count))].length;
/** A refusal of source id `id`, as the script writes it, and its separator. */
const refusalBytes = (id: number) => Buffer.byteLength(`{"id":${id},"parsed":false,"reason":"too-large"}`) + 1;

const SMALL = "def f():\n    pass\n";
const BIG = Array.from({ length: 60 }, (_, i) => `def g${i}():\n    pass`).join("\n");
const MID = Array.from({ length: 20 }, (_, i) => `def h${i}():\n    pass`).join("\n");

describe("the script's budgets", () => {
  it("parses every source and keeps the test entries when no budget fires (the control)", () => {
    const control = run(PYTHON_INDEX_SCRIPT, [SMALL, BIG, MID]);
    expect(control.sources.every((source) => source.parsed)).toBe(true);
    expect(control.results).toHaveLength(2);
  });

  it("refuses the source that would pass the output budget and every later one untried, with valid output", () => {
    const control = run(PYTHON_INDEX_SCRIPT, [SMALL, BIG, MID]);
    const budget = bytesOf(control.stdout, 3) + refusalBytes(3) + refusalBytes(4);
    const limited = run(patched([["MAX_OUTPUT_BYTES = 67108864", `MAX_OUTPUT_BYTES = ${budget}`]]), [SMALL, BIG, MID]);
    expect(limited.sources[0]?.parsed).toBe(true);
    expect(refused(limited.sources[1])).toBe(true);
    expect(refused(limited.sources[2])).toBe(true);
    expect(limited.results).toEqual(control.results);
    expect(limited.bytes).toBeLessThanOrEqual(budget);
  });

  it("counts the output budget in UTF-8 bytes, not characters", () => {
    // Names of three UTF-8 bytes and one character each: a character count fits where a byte count does not.
    const wide = Array.from({ length: 30 }, (_, i) => `def 漢${"字".repeat(10)}${i}():\n    pass`).join("\n");
    const control = run(PYTHON_INDEX_SCRIPT, [wide, SMALL]);
    const inChars = charsOf(control.stdout, 3);
    const inBytes = bytesOf(control.stdout, 3);
    expect(inBytes).toBeGreaterThan(inChars + 100);
    const budget = inChars + refusalBytes(3);
    const limited = run(patched([["MAX_OUTPUT_BYTES = 67108864", `MAX_OUTPUT_BYTES = ${budget}`]]), [wide, SMALL]);
    expect(refused(limited.sources[0])).toBe(true);
    expect(limited.results).toEqual(control.results);
    expect(limited.bytes).toBeLessThanOrEqual(budget);
  });

  it("refuses the sources after the start deadline: the first is parsed, the later ones are not", () => {
    const limited = run(
      patched([
        ["SOURCE_SECONDS = 20", "SOURCE_SECONDS = 2"],
        ["CLOCK = time.monotonic", "CLOCK = iter(range(1000000)).__next__"],
      ]),
      [SMALL, MID, BIG],
    );
    expect(limited.sources[0]?.parsed).toBe(true);
    expect(refused(limited.sources[1])).toBe(true);
    expect(refused(limited.sources[2])).toBe(true);
    expect(limited.results).toHaveLength(2);
    expect(limited.results.every((result) => result.parsed)).toBe(true);
  });
});
