import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import type { Report } from "@pharn-guard/core";
import { afterAll, describe, expect, it } from "vitest";
import { expectValidReport } from "../../core/test/schema.js";
import { listDir, readFile, runGit, runGitBatch } from "../../node-io/src/index.js";
import { requiredDeps, type StreamedFake } from "../../node-io/test/required-deps.js";

// CORE-408 with full history: the config's copy at the merge base is a symbolic link, which is never followed, so it
// cannot be read; the pull request edits the link. The Action's run() and the CLI's main() with --base run on the same
// real temporary repository (the base commit on `main`, the pull request's commit on `feature`), with no threshold and
// test-integrity mode warn, for `.pharn/ci.yml` and for a config named by the `config` input and --config. run() and
// main() are loaded inside each test body. The new code is not in the MessageCode union while these tests are written,
// so codes are compared as plain strings. Inputs: fixtures/config-at-merge-base/.

const FIXTURES = new URL("../../../fixtures/config-at-merge-base/", import.meta.url);
const fixture = (path: string) => readFileSync(new URL(path, FIXTURES), "utf8");
const CODE: string = "CONFIG_BASE_UNREADABLE";

/** A file of the tree: its text, a symbolic link, or null to delete it. */
type Entry = string | { symlink: string } | null;

const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

function put(dir: string, path: string, entry: Entry): void {
  const full = join(dir, path);
  if (entry === null) {
    unlinkSync(full);
    return;
  }
  mkdirSync(dirname(full), { recursive: true });
  try {
    unlinkSync(full);
  } catch {
    // not there yet
  }
  if (typeof entry === "string") writeFileSync(full, entry);
  else symlinkSync(entry.symlink, full);
}

/** A repository whose `main` holds the base files plus the two empty sources, and whose `feature` adds the change. */
function repository(base: Record<string, Entry>, change: Record<string, Entry>) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "pharn-guard-core408-")));
  dirs.push(dir);
  const sh = (...args: string[]) =>
    execFileSync("git", args, { cwd: dir, encoding: "utf8", env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1" } });
  sh("init", "-q", "-b", "main");
  sh("config", "user.email", "test@example.com");
  sh("config", "user.name", "test");
  sh("config", "commit.gpgsign", "false");
  for (const [path, entry] of Object.entries({ "src/a.ts": "", "src/b.ts": "", ...base })) put(dir, path, entry);
  sh("add", "-A");
  sh("commit", "-q", "-m", "base");
  const baseSha = sh("rev-parse", "HEAD").trim();
  sh("checkout", "-q", "-b", "feature");
  for (const [path, entry] of Object.entries({
    "src/a.ts": "export const a1 = 1;\nexport const a2 = 2;\n",
    "src/b.ts": "export const b1 = 1;\nexport const b2 = 2;\n",
    ...change,
  }))
    put(dir, path, entry);
  sh("add", "-A");
  sh("commit", "-q", "-m", "change");
  const headSha = sh("rev-parse", "HEAD").trim();
  // The coverage the pull request's test run wrote: untracked, as in CI.
  put(dir, "coverage/lcov.info", fixture("coverage.info"));
  return { dir, baseSha, headSha };
}

async function actionRun(repo: { dir: string; baseSha: string; headSha: string }, extra: Record<string, string>) {
  const { run } = await import("../../action/src/run.js");
  const inputs: Record<string, string> = {
    comment: "false",
    policy: "never",
    upload: "never",
    "coverage-file": "coverage/lcov.info",
    "test-integrity": "warn",
    ...extra,
  };
  const written = new Map<string, string>();
  const outputs: Record<string, string> = {};
  const failed: string[] = [];
  const deps = {
    ...requiredDeps((): StreamedFake => deps),
    getInput: (name: string) => inputs[name] ?? "",
    context: {
      eventName: "pull_request",
      sha: repo.headSha,
      repo: { owner: "octo", repo: "demo" },
      payload: { pull_request: { number: 7, base: { sha: repo.baseSha }, head: { sha: repo.headSha } } },
    },
    workspace: repo.dir,
    tempDir: join(repo.dir, ".tmp"),
    api: {
      compareDiff: async () => {
        throw new Error("no compare call was expected");
      },
      viewerLogin: async () => "github-actions[bot]",
      listComments: async () => [],
      createComment: async () => {},
      updateComment: async () => {},
    },
    git: (args: string[]) => runGit(repo.dir, args),
    gitBatch: (args: string[], input: string) => runGitBatch(repo.dir, args, input),
    indexPython: async () => ({ available: false, reason: "not-needed" }),
    readFile,
    listDir,
    writeFile: async (path: string, text: string) => {
      written.set(path, text);
    },
    resolvePath: (...segments: string[]) => resolve(...segments),
    info: () => {},
    warning: () => {},
    setOutput: (name: string, value: unknown) => {
      outputs[name] = String(value);
    },
    setFailed: (message: string) => {
      failed.push(message);
    },
    writeSummary: async () => {},
    fetch: async () => new Response("{}", { status: 404 }),
    now: () => new Date("2026-11-28T12:00:00.000Z"),
  };
  await run(deps as never);
  const text = written.get(outputs["report-path"] ?? "");
  if (text === undefined) throw new Error(`no report was written; failed: ${JSON.stringify(failed)}`);
  const report = JSON.parse(text) as Report;
  expectValidReport(report);
  return { report, failed };
}

async function cliRun(repo: { dir: string; baseSha: string }, flags: string[]) {
  const { main } = await import("../src/main.js");
  const { nodeDeps } = await import("../src/nodeDeps.js");
  const deps = nodeDeps(repo.dir);
  let out = "";
  let err = "";
  deps.stdout = (text) => {
    out += text;
  };
  deps.stderr = (text) => {
    err += text;
  };
  const code = await main(
    [
      "check",
      "--base",
      repo.baseSha,
      "--format",
      "json",
      "--test-integrity",
      "warn",
      "--coverage",
      "coverage/lcov.info",
      ...flags,
    ],
    deps,
  );
  if (out === "") throw new Error(`no report was printed (exit ${code}): ${err}`);
  const report = JSON.parse(out) as Report;
  expectValidReport(report);
  return { code, report };
}

/** The report's messages with the given code, the code read as a plain string. */
const withCode = (report: Report, code: string) => report.messages.filter((m) => (m.code as string) === code);
/** The messages both tools give: the accept label is the Action's alone. */
const shared = (report: Report) => report.messages.filter((m) => !m.code.startsWith("TEST_INTEGRITY_ACCEPT"));

describe("CORE-408: a symbolic link at the merge base, edited by the pull request, in the Action and the CLI", () => {
  it("AC-6: .pharn/ci.yml and a config named by the config input / --config: one CONFIG_BASE_UNREADABLE error naming the path, verdict fail, CLI exit 1, same messages", async () => {
    const cases = [
      {
        path: ".pharn/ci.yml",
        repo: repository(
          { "config/base.yml": fixture("base-ci.yml"), ".pharn/ci.yml": { symlink: "../config/base.yml" } },
          { ".pharn/ci.yml": { symlink: "../config/other.yml" }, "config/other.yml": fixture("exclude-all/ci.yml") },
        ),
        action: {},
        cli: [] as string[],
      },
      {
        path: "config/pharn.yml",
        repo: repository(
          { "config/base.yml": fixture("base-ci.yml"), "config/pharn.yml": { symlink: "base.yml" } },
          { "config/pharn.yml": { symlink: "other.yml" }, "config/other.yml": fixture("exclude-all/ci.yml") },
        ),
        action: { config: "config/pharn.yml" },
        cli: ["--config", "config/pharn.yml"],
      },
    ];
    const runs = [];
    for (const c of cases) {
      const action = await actionRun(c.repo, c.action);
      const cli = await cliRun(c.repo, c.cli);
      // Control: the change edits the config in use, and CONFIG_CHANGED_IN_DIFF says its base copy could not be read.
      const changed = withCode(action.report, "CONFIG_CHANGED_IN_DIFF");
      expect(changed, `${c.path}: Action CONFIG_CHANGED_IN_DIFF`).toHaveLength(1);
      expect(changed[0]?.text, `${c.path}: the base copy is unreadable`).toContain(
        "could not be read at the merge base",
      );
      expect(shared(cli.report), `${c.path}: the CLI's messages equal the Action's`).toEqual(shared(action.report));
      runs.push({ c, action, cli });
    }
    for (const { c, action, cli } of runs) {
      for (const [tool, report] of [
        ["Action", action.report],
        ["CLI", cli.report],
      ] as const) {
        const unreadable = withCode(report, CODE);
        expect(
          unreadable.map((m) => m.level),
          `${c.path}: ${tool} ${CODE}`,
        ).toEqual(["error"]);
        expect(unreadable[0]?.text, `${c.path}: ${tool} names the path`).toContain(c.path);
        expect(report.verdict, `${c.path}: ${tool} verdict`).toBe("fail");
      }
      expect(action.failed, `${c.path}: the Action step fails`).toHaveLength(1);
      expect(cli.code, `${c.path}: the CLI exits 1`).toBe(1);
    }
  }, 90_000);
});
