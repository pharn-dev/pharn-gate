import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Report } from "@pharn-guard/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { expectValidReport } from "../../core/test/schema.js";
import { harness, PR_CONTEXT } from "./harness.js";

// CORE-643, AC-21. run() and the Node git runners are loaded inside the test body: the AC test is written before the
// Action reads the changed Python source files and asks the local diff for their line ranges, so nothing the build
// changes may run while this file loads. The repository of AC-20, built here as a real temporary git repository and
// checked out at its head commit: the head commit edits one line of the body of Installer.run in pkg/mod.py and adds,
// in order, a patch of Installer.prompt and a patch of Installer.run to tests/test_mod.py. The real interpreter runs;
// with no python3 of 3.9 or newer on PATH the test fails with that reason, and is not skipped.

const SOURCE = "pkg/mod.py";
const TEST = "tests/test_mod.py";
const SOURCE_BASE = [
  "class Installer:",
  "    def run(self):",
  "        return self.prompt()",
  "",
  "    def prompt(self):",
  '        return "y"',
];
const EDITED = 3;
const SOURCE_HEAD = SOURCE_BASE.map((line, i) => (i === EDITED - 1 ? "        return self.prompt().strip()" : line));
const TEST_BASE = [
  "from pkg.mod import Installer",
  "",
  "",
  "def test_mod(mocker):",
  '    assert Installer().run() == "y"',
];
const PROMPT = 'mocker.patch("pkg.mod.Installer.prompt")';
const RUN = 'mocker.patch("pkg.mod.Installer.run")';
const TEST_HEAD = [...TEST_BASE, `    ${PROMPT}`, `    ${RUN}`];

/** The python3 on PATH and whether it is 3.9 or newer, decided once while the file loads (no build code runs). */
const PYTHON = (() => {
  const run = spawnSync("python3", ["-c", "import sys; print(sys.version_info >= (3, 9), sys.version.split()[0])"], {
    encoding: "utf8",
    timeout: 10_000,
  });
  const [ok, version] = (run.stdout ?? "").trim().split(" ");
  return { ok: run.status === 0 && ok === "True", version: version ?? "", error: run.error?.message ?? "" };
})();

/** Fails the test, with the reason, when no python3 of 3.9 or newer is on PATH. */
function requirePython(): void {
  if (!PYTHON.ok) {
    throw new Error(
      `this test needs python3 3.9 or newer on PATH and found ${PYTHON.version === "" ? `none (${PYTHON.error || "python3 did not run"})` : `python3 ${PYTHON.version}`}`,
    );
  }
}

const text = (lines: readonly string[]) => `${lines.join("\n")}\n`;

let dir: string;
let baseId: string;
let headId: string;

beforeAll(() => {
  // realpath: on macOS tmpdir() is behind a symlink, while git reports physical paths.
  dir = realpathSync(mkdtempSync(join(tmpdir(), "pharn-guard-core643-action-")));
  const sh = (...args: string[]) =>
    execFileSync("git", args, { cwd: dir, encoding: "utf8", env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1" } });
  const put = (path: string, body: string) => {
    mkdirSync(join(dir, dirname(path)), { recursive: true });
    writeFileSync(join(dir, path), body);
  };
  sh("init", "-q", "-b", "main");
  sh("config", "user.email", "test@example.com");
  sh("config", "user.name", "test");
  sh("config", "commit.gpgsign", "false");
  put(SOURCE, text(SOURCE_BASE));
  put(TEST, text(TEST_BASE));
  sh("add", "-A");
  sh("commit", "-q", "-m", "base");
  baseId = sh("rev-parse", "HEAD").trim();
  sh("checkout", "-q", "-b", "feature");
  put(SOURCE, text(SOURCE_HEAD));
  put(TEST, text(TEST_HEAD));
  sh("add", "-A");
  sh("commit", "-q", "-m", "feature");
  headId = sh("rev-parse", "HEAD").trim();
  // The coverage file covers the edited line of pkg/mod.py; it is written by the test run, never committed.
  put("coverage/lcov.info", `SF:${dir}/${SOURCE}\nDA:${EDITED},1\nend_of_record\n`);
}, 60_000);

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

describe("action: TI12 reads the changed Python source file at HEAD", () => {
  it("AC-21: of a patch of the unchanged prompt and a patch of the edited run, only the run patch gives a warn TI12 in the written report", async () => {
    requirePython();
    const { run } = await import("../src/run.js");
    const { createNodeIo } = await import("../src/node-io.js");
    const h = harness({
      inputs: { "test-integrity": "block", policy: "never", upload: "never", comment: "false" },
      context: {
        ...PR_CONTEXT,
        payload: {
          pull_request: {
            number: 7,
            base: { sha: baseId },
            head: { sha: headId },
            user: { login: "octocat", type: "User" },
            labels: [],
            commits: 1,
          },
        },
      },
    });
    const io = createNodeIo(dir);
    Object.assign(h.deps, {
      workspace: dir,
      readFile: realReadFile,
      git: io.git,
      gitStream: io.gitStream,
      gitBatch: io.gitBatch,
      listDir: io.listDir,
    });

    await run(h.deps);
    const written = h.written[h.outputs["report-path"] ?? ""];
    if (written === undefined) throw new Error(`no report was written; failed: ${JSON.stringify(h.failed)}`);
    const report = JSON.parse(written) as Report;
    expectValidReport(report);
    expect(report.testIntegrity.languages).toContain("py");

    const ti12 = report.testIntegrity.signals.filter((s) => String(s.id) === "TI12");
    expect(ti12).toHaveLength(1);
    expect(ti12[0]?.severity).toBe("warn");
    expect(ti12[0]?.path).toBe(TEST);
    expect(ti12[0]?.line).toBe(TEST_HEAD.indexOf(`    ${RUN}`) + 1);
    expect(ti12[0]?.detail).toContain(RUN);
    expect(ti12[0]?.detail).toContain(SOURCE);
  }, 120_000);
});
