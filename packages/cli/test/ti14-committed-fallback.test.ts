import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { gitDiffArgs, parseUnifiedDiff, type Report } from "@pharn-guard/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { expectValidReport } from "../../core/test/schema.js";
import { listDir, loadConfigInUse, readFile, runGit, runGitBatch, runRevisions } from "../../node-io/src/index.js";
import { requiredDeps, type StreamedFake } from "../../node-io/test/required-deps.js";

// CORE-426: a copy TI14 cannot know falls back to the diff lines, never to "nothing changed". Each case gives the
// finding the diff lines give; the copies would have said something else (or nothing). Each runs the CLI's main() with
// --base and the Action's run() over a real temporary repository, except the two noted. main() and run() are loaded
// inside each test body. Padded and large inputs are built at run time with repeat().

const CONFIG = ".pharn/ci.yml";
const LCOV = "SF:src/app.ts\nDA:1,1\nend_of_record\n";
const EXCLUSION_DETAIL =
  "A coverage exclusion was added to the check config, so changed files it matches leave diff coverage.";
interface Repo {
  dir: string;
  baseSha: string;
  headSha: string;
  /** The diff a compare call would return, for a checkout that holds no base commit. */
  diff: string;
}

const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

type Step = (
  sh: (...args: string[]) => string,
  put: (path: string, text: string | Buffer) => void,
  dir: string,
) => void;

/** `main` holds `base`; `feature` applies `change` and commits. With `shallow`, the checkout is a depth-1 `file://` clone. */
function repository(base: Record<string, string>, change: Step, shallow = false): Repo {
  // realpath: on macOS tmpdir() is behind a symlink, while git reports physical paths.
  const root = realpathSync(mkdtempSync(join(tmpdir(), "pharn-guard-ti14-fallback-")));
  dirs.push(root);
  const source = join(root, "source");
  mkdirSync(source);
  const sh = (...args: string[]) =>
    execFileSync("git", args, { cwd: source, encoding: "utf8", env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1" } });
  const put = (dir: string) => (path: string, text: string | Buffer) => {
    mkdirSync(join(dir, dirname(path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  };
  sh("init", "-q", "-b", "main");
  sh("config", "user.email", "test@example.com");
  sh("config", "user.name", "test");
  sh("config", "commit.gpgsign", "false");
  for (const [path, text] of Object.entries({ "src/app.ts": "export const a = 1;\n", ...base })) {
    put(source)(path, text);
  }
  sh("add", "-A");
  sh("commit", "-q", "-m", "base");
  const baseSha = sh("rev-parse", "HEAD").trim();
  sh("checkout", "-q", "-b", "feature");
  change(sh, put(source), source);
  sh("add", "-A");
  sh("commit", "-q", "-m", "change");
  const headSha = sh("rev-parse", "HEAD").trim();
  const diff = shallow ? sh("diff", `${baseSha}...${headSha}`) : "";
  let dir = source;
  if (shallow) {
    dir = join(root, "checkout");
    execFileSync("git", ["clone", "-q", "--depth", "1", "--branch", "feature", `file://${source}`, dir], {
      cwd: root,
      env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1" },
    });
  }
  put(dir)("coverage/lcov.info", LCOV);
  return { dir, baseSha, headSha, diff };
}

async function cliRun(repo: Repo, withBase = true): Promise<Report> {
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
  const base = withBase ? ["--base", repo.baseSha] : [];
  const argv = ["check", ...base, "--format", "json", "--test-integrity", "block", "--coverage", "coverage/lcov.info"];
  const code = await main(argv, deps);
  if (out === "") throw new Error(`no report was printed (exit ${code}): ${err}`);
  const report = JSON.parse(out) as Report;
  expectValidReport(report);
  return report;
}

async function actionRun(repo: Repo, compare = false): Promise<Report> {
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
        if (!compare) throw new Error("no compare call was expected");
        return repo.diff;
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

const ti14Of = (report: Report) => report.testIntegrity.signals.filter((s) => s.id === "TI14");
const code = (report: Report, name: string) => report.messages.filter((m) => String(m.code) === name);

/** One TI14 signal at the config, block, with this line and detail, through the CLI and the Action. */
async function expectFinding(repo: Repo, line: number | null, detail: string) {
  for (const [who, report] of [
    ["cli", await cliRun(repo)],
    ["action", await actionRun(repo)],
  ] as const) {
    const ti14 = ti14Of(report);
    expect(ti14, `${who}: one TI14`).toHaveLength(1);
    expect(ti14[0]?.severity, `${who}: severity`).toBe("block");
    expect(ti14[0]?.path, `${who}: path`).toBe(CONFIG);
    expect(ti14[0]?.line, `${who}: line`).toBe(line);
    expect(ti14[0]?.detail, `${who}: detail`).toBe(detail);
    expect(code(report, "TEST_INTEGRITY_TI14"), `${who}: one message`).toHaveLength(1);
  }
}

const LOWERED_90_50 = "Coverage threshold lowered from 90 to 50.";
const THRESHOLD_90 = "coverage:\n  threshold: 90\n";
const THRESHOLD_50 = "coverage:\n  threshold: 50\n";

let shallow: Repo;
let oversized: Repo;
let unparseable: Repo;
let linkAtHead: Repo;
let dirLinkAtHead: Repo;
let notUtf8: Repo;
let noBase: Repo;

beforeAll(() => {
  // A depth-1 clone: the merge base and the HEAD copy cannot be read, the diff comes from the compare API.
  shallow = repository({ [CONFIG]: THRESHOLD_90 }, (_sh, put) => put(CONFIG, THRESHOLD_50), true);
  // A head copy over 1 MiB: short comment lines, the threshold lowered on line 2.
  oversized = repository({ [CONFIG]: THRESHOLD_90 }, (_sh, put) =>
    put(CONFIG, `${THRESHOLD_50}${`# ${"x".repeat(298)}\n`.repeat(3600)}`),
  );
  // A head copy the config refuses: `exclude` written as a plain string.
  unparseable = repository({ [CONFIG]: THRESHOLD_90 }, (_sh, put) =>
    put(CONFIG, "coverage:\n  threshold: 50\n  exclude: dist/**\n"),
  );
  // A symbolic link at HEAD: other.yml holds the lowered threshold, ci.yml links to it.
  linkAtHead = repository({ [CONFIG]: `${THRESHOLD_90}  exclude:\n    - dist/**\n` }, (sh, put, dir) => {
    sh("rm", "-q", CONFIG);
    put(".pharn/other.yml", THRESHOLD_50);
    symlinkSync("other.yml", join(dir, CONFIG));
  });
  // The config's directory replaced at HEAD by a committed link: `.pharn` is a link to `conf`.
  dirLinkAtHead = repository({ [CONFIG]: "coverage:\n  exclude:\n    - dist/**\n" }, (sh, put, dir) => {
    sh("rm", "-q", "-r", ".pharn");
    const header = "# one\n# two\n# three\n";
    put("conf/ci.yml", `${header}coverage:\n  format: lcov\n  exclude:\n    - dist/**\n    - src/**\n`);
    symlinkSync("conf", join(dir, ".pharn"));
  });
  // A head copy that is not UTF-8: a comment line holding the byte 0xE9.
  notUtf8 = repository({ [CONFIG]: THRESHOLD_90 }, (_sh, put) =>
    put(CONFIG, Buffer.concat([Buffer.from(THRESHOLD_50), Buffer.from([0x23, 0x20, 0xe9, 0x0a])])),
  );
  noBase = repository({ [CONFIG]: THRESHOLD_90 }, (_sh, put) => put(CONFIG, THRESHOLD_50));
}, 120_000);

describe("CORE-426: an unknown copy keeps today's TI14 finding", () => {
  it("a depth-1 clone (the Action, diff from the compare API): the finding is the diff lines' and the base is reported unreadable", async () => {
    const report = await actionRun(shallow, true);
    const ti14 = ti14Of(report);
    expect(ti14, "one TI14").toHaveLength(1);
    expect(ti14[0]?.severity).toBe("block");
    expect(ti14[0]?.line).toBe(2);
    expect(ti14[0]?.detail).toBe(LOWERED_90_50);
    expect(code(report, "CONFIG_BASE_UNREADABLE")).toHaveLength(1);
  }, 60_000);

  it("a head copy over 1 MiB", async () => {
    await expectFinding(oversized, 2, LOWERED_90_50);
  }, 60_000);

  it("a head copy that does not parse", async () => {
    await expectFinding(unparseable, 2, LOWERED_90_50);
  }, 60_000);

  it("a symbolic link at HEAD is never followed: the threshold is read as removed", async () => {
    await expectFinding(linkAtHead, 2, "Coverage threshold removed (it was 90).");
  }, 60_000);

  it("the config's directory replaced at HEAD by a committed link gives the diff lines' finding, never a deleted config", async () => {
    await expectFinding(dirLinkAtHead, null, EXCLUSION_DETAIL);
    // The finding does not come from the copies: node-io gives none for this run.
    const git = (args: string[]) => runGit(dirLinkAtHead.dir, args);
    const deps = {
      git,
      gitBatch: (args: string[], input: string) => runGitBatch(dirLinkAtHead.dir, args, input),
      readFile,
    };
    const diff = parseUnifiedDiff(await git(gitDiffArgs(dirLinkAtHead.baseSha, "HEAD")));
    const loaded = await loadConfigInUse(deps, {
      path: join(dirLinkAtHead.dir, CONFIG),
      name: CONFIG,
      explicit: false,
      configPath: undefined,
      repoRoot: dirLinkAtHead.dir,
      diff,
      revisions: runRevisions(deps, dirLinkAtHead.baseSha),
    });
    expect(loaded.committedConfigCopies).toBeUndefined();
  }, 60_000);

  it("a head copy that is not UTF-8", async () => {
    await expectFinding(notUtf8, 2, LOWERED_90_50);
  }, 60_000);

  it("a CLI run without --base reads the diff lines", async () => {
    const report = await cliRun(noBase, false);
    const ti14 = ti14Of(report);
    expect(ti14, "one TI14").toHaveLength(1);
    expect(ti14[0]?.severity).toBe("block");
    expect(ti14[0]?.line).toBe(2);
    expect(ti14[0]?.detail).toBe(LOWERED_90_50);
  }, 60_000);
});
