import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Report } from "@pharn-guard/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { expectValidReport } from "../../core/test/schema.js";

// CORE-426 step 2 (TI04 from the test index), AC-12: the CLI decides TI04 from the index of the HEAD text read from git
// objects, never the working tree. main() and nodeDeps() are loaded inside the test body. The repository is a real
// temporary git repository. Every test text is an array of quoted strings and the focus spelling is built from parts,
// so no line of this file starts with a focus form.

const PATH = "src/user.test.ts";
const ONLY = ["on", "ly"].join("");
const FOCUS_IT = ["it", ONLY].join(".");

const BASE = ["setup();", 'it("a", () => {', "  expect(1).toBe(1);", "});", ""];
const HEAD = [`setup(); ${FOCUS_IT}("a", () => {`, "  expect(1).toBe(1);", "});", ""];

let dir: string;
let baseId: string;

beforeAll(() => {
  // realpath: on macOS tmpdir() is behind a symlink, while git and coverage tools report physical paths.
  dir = realpathSync(mkdtempSync(join(tmpdir(), "pharn-guard-ti04idx-cli-")));
  const sh = (...args: string[]) => execFileSync("git", args, { cwd: dir, encoding: "utf8" });
  sh("init", "-q", "-b", "main");
  sh("config", "user.email", "test@example.com");
  sh("config", "user.name", "test");
  sh("config", "commit.gpgsign", "false");
  mkdirSync(join(dir, "src"));
  writeFileSync(join(dir, "src/app.ts"), "export const one = 1;\n");
  writeFileSync(join(dir, PATH), BASE.join("\n"));
  sh("add", "-A");
  sh("commit", "-q", "-m", "base");
  baseId = sh("rev-parse", "HEAD").trim();
  sh("checkout", "-q", "-b", "feature");
  writeFileSync(join(dir, PATH), HEAD.join("\n"));
  sh("add", "-A");
  sh("commit", "-q", "-m", "focus");
  // The working tree holds the base text again, uncommitted: the check must read HEAD from git objects.
  writeFileSync(join(dir, PATH), BASE.join("\n"));
  mkdirSync(join(dir, "coverage"));
  writeFileSync(join(dir, "coverage/lcov.info"), "SF:src/app.ts\nDA:1,1\nend_of_record\n");
});

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("pharn-guard check: TI04 from the test index of the HEAD commit", () => {
  it(`AC-12: a focus after setup(); committed at HEAD, with the base text back in the working tree, gives one TI04 for ${PATH} at line 1 and exit code 1`, async () => {
    const { main } = await import("../src/main.js");
    const { nodeDeps } = await import("../src/nodeDeps.js");
    const deps = nodeDeps(dir);
    let out = "";
    deps.stdout = (text) => {
      out += text;
    };
    deps.stderr = () => {};

    const code = await main(
      ["check", "--format", "json", "--test-integrity", "block", "--base", baseId, "--coverage", "coverage/lcov.info"],
      deps,
    );
    const report = JSON.parse(out) as Report;
    expectValidReport(report);

    const ti04 = report.testIntegrity.signals
      .filter((s) => String(s.id) === "TI04")
      .map(({ path, line, severity }) => ({ path, line, severity }));
    expect(ti04).toEqual([{ path: PATH, line: 1, severity: "block" }]);
    expect(code).toBe(1);
  }, 60_000);
});
