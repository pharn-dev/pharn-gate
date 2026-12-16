import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type DiffFile, scanAgentSetup } from "../../core/src/index.js";
import { detectStaleInstructions } from "../../core/src/setup/stale.js";
import { runGit, runGitBatch } from "../src/io.js";
import { runRevisions } from "../src/revisions.js";
import { readStaleInstructionSources } from "../src/staleInstructions.js";

// Stale instructions (Horizon 2 item H3): the node-io reader against a real repository. The base commit is dated two
// years before the feature commit, so AGENTS.md is old (SI04 reported it until CORE-144, which stopped emitting SI04 and
// removed its `git log` calls); the feature branch removes the `format` script.

let dir: string;
const OLD = "2024-01-01T00:00:00Z";
const NEW = "2026-01-01T00:00:00Z";

function sh(args: string[], date?: string): string {
  return execFileSync("git", args, {
    cwd: dir,
    encoding: "utf8",
    env: { ...process.env, ...(date === undefined ? {} : { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date }) },
  });
}

function write(path: string, text: string): void {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), text);
}

const PACKAGE = (scripts: Record<string, string>) => `${JSON.stringify({ name: "x", scripts }, null, 2)}\n`;

beforeAll(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "pharn-guard-stale-reader-")));
  sh(["init", "-q", "-b", "main"]);
  sh(["config", "user.email", "test@example.com"]);
  sh(["config", "user.name", "test"]);
  sh(["config", "commit.gpgsign", "false"]);
  write("AGENTS.md", "The entry point is `src/index.ts`.\n");
  write("CLAUDE.md", "Format with `pnpm format` and build with `make build`.\n");
  write("package.json", PACKAGE({ build: "tsc", format: "biome format" }));
  write("Makefile", "build:\n\techo build\n");
  write("src/index.ts", "export const a = 1;\n");
  sh(["add", "-A"]);
  sh(["commit", "-q", "-m", "base"], OLD);
  sh(["checkout", "-q", "-b", "feature"]);
  write("package.json", PACKAGE({ build: "tsc" }));
  write("src/index.ts", "export const a = 2;\n");
  sh(["add", "-A"]);
  sh(["commit", "-q", "-m", "feature"], NEW);
});

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

const DIFF: DiffFile[] = [
  { path: "package.json", oldPath: "package.json", status: "modified", addedLines: [] },
  { path: "src/index.ts", oldPath: "src/index.ts", status: "modified", addedLines: [1] },
];
const repoFiles = () => sh(["ls-files"]).split("\n").filter(Boolean);
const deps = () => ({
  gitBatch: (args: string[], input: string) => runGitBatch(dir, args, input),
  git: (args: string[]) => runGit(dir, args),
});

describe("readStaleInstructionSources", () => {
  it("reads the instruction files at HEAD and the touched package.json at the merge base too, and no commit time", async () => {
    const files = repoFiles();
    const sources = await readStaleInstructionSources(deps(), {
      repoFiles: files,
      diff: DIFF,
      revisions: runRevisions(deps(), "main"),
    });
    expect(sources).toBeDefined();
    if (sources === undefined || "unavailable" in sources.instructions) throw new Error("no sources");
    expect(sources.instructions.files.map((f) => f.path)).toEqual(["AGENTS.md", "CLAUDE.md"]);
    expect(sources.packageJson?.head).toContain('"build"');
    expect(sources.packageJson?.head).not.toContain('"format"');
    expect(sources.packageJson?.base).toContain('"format"');
    expect(sources.makefile).toEqual({ head: "build:\n\techo build\n" });
    // CORE-144: SI04's commit times are no longer read.
    expect(Object.keys(sources).sort()).toEqual(["instructions", "makefile", "packageJson"]);

    // Through the detector: the removed script (SI01); the old AGENTS.md gives nothing since SI04 is not emitted.
    const { findings } = detectStaleInstructions({
      sources,
      diff: DIFF,
      repoFiles: files,
      agentSetup: scanAgentSetup(files),
    });
    expect(findings.map((f) => `${f.id} ${f.path}:${f.line} ${f.token}`)).toEqual(["SI01 CLAUDE.md:1 pnpm run format"]);
  });

  it("reads nothing without instruction files; without the run's revisions it has no base side", async () => {
    expect(await readStaleInstructionSources(deps(), { repoFiles: ["src/index.ts"], diff: DIFF })).toBeUndefined();
    const batchOnly = await readStaleInstructionSources(
      { gitBatch: deps().gitBatch },
      { repoFiles: repoFiles(), diff: DIFF },
    );
    expect(batchOnly?.packageJson).toEqual({ head: expect.stringContaining('"build"') });
  });

  // CORE-144: the "a failing git log leaves the times out" half of this case left with SI04's git log calls.
  it("a failing batch git leaves the instructions unavailable", async () => {
    const failing = await readStaleInstructionSources(
      { gitBatch: () => Promise.reject(new Error("fatal: simulated")) },
      { repoFiles: repoFiles(), diff: DIFF },
    );
    expect(failing?.instructions).toEqual({
      unavailable: expect.stringContaining("git cat-file --batch-check failed"),
    });
  });

  it("runs no git log (CORE-144): with a fake git that records every call, only the run's revisions are asked for", async () => {
    const calls: string[][] = [];
    const mergeBase = (await runGit(dir, ["merge-base", "main", "HEAD"])).trim();
    const recording = async (args: string[]) => {
      calls.push(args);
      if (args[0] === "merge-base") return `${mergeBase}\n`;
      if (args[0] === "rev-parse") return runGit(dir, args);
      throw new Error(`unexpected git call: ${args.join(" ")}`);
    };
    const sources = await readStaleInstructionSources(
      { gitBatch: deps().gitBatch },
      { repoFiles: repoFiles(), diff: DIFF, revisions: runRevisions({ git: recording }, "main") },
    );
    const oid = expect.stringMatching(/^[0-9a-f]{40}$/);
    expect(calls).toEqual([
      ["rev-parse", "--verify", "--quiet", "--end-of-options", "main^{commit}"],
      ["rev-parse", "--verify", "--quiet", "--end-of-options", "HEAD^{commit}"],
      ["merge-base", oid, oid],
    ]);
    expect(calls.some((args) => args[0] === "log")).toBe(false);
    expect(sources?.packageJson?.base).toContain('"format"');
  });

  it("never passes a revision that starts with a dash to git", async () => {
    const dashed = await readStaleInstructionSources(
      { gitBatch: deps().gitBatch },
      { repoFiles: repoFiles(), diff: DIFF, revisions: runRevisions(deps(), "--output=x") },
    );
    expect(dashed?.packageJson?.base).toBeUndefined();
  });
});
