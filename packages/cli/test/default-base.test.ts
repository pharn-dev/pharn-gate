import { describe, expect, it } from "vitest";
import { commitProbe, DEFAULT_BASES, fallbackLine, findDefaultBase, noDefaultBaseMessage } from "../src/defaultBase.js";
import { EXIT_ERROR, main } from "../src/main.js";
import { coverage, fakeDeps } from "./fake-deps.js";

// CORE-418, the build's own regression tests (not the AC tests): the default base keeps today's git calls when
// origin/main resolves, an explicit --base is never probed, and findDefaultBase asks the four refs in order.

const probe = (ref: string) => ["rev-parse", "--verify", "--quiet", "--end-of-options", `${ref}^{commit}`];

describe("the default base, origin/main resolves", () => {
  it("prints no base: line and probes origin/main first", async () => {
    const deps = fakeDeps(coverage);
    await main(["check", "--coverage", "lcov.info"], deps);
    expect(deps.err.split("\n").filter((l) => l.startsWith("base:"))).toEqual([]);
    const revParses = deps.gitCalls.filter((a) => a[0] === "rev-parse");
    expect(revParses[0]).toEqual(["rev-parse", "--show-toplevel"]);
    expect(revParses[1]).toEqual(probe("origin/main"));
  });

  it("makes the same git calls as --base origin/main", async () => {
    const without = fakeDeps(coverage);
    await main(["check", "--coverage", "lcov.info"], without);
    const named = fakeDeps(coverage);
    await main(["check", "--coverage", "lcov.info", "--base", "origin/main"], named);
    expect(without.gitCalls.map((a) => a.join(" "))).toEqual(named.gitCalls.map((a) => a.join(" ")));
  });
});

describe("an explicit --base", () => {
  it("is never probed and never falls back", async () => {
    const deps = fakeDeps(coverage);
    const inner = deps.git;
    deps.git = async (args) => {
      if (args[0] === "rev-parse" && args.at(-1) === "develop^{commit}") {
        deps.gitCalls.push(args);
        throw new Error("unknown revision");
      }
      if (args[0] === "diff") {
        deps.gitCalls.push(args);
        throw new Error("bad revision");
      }
      return inner(args);
    };
    const code = await main(["check", "--coverage", "lcov.info", "--base", "develop"], deps);
    expect(code).toBe(EXIT_ERROR);
    const probed = deps.gitCalls.map((a) => a.at(-1));
    for (const ref of DEFAULT_BASES) expect(probed).not.toContain(`${ref}^{commit}`);
    expect(deps.err.split("\n").filter((l) => l.startsWith("base:"))).toEqual([]);
    expect(deps.err).toContain('could not diff against "develop"');
  });
});

describe("commitProbe", () => {
  // CORE-1250: a named --base is probed with the same call, and its output stands in for the base call of runRevisions,
  // so the arguments must be exactly the ones runRevisions uses, with the ref after --end-of-options.
  it("is the runRevisions rev-parse of the ref as a commit, for a default base and a named one alike", () => {
    for (const ref of [...DEFAULT_BASES, "develop", ":/feature", "-x"]) expect(commitProbe(ref)).toEqual(probe(ref));
  });
});

describe("findDefaultBase", () => {
  it("asks origin/main, origin/master, main and master in that order, with the runRevisions arguments", async () => {
    const asked: string[][] = [];
    const found = await findDefaultBase(async (args) => {
      asked.push(args);
      throw new Error("no");
    });
    expect(found).toBeNull();
    expect(asked).toEqual(["origin/main", "origin/master", "main", "master"].map(probe));
    for (const args of asked) {
      expect(args.at(-2)).toBe("--end-of-options");
      expect(args.at(-1)).toMatch(/\^\{commit\}$/);
    }
  });

  it("moves past a rejection and stops at the first success, keeping its output", async () => {
    const asked: string[] = [];
    const found = await findDefaultBase(async (args) => {
      const ref = String(args.at(-1)).replace("^{commit}", "");
      asked.push(ref);
      if (ref === "origin/master") return "abc123\n";
      throw new Error("no");
    });
    expect(found).toEqual({ ref: "origin/master", printed: "abc123\n" });
    expect(asked).toEqual(["origin/main", "origin/master"]);
  });

  it("returns the last ref when only it resolves", async () => {
    const found = await findDefaultBase(async (args) => {
      if (args.at(-1) === "master^{commit}") return "def456\n";
      throw new Error("no");
    });
    expect(found?.ref).toBe("master");
  });
});

describe("the messages", () => {
  it("names the four refs and --base <branch>", () => {
    const message = noDefaultBaseMessage();
    for (const ref of DEFAULT_BASES) expect(message).toContain(ref);
    expect(message).toContain("pass --base <branch>");
    expect(fallbackLine("main")).toBe("base: main (origin/main not found)");
  });
});
