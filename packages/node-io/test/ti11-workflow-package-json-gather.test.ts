import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { DiffFile } from "../../core/src/index.js";

// CORE-412. gatherSources reads the changed workflow files in a read of their own, and that read also carries the tracked
// root package.json at HEAD, for TI11's in-place rule. Git is real (temporary repositories).

const CI = ".github/workflows/ci.yml";
const WORKFLOW_BASE =
  "name: CI\non:\n  pull_request:\njobs:\n  a:\n    runs-on: x\n    steps:\n      - run: npm test\n";
const WORKFLOW_HEAD = WORKFLOW_BASE.replace("npm test", "npx vitest run --coverage");
const PACKAGE_JSON = `${JSON.stringify({ name: "demo", scripts: { test: "vitest run" } }, null, 2)}\n`;
const PACKAGE_JSON_BASE = `${JSON.stringify({ name: "demo", scripts: { test: "echo base" } }, null, 2)}\n`;

interface Repo {
  dir: string;
  baseId: string;
}

const dirs: string[] = [];

function repo(name: string, baseFiles: Record<string, string>, headFiles: Record<string, string>): Repo {
  // realpath: on macOS tmpdir() is behind a symlink, while git reports physical paths.
  const dir = realpathSync(mkdtempSync(join(tmpdir(), `pharn-guard-ti11-pkg-${name}-`)));
  dirs.push(dir);
  const sh = (...args: string[]) => execFileSync("git", args, { cwd: dir, encoding: "utf8" });
  const put = (files: Record<string, string>) => {
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), text);
    }
  };
  sh("init", "-q", "-b", "main");
  sh("config", "user.email", "test@example.com");
  sh("config", "user.name", "test");
  sh("config", "commit.gpgsign", "false");
  put(baseFiles);
  sh("add", "-A");
  sh("commit", "-q", "-m", "base");
  const baseId = sh("rev-parse", "HEAD").trim();
  sh("checkout", "-q", "-b", "feature");
  put(headFiles);
  sh("add", "-A");
  sh("commit", "-q", "-m", "feature");
  return { dir, baseId };
}

const modified = (path: string): DiffFile => ({ path, oldPath: path, status: "modified", addedLines: [1] });

async function gather(r: Repo, changed: readonly string[]) {
  const io = await import("../src/index.js");
  const calls: { args: string[]; input: string }[] = [];
  const deps = {
    git: (args: string[]) => io.runGit(r.dir, args),
    gitBatch: (args: string[], input: string) => {
      calls.push({ args, input });
      return io.runGitBatch(r.dir, args, input);
    },
  };
  const repoFiles = (await deps.git(["ls-files"])).split("\n").filter((line) => line !== "");
  const gathered = await io.gatherSources(deps, {
    diff: { parsed: changed.map(modified) },
    revisions: io.runRevisions(deps, r.baseId),
    checkout: "head",
    repoFiles,
    testIntegrityMode: { input: "block" },
    dependencySettings: { input: "never" },
    policy: undefined,
    log: () => {},
    warn: () => {},
  });
  return { gathered, calls };
}

const textOf = (side: unknown, path: string): string | undefined =>
  side !== null && typeof side === "object" && "files" in side
    ? (side.files as { path: string; text: string }[]).find((file) => file.path === path)?.text
    : undefined;

let withPackage: Repo;
let withoutWorkflowChange: Repo;
let withoutPackage: Repo;

beforeAll(() => {
  withPackage = repo(
    "with",
    { "package.json": PACKAGE_JSON_BASE, [CI]: WORKFLOW_BASE },
    { "package.json": PACKAGE_JSON, [CI]: WORKFLOW_HEAD },
  );
  withoutWorkflowChange = repo(
    "no-wf",
    { "package.json": PACKAGE_JSON_BASE, "src/a.ts": "export const a = 1;\n", [CI]: WORKFLOW_BASE },
    { "package.json": PACKAGE_JSON, "src/a.ts": "export const a = 2;\n" },
  );
  withoutPackage = repo("none", { [CI]: WORKFLOW_BASE }, { [CI]: WORKFLOW_HEAD });
}, 120_000);

afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

describe("CORE-412: the workflow read carries the root package.json at HEAD", () => {
  it("the head side holds package.json at its HEAD text beside the workflow, and the base side does not", async () => {
    const { gathered } = await gather(withPackage, [CI]);
    expect(textOf(gathered.testSources?.head, "package.json")).toBe(PACKAGE_JSON);
    expect(textOf(gathered.testSources?.head, CI)).toBe(WORKFLOW_HEAD);
    expect(textOf(gathered.testSources?.base, "package.json")).toBeUndefined();
    expect(textOf(gathered.testSources?.base, CI)).toBe(WORKFLOW_BASE);
  }, 60_000);

  it("with no workflow change the read names no package.json", async () => {
    const { calls } = await gather(withoutWorkflowChange, ["src/a.ts"]);
    for (const call of calls) expect(call.input, call.args.join(" ")).not.toContain("package.json");
  }, 60_000);

  it("a repository that tracks no package.json reads none", async () => {
    const { gathered, calls } = await gather(withoutPackage, [CI]);
    expect(textOf(gathered.testSources?.head, "package.json")).toBeUndefined();
    for (const call of calls) expect(call.input, call.args.join(" ")).not.toContain("package.json");
  }, 60_000);
});
