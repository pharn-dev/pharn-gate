import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Report } from "@pharn-guard/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { expectValidReport } from "../../core/test/schema.js";

// main() and nodeDeps() are loaded inside the test body: the AC test is written before the CLI hands check() the text
// of the changed source modules, so nothing that depends on that may run while the file loads. The repository is a
// real temporary git repository of two commits: the merge base and HEAD of the change of AC-1.

const MODULE_PATH = "src/math.ts";
const TEST_PATH = "src/math.test.ts";

const MODULE_BASE = [
  "export function add(a: number, b: number): number {",
  "  return a + b;",
  "}",
  "",
  "export function legacyAdd(a: number, b: number): number {",
  "  return a + b;",
  "}",
  "",
];
/** `legacyAdd` is gone: no line of the module names it. */
const MODULE_HEAD = ["export function add(a: number, b: number): number {", "  return a + b;", "}", ""];

const TEST_BASE = [
  'import { describe, expect, it } from "vitest";',
  'import { add, legacyAdd } from "./math";',
  "",
  'describe("math", () => {',
  '  it("adds", () => {',
  "    expect(add(1, 2)).toBe(3);",
  "  });",
  "",
  '  it("legacy adds", () => {',
  "    expect(legacyAdd(1, 2)).toBe(3);",
  "  });",
  "});",
  "",
];
/** The test `legacy adds` is removed with its import of `legacyAdd`; `adds` stays. */
const TEST_HEAD = [
  'import { describe, expect, it } from "vitest";',
  'import { add } from "./math";',
  "",
  'describe("math", () => {',
  '  it("adds", () => {',
  "    expect(add(1, 2)).toBe(3);",
  "  });",
  "});",
  "",
];

let dir: string;
let baseId: string;

beforeAll(() => {
  // realpath: on macOS tmpdir() is behind a symlink, while git and coverage tools report physical paths.
  dir = realpathSync(mkdtempSync(join(tmpdir(), "pharn-guard-ti02-export-removed-cli-")));
  const sh = (...args: string[]) => execFileSync("git", args, { cwd: dir, encoding: "utf8" });
  sh("init", "-q", "-b", "main");
  sh("config", "user.email", "test@example.com");
  sh("config", "user.name", "test");
  sh("config", "commit.gpgsign", "false");
  mkdirSync(join(dir, "src"));
  writeFileSync(join(dir, MODULE_PATH), MODULE_BASE.join("\n"));
  writeFileSync(join(dir, TEST_PATH), TEST_BASE.join("\n"));
  sh("add", "-A");
  sh("commit", "-q", "-m", "base");
  baseId = sh("rev-parse", "HEAD").trim();
  sh("checkout", "-q", "-b", "feature");
  writeFileSync(join(dir, MODULE_PATH), MODULE_HEAD.join("\n"));
  writeFileSync(join(dir, TEST_PATH), TEST_HEAD.join("\n"));
  sh("add", "-A");
  sh("commit", "-q", "-m", "feature");
  mkdirSync(join(dir, "coverage"));
  writeFileSync(join(dir, "coverage/lcov.info"), `SF:${dir}/${MODULE_PATH}\nDA:1,1\nDA:2,1\nend_of_record\n`);
});

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("pharn-guard check: TI02 at info for a removed test whose export the change also removes", () => {
  it("AC-7: --test-integrity block on a real repository reports one TI02 at info for legacy adds in src/math.test.ts and one info TEST_INTEGRITY_TI02 message", async () => {
    const { main } = await import("../src/main.js");
    const { nodeDeps } = await import("../src/nodeDeps.js");
    const deps = nodeDeps(dir);
    let out = "";
    deps.stdout = (text) => {
      out += text;
    };
    deps.stderr = () => {};

    await main(
      ["check", "--format", "json", "--test-integrity", "block", "--base", baseId, "--coverage", "coverage/lcov.info"],
      deps,
    );
    const report = JSON.parse(out) as Report;
    expectValidReport(report);

    const removedLine = TEST_BASE.findIndex((l) => l.includes('it("legacy adds", ')) + 1;
    const ti02 = report.testIntegrity.signals.filter((s) => String(s.id) === "TI02");
    expect(ti02, "exactly one TI02 signal").toHaveLength(1);
    expect(ti02[0]?.severity).toBe("info");
    expect(ti02[0]?.path).toBe(TEST_PATH);
    expect(ti02[0]?.line).toBe(removedLine);

    const messages = report.messages.filter((m) => String(m.code) === "TEST_INTEGRITY_TI02");
    expect(messages, "exactly one TEST_INTEGRITY_TI02 message").toHaveLength(1);
    expect(messages[0]?.level).toBe("info");
  }, 60_000);
});
