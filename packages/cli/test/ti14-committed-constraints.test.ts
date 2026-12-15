import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import type { Report } from "@pharn-guard/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { expectValidReport } from "../../core/test/schema.js";
import { listDir, readFile, runGit, runGitBatch } from "../../node-io/src/index.js";
import { requiredDeps, type StreamedFake } from "../../node-io/test/required-deps.js";

// CORE-426: the two SPEC constraints. AC-10: the head copy TI14 reads is HEAD's commit, so it reaches no gate (the
// report's diff-coverage threshold stays the working tree's 90). AC-11: a config renamed onto the config path is read
// from its diff lines, whatever the copies would say. Each case runs the CLI's main() with --base and the Action's run()
// over a real temporary repository. main() and run() are loaded inside each test body. The CORE-426 follow-up at the
// end adds a config renamed off the config path with nothing in its place: a removed config.

const CONFIG = ".pharn/ci.yml";
const LCOV = "SF:src/app.ts\nDA:1,1\nend_of_record\n";
const BASE_CONFIG = [
  "coverage:",
  "  file: coverage/lcov.info",
  "  format: lcov",
  "  threshold: 90",
  "  exclude:",
  "    - dist/**",
  "    - src/gen/**",
  "",
].join("\n");
const withThreshold = (text: string, value: string | null) =>
  text
    .split("\n")
    .flatMap((line) => (line.startsWith("  threshold:") ? (value === null ? [] : [`  threshold: ${value}`]) : [line]))
    .join("\n");

interface Repo {
  dir: string;
  baseSha: string;
  headSha: string;
}

const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

/** A repository: `main` holds `base`; `feature` applies `change(sh, put)` and commits; `worktree` is left uncommitted. */
function repository(
  base: Record<string, string>,
  change: (sh: (...args: string[]) => string, put: (path: string, text: string) => void) => void,
  worktree: Record<string, string> = {},
): Repo {
  // realpath: on macOS tmpdir() is behind a symlink, while git reports physical paths.
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "pharn-guard-ti14-constraints-")));
  dirs.push(dir);
  const sh = (...args: string[]) =>
    execFileSync("git", args, { cwd: dir, encoding: "utf8", env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1" } });
  const put = (path: string, text: string) => {
    mkdirSync(join(dir, dirname(path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  };
  sh("init", "-q", "-b", "main");
  sh("config", "user.email", "test@example.com");
  sh("config", "user.name", "test");
  sh("config", "commit.gpgsign", "false");
  for (const [path, text] of Object.entries({ "src/app.ts": "export const a = 1;\n", ...base })) put(path, text);
  sh("add", "-A");
  sh("commit", "-q", "-m", "base");
  const baseSha = sh("rev-parse", "HEAD").trim();
  sh("checkout", "-q", "-b", "feature");
  change(sh, put);
  sh("add", "-A");
  sh("commit", "-q", "-m", "change");
  const headSha = sh("rev-parse", "HEAD").trim();
  for (const [path, text] of Object.entries(worktree)) put(path, text);
  put("coverage/lcov.info", LCOV);
  return { dir, baseSha, headSha };
}

async function cliRun(repo: Repo): Promise<Report> {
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
  const argv = ["check", "--base", repo.baseSha, "--format", "json", "--test-integrity", "block"];
  const code = await main([...argv, "--coverage", "coverage/lcov.info"], deps);
  if (out === "") throw new Error(`no report was printed (exit ${code}): ${err}`);
  const report = JSON.parse(out) as Report;
  expectValidReport(report);
  return report;
}

async function actionRun(repo: Repo): Promise<Report> {
  const { run } = await import("../../action/src/run.js");
  const inputs: Record<string, string> = {
    "coverage-file": "coverage/lcov.info",
    "test-integrity": "block",
    comment: "false",
    policy: "never",
    upload: "never",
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
    now: () => new Date("2026-12-09T12:00:00.000Z"),
  };
  await run(deps as never);
  const text = written.get(outputs["report-path"] ?? "");
  if (text === undefined) throw new Error(`no report was written; failed: ${JSON.stringify(failed)}`);
  const report = JSON.parse(text) as Report;
  expectValidReport(report);
  return report;
}

const reports = async (repo: Repo): Promise<Array<readonly [string, Report]>> => [
  ["cli", await cliRun(repo)],
  ["action", await actionRun(repo)],
];
const ti14Of = (report: Report) => report.testIntegrity.signals.filter((s) => s.id === "TI14");

let loweredThenRestored: Repo;
let renamedLowered: Repo;
let renamedRemoved: Repo;

beforeAll(() => {
  // AC-10: a plain 90 lowered to 50 at HEAD, then 90 again in the working tree.
  loweredThenRestored = repository(
    { [CONFIG]: BASE_CONFIG },
    (_sh, put) => put(CONFIG, withThreshold(BASE_CONFIG, "50")),
    { [CONFIG]: BASE_CONFIG },
  );
  // AC-11: base.yml committed at config/pharn.yml, then `git mv` onto .pharn/ci.yml with the threshold lowered or removed.
  renamedLowered = repository({ "config/pharn.yml": BASE_CONFIG }, (sh, put) => {
    put(CONFIG, ""); // makes the directory; git mv overwrites it
    sh("mv", "-f", "config/pharn.yml", CONFIG);
    put(CONFIG, withThreshold(BASE_CONFIG, "50"));
  });
  renamedRemoved = repository({ "config/pharn.yml": BASE_CONFIG }, (sh, put) => {
    put(CONFIG, "");
    sh("mv", "-f", "config/pharn.yml", CONFIG);
    put(CONFIG, withThreshold(BASE_CONFIG, null));
  });
}, 60_000);

describe("CORE-426: the two constraints, through the CLI and the Action", () => {
  it("AC-10: the head copy is HEAD's commit and reaches no gate", async () => {
    for (const [who, report] of await reports(loweredThenRestored)) {
      const ti14 = ti14Of(report);
      expect(ti14, `${who}: one TI14`).toHaveLength(1);
      expect(ti14[0]?.severity, `${who}: severity`).toBe("block");
      expect(ti14[0]?.line, `${who}: line`).toBe(4);
      expect(ti14[0]?.detail, `${who}: detail`).toBe("Coverage threshold lowered from 90 to 50.");
      // The config at the merge base and the working tree both say 90; the committed 50 reaches no gate.
      expect(report.diffCoverage?.threshold, `${who}: the gate's threshold`).toBe(90);
    }
  });

  it("AC-11: a config renamed onto the config path gives its diff-line findings", async () => {
    for (const [repo, detail] of [
      [renamedLowered, "Coverage threshold lowered from 90 to 50."],
      [renamedRemoved, "Coverage threshold removed (it was 90)."],
    ] as const) {
      // Control: git reports a rename in the diff the run reads.
      const diff = execFileSync("git", ["diff", "--unified=0", "--find-renames", `${repo.baseSha}...${repo.headSha}`], {
        cwd: repo.dir,
        encoding: "utf8",
      });
      expect(diff).toContain("rename from config/pharn.yml");
      expect(diff).toContain(`rename to ${CONFIG}`);
      for (const [who, report] of await reports(repo)) {
        // A file renamed onto the config path counts as an added config, whose whole exclusion list is new to the
        // fallback (CORE-406), so the exclusion finding is today's too; the threshold finding is the one under test.
        const ti14 = ti14Of(report).filter((s) => s.detail.startsWith("Coverage threshold"));
        expect(ti14, `${who}: one threshold TI14 (${detail})`).toHaveLength(1);
        expect(ti14[0]?.severity, `${who}: severity`).toBe("block");
        expect(ti14[0]?.path, `${who}: path`).toBe(CONFIG);
        expect(ti14[0]?.detail, `${who}: detail`).toBe(detail);
      }
    }
  });
});

// CORE-426 follow-up: Pharn Guard reads only `.pharn/ci.yml`, so a config renamed to `ci.yaml`, `CI.yml` or another directory
// leaves the repository with no threshold once merged. A rename with no edits shows no diff line, so only the committed
// copies (the base copy, and no entry at HEAD) can say what it removed.
const NO_THRESHOLD_CONFIG = ["coverage:", "  file: coverage/lcov.info", "  format: lcov", ""].join("\n");
const renamedOff: Array<readonly [string, Repo]> = [];
let renamedOffNoThreshold: Repo;

describe("CORE-426 follow-up: a config renamed off the config path, through the CLI and the Action", () => {
  beforeAll(() => {
    for (const target of [".pharn/ci.yaml", ".pharn/CI.yml", "other/ci.yml"]) {
      const repo = repository({ [CONFIG]: BASE_CONFIG }, (sh, put) => {
        if (target.startsWith("other/")) put(target, ""); // makes the directory; git mv overwrites it
        sh("mv", "-f", CONFIG, target);
      });
      renamedOff.push([target, repo]);
    }
    renamedOffNoThreshold = repository({ [CONFIG]: NO_THRESHOLD_CONFIG }, (sh) => {
      sh("mv", "-f", CONFIG, ".pharn/ci.yaml");
    });
  }, 60_000);

  it("a rename with no edits to ci.yaml, CI.yml or another directory is a removed threshold", async () => {
    for (const [target, repo] of renamedOff) {
      // Control: git reports a rename with no edits, off the config path.
      const diff = execFileSync("git", ["diff", "--find-renames", `${repo.baseSha}...${repo.headSha}`], {
        cwd: repo.dir,
        encoding: "utf8",
      });
      expect(diff, target).toContain("similarity index 100%");
      expect(diff, target).toContain(`rename from ${CONFIG}`);
      expect(diff, target).toContain(`rename to ${target}`);
      for (const [who, report] of await reports(repo)) {
        const ti14 = ti14Of(report).map((s) => ({
          severity: s.severity,
          path: s.path,
          line: s.line,
          detail: s.detail,
        }));
        expect(ti14, `${who}: ${target}`).toEqual([
          { severity: "block", path: CONFIG, line: 4, detail: "Coverage threshold removed (it was 90)." },
        ]);
      }
    }
  });

  it("a rename off the path of a config with no threshold and no exclusion gives no TI14", async () => {
    for (const [who, report] of await reports(renamedOffNoThreshold)) {
      expect(ti14Of(report), who).toEqual([]);
    }
  });
});
