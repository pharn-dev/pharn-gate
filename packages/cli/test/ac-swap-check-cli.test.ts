import { execFileSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { expectValidReport } from "../../core/test/schema.js";

// CORE-786 (L3.5): `pharn-guard test --swap-check` over a real temporary git repository with real git, a real worktree
// and stand-in runners (fixtures/swap/runners) that write vitest's and pytest's JUnit shapes. Each run of a runner
// appends its working directory to $SWAP_RUN_LOG, so a test counts the runs and sees which tree ran. main() is loaded
// inside each test body.

const RUNNERS = fileURLToPath(new URL("../../../fixtures/swap/runners/", import.meta.url));
const VITEST = join(RUNNERS, "vitest.mjs");
const PYTEST = join(RUNNERS, "pytest.py");

const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

function git(dir: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd: dir, encoding: "utf8", env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1" } });
}

function put(dir: string, files: Record<string, string>): void {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(dir, dirname(path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
}

/** A repository whose `main` holds `base` and whose checked-out `feature` commits `change` over it. */
function repository(base: Record<string, string>, change: Record<string, string>): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "pharn-guard-swap-cli-")));
  dirs.push(dir);
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.email", "test@example.com");
  git(dir, "config", "user.name", "test");
  git(dir, "config", "commit.gpgsign", "false");
  put(dir, { ".gitignore": "node_modules/\nout/\nhead/\nswap*.json\nlcov.info\nruns.log\nelsewhere.txt\n", ...base });
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "base");
  git(dir, "checkout", "-q", "-b", "feature");
  put(dir, change);
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "change");
  return dir;
}

async function cli(cwd: string, args: string[]) {
  const { main } = await import("../src/main.js");
  const { nodeDeps } = await import("../src/nodeDeps.js");
  const deps = nodeDeps(cwd);
  let out = "";
  let err = "";
  deps.stdout = (text) => {
    out += text;
  };
  deps.stderr = (text) => {
    err += text;
  };
  const code = await main(args, deps);
  return { code, out, err };
}

/** Runs `fn` with $SWAP_RUN_LOG (and more) set, and returns what it returned and the log's lines. */
async function logged<T>(dir: string, env: Record<string, string>, fn: () => Promise<T>): Promise<[T, string[]]> {
  const log = join(dir, "runs.log");
  rmSync(log, { force: true });
  const saved: Record<string, string | undefined> = {};
  for (const [key, value] of Object.entries({ SWAP_RUN_LOG: log, ...env })) {
    saved[key] = process.env[key];
    process.env[key] = value;
  }
  try {
    const result = await fn();
    const lines = existsSync(log)
      ? readFileSync(log, "utf8")
          .split("\n")
          .filter((l) => l !== "")
      : [];
    return [result, lines];
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

const worktrees = (dir: string) =>
  git(dir, "worktree", "list", "--porcelain")
    .split("\n")
    .filter((l) => l.startsWith("worktree "));
const swap = (dir: string, name = "swap.json") => JSON.parse(readFileSync(join(dir, name), "utf8"));

/** A JS repository: a fix in src/calc.mjs, a workspace package that changes, and a test that needs a new module. */
function jsRepository(): string {
  const dir = repository(
    {
      "package.json": '{ "name": "app", "private": true, "workspaces": ["packages/*"] }\n',
      "packages/lib/package.json": '{ "name": "@ws/lib", "type": "module", "main": "index.mjs" }\n',
      "packages/lib/index.mjs": 'export const side = "base";\n',
      "src/calc.mjs":
        'export function add(a, b) {\n  return a - b;\n}\nexport function parse(text) {\n  if (text === "") throw new RangeError("empty input");\n  return Number(text);\n}\n',
      "test/calc.test.mjs":
        'import assert from "node:assert/strict";\nimport { parse } from "../src/calc.mjs";\nit("parses a number", () => assert.equal(parse("2"), 2));\n',
    },
    {
      "packages/lib/index.mjs": 'export const side = "head";\n',
      "src/calc.mjs":
        'export function add(a, b) {\n  return a + b;\n}\nexport function parse(text) {\n  if (text === "") return 0;\n  return Number(text);\n}\n',
      "src/subtract.mjs": "export const subtract = (a, b) => a - b;\n",
      "test/calc.test.mjs": [
        'import assert from "node:assert/strict";',
        'import { add, parse } from "../src/calc.mjs";',
        'it("parses a number", () => assert.equal(parse("2"), 2));',
        'it("adds", () => assert.equal(add(1, 2), 3));',
        'it("parses the empty text as zero", () => assert.equal(parse(""), 0));',
        "",
      ].join("\n"),
      "test/lib.test.mjs":
        'import assert from "node:assert/strict";\nimport { side } from "@ws/lib";\nit("reads the workspace package", () => assert.equal(side, "head"));\n',
      "test/subtract.test.mjs":
        'import assert from "node:assert/strict";\nimport { subtract } from "../src/subtract.mjs";\nit("subtracts", () => assert.equal(subtract(3, 2), 1));\n',
    },
  );
  // What an install leaves in the head checkout: a workspace link, relative, as npm and pnpm write it.
  mkdirSync(join(dir, "node_modules", "@ws"), { recursive: true });
  symlinkSync("../../packages/lib", join(dir, "node_modules", "@ws", "lib"));
  return dir;
}

const SWAP = ["--junit", "out/junit.xml", "--swap-check", "--swap-base", "main"];

describe("pharn-guard test --swap-check", { timeout: 180_000 }, () => {
  it("two-run: the head runs whole, the base runs the changed files only, and the result is proof", async () => {
    const dir = jsRepository();
    const [{ code, err }, runs] = await logged(dir, {}, () =>
      cli(dir, [
        "test",
        ...SWAP,
        "--swap-report",
        "swap.json",
        "--",
        process.execPath,
        VITEST,
        "--out",
        "out/junit.xml",
      ]),
    );
    expect(code, err).toBe(0);
    expect(runs).toHaveLength(2);
    expect(runs[0]).toBe(dir);
    expect(runs[1]).not.toBe(dir);
    const check = swap(dir);
    expect(check).toMatchObject({
      result: "proof",
      mode: "two-run",
      base: git(dir, "rev-parse", "main").trim(),
      runner: "vitest",
      lockfileChanged: false,
      truncated: false,
    });
    expect(check.reason).toBeUndefined();
    const outcome = (id: string) => check.cases.find((c: { id: string }) => c.id === id)?.outcome;
    expect(outcome("test/calc.test.mjs::adds")).toBe("assertion-failed");
    expect(outcome("test/calc.test.mjs::parses the empty text as zero")).toBe("exception-failed");
    expect(outcome("test/calc.test.mjs::parses a number")).toBe("passed");
    // The workspace link resolves inside the base tree, so the base run reads the base's package, not the head's.
    expect(outcome("test/lib.test.mjs::reads the workspace package")).toBe("assertion-failed");
    expect(outcome("test/subtract.test.mjs::test/subtract.test.mjs")).toBe("cannot-run");
    expect(err).toContain(
      "pharn-guard: Swap check: proof. 3 changed tests that passed on the head failed on the base code",
    );
    // Nothing is left: the base tree's directory is gone and the worktree list holds the checkout alone.
    expect(existsSync(runs[1] as string)).toBe(false);
    expect(worktrees(dir)).toHaveLength(1);
    expect(git(dir, "status", "--porcelain")).toBe("");
  });

  it("removes only its own base tree's record: a parked worktree keeps its record and its staged index", async () => {
    const dir = jsRepository();
    // A user's worktree with a file staged in its index, moved away, so git lists it as prunable: what
    // `git worktree prune` would drop. $RUNNER_TEMP goes through a symbolic link, so git records another spelling of
    // the base tree's path than the one the swap check made.
    const outside = realpathSync(mkdtempSync(join(tmpdir(), "pharn-guard-swap-parked-")));
    dirs.push(outside);
    const parked = join(outside, "parked");
    git(dir, "worktree", "add", "-q", "--detach", parked, "HEAD");
    writeFileSync(join(parked, "staged.txt"), "kept in the index\n");
    git(parked, "add", "staged.txt");
    const id = readFileSync(join(parked, ".git"), "utf8").trim().split("/").at(-1) as string;
    renameSync(parked, join(outside, "moved-away"));
    expect(git(dir, "worktree", "list", "--porcelain")).toContain("prunable");
    mkdirSync(join(outside, "runner-temp"));
    symlinkSync(join(outside, "runner-temp"), join(outside, "temp-link"));
    const [{ code, err }, runs] = await logged(dir, { RUNNER_TEMP: join(outside, "temp-link") }, () =>
      cli(dir, [
        "test",
        ...SWAP,
        "--swap-report",
        "swap.json",
        "--",
        process.execPath,
        VITEST,
        "--out",
        "out/junit.xml",
      ]),
    );
    expect(code, err).toBe(0);
    expect(runs).toHaveLength(2);
    expect(runs[1]?.startsWith(join(outside, "runner-temp"))).toBe(true);
    expect(swap(dir).result).toBe("proof");
    expect(worktrees(dir)).toEqual([`worktree ${dir}`, `worktree ${parked}`]);
    expect(readdirSync(join(outside, "runner-temp"))).toEqual([]);
    expect(existsSync(join(dir, ".git", "worktrees", id, "index"))).toBe(true);
    renameSync(join(outside, "moved-away"), parked);
    expect(git(parked, "diff", "--cached", "--name-only")).toBe("staged.txt\n");
    expect(git(parked, "show", ":staged.txt")).toBe("kept in the index\n");
  });

  it("base-only: the command runs once, on the base, and gives the same result code as two-run", async () => {
    const dir = jsRepository();
    execFileSync(process.execPath, [VITEST, "--out", "head/junit.xml"], { cwd: dir });
    const [{ code, err }, runs] = await logged(dir, {}, () =>
      cli(dir, [
        "test",
        ...SWAP,
        "--swap-report",
        "swap-base-only.json",
        "--swap-head-junit",
        "head/junit.xml",
        "--",
        process.execPath,
        VITEST,
        "--out",
        "out/junit.xml",
      ]),
    );
    expect(code, err).toBe(0);
    expect(runs).toHaveLength(1);
    expect(runs[0]).not.toBe(dir);
    const baseOnly = swap(dir, "swap-base-only.json");
    expect(baseOnly.mode).toBe("base-only");
    const [, twoRunRuns] = await logged(dir, {}, () =>
      cli(dir, [
        "test",
        ...SWAP,
        "--swap-report",
        "swap.json",
        "--",
        process.execPath,
        VITEST,
        "--out",
        "out/junit.xml",
      ]),
    );
    expect(twoRunRuns).toHaveLength(2);
    expect(baseOnly.result).toBe(swap(dir).result);
    expect({ ...baseOnly, mode: "two-run" }).toEqual(swap(dir));
    expect(worktrees(dir)).toHaveLength(1);
  });

  it("a command that cannot start on the base is no-proof, not a crash, and the tree is removed", async () => {
    const dir = jsRepository();
    execFileSync(process.execPath, [VITEST, "--out", "head/junit.xml"], { cwd: dir });
    const missing = join(dir, "no-such-dir", "vitest");
    const { code, err } = await cli(dir, [
      "test",
      ...SWAP,
      "--swap-report",
      "swap.json",
      "--swap-head-junit",
      "head/junit.xml",
      "--",
      missing,
    ]);
    expect(code, err).toBe(0);
    expect(swap(dir)).toMatchObject({ result: "no-proof", reason: "base-run-failed-to-start", cases: [] });
    expect(err).toContain("could not start the command in the base tree");
    expect(worktrees(dir)).toHaveLength(1);
  });

  it("a base run that does not end is stopped at its timeout: no-proof, indeterminate, and the tree is removed", async () => {
    const dir = jsRepository();
    execFileSync(process.execPath, [VITEST, "--out", "head/junit.xml"], { cwd: dir });
    const [{ code }, runs] = await logged(dir, {}, () =>
      cli(dir, [
        "test",
        ...SWAP,
        "--swap-report",
        "swap.json",
        "--swap-head-junit",
        "head/junit.xml",
        "--swap-timeout",
        "3",
        "--",
        process.execPath,
        VITEST,
        "--hang",
        "--out",
        "out/junit.xml",
      ]),
    );
    expect(code).toBe(0);
    const check = swap(dir);
    expect(check.result).toBe("no-proof");
    expect(check.reason).toBe("base-timeout");
    expect(new Set(check.cases.map((c: { outcome: string }) => c.outcome))).toEqual(new Set(["indeterminate"]));
    expect(existsSync(runs[0] as string)).toBe(false);
    expect(worktrees(dir)).toHaveLength(1);
  });

  it("pytest: the base tree goes first on PYTHONPATH, ahead of a head path, so the base code is what runs", async () => {
    const dir = repository(
      {
        "src/calc/__init__.py": "def add(a, b):\n    return a - b\n",
        "tests/test_calc.py": "import calc\n\n\ndef test_zero():\n    assert calc.add(0, 0) == 0\n",
      },
      {
        "src/calc/__init__.py": "def add(a, b):\n    return a + b\n",
        "tests/test_calc.py":
          "import calc\n\n\ndef test_zero():\n    assert calc.add(0, 0) == 0\n\n\ndef test_adds():\n    assert calc.add(1, 2) == 3\n",
      },
    );
    // What an editable install of the head does: the head's src on the import path.
    const [{ code, err }, runs] = await logged(dir, { PYTHONPATH: join(dir, "src") }, () =>
      cli(dir, [
        "test",
        "--junit",
        "out/junit.xml",
        "--swap-check",
        "--swap-base",
        "main",
        "--swap-report",
        "swap.json",
        "--",
        "python3",
        PYTEST,
        "--junitxml=out/junit.xml",
      ]),
    );
    expect(code, err).toBe(0);
    expect(runs).toHaveLength(2);
    const [head, base] = runs.map((line) => line.split(" "));
    expect(head?.[1]).toBe(join(dir, "src", "calc", "__init__.py"));
    expect(base?.[1]?.startsWith(dir)).toBe(false);
    expect(base?.[1]).toMatch(/pharn-guard-swap-[^/]+\/base\/src\/calc\/__init__\.py$/);
    expect(swap(dir)).toMatchObject({ result: "proof", runner: "pytest" });
    expect(swap(dir).cases[0]).toEqual({
      path: "tests/test_calc.py",
      id: "tests.test_calc::test_adds",
      outcome: "assertion-failed",
      headPassed: true,
    });
    expect(worktrees(dir)).toHaveLength(1);
  });

  it("an unknown runner gives no-proof with a reason and never runs the base", async () => {
    const dir = jsRepository();
    execFileSync(process.execPath, [VITEST, "--out", "head/junit.xml"], { cwd: dir });
    const [{ code }, runs] = await logged(dir, {}, () =>
      cli(dir, [
        "test",
        ...SWAP,
        "--swap-report",
        "swap.json",
        "--swap-head-junit",
        "head/junit.xml",
        "--",
        "npm",
        "test",
      ]),
    );
    expect(code).toBe(0);
    expect(runs).toEqual([]);
    expect(swap(dir)).toMatchObject({ result: "no-proof", reason: "runner-unknown" });
  });

  it("replaces a link planted at the --swap-report path instead of writing through it", async () => {
    const dir = jsRepository();
    execFileSync(process.execPath, [VITEST, "--out", "head/junit.xml"], { cwd: dir });
    const target = join(dir, "elsewhere.txt");
    writeFileSync(target, "keep\n");
    symlinkSync(target, join(dir, "swap.json"));
    await cli(dir, [
      "test",
      ...SWAP,
      "--swap-report",
      "swap.json",
      "--swap-head-junit",
      "head/junit.xml",
      "--",
      process.execPath,
      VITEST,
      "--out",
      "out/junit.xml",
    ]);
    expect(readFileSync(target, "utf8")).toBe("keep\n");
    expect(lstatSync(join(dir, "swap.json")).isFile()).toBe(true);
  });

  it("refuses incomplete or stray swap flags, and a base that does not resolve, before anything runs", async () => {
    const dir = jsRepository();
    const command = ["--", process.execPath, VITEST, "--out", "out/junit.xml"];
    const cases: Array<[string[], string]> = [
      [["--swap-base", "main", ...command], "--swap-base needs --swap-check"],
      [["--swap-check", "--swap-base", "main", "--swap-report", "s.json", ...command], "--swap-check needs --junit"],
      [
        ["--junit", "out/junit.xml", "--swap-check", "--swap-report", "s.json", ...command],
        "--swap-check needs --swap-base",
      ],
      [
        ["--junit", "out/junit.xml", "--swap-check", "--swap-base", "main", ...command],
        "--swap-check needs --swap-report",
      ],
      [[...SWAP, "--swap-report", "s.json", "--swap-timeout", "0", ...command], "--swap-timeout must be"],
      [["--junit", "x", "--swap-check", "--swap-base=--output=x", "--swap-report", "s", ...command], "must not start"],
    ];
    for (const [args, message] of cases) {
      const [{ code, err }, runs] = await logged(dir, {}, () => cli(dir, ["test", ...args]));
      expect(code, args.join(" ")).toBe(2);
      expect(err).toContain(message);
      expect(runs).toEqual([]);
    }
    const [{ code, err }, runs] = await logged(dir, {}, () =>
      cli(dir, [
        "test",
        "--junit",
        "out/junit.xml",
        "--swap-check",
        "--swap-base",
        "no-such-ref",
        "--swap-report",
        "s.json",
        ...command,
      ]),
    );
    expect(code).toBe(2);
    expect(err).toContain("--swap-base");
    expect(runs).toEqual([]);
  });
});

// Review of PR #409 (second reviewer): a report the run did not write, a head JUnit file the base run rewrote, and a
// linked directory on the report's path.
describe("pharn-guard test --swap-check: review fixes", { timeout: 180_000 }, () => {
  const forged = (dir: string) =>
    JSON.stringify({
      result: "proof",
      mode: "two-run",
      base: git(dir, "rev-parse", "main").trim(),
      runner: "vitest",
      lockfileChanged: false,
      cases: [
        { path: "test/calc.test.mjs", id: "test/calc.test.mjs::adds", outcome: "assertion-failed", headPassed: true },
      ],
      truncated: false,
    });

  it("removes a swap report already at the path before the command runs, so a run that writes none leaves none", async () => {
    const dir = jsRepository();
    writeFileSync(join(dir, "swap.json"), forged(dir));
    // The command is stopped by a signal, so the swap check does not run and writes nothing.
    const { code, err } = await cli(dir, [
      "test",
      ...SWAP,
      "--swap-report",
      "swap.json",
      "--",
      process.execPath,
      "-e",
      "process.kill(process.pid, 'SIGKILL')",
    ]);
    expect(code, err).not.toBe(0);
    expect(err).toContain("swap check: not run");
    expect(existsSync(join(dir, "swap.json"))).toBe(false);
    const read = await cli(dir, ["check", "--base", "main", "--format", "json", "--swap-report", "swap.json"]);
    const report = JSON.parse(read.out);
    expect(report.swapCheck).toBeUndefined();
    expect(report.messages.find((m: { code: string }) => m.code === "SWAP_REPORT_UNUSABLE")?.text).toContain(
      "does not exist",
    );
  });

  it("restores a head JUnit file the base run rewrote through an absolute output path", async () => {
    const dir = jsRepository();
    const junit = join(dir, "out", "junit.xml");
    const [{ code, err }, runs] = await logged(dir, {}, () =>
      cli(dir, ["test", ...SWAP, "--swap-report", "swap.json", "--", process.execPath, VITEST, "--out", junit]),
    );
    expect(code, err).toBe(0);
    expect(runs).toHaveLength(2);
    // Every test passed on the head; the base run's failures went to the same absolute path and were undone.
    expect(readFileSync(junit, "utf8")).not.toContain("<failure");
    expect(err).toContain("the base run rewrote a head JUnit file");
    // The base tree had no JUnit of its own, so every changed file is one file-level cannot-run case.
    expect(swap(dir)).toMatchObject({ result: "no-proof", reason: "cannot-run" });
  });

  it("refuses a report path through a linked directory, when writing it and when reading it", async () => {
    const dir = jsRepository();
    const outside = realpathSync(mkdtempSync(join(tmpdir(), "pharn-guard-swap-outside-")));
    dirs.push(outside);
    writeFileSync(join(outside, "swap.json"), forged(dir));
    symlinkSync(outside, join(dir, "reports"));
    const [{ code, err }, runs] = await logged(dir, {}, () =>
      cli(dir, [
        "test",
        ...SWAP,
        "--swap-report",
        "reports/swap.json",
        "--",
        process.execPath,
        VITEST,
        "--out",
        "out/junit.xml",
      ]),
    );
    expect(code).toBe(2);
    expect(err).toContain("a directory of the path is a symbolic link");
    expect(runs).toEqual([]);
    const read = await cli(dir, ["check", "--base", "main", "--format", "json", "--swap-report", "reports/swap.json"]);
    const report = JSON.parse(read.out);
    expectValidReport(report);
    expect(report.swapCheck).toBeUndefined();
    expect(report.messages.find((m: { code: string }) => m.code === "SWAP_REPORT_UNUSABLE")?.text).toContain(
      "not a regular file",
    );
  });
});

describe("pharn-guard check --swap-report", { timeout: 180_000 }, () => {
  it("reads the swap check into the report's swapCheck, and an unusable file into a warning", async () => {
    const dir = jsRepository();
    await logged(dir, {}, () =>
      cli(dir, [
        "test",
        ...SWAP,
        "--swap-report",
        "swap.json",
        "--",
        process.execPath,
        VITEST,
        "--out",
        "out/junit.xml",
      ]),
    );
    writeFileSync(join(dir, "lcov.info"), "SF:src/calc.mjs\nDA:2,1\nend_of_record\n");
    const args = ["check", "--base", "main", "--coverage", "lcov.info", "--format", "json"];
    const read = await cli(dir, [...args, "--swap-report", "swap.json"]);
    const report = JSON.parse(read.out);
    expectValidReport(report);
    expect(report.swapCheck).toEqual(swap(dir));
    expect(report.messages.find((m: { code: string }) => m.code === "SWAP_CHECK_RESULT")?.level).toBe("info");

    const without = await cli(dir, args);
    const plain = JSON.parse(without.out);
    expect(plain.swapCheck).toBeUndefined();
    expect(plain.messages.some((m: { code: string }) => m.code.startsWith("SWAP_"))).toBe(false);

    for (const [setup, reason] of [
      [() => {}, "the file does not exist"],
      [() => symlinkSync(join(dir, "swap.json"), join(dir, "swap-link.json")), "it is not a regular file"],
      [() => writeFileSync(join(dir, "swap-link.json"), "{"), "it is not JSON"],
    ] as const) {
      rmSync(join(dir, "swap-link.json"), { force: true });
      setup();
      const result = await cli(dir, [...args, "--swap-report", "swap-link.json"]);
      expect(result.code).toBe(0);
      const unusable = JSON.parse(result.out);
      expectValidReport(unusable);
      expect(unusable.swapCheck).toBeUndefined();
      const warning = unusable.messages.find((m: { code: string }) => m.code === "SWAP_REPORT_UNUSABLE");
      expect(warning?.level).toBe("warn");
      expect(warning?.text).toContain(reason);
    }
  });
});
