import { describe, expect, it, vi } from "vitest";
import { parseUnifiedDiff } from "../src/diff/unified.js";
import type { TestSources } from "../src/index.js";
import { keepSignalFileText } from "../src/signals/signalFiles.js";
import { detectTI11 } from "../src/signals/ti11.js";

// CORE-412: the bounds of TI11's in-place rule that no acceptance criterion names: the hop count of a script name, cut
// files, launcher scope, the gates (package-manager config, bare `pnpm` and `yarn`, Python), the excused partner and
// the growth and read counts. The counts go through the module boundaries (`vi.mock`), so they are exact and need no
// clock, as in ac-n1f3-ti11-keys-once.test.ts.

const calls = vi.hoisted(() => ({ sameRun: 0, keyValue: 0, readScripts: 0 }));
vi.mock("../src/signals/ti11SameRun.ts", async (importOriginal) => {
  const real = await importOriginal<typeof import("../src/signals/ti11SameRun.ts")>();
  return {
    ...real,
    sameTestRun: (...args: Parameters<typeof real.sameTestRun>) => {
      calls.sameRun += 1;
      return real.sameTestRun(...args);
    },
  };
});
vi.mock("../src/signals/yamlLines.ts", async (importOriginal) => {
  const real = await importOriginal<typeof import("../src/signals/yamlLines.ts")>();
  return {
    ...real,
    keyValue: (...args: Parameters<typeof real.keyValue>) => {
      calls.keyValue += 1;
      return real.keyValue(...args);
    },
  };
});
vi.mock("../src/signals/packageScripts.ts", async (importOriginal) => {
  const real = await importOriginal<typeof import("../src/signals/packageScripts.ts")>();
  return {
    ...real,
    readPackageScripts: (...args: Parameters<typeof real.readPackageScripts>) => {
      calls.readScripts += 1;
      return real.readPackageScripts(...args);
    },
  };
});

const CI = ".github/workflows/ci.yml";
const CHANGED = "A step's test command was changed to one Pharn Guard cannot read as the same test run.";
const REMOVED = "A step that runs tests was removed from a workflow.";
const NAMED_TEST_FILES =
  "A workflow step was added that runs only named test files, so it may stand in for the full test run.";

const SCRIPTS_S = {
  test: "vitest run",
  "test:coverage": "vitest run --coverage",
  coverage: "vitest run --coverage",
};
const HOPS = { test: "vitest run", h1: "npm run h2", h2: "npm run h3", h3: "npm run h4", h4: "vitest run" };

const run = (command: string) => `      - run: ${command}`;

/** One modified file with a hunk that removes `removed` and adds `added` at line 9 (one changed block). */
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

/** A one-line change of an unrelated file: the diff touches this path. */
const touch = (path: string) => section(path, ["a"], ["b"]);
/** A file the diff adds. */
const addFile = (path: string) =>
  `diff --git a/${path} b/${path}\nnew file mode 100644\n--- /dev/null\n+++ b/${path}\n@@ -0,0 +1 @@\n+x\n`;
/** A pure rename away from `from`. */
const renameFrom = (from: string, to: string) =>
  `diff --git a/${from} b/${to}\nsimilarity index 100%\nrename from ${from}\nrename to ${to}\n`;

const parse = (text: string) => parseUnifiedDiff(text, { keepText: keepSignalFileText() });

const workflowText = (extra: readonly string[] = []) =>
  [
    "name: CI",
    "on:",
    "  pull_request:",
    "jobs:",
    "  test:",
    "    runs-on: ubuntu-latest",
    ...extra,
    "    steps:",
    "",
  ].join("\n");

interface Given {
  /** The root scripts; null gives no `package.json` in the sources. */
  scripts?: Record<string, unknown> | null;
  /** The text of each workflow's head copy; the default copy names nothing the gates read. */
  head?: (path: string) => string;
}

function sourcesOf(paths: readonly string[], given: Given): TestSources {
  const files: { path: string; text: string }[] = [];
  const scripts = given.scripts === undefined ? SCRIPTS_S : given.scripts;
  if (scripts !== null) files.push({ path: "package.json", text: JSON.stringify({ name: "demo", scripts }) });
  for (const path of paths) files.push({ path, text: given.head === undefined ? workflowText() : given.head(path) });
  return { base: { files: [], dropped: [] }, head: { files, dropped: [] } };
}

const ti11 = (diffText: string, given: Given = {}, paths: readonly string[] = [CI]) =>
  detectTI11(parse(diffText), "block", sourcesOf(paths, given)).map((s) => ({
    severity: s.severity,
    path: s.path,
    line: s.line,
    detail: s.detail,
  }));

/** The signals of `npm test`-style one-line respelling `from` to `to`, with the diff's extra sections. */
const respell = (from: string, to: string, given: Given = {}, extra = "") =>
  ti11(section(CI, [run(from)], [run(to)]) + extra, given);

const changedAt = (path: string, line = 9) => [{ severity: "block", path, line, detail: CHANGED }];

describe("TI11 in place: the hop count belongs to the script name (G2-3)", () => {
  it("a cycle terminates and blocks", () => {
    expect(
      respell("npm test", "npm run a", { scripts: { test: "vitest run", a: "npm run b", b: "npm run a" } }),
    ).toEqual(changedAt(CI));
  });

  it("a script with a count of 4 is excused and one with a count of 5 blocks", () => {
    expect(respell("npm test", "npm run h1", { scripts: HOPS })).toEqual([]);
    expect(respell("npm test", "npm run h0", { scripts: { ...HOPS, h0: "npm run h1" } })).toEqual(changedAt(CI));
  });

  it("two workflow files share the call's memo, and the verdict does not depend on their order", () => {
    const scripts = { ...HOPS, h0: "npm run h1" };
    const a = ".github/workflows/a.yml";
    const b = ".github/workflows/b.yml";
    const fileA = section(a, [run("npm test")], [run("npm run h0")]);
    const fileB = section(b, [run("npm test")], [run("npm run h1")]);
    for (const text of [fileA + fileB, fileB + fileA]) {
      expect(ti11(text, { scripts }, [a, b])).toEqual(changedAt(a));
    }
  });
});

describe("TI11 in place: what withdraws an excuse", () => {
  it("a file cut at the diff reader's bounds gets no excuse", () => {
    const diff = parse(section(CI, [run("npm test")], [run("npx vitest run")]));
    const sources = sourcesOf([CI], {});
    expect(detectTI11(diff, "block", sources)).toEqual([]);
    for (const key of ["textTruncated", "textLineCut"] as const) {
      const cut = parse(section(CI, [run("npm test")], [run("npx vitest run")]));
      (cut[0] as { textTruncated?: true; textLineCut?: true })[key] = true;
      expect(detectTI11(cut, "block", sources), key).toHaveLength(1);
    }
  });

  it("npx pytest and yarn pytest are not read as pytest", () => {
    expect(respell("pytest", "npx pytest", { scripts: null })).toEqual(changedAt(CI));
    expect(respell("pytest", "yarn pytest", { scripts: null })).toEqual(changedAt(CI));
  });

  it("an argument after a script name is not resolved", () => {
    expect(respell("npx vitest run --coverage", "npm test -- --coverage")).toEqual(changedAt(CI));
    expect(respell("npx vitest run --coverage", "pnpm test --coverage")).toEqual(changedAt(CI));
  });

  it("a pre or post key on the replacement's script blocks", () => {
    expect(
      respell("npm test", "npm run test:coverage", { scripts: { ...SCRIPTS_S, "pretest:coverage": "echo x" } }),
    ).toEqual(changedAt(CI));
    expect(respell("npm test", "npm run test:coverage", { scripts: { ...SCRIPTS_S, "posttest:coverage": 1 } })).toEqual(
      changedAt(CI),
    );
  });

  it("a changed block whose if: is always() still excuses; a disabling form keeps the block and its own warn", () => {
    const keep = (condition: string) =>
      ti11(section(CI, [run("npm test")], [run("npx vitest run"), `        if: ${condition}`]));
    expect(keep("always()")).toEqual([]);
    expect(keep("false")).toEqual([
      { severity: "block", path: CI, line: 9, detail: CHANGED },
      {
        severity: "warn",
        path: CI,
        line: 10,
        detail: "An if: condition was added in a workflow that disables a step or job, or skips pull requests.",
      },
    ]);
  });

  it("a file gives at most one removed-step and one changed-command signal, each on its first line", () => {
    const removed = [run("pytest"), run("jest"), run("vitest run"), run("mocha")];
    const added = [run("make test"), run("npm ci")];
    expect(ti11(section(CI, removed, added), { scripts: null })).toEqual([
      { severity: "block", path: CI, line: 9, detail: CHANGED },
      { severity: "block", path: CI, line: 11, detail: REMOVED },
    ]);
  });
});

describe("TI11 in place: bare pnpm and yarn before a runner (G2-1)", () => {
  it("is read when the scripts hold no script of the runner's name", () => {
    expect(respell("npm test", "pnpm vitest run")).toEqual([]);
    expect(respell("npm test", "yarn vitest run")).toEqual([]);
  });

  it("is not read when the scripts hold a script of that name, a non-string one, or are missing", () => {
    for (const scripts of [
      { ...SCRIPTS_S, vitest: "echo ok" },
      { ...SCRIPTS_S, vitest: 5 },
    ]) {
      expect(respell("npm test", "pnpm vitest run", { scripts }), JSON.stringify(scripts)).toEqual(changedAt(CI));
      expect(respell("npm test", "yarn vitest run", { scripts }), JSON.stringify(scripts)).toEqual(changedAt(CI));
    }
    expect(respell("npm test", "pnpm vitest run", { scripts: null })).toEqual(changedAt(CI));
  });

  it("pnpm exec runs the binary, so a script of the runner's name does not matter", () => {
    expect(respell("npm test", "pnpm exec vitest run", { scripts: { ...SCRIPTS_S, vitest: "echo ok" } })).toEqual([]);
  });
});

describe("TI11 in place: the Python gate (G2-2)", () => {
  const wrappers = ["python -m pytest", "uv run pytest", "poetry run pytest"];

  it("pytest respelled with a wrapper or -m is excused when the diff touches no Python file", () => {
    for (const to of wrappers) expect(respell("pytest", to, { scripts: null }), to).toEqual([]);
  });

  const touched: Array<[string, string]> = [
    ["pyproject.toml", touch("pyproject.toml")],
    ["setup.py", touch("setup.py")],
    ["setup.cfg", touch("setup.cfg")],
    ["packages/app/pyproject.toml", touch("packages/app/pyproject.toml")],
    ["a root pytest.py", addFile("pytest.py")],
    ["a root pytest/__init__.py", addFile("pytest/__init__.py")],
    ["a root unittest.py", addFile("unittest.py")],
    ["a rename away from pyproject.toml", renameFrom("pyproject.toml", "project.toml")],
    ["uv.lock", touch("uv.lock")],
    ["uv.toml", touch("uv.toml")],
    ["poetry.lock", touch("poetry.lock")],
    ["services/api/poetry.toml", touch("services/api/poetry.toml")],
    ["a root json.py added", addFile("json.py")],
    ["a root conftest.py modified", touch("conftest.py")],
    ["a root _cov.pyc", addFile("_cov.pyc")],
    ["a root fast.so", addFile("fast.so")],
    ["a root fast.pyd", addFile("fast.pyd")],
    ["a root package's __init__.py", addFile("app/__init__.py")],
    ["a rename into a root .py", renameFrom("tools/helper.py", "helper.py")],
  ];
  for (const [name, extra] of touched) {
    it(`a respelling blocks when the diff also touches ${name}`, () => {
      expect(respell("pytest", "python -m pytest", { scripts: null }, extra)).toEqual(changedAt(CI));
    });
  }

  const untouched: Array<[string, string]> = [
    [
      "a deleted root json.py",
      `diff --git a/json.py b/json.py\ndeleted file mode 100644\n--- a/json.py\n+++ /dev/null\n@@ -1 +0,0 @@\n-x\n`,
    ],
    ["a nested src/app/__init__.py", addFile("src/app/__init__.py")],
    ["a nested src/json.py", addFile("src/json.py")],
    ["a root README.md", touch("README.md")],
  ];
  for (const [name, extra] of untouched) {
    it(`a respelling is still excused beside ${name}`, () => {
      expect(respell("pytest", "python -m pytest", { scripts: null }, extra)).toEqual([]);
    });
  }

  it("the gate is asked only for a pair with a Python mark: a JS pair beside pyproject.toml is excused", () => {
    expect(respell("npm test", "npm run test:coverage", {}, touch("pyproject.toml"))).toEqual([]);
  });
});

describe("TI11 in place: a vitest with no subcommand reads as vitest run", () => {
  it("is excused against vitest run, directly or through a script, with the same report flags", () => {
    expect(respell("vitest", "vitest run", { scripts: null })).toEqual([]);
    expect(respell("vitest --coverage", "npx vitest run --coverage", { scripts: null })).toEqual([]);
    expect(respell("npm test", "npx vitest run", { scripts: { test: "vitest" } })).toEqual([]);
    expect(
      respell("npm test", "npx vitest run --reporter verbose", { scripts: { test: "vitest --reporter verbose" } }),
    ).toEqual([]);
  });

  it("vitest watch, vitest dev and a filter are not vitest run", () => {
    for (const from of ["vitest watch", "vitest dev", "vitest src/cart"]) {
      expect(respell(from, "vitest run", { scripts: null }), from).toEqual(changedAt(CI));
    }
    expect(respell("vitest --watch", "vitest run", { scripts: null })).toEqual(changedAt(CI));
  });
});

describe("TI11 in place: the package-manager config gate (G1-3)", () => {
  it("a script respelling is excused alone", () => {
    expect(respell("npx vitest run", "npm run test:coverage")).toEqual([]);
  });

  for (const path of [
    ".npmrc",
    ".yarnrc",
    ".yarnrc.yml",
    ".pnpmfile.cjs",
    "pnpm-workspace.yaml",
    ".yarn/plugins/x.cjs",
  ]) {
    it(`blocks when the diff also touches ${path}`, () => {
      expect(respell("npx vitest run", "npm run test:coverage", {}, touch(path))).toEqual(changedAt(CI));
    });
  }

  it("blocks when the head copy names a package-manager setting in an env mapping", () => {
    const head = () => workflowText(["    env:", "      NPM_CONFIG_SCRIPT_SHELL: ./shell.sh"]);
    expect(respell("npx vitest run", "npm run test:coverage", { head })).toEqual(changedAt(CI));
  });

  it("a script-free pair beside a touched .npmrc is still excused", () => {
    expect(respell("pytest", "python -m pytest", { scripts: null }, touch(".npmrc"))).toEqual([]);
  });
});

describe("TI11 in place: the excused partner and the named-test-files rule (G1-4)", () => {
  it("a respelling that names a test file gives no signal, and the same added line beside an unchanged step still warns", () => {
    expect(respell("pytest tests/test_a.py", "python -m pytest tests/test_a.py", { scripts: null })).toEqual([]);
    const text = `diff --git a/${CI} b/${CI}\n--- a/${CI}\n+++ b/${CI}\n@@ -9,0 +10 @@\n+${run("python -m pytest tests/test_a.py")}\n`;
    expect(ti11(text, { scripts: null })).toEqual([{ severity: "warn", path: CI, line: 10, detail: NAMED_TEST_FILES }]);
  });
});

describe("TI11 in place: growth and reads (G1-1, G1-2)", () => {
  const many = (count: number, first: string, rest: string) => {
    const removed = Array.from({ length: count }, () => run("npm test"));
    const added = Array.from({ length: count }, (_, i) => run(i === 0 ? first : rest));
    return section(CI, removed, added);
  };

  it("each paired line is judged once and keyValue stays linear in the lines of one 2000-pair block", () => {
    calls.sameRun = 0;
    calls.keyValue = 0;
    expect(ti11(many(2000, "npx vitest run", "npx vitest run"))).toEqual([]);
    expect(calls.sameRun).toBe(2000);
    // A scan of the block for each pair would be four million calls.
    expect(calls.keyValue).toBeLessThanOrEqual(12 * 4000);
  });

  it("once a changed-command line is set, the later pairs are not judged", () => {
    calls.sameRun = 0;
    expect(ti11(many(2000, "make test", "npx vitest run"))).toEqual(changedAt(CI));
    expect(calls.sameRun).toBe(1);
  });

  it("the root package.json is read once per call, and not at all when no pair reads a script", () => {
    const files = [".github/workflows/a.yml", ".github/workflows/b.yml", ".github/workflows/c.yml"];
    const removed = Array.from({ length: 200 }, () => run("npm test"));
    const added = Array.from({ length: 200 }, () => run("npm run test:coverage"));
    calls.readScripts = 0;
    const text = files.map((path) => section(path, removed, added)).join("");
    expect(ti11(text, {}, files)).toEqual([]);
    expect(calls.readScripts).toBe(1);

    calls.readScripts = 0;
    expect(respell("pytest", "python -m pytest")).toEqual([]);
    expect(calls.readScripts).toBe(0);
  });
});
