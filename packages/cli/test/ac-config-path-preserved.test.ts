import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { requiredDeps, type StreamedFake } from "../../node-io/test/required-deps.js";
import { type CliDeps, EXIT_FAIL, main } from "../src/main.js";

// CORE-788 AC 5: .pharn/ci.yml of an existing repository is read unchanged by pharn-gate.

const FIXTURES = new URL("../../../fixtures/", import.meta.url);
const fixture = (path: string) => readFileSync(new URL(path, FIXTURES), "utf8");

describe("CORE-788: existing .pharn/ci.yml is read unchanged by pharn-gate", () => {
  it("reads <repo>/.pharn/ci.yml by default and applies its coverage file and threshold", async () => {
    const repoRoot = "/home/runner/work/demo/demo";
    const files: Record<string, string> = {
      [`${repoRoot}/.pharn/ci.yml`]: fixture("config-path-preserved/ci.yml"),
      [`${repoRoot}/coverage/lcov.info`]: fixture("golden/coverage.info"),
    };
    const out: string[] = [];
    const err: string[] = [];
    const deps: CliDeps = {
      ...requiredDeps((): StreamedFake => deps),
      cwd: repoRoot,
      git: async (args) => {
        if (args[0] === "rev-parse" && args[1] === "--show-toplevel") return `${repoRoot}\n`;
        if (args[0] === "rev-parse") return `${"a".repeat(40)}\n`;
        if (args[0] === "diff") return fixture("golden/pr.diff");
        if (args[0] === "ls-files") return `${fixture("golden/files.txt").trim().split("\n").join("\0")}\0`;
        if (args[0] === "ls-tree") return "";
        return "";
      },
      readFile: async (path) => files[path] ?? null,
      listDir: async () => null,
      lstat: async () => null,
      resolvePath: (...segments) => segments.join("/").replace(/\/+/g, "/"),
      stdout: (text) => out.push(text),
      stderr: (text) => err.push(text),
    };

    const code = await main(["check", "--format", "json"], deps);
    expect(code, err.join("")).toBe(EXIT_FAIL);
    const report = JSON.parse(out.join("")) as {
      tool: { name: string };
      verdict: string;
      diffCoverage: { threshold: number | null; percent: number | null } | null;
    };
    expect(report.tool.name).toBe("pharn-guard");
    expect(report.verdict).toBe("fail");
    expect(report.diffCoverage?.threshold).toBe(80);
  });
});
