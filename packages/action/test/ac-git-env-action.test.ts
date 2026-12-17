import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// Review of CORE-1249 (#413): the Action lists the tracked files with `git ls-files -z --full-name -- :/`, which lists
// nothing when the runner's environment holds GIT_LITERAL_PATHSPECS=1. The Action's git runs without that variable.
// createNodeIo is loaded inside the test body.

const TIMEOUT_MS = 60_000;

const GIT_LOCATION_VARIABLES = [
  "GIT_DIR",
  "GIT_WORK_TREE",
  "GIT_INDEX_FILE",
  "GIT_OBJECT_DIRECTORY",
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  "GIT_COMMON_DIR",
];

function fixtureEnv(extra: Readonly<Record<string, string>> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" };
  for (const name of GIT_LOCATION_VARIABLES) delete env[name];
  return { ...env, ...extra };
}

describe("the Action's git runs without the pathspec variables of the runner's environment (review of #413)", () => {
  it(
    "createNodeIo's git lists the files with ls-files -z --full-name -- :/ under GIT_LITERAL_PATHSPECS=1",
    async () => {
      const { createNodeIo } = await import("../src/node-io.js");
      const dir = realpathSync(mkdtempSync(join(tmpdir(), "pharn-guard-git-env-action-")));
      try {
        const sh = (...args: string[]) => execFileSync("git", args, { cwd: dir, encoding: "utf8", env: fixtureEnv() });
        sh("init", "-q", "-b", "main");
        sh("config", "user.email", "test@example.com");
        sh("config", "user.name", "test");
        sh("config", "commit.gpgsign", "false");
        mkdirSync(join(dir, "src"));
        writeFileSync(join(dir, "src/a.ts"), "export const a = 1;\n");
        writeFileSync(join(dir, ".mcp.json"), "{}\n");
        sh("add", "src/a.ts", ".mcp.json");
        sh("commit", "-q", "-m", "base");
        const args = ["ls-files", "-z", "--full-name", "--", ":/"];
        // Control: git with the variable lists nothing.
        expect(
          execFileSync("git", args, { cwd: dir, encoding: "utf8", env: fixtureEnv({ GIT_LITERAL_PATHSPECS: "1" }) }),
        ).toBe("");

        const set: Record<string, string | undefined> = { GIT_LITERAL_PATHSPECS: "1", GIT_CONFIG_NOSYSTEM: "1" };
        for (const name of GIT_LOCATION_VARIABLES) set[name] = undefined;
        const saved = new Map<string, string | undefined>();
        for (const [name, value] of Object.entries(set)) {
          saved.set(name, process.env[name]);
          if (value === undefined) delete process.env[name];
          else process.env[name] = value;
        }
        let listed: string;
        try {
          listed = await createNodeIo(dir).git(args);
        } finally {
          for (const [name, value] of saved) {
            if (value === undefined) delete process.env[name];
            else process.env[name] = value;
          }
        }
        expect(listed.split("\0").filter(Boolean)).toEqual([".mcp.json", "src/a.ts"]);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
    TIMEOUT_MS,
  );
});
