import { describe, expect, it } from "vitest";
import type { DiffFile } from "../src/diff/unified.js";

// CORE-426 (ti11-parsed-workflow-2), AC-22: TI11 judges a workflow that left `.github/workflows/` from its merge-base
// copy, so the selection of the changed-workflow read grows by the base copy of a deleted workflow and of one renamed
// out of the folder. A binary entry is still not selected, and with no head path `package.json` is not read at HEAD.
// The selection is loaded inside the test body: this file is written before the build.

const entry = (status: DiffFile["status"], path: string, oldPath = path, extra: Partial<DiffFile> = {}): DiffFile => ({
  path,
  oldPath,
  status,
  addedLines: [],
  ...extra,
});

describe("CORE-426 TI11: the merge-base copies of workflows that left the folder are selected", () => {
  it("AC-22: a deleted workflow and two renamed out of the folder give three base paths and no head path", async () => {
    const { selectWorkflowReadPaths } = await import("@pharn-guard/core");
    const diff: DiffFile[] = [
      entry("deleted", ".github/workflows/gone.yml"),
      entry("renamed", "docs/old-ci.yml", ".github/workflows/ci.yml"),
      entry("renamed", ".github/workflows/old/b.yml", ".github/workflows/b.yml"),
      entry("deleted", ".github/workflows/bin.yml", ".github/workflows/bin.yml", { binary: true }),
      entry("modified", ".github/workflows/sub/ci.yml"),
    ];
    expect(selectWorkflowReadPaths(diff, ["package.json"])).toEqual({
      base: [".github/workflows/b.yml", ".github/workflows/ci.yml", ".github/workflows/gone.yml"],
      head: [],
    });
  });
});
