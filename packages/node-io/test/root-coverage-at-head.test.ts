import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type DiffFile, parseUnifiedDiff } from "@pharn-guard/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { alignRootCoverageFiles } from "../src/rootCoverageAtHead.js";

// CORE-614: the CLI's tracked-file list is the index (`git ls-files`). A staged `git rm` of an untouched committed
// root coverage.py file must not hide it from TI09, since coverage.py reads it at HEAD; a staged new root file that
// HEAD lacks must not count. These run real git on a temporary repository.

let dir = "";
const git = (...args: string[]): string => execFileSync("git", args, { cwd: dir, encoding: "utf8" });
const deps = { git: async (args: string[]) => git(...args) };
const lsFiles = (): string[] =>
  git("ls-files", "-z")
    .split("\0")
    .filter((p) => p !== "");

beforeAll(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "pharn-root-at-head-")));
  git("init", "-q", "-b", "main");
  git("config", "user.email", "test@example.invalid");
  git("config", "user.name", "test");
  git("config", "commit.gpgsign", "false");
  writeFileSync(join(dir, "setup.cfg"), "[metadata]\nname = x\n");
  writeFileSync(join(dir, "pyproject.toml"), "[tool.coverage.report]\nfail_under = 90\n");
  writeFileSync(join(dir, "app.py"), "x = 1\n");
  git("add", "-A");
  git("commit", "-q", "-m", "base");
});

afterAll(() => {
  if (dir !== "") rmSync(dir, { recursive: true, force: true });
});

const touchSetupCfg: DiffFile[] = parseUnifiedDiff(
  [
    "diff --git a/setup.cfg b/setup.cfg",
    "index 1111111..2222222 100644",
    "--- a/setup.cfg",
    "+++ b/setup.cfg",
    "@@ -1,2 +1,4 @@",
    " [metadata]",
    " name = x",
    "+[coverage:report]",
    "+fail_under = 60",
    "",
  ].join("\n"),
);

describe("alignRootCoverageFiles", () => {
  it("keeps a committed root pyproject.toml that a staged git rm removed from the index, and drops a staged new tox.ini HEAD lacks", async () => {
    git("rm", "-q", "--cached", "pyproject.toml");
    writeFileSync(join(dir, "tox.ini"), "[coverage:run]\nomit = tests/*\n");
    git("add", "tox.ini");
    try {
      const listed = lsFiles();
      expect(listed).not.toContain("pyproject.toml");
      expect(listed).toContain("tox.ini");
      const aligned = await alignRootCoverageFiles(deps, listed, touchSetupCfg);
      expect(aligned).toEqual(["app.py", "pyproject.toml", "setup.cfg"]);
    } finally {
      git("reset", "-q");
      rmSync(join(dir, "tox.ini"), { force: true });
    }
  });

  it("returns the list unchanged when the diff touches no root coverage.py file or the names agree, and throws when git cannot list HEAD", async () => {
    git("rm", "-q", "--cached", "pyproject.toml");
    try {
      const listed = lsFiles();
      expect(await alignRootCoverageFiles(deps, listed, [])).toBe(listed);
      const failing = { git: async () => Promise.reject(new Error("no HEAD")) };
      await expect(alignRootCoverageFiles(failing, listed, touchSetupCfg)).rejects.toThrow("no HEAD");
      expect(await alignRootCoverageFiles(failing, listed, [])).toBe(listed);
    } finally {
      git("reset", "-q");
    }
    const clean = lsFiles();
    expect(await alignRootCoverageFiles(deps, clean, touchSetupCfg)).toBe(clean);
  });
});
