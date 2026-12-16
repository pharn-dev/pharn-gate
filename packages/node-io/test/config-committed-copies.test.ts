import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { gitDiffArgs, parseUnifiedDiff } from "@pharn-guard/core";
import { afterAll, describe, expect, it } from "vitest";
import { check } from "../../core/test/text-coverage.js";
import { CONFIG_FILE_MAX_BYTES, loadConfigInUse } from "../src/configFile.js";
import { runGit, runGitBatch } from "../src/io.js";
import { runRevisions } from "../src/revisions.js";

// CORE-426: loadConfigInUse gives the config's committed copies at the merge base and at HEAD (`committedConfigCopies`)
// only when both are known; the other fields are what they were. Real temporary repositories: `main` holds the base,
// `feature` the head commit, and the working tree may differ from both.

const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

const CONFIG = ".pharn/ci.yml";
const BASE_TEXT = "coverage:\n  threshold: 90\n  exclude:\n    - dist/**\n";
const HEAD_TEXT = "coverage:\n  threshold: 50\n  exclude:\n    - dist/**\n";

interface Repo {
  dir: string;
  sh(...args: string[]): string;
  write(path: string, content: string | Buffer): void;
}

function makeRepo(base: (repo: Repo) => void, head: (repo: Repo) => void): Repo {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "pharn-guard-committed-copies-")));
  dirs.push(dir);
  const repo: Repo = {
    dir,
    sh: (...args) =>
      execFileSync("git", args, { cwd: dir, encoding: "utf8", env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1" } }),
    write: (path, content) => {
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), content);
    },
  };
  repo.sh("init", "-q", "-b", "main");
  repo.sh("config", "user.email", "test@example.com");
  repo.sh("config", "user.name", "test");
  repo.sh("config", "commit.gpgsign", "false");
  base(repo);
  repo.sh("add", "-A");
  repo.sh("commit", "-q", "-m", "base");
  repo.sh("checkout", "-q", "-b", "feature");
  head(repo);
  repo.sh("add", "-A");
  repo.sh("commit", "-q", "-m", "head", "--allow-empty");
  return repo;
}

type Batch = (args: string[], input: string) => Promise<Uint8Array>;

function depsOf(repo: Repo, gitBatch?: Batch) {
  return {
    git: (args: string[]) => runGit(repo.dir, args),
    gitBatch: gitBatch ?? ((args: string[], input: string) => runGitBatch(repo.dir, args, input)),
    readFile: async (path: string) => {
      try {
        return readFileSync(path, "utf8");
      } catch {
        return null;
      }
    },
  };
}

async function load(repo: Repo, options: { base?: string | undefined; gitBatch?: Batch } = {}) {
  const deps = depsOf(repo, options.gitBatch);
  const base = "base" in options ? options.base : "main";
  const revisions = base === undefined ? undefined : runRevisions(deps, base);
  const diffText = await runGit(repo.dir, gitDiffArgs("main", "HEAD"));
  const result = await loadConfigInUse(deps, {
    path: join(repo.dir, CONFIG),
    name: CONFIG,
    explicit: false,
    configPath: undefined,
    repoRoot: repo.dir,
    diff: parseUnifiedDiff(diffText),
    revisions,
  });
  return { result, diffText };
}

describe("loadConfigInUse: committedConfigCopies", () => {
  it("gives { base, head } for a modified config, and the other fields as before (the working tree's copy stays apart)", async () => {
    const repo = makeRepo(
      (r) => r.write(CONFIG, BASE_TEXT),
      (r) => r.write(CONFIG, HEAD_TEXT),
    );
    const workingTree = `${BASE_TEXT}# edited in the working tree only\n`;
    repo.write(CONFIG, workingTree);
    const { result } = await load(repo);
    expect(result.committedConfigCopies).toEqual({ base: BASE_TEXT, head: HEAD_TEXT });
    expect(result.configSource).toBe("merge-base");
    expect(result.baseConfigExclude).toEqual(["dist/**"]);
    expect(result.headConfigExclude).toEqual(["dist/**"]);
    expect(result.configCopies).toEqual({ base: BASE_TEXT, head: workingTree });
    expect(result.config.coverage?.threshold).toBe(90);
  });

  it("gives { base, head: null } for a deleted config", async () => {
    const repo = makeRepo(
      (r) => {
        r.write(CONFIG, BASE_TEXT);
        r.write("README.md", "x\n");
      },
      (r) => r.sh("rm", "-q", "-r", ".pharn"),
    );
    const { result } = await load(repo);
    expect(result.committedConfigCopies).toEqual({ base: BASE_TEXT, head: null });
    expect(result.configSource).toBe("merge-base");
  });

  it("gives { base: null, head } for an added config", async () => {
    const repo = makeRepo(
      (r) => r.write("README.md", "x\n"),
      (r) => r.write(CONFIG, HEAD_TEXT),
    );
    const { result } = await load(repo);
    expect(result.committedConfigCopies).toEqual({ base: null, head: HEAD_TEXT });
    expect(result.configSource).toBe("absent");
    expect(result.baseConfigExclude).toEqual([]);
    expect(result.config).toEqual({});
  });

  it("gives no field for an unreadable base (no merge base), a run with no revisions and an untouched config", async () => {
    const repo = makeRepo(
      (r) => r.write(CONFIG, BASE_TEXT),
      (r) => r.write(CONFIG, HEAD_TEXT),
    );
    const noBase = (await load(repo, { base: "no-such-branch" })).result;
    expect(noBase.configSource).toBe("unreadable");
    expect(noBase.committedConfigCopies).toBeUndefined();
    const noRevisions = (await load(repo, { base: undefined })).result;
    expect(noRevisions.configSource).toBe("unreadable");
    expect(noRevisions.committedConfigCopies).toBeUndefined();

    const untouched = makeRepo(
      (r) => r.write(CONFIG, BASE_TEXT),
      (r) => r.write("README.md", "x\n"),
    );
    const { result } = await load(untouched);
    expect(result.configSource).toBeUndefined();
    expect(result.committedConfigCopies).toBeUndefined();
  });

  it("gives no field for a head copy that cannot be read (over 1 MiB), and the other fields stay", async () => {
    const repo = makeRepo(
      (r) => r.write(CONFIG, BASE_TEXT),
      (r) => r.write(CONFIG, `coverage:\n  threshold: 50\n# ${"x".repeat(CONFIG_FILE_MAX_BYTES)}\n`),
    );
    const { result } = await load(repo);
    expect(result.configSource).toBe("merge-base");
    expect(result.committedConfigCopies).toBeUndefined();
    expect(result.baseConfigExclude).toEqual(["dist/**"]);
  });

  it("gives no field for a config directory replaced at HEAD by a committed symbolic link", async () => {
    const repo = makeRepo(
      (r) => r.write(CONFIG, BASE_TEXT),
      (r) => {
        r.sh("rm", "-q", "-r", ".pharn");
        r.write("conf/ci.yml", `# one\n# two\n# three\n${HEAD_TEXT}    - src/**\n`);
        symlinkSync("conf", join(r.dir, ".pharn"));
      },
    );
    const { result, diffText } = await load(repo);
    // The diff says the config was deleted, and HEAD's tree has an entry `.pharn`, a link: an unknown copy.
    expect(diffText).toContain("deleted file mode");
    expect(result.configSource).toBe("merge-base");
    expect(result.committedConfigCopies).toBeUndefined();
  });

  it("a head object the clone does not hold is an unknown copy: no field, and check() keeps today's TI14 signal", async () => {
    const repo = makeRepo(
      (r) => r.write(CONFIG, "coverage:\n  threshold: 90\n"),
      (r) => r.write(CONFIG, "coverage:\n  threshold: 50\n"),
    );
    const head = repo.sh("rev-parse", "HEAD").trim();
    // A partial clone without the blob answers `missing` for the file under GIT_NO_LAZY_FETCH=1.
    const gitBatch: Batch = async (args, input) => {
      const out = await runGitBatch(repo.dir, args, input);
      if (args.join(" ") !== "cat-file --batch-check") return out;
      const lines = Buffer.from(out).toString("utf8").split("\n");
      const asked = input.split("\n");
      return Buffer.from(
        lines.map((line, at) => (asked[at] === `${head}:${CONFIG}` ? `${head}:${CONFIG} missing` : line)).join("\n"),
        "utf8",
      );
    };
    const { result, diffText } = await load(repo, { gitBatch });
    expect(result.committedConfigCopies).toBeUndefined();
    expect(result.configSource).toBe("merge-base");

    const run = (extra: Record<string, unknown>) =>
      check({
        version: "0.1.0",
        coverage: {
          text: readFileSync(new URL("../../../fixtures/test-files-deleted/coverage.info", import.meta.url), "utf8"),
          format: "lcov",
        },
        diff: { text: diffText },
        repoRoot: repo.dir,
        threshold: 80,
        repoFiles: readFileSync(new URL("../../../fixtures/test-files-deleted/files.txt", import.meta.url), "utf8")
          .trim()
          .split("\n"),
        testIntegrityMode: { input: "block" },
        configSource: result.configSource,
        baseConfigExclude: result.baseConfigExclude,
        headConfigExclude: result.headConfigExclude,
        configCopies: result.configCopies,
        ...extra,
      }).testIntegrity.signals.filter((signal) => String(signal.id) === "TI14");
    const signals = run({ committedConfigCopies: result.committedConfigCopies });
    expect(signals).toHaveLength(1);
    expect(signals[0]).toMatchObject({
      severity: "block",
      path: CONFIG,
      line: 2,
      detail: "Coverage threshold lowered from 90 to 50.",
    });
    expect(signals).toEqual(run({}));
  });
});
