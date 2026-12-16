import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type DiffFile, scanAgentSetup } from "../../core/src/index.js";
import { detectStaleInstructions } from "../../core/src/setup/stale.js";
import { runGit, runGitBatch } from "../src/io.js";
import { runRevisions } from "../src/revisions.js";
import { readStaleInstructionSources } from "../src/staleInstructions.js";

// CORE-627: the stale-instruction reader also reads the agent settings files (root and nested
// `.claude/settings.json` and `.claude/settings.local.json`) at HEAD, for their command hooks: committed objects only,
// never the working tree, and a tracked symlink is its link text, never the file it points to. A repository with
// settings files and no instruction file is read too.

let dir: string;

function sh(args: string[]): string {
  return execFileSync("git", args, { cwd: dir, encoding: "utf8" });
}

function write(path: string, text: string): void {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), text);
}

const settingsWith = (command: string) =>
  `${JSON.stringify({ hooks: { PostToolUse: [{ hooks: [{ type: "command", command }] }] } }, null, 2)}\n`;

beforeAll(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "pharn-guard-stale-hooks-")));
  sh(["init", "-q", "-b", "main"]);
  sh(["config", "user.email", "test@example.com"]);
  sh(["config", "user.name", "test"]);
  sh(["config", "commit.gpgsign", "false"]);
  write("package.json", `${JSON.stringify({ name: "x", scripts: { build: "tsc", tsc: "tsc --noEmit" } })}\n`);
  write(".claude/settings.json", settingsWith("npm run build"));
  write("src/index.ts", "export const a = 1;\n");
  sh(["add", "-A"]);
  sh(["commit", "-q", "-m", "base"]);
  sh(["checkout", "-q", "-b", "feature"]);
  // The feature removes the tsc script and makes the hooks run it and an untracked file.
  write("package.json", `${JSON.stringify({ name: "x", scripts: { build: "tsc" } })}\n`);
  write(".claude/settings.json", settingsWith("npm run tsc"));
  write("pkg/a/.claude/settings.json", settingsWith(`node "\${CLAUDE_PROJECT_DIR}"/.claude/hooks/gone.cjs`));
  write("outside.json", settingsWith("npm run outside"));
  symlinkSync("../outside.json", join(dir, ".claude/settings.local.json"));
  sh(["add", "-A"]);
  // A global excludes file often ignores settings.local.json; the test tracks it on purpose.
  sh(["add", "-f", ".claude/settings.local.json"]);
  sh(["commit", "-q", "-m", "feature"]);
  // The working tree differs from HEAD: it must not be read.
  write(".claude/settings.json", settingsWith("npm run working-tree-only"));
});

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

const DIFF: DiffFile[] = [
  { path: ".claude/settings.json", oldPath: ".claude/settings.json", status: "modified", addedLines: [5] },
  { path: ".claude/settings.local.json", oldPath: ".claude/settings.local.json", status: "added", addedLines: [1] },
  { path: "outside.json", oldPath: "outside.json", status: "added", addedLines: [1] },
  { path: "package.json", oldPath: "package.json", status: "modified", addedLines: [1] },
  { path: "pkg/a/.claude/settings.json", oldPath: "pkg/a/.claude/settings.json", status: "added", addedLines: [1] },
];
const repoFiles = () => sh(["ls-files"]).split("\n").filter(Boolean);
const deps = () => ({
  gitBatch: (args: string[], input: string) => runGitBatch(dir, args, input),
  git: (args: string[]) => runGit(dir, args),
});

describe("readStaleInstructionSources: agent settings files (CORE-627)", () => {
  it("reads the settings files at HEAD with no instruction file, never the working tree; a symlink is its link text", async () => {
    const files = repoFiles();
    expect(
      scanAgentSetup(files).files.some((f) => f.path.endsWith(".md")),
      "control: no instruction file",
    ).toBe(false);
    const sources = await readStaleInstructionSources(deps(), {
      repoFiles: files,
      diff: DIFF,
      revisions: runRevisions(deps(), "main"),
    });
    if (sources === undefined || sources.settings === undefined || "unavailable" in sources.settings) {
      throw new Error("no settings sources");
    }
    expect(sources.instructions).toEqual({ files: [], dropped: [] });
    expect(sources.settings.files.map((f) => f.path)).toEqual([
      ".claude/settings.json",
      ".claude/settings.local.json",
      "pkg/a/.claude/settings.json",
    ]);
    const text = (path: string) =>
      sources.settings && "files" in sources.settings
        ? sources.settings.files.find((f) => f.path === path)?.text
        : undefined;
    expect(text(".claude/settings.json")).toContain("npm run tsc");
    expect(text(".claude/settings.json")).not.toContain("working-tree-only");
    expect(text(".claude/settings.local.json")).toBe("../outside.json");
    expect(sources.packageJson?.base).toContain('"tsc"');

    const { findings } = detectStaleInstructions({
      sources,
      diff: DIFF,
      repoFiles: files,
      agentSetup: scanAgentSetup(files),
    });
    expect(findings.map((f) => `${f.id} ${f.path}:${f.line} ${f.token}`)).toEqual([
      "SI01 .claude/settings.json:8 npm run tsc",
      "SI02 pkg/a/.claude/settings.json:8 pkg/a/.claude/hooks/gone.cjs",
    ]);
  });

  it("reads no settings file when the change cannot make a hook stale: it touches no settings file or root manifest and deletes or renames nothing", async () => {
    const files = repoFiles();
    const calls: string[] = [];
    const recording = {
      gitBatch: (args: string[], input: string) => {
        calls.push(input);
        return runGitBatch(dir, args, input);
      },
    };
    const sourceOnly: DiffFile[] = [
      { path: "src/index.ts", oldPath: "src/index.ts", status: "modified", addedLines: [1] },
      { path: "src/new.ts", oldPath: "src/new.ts", status: "added", addedLines: [1] },
    ];
    expect(await readStaleInstructionSources(recording, { repoFiles: files, diff: sourceOnly })).toBeUndefined();
    expect(calls).toEqual([]);
    // A deletion can remove a file a hook runs, so the settings files are read then.
    const deletion: DiffFile[] = [{ path: "src/old.ts", oldPath: "src/old.ts", status: "deleted", addedLines: [] }];
    const read = await readStaleInstructionSources(recording, { repoFiles: files, diff: deletion });
    expect(read?.settings !== undefined && "files" in read.settings ? read.settings.files.length : 0).toBe(3);
  });

  it("reads nothing without instruction or settings files, and no settings key without settings files", async () => {
    expect(await readStaleInstructionSources(deps(), { repoFiles: ["src/index.ts"], diff: DIFF })).toBeUndefined();
    write("AGENTS.md", "The entry point is `src/index.ts`.\n");
    sh(["add", "AGENTS.md"]);
    sh(["commit", "-q", "-m", "agents"]);
    const onlyInstructions = await readStaleInstructionSources(deps(), {
      repoFiles: ["AGENTS.md", "package.json", "src/index.ts"],
      diff: DIFF,
    });
    expect(onlyInstructions !== undefined && "settings" in onlyInstructions).toBe(false);
  });

  it("a failing batch git leaves the settings unavailable, which core reads as nothing", async () => {
    const files = repoFiles().filter((path) => !path.endsWith(".md"));
    const failing = await readStaleInstructionSources(
      {
        gitBatch: (args: string[], input: string) =>
          input.includes(".claude/settings")
            ? Promise.reject(new Error("fatal: simulated"))
            : runGitBatch(dir, args, input),
      },
      { repoFiles: files, diff: DIFF },
    );
    expect(failing?.settings).toEqual({ unavailable: expect.stringContaining("git cat-file --batch-check failed") });
    if (failing === undefined) throw new Error("no sources");
    const { findings } = detectStaleInstructions({
      sources: failing,
      diff: DIFF,
      repoFiles: files,
      agentSetup: scanAgentSetup(files),
    });
    expect(findings).toEqual([]);
  });
});
