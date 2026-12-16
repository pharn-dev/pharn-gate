import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import type { Report } from "@pharn-guard/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { expectValidReport } from "../../core/test/schema.js";
import { withoutFix } from "../../core/test/without-fix.js";
import { runGitBatch } from "../../node-io/src/io.js";
import { requiredDeps, type StreamedFake } from "../../node-io/test/required-deps.js";
import { harness } from "./harness.js";

// E3 item 23 (policy settings), AC-28. run() is loaded inside each run: the AC test is written before the Action
// gathers the policy settings sources, so nothing that depends on that may run while this file loads. The runs use
// packages/action/test/harness.ts with the workspace moved to a real temporary repository (the `file:` policy and the
// coverage file are read from it) and a gitBatch that reads that repository and records every call. PR-number mode is
// built as packages/action/test/ac-secrets-action.test.ts builds it.

type Run = typeof import("../src/run.js").run;
type Call = { args: string[]; input: string };

const FIXTURES = new URL("../../../fixtures/", import.meta.url);
const fixture = (path: string) => readFileSync(new URL(path, FIXTURES), "utf8");
const GOLDEN_ROOT = "/home/runner/work/demo/demo";
const NEW_CODES = ["POLICY_P02", "POLICY_P03", "POLICY_P04", "POLICY_P05", "POLICY_P06", "POLICY_SETTINGS_INVALID"];
const POLICY_INPUT = "file:policy/org.json";
const NESTED = "pkg/.claude/settings.json";
const NESTED_TEXT = '{\n  "permissions": {\n    "allow": [\n      "Bash(curl:*)"\n    ]\n  }\n}\n';
const NESTED_LINE = 4;
const SETTINGS_PATHS = [".claude/settings.json", NESTED];
const LS_FILES = [...fixture("golden/files.txt").trim().split("\n"), ...SETTINGS_PATHS, "policy/org.json"];

let dir: string;

beforeAll(() => {
  // realpath: on macOS tmpdir() is behind a symlink, while git reports physical paths.
  dir = realpathSync(mkdtempSync(join(tmpdir(), "pharn-guard-polset-action-")));
  const sh = (...args: string[]) => execFileSync("git", args, { cwd: dir, encoding: "utf8" });
  const put = (path: string, text: string) => {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  };
  sh("init", "-q", "-b", "main");
  sh("config", "user.email", "test@example.com");
  sh("config", "user.name", "test");
  sh("config", "commit.gpgsign", "false");
  put(".claude/settings.json", '{ "permissions": { "allow": ["Bash(ls)"] } }\n');
  put(NESTED, NESTED_TEXT);
  put("policy/org.json", `${JSON.stringify({ version: 1, setup: { forbidden_permissions: ["Bash(curl:*)"] } })}\n`);
  put("coverage/lcov.info", fixture("golden/coverage.info").replaceAll(GOLDEN_ROOT, dir));
  sh("add", "-A");
  sh("commit", "-q", "-m", "agent settings");
});

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

async function realReadFile(path: string): Promise<string | null> {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    const code = (error as { code?: string }).code;
    if (code === "ENOENT" || code === "ENOTDIR") return null;
    throw error;
  }
}

function recordingBatch() {
  const calls: Call[] = [];
  const gitBatch = (args: string[], input: string) => {
    calls.push({ args: [...args], input });
    return runGitBatch(dir, args, input);
  };
  return { calls, gitBatch };
}

async function loadRun(): Promise<Run> {
  return (await import("../src/run.js")).run;
}

/** The report a run wrote, else the one it returned. */
function reportOf(written: Record<string, string> | Map<string, string>, returned: unknown): Report {
  const entries = written instanceof Map ? [...written.entries()] : Object.entries(written);
  const text = entries.find(([path]) => path.endsWith("report.json"))?.[1];
  const report = (text === undefined ? returned : JSON.parse(text)) as Report | undefined;
  expect(report, "a report").toBeDefined();
  expectValidReport(report);
  return report as Report;
}

async function harnessRun(opts: { policy: string; localGit?: boolean; compareError?: Error }) {
  const run = await loadRun();
  const h = harness({
    inputs: { policy: opts.policy },
    lsFiles: LS_FILES,
    ...(opts.localGit === undefined ? {} : { localGit: opts.localGit }),
    ...(opts.compareError === undefined ? {} : { compareError: opts.compareError }),
  });
  const batch = recordingBatch();
  const deps = h.deps;
  deps.workspace = dir;
  deps.readFile = realReadFile;
  deps.gitBatch = batch.gitBatch;
  const returned = await run(h.deps as never);
  return { h, calls: batch.calls, report: reportOf(h.written, returned) };
}

const BASE_SHA = "1111111111111111111111111111111111111111";
const HEAD_SHA = "2222222222222222222222222222222222222222";
const DEFAULT_BRANCH_TIP = "4444444444444444444444444444444444444444";
const INPUT_DEFAULTS: Record<string, string> = {
  comment: "true",
  config: "",
  "github-token": "test-token",
};

async function prNumberRun() {
  const run = await loadRun();
  const inputs: Record<string, string> = {
    "coverage-file": "coverage/lcov.info",
    "pr-number": "42",
    "head-sha": HEAD_SHA,
    policy: POLICY_INPUT,
  };
  const written = new Map<string, string>();
  const batch = recordingBatch();
  const deps = {
    ...requiredDeps((): StreamedFake => deps),
    getInput: (name: string) => inputs[name] ?? INPUT_DEFAULTS[name] ?? "",
    context: {
      eventName: "workflow_run",
      sha: DEFAULT_BRANCH_TIP,
      ref: "refs/heads/main",
      repo: { owner: "octo", repo: "demo" },
      issue: { owner: "octo", repo: "demo" },
      payload: { workflow_run: { id: 99, event: "pull_request", head_sha: HEAD_SHA } },
    },
    workspace: dir,
    tempDir: "/home/runner/work/_temp",
    api: {
      getPullRequest: async (pullNumber: number) => {
        if (pullNumber === 42) return { baseSha: BASE_SHA, headSha: HEAD_SHA };
        throw new Error("Not Found");
      },
      listTree: async () => ({ paths: LS_FILES, truncated: false }),
      compareDiff: async () => fixture("golden/pr.diff"),
      viewerLogin: async () => "github-actions[bot]",
      listComments: async () => [],
      createComment: async () => {},
      updateComment: async () => {},
    },
    git: async (args: string[]) => {
      if (args.includes("ls-files")) {
        return args.includes("-z") ? `${LS_FILES.join("\0")}\0` : `${LS_FILES.join("\n")}\n`;
      }
      if (args[0] === "rev-parse" && args.includes("HEAD")) return `${DEFAULT_BRANCH_TIP}\n`;
      if (args[0] === "rev-parse") return "ok\n";
      if (args.includes("diff")) return fixture("golden/pr.diff");
      throw new Error(`unexpected git ${args.join(" ")}`);
    },
    gitBatch: batch.gitBatch,
    readFile: realReadFile,
    writeFile: async (path: string, text: string) => {
      written.set(path, text);
    },
    resolvePath: (...segments: string[]) => resolve(...segments),
    info: () => {},
    warning: () => {},
    setOutput: () => {},
    setFailed: () => {},
    writeSummary: async () => {},
  };
  const returned = await run(deps as never);
  return { calls: batch.calls, report: reportOf(written, returned) };
}

const naming = (calls: Call[], path: string) => calls.filter((c) => c.args[0] === "cat-file" && c.input.includes(path));
const newCodes = (report: Report) => report.messages.filter((m) => NEW_CODES.includes(m.code));
// R1.2 (CORE-37): the policy lists forbidden_permissions with P02 at its default, block, and a demand that cannot be
// checked is not met, so unread settings are an error (it was a warning, which let a shallow checkout pass a blocking
// P02 unchecked), and the message says how to make them readable.
const unread = (reason: string) => [
  {
    level: "error",
    code: "POLICY_SETTINGS_INVALID",
    text: `The agent settings files were not read (${reason}), so P02–P06 did not run. Run the check on a checkout of the pull request head with full history (\`actions/checkout\` with \`fetch-depth: 0\`) so they can be read.`,
  },
];

describe("action: policy mode reads the committed agent settings files", () => {
  it("AC-28: a local diff reads them and reports their violations; PR-number mode, a compare-API diff and an unavailable diff say why nothing was read, with no cat-file request; no batch runner or no policy reads nothing", async () => {
    // A local diff: the committed nested file is read and its P02 violation reported.
    const local = await harnessRun({ policy: POLICY_INPUT });
    expect(
      local.h.apiCalls.filter((c) => c.startsWith("compare ")),
      "control: the diff came from local git",
    ).toEqual([]);
    // fix-hints (H6): every finding now carries a `fix`; the pinned literal is unchanged, so it is read without it.
    expect(withoutFix((local.report.policy?.violations ?? []).filter((v) => v.id === "P02"))).toEqual([
      {
        id: "P02",
        severity: "block",
        path: NESTED,
        line: NESTED_LINE,
        detail: "allow rule overlaps forbidden permission Bash(curl:*)",
      },
    ]);
    expect(naming(local.calls, NESTED).length, "local diff: the nested file is requested").toBeGreaterThan(0);

    // PR-number mode: the checkout is not the PR head.
    const prNumber = await prNumberRun();
    expect(withoutFix(prNumber.report.messages.filter((m) => m.code === "POLICY_SETTINGS_INVALID"))).toEqual(
      unread(
        "pr-number mode: the checkout is not the pull request head, so its committed agent settings files were not read",
      ),
    );
    expect(
      naming(prNumber.calls, ".claude/settings"),
      "pr-number mode: no cat-file request for a settings file",
    ).toEqual([]);

    // A compare-API diff (no local base).
    const compare = await harnessRun({ policy: POLICY_INPUT, localGit: false });
    expect(
      compare.h.apiCalls.some((c) => c.startsWith("compare ")),
      "control: the compare API",
    ).toBe(true);
    expect(withoutFix(compare.report.messages.filter((m) => m.code === "POLICY_SETTINGS_INVALID"))).toEqual(
      unread("the diff came from the GitHub compare API, so the checkout may not be the pull request head"),
    );
    expect(naming(compare.calls, ".claude/settings")).toEqual([]);

    // An unavailable diff.
    const unavailable = await harnessRun({
      policy: POLICY_INPUT,
      localGit: false,
      compareError: new Error("the diff is too large"),
    });
    expect(withoutFix(unavailable.report.messages.filter((m) => m.code === "POLICY_SETTINGS_INVALID"))).toEqual(
      unread("the diff is unavailable, so the checkout may not be the pull request head"),
    );
    expect(naming(unavailable.calls, ".claude/settings")).toEqual([]);

    for (const id of ["P02", "P03", "P04", "P05", "P06"]) {
      for (const [label, r] of [
        ["pr-number", prNumber.report],
        ["compare", compare.report],
        ["unavailable", unavailable.report],
      ] as const) {
        expect(
          (r.policy?.violations ?? []).some((v) => v.id === id),
          `${label}: no ${id}`,
        ).toBe(false);
      }
    }

    // CORE-143: the batch git runner is a required dep, so the "no batch git runner" case left with its fallback.

    // No policy: the policy reader gathers nothing, nothing is said. CORE-627: the stale-instruction check reads the
    // settings files' hook commands with or without a policy, in a batch call of its own, when the diff can make a
    // hook stale (the golden diff deletes and renames files). So without a policy the nested file is requested by
    // that reader alone: one batch check, where the policy run makes the policy reader's too.
    const never = await harnessRun({ policy: "never" });
    expect(newCodes(never.report)).toEqual([]);
    const checks = (calls: Call[]) => naming(calls, NESTED).filter((c) => c.args.includes("--batch-check"));
    expect(checks(local.calls), "control: the policy run requests the nested file in two readers").toHaveLength(2);
    expect(checks(never.calls), "no policy: only the stale reader requests the nested file").toHaveLength(1);
  }, 120_000);
});
