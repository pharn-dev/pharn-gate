import { describe, expect, it, vi } from "vitest";
import { createGitHubApi } from "../src/api.js";
import { type ActionContext, COMMENT_MARKER, MAX_COMMENT_LENGTH, run } from "../src/run.js";
import { BOT, fixture, type Harness, harness, PR_CONTEXT, SCOPE, WORKSPACE } from "./harness.js";

/** The fixed logo line (pr-comment-logo-2) that opens the rendering; core's logoMarkup() is not exported. */
const LOGO =
  '<img src="https://raw.githubusercontent.com/pharn-dev/pharn-guard/515998146a22a1886341d94236e4138e1777c13a/docs/assets/pharn-logo.svg" alt="pharn" width="48" height="48">';

/** The verdict heading the renderer writes, from a fixed map so the test does not reuse the renderer's own code. */
const HEADING: Record<string, string> = { pass: "✅ Pass", warn: "⚠️ Warn", fail: "❌ Fail" };

describe("action run", () => {
  it("writes report.json, outputs, job summary and a sticky comment, and fails below threshold", async () => {
    const h = harness({ inputs: { threshold: "80" } });
    const report = await run(h.deps);

    expect(report?.verdict).toBe("fail");
    expect(h.outputs).toEqual({
      "report-path": "/tmp/runner/pharn-gate/report.json",
      verdict: "fail",
      "diff-coverage": "71.43",
    });
    expect(JSON.parse(h.written["/tmp/runner/pharn-gate/report.json"] as string)).toEqual(report);
    expect(h.summary[0]).toContain(`## 🛡️ Pharn Guard · ${HEADING.fail}`);
    expect(h.comments).toHaveLength(1);
    expect(
      h.comments[0]?.body?.startsWith(`${COMMENT_MARKER}\n${SCOPE}\n${LOGO}\n\n## 🛡️ Pharn Guard · ${HEADING.fail}`),
    ).toBe(true);
    expect(h.failed).toEqual(["pharn-guard: Diff coverage 71.43% is below the threshold of 80%."]);
  });

  it("diffs locally against the PR base sha when history is available", async () => {
    const h = harness();
    await run(h.deps);
    expect(h.gitCalls.find((a) => a[0] === "diff")?.at(-1)).toBe(`${"a".repeat(40)}...HEAD`);
    expect(h.apiCalls.filter((c) => c.startsWith("compare"))).toEqual([]);
  });

  it("falls back to the GitHub compare API without local history", async () => {
    const h = harness({ localGit: false });
    const report = await run(h.deps);
    expect(h.apiCalls).toContain(`compare ${"a".repeat(40)}...merge000`);
    expect(report?.diffCoverage?.percent).toBe(71.43);
  });

  it("uses the PR head sha for pull_request_target", async () => {
    const h = harness({ localGit: false, context: { ...PR_CONTEXT, eventName: "pull_request_target" } });
    await run(h.deps);
    expect(h.apiCalls).toContain(`compare ${"a".repeat(40)}...${"b".repeat(40)}`);
  });

  it("refuses to measure a pull_request_target run that checked out the base branch", async () => {
    const h = harness({ inputs: { threshold: "80" }, context: { ...PR_CONTEXT, eventName: "pull_request_target" } });
    const report = await run(h.deps);
    expect(report?.verdict).toBe("fail");
    expect(report?.messages[0]?.code).toBe("DIFF_UNAVAILABLE");
    expect(report?.messages[0]?.text).toContain(
      "pull_request_target cannot be measured safely: run Pharn Guard on pull_request",
    );
    expect(h.gitCalls.filter((a) => a[0] === "diff")).toEqual([]);
  });

  it("diffs locally on pull_request_target when the PR head is checked out", async () => {
    const h = harness({ localHead: "b".repeat(40), context: { ...PR_CONTEXT, eventName: "pull_request_target" } });
    const report = await run(h.deps);
    expect(h.gitCalls.find((a) => a[0] === "diff")?.at(-1)).toBe(`${"a".repeat(40)}...HEAD`);
    expect(report?.diffCoverage?.percent).toBe(71.43);
  });

  it("passes the base to git diff after --end-of-options", async () => {
    const h = harness();
    await run(h.deps);
    expect(h.gitCalls.find((a) => a[0] === "diff")?.slice(-2)).toEqual([
      "--end-of-options",
      `${"a".repeat(40)}...HEAD`,
    ]);
  });

  it("runs git diff with the exact arguments the CLI uses", async () => {
    const h = harness();
    await run(h.deps);
    expect(h.gitCalls.find((a) => a[0] === "diff")).toEqual([
      "diff",
      "--no-relative",
      "-O/dev/null",
      "--unified=0",
      "--inter-hunk-context=0",
      "--no-color",
      "--no-ext-diff",
      "--no-textconv",
      "--submodule=short",
      "--ignore-submodules=none",
      "--diff-algorithm=myers",
      "--indent-heuristic",
      "--find-renames",
      "-l1000",
      "--src-prefix=a/",
      "--dst-prefix=b/",
      "--end-of-options",
      `${"a".repeat(40)}...HEAD`,
    ]);
  });

  it("lists the tracked files from the repository root, as the CLI does (CORE-1249)", async () => {
    const h = harness();
    await run(h.deps);
    expect(h.gitCalls.find((a) => a[0] === "ls-files")).toEqual(["ls-files", "-z", "--full-name", "--", ":/"]);
  });

  it("lets the require-agent-setup input turn setup.require on but not off, and empty fall back to it", async () => {
    const level = async (config: string, value: string) => {
      const h = harness({
        inputs: { "require-agent-setup": value },
        files: { [`${WORKSPACE}/.pharn/ci.yml`]: config },
        lsFiles: ["src/a.ts"],
      });
      const report = await run(h.deps);
      return report?.messages.find((m) => m.code === "NO_AGENT_SETUP_FILES")?.level;
    };
    expect(await level("setup:\n  require: true\n", "")).toBe("error");
    // ci.yml may only tighten: an input false no longer turns off a config true.
    expect(await level("setup:\n  require: true\n", "false")).toBe("error");
    expect(await level("setup:\n  require: false\n", "")).toBe("info");
    expect(await level("setup:\n  require: false\n", "yes")).toBe("error");
  });

  it("passes the candidate base to git rev-parse --verify after --end-of-options", async () => {
    const h = harness({ inputs: { "base-ref": "develop" } });
    await run(h.deps);
    expect(h.gitCalls.filter((a) => a[0] === "rev-parse" && a[1] === "--verify")).toEqual([
      ["rev-parse", "--verify", "--quiet", "--end-of-options", "origin/develop^{commit}"],
    ]);
  });

  it("keeps a base that starts with -x after --end-of-options in every git call", async () => {
    // A push payload's `before` bypasses the base-ref input check, so only --end-of-options guards it.
    const h = harness({ localGit: false, context: { eventName: "push", sha: "c1", payload: { before: "-x" } } });
    await run(h.deps);
    expect(h.gitCalls.filter((a) => a[0] === "rev-parse")).toEqual([
      ["rev-parse", "--verify", "--quiet", "--end-of-options", "origin/-x^{commit}"],
      ["rev-parse", "--verify", "--quiet", "--end-of-options", "-x^{commit}"],
    ]);
    expect(h.gitCalls.filter((a) => a[0] === "diff")).toEqual([]);
    expect(h.apiCalls).toContain("compare -x...c1");
  });

  it("prefers origin/<ref> for a base-ref input", async () => {
    const h = harness({ inputs: { "base-ref": "develop" } });
    await run(h.deps);
    expect(h.gitCalls.find((a) => a[0] === "diff")?.at(-1)).toBe("origin/develop...HEAD");
  });

  it("updates the existing sticky comment instead of posting a duplicate", async () => {
    const h = harness({
      existingComments: [
        { id: 1, body: "unrelated", user: { login: "someone" } },
        { id: 2, body: `${COMMENT_MARKER}\nold report`, user: BOT },
      ],
    });
    await run(h.deps);
    await run(h.deps);
    expect(h.comments).toHaveLength(2);
    expect(h.comments[1]?.body).toContain(`## 🛡️ Pharn Guard · ${HEADING.pass}`);
    expect(h.apiCalls.filter((c) => c.startsWith("create"))).toEqual([]);
    expect(h.apiCalls.filter((c) => c.startsWith("update"))).toEqual(["update 2", "update 2"]);
  });

  it("never takes over a marker comment written by someone else", async () => {
    const forged = `${COMMENT_MARKER}\n## ✅ pharn-guard: pass`;
    const quoted = `> earlier report\n${COMMENT_MARKER}`;
    const h = harness({
      inputs: { threshold: "80" },
      existingComments: [
        { id: 1, body: forged, user: { login: "mallory" } },
        { id: 2, body: quoted, user: BOT },
      ],
    });
    await run(h.deps);
    expect(h.apiCalls.filter((c) => c.startsWith("update"))).toEqual([]);
    expect(h.apiCalls.filter((c) => c.startsWith("create"))).toEqual(["create 7"]);
    expect(h.comments[0]?.body).toBe(forged);
    expect(h.comments[1]?.body).toBe(quoted);
    expect(
      h.comments[2]?.body?.startsWith(`${COMMENT_MARKER}\n${SCOPE}\n${LOGO}\n\n## 🛡️ Pharn Guard · ${HEADING.fail}`),
    ).toBe(true);
  });

  it("updates its own scoped comment when GitHub returns the body with CRLF line endings", async () => {
    const h = harness({
      existingComments: [{ id: 2, body: `${COMMENT_MARKER}\r\n${SCOPE}\r\nedited in the web editor`, user: BOT }],
    });
    await run(h.deps);
    expect(h.apiCalls.filter((c) => c.startsWith("update") || c.startsWith("create"))).toEqual(["update 2"]);
  });

  it("updates the comment of a non-default token's own login", async () => {
    const h = harness({
      viewer: "release-bot",
      existingComments: [
        { id: 1, body: `${COMMENT_MARKER}\nby the default token`, user: BOT },
        { id: 2, body: `${COMMENT_MARKER}\nold`, user: { login: "release-bot" } },
      ],
    });
    await run(h.deps);
    expect(h.apiCalls.filter((c) => c.startsWith("update") || c.startsWith("create"))).toEqual(["update 2"]);
  });

  const commentCalls = (h: Harness) => h.apiCalls.filter((c) => !c.startsWith("compare"));
  const ownMarkerComments = (h: Harness, login = BOT.login) =>
    h.comments.filter((c) => c.user?.login === login && c.body?.startsWith(COMMENT_MARKER));

  it("deletes its own comment and updates the older one when a concurrent run created one first", async () => {
    const h = harness({
      inputs: { threshold: "80" },
      racingComments: [{ id: 50, body: `${COMMENT_MARKER}\n${SCOPE}\nconcurrent run`, user: BOT }],
    });
    await run(h.deps);
    expect(commentCalls(h)).toEqual(["list 7", "create 7", "list 7", "delete 100", "update 50"]);
    expect(ownMarkerComments(h).map((c) => c.id)).toEqual([50]);
    expect(
      h.comments[0]?.body?.startsWith(`${COMMENT_MARKER}\n${SCOPE}\n${LOGO}\n\n## 🛡️ Pharn Guard · ${HEADING.fail}`),
    ).toBe(true);
    expect(h.warnings).toEqual([]);

    // The next run updates the one remaining comment.
    await run(h.deps);
    expect(commentCalls(h).slice(5)).toEqual(["list 7", "update 50"]);
  });

  it("keeps its own comment and deletes the newer one when a concurrent run created one after it", async () => {
    const h = harness({
      racingComments: [{ id: 200, body: `${COMMENT_MARKER}\n${SCOPE}\nconcurrent run`, user: BOT }],
    });
    await run(h.deps);
    expect(commentCalls(h)).toEqual(["list 7", "create 7", "list 7", "delete 200"]);
    expect(ownMarkerComments(h).map((c) => c.id)).toEqual([100]);
  });

  it("never deletes a comment without the marker at the start or written by another login", async () => {
    const forged = { id: 10, body: `${COMMENT_MARKER}\nforged`, user: { login: "mallory" } };
    const quoted = { id: 11, body: `> earlier report\n${COMMENT_MARKER}`, user: BOT };
    const plain = { id: 12, body: "unrelated", user: BOT };
    const anonymous = { id: 13, body: `${COMMENT_MARKER}\nghost`, user: null };
    const h = harness({ racingComments: [forged, quoted, plain, anonymous] });
    await run(h.deps);
    expect(commentCalls(h)).toEqual(["list 7", "create 7", "list 7"]);
    expect(h.comments.map((c) => c.id)).toEqual([10, 11, 12, 13, 100]);
  });

  it("only deletes duplicates of a non-default token's own login", async () => {
    const h = harness({
      viewer: "release-bot",
      racingComments: [
        { id: 20, body: `${COMMENT_MARKER}\nby the default token`, user: BOT },
        { id: 300, body: `${COMMENT_MARKER}\n${SCOPE}\nconcurrent run`, user: { login: "release-bot" } },
      ],
    });
    await run(h.deps);
    expect(h.apiCalls.filter((c) => c.startsWith("delete"))).toEqual(["delete 300"]);
    expect(h.comments.map((c) => c.id)).toEqual([20, 100]);
  });

  it("updates the oldest own comment and deletes newer duplicates left by an earlier race", async () => {
    const h = harness({
      existingComments: [
        { id: 3, body: `${COMMENT_MARKER}\nstale duplicate`, user: BOT },
        { id: 2, body: `${COMMENT_MARKER}\nold report`, user: BOT },
        { id: 1, body: `${COMMENT_MARKER}\nforged`, user: { login: "mallory" } },
      ],
    });
    await run(h.deps);
    expect(commentCalls(h)).toEqual(["list 7", "update 2", "delete 3"]);
    expect(h.comments.map((c) => c.id)).toEqual([2, 1]);
  });

  it("only warns when a duplicate cannot be deleted or the comments cannot be listed again", async () => {
    const racing = [{ id: 50, body: `${COMMENT_MARKER}\n${SCOPE}\nconcurrent run`, user: BOT }];
    const undeletable = harness({ racingComments: racing, deleteError: new Error("Not Found") });
    expect((await run(undeletable.deps))?.verdict).toBe("pass");
    expect(undeletable.failed).toEqual([]);
    expect(undeletable.warnings).toEqual(["could not delete duplicate Pharn Guard comment 100: Not Found"]);
    expect(commentCalls(undeletable)).toEqual(["list 7", "create 7", "list 7", "delete 100", "update 50"]);

    const unlisted = harness({ racingComments: racing, relistError: new Error("rate limited") });
    expect((await run(unlisted.deps))?.verdict).toBe("pass");
    expect(unlisted.failed).toEqual([]);
    expect(unlisted.warnings).toEqual(["could not remove duplicate Pharn Guard comments: rate limited"]);
    expect(commentCalls(unlisted)).toEqual(["list 7", "create 7", "list 7"]);
  });

  it("truncates a comment over GitHub's size limit and keeps the full report in the summary", async () => {
    const long = Array.from({ length: 50 }, (_, i) => `.claude/skills/${"x".repeat(2000)}${i}/SKILL.md`);
    const h = harness({ lsFiles: long });
    const report = await run(h.deps);
    const body = h.comments[0]?.body ?? "";
    expect(body.length).toBeLessThanOrEqual(MAX_COMMENT_LENGTH);
    // GitHub's own limit on a comment body, deliberately not the code's constant.
    expect(MAX_COMMENT_LENGTH).toBeLessThanOrEqual(65_536);
    expect(h.posted.length).toBeGreaterThan(0);
    for (const posted of h.posted) expect(posted.length).toBeLessThanOrEqual(65_536);
    expect(body.startsWith(COMMENT_MARKER)).toBe(true);
    expect(body).toContain(`## 🛡️ Pharn Guard · ${HEADING[report?.verdict ?? ""]}`);
    for (const m of report?.messages ?? []) expect(body).toContain(`\`${m.code}\``);
    expect(body).toMatch(/_Truncated: the full report is in the job summary and report\.json\._\n$/);
    expect(h.summary[0]?.length).toBeGreaterThan(MAX_COMMENT_LENGTH);
  });

  it("falls back to the job summary when it cannot comment (fork PRs)", async () => {
    const h = harness({ commentError: new Error("Resource not accessible by integration") });
    const report = await run(h.deps);
    expect(report?.verdict).toBe("pass");
    expect(h.summary).toHaveLength(1);
    expect(h.warnings.join("\n")).toContain("could not post the PR comment (Resource not accessible by integration)");
    expect(h.failed).toEqual([]);
  });

  it("does not comment when comment is false", async () => {
    const h = harness({ inputs: { comment: "false" } });
    await run(h.deps);
    expect(h.apiCalls.filter((c) => !c.startsWith("compare"))).toEqual([]);
  });

  describe("with an empty github-token", () => {
    const tokenless = (h: Harness) => {
      const getOctokit = vi.fn(() => {
        throw new Error("no client should be built without a token");
      });
      h.deps.api = createGitHubApi({ token: "", repo: () => ({ owner: "acme", repo: "demo" }), getOctokit });
      return getOctokit;
    };

    it("runs with comment: false and a local diff, making no API call", async () => {
      const h = harness({ inputs: { comment: "false", threshold: "50" } });
      const getOctokit = tokenless(h);
      const report = await run(h.deps);
      expect(report?.verdict).toBe("pass");
      expect(report?.diffCoverage?.percent).toBeTypeOf("number");
      expect(h.failed).toEqual([]);
      expect(h.warnings).toEqual([]);
      expect(h.summary).toHaveLength(1);
      expect(h.outputs.verdict).toBe("pass");
      expect(getOctokit).not.toHaveBeenCalled();
    });

    it("degrades to DIFF_UNAVAILABLE when the compare fallback needs the token", async () => {
      const h = harness({ inputs: { comment: "false" }, localGit: false });
      const getOctokit = tokenless(h);
      const report = await run(h.deps);
      expect(report?.messages[0]?.code).toBe("DIFF_UNAVAILABLE");
      expect(h.warnings.join("\n")).toContain("could not fetch the diff from the GitHub API");
      expect(h.warnings.join("\n")).toContain("the github-token input is empty");
      expect(h.failed).toEqual([]);
      expect(getOctokit).not.toHaveBeenCalled();
    });

    it("warns and keeps the job summary when commenting needs the token", async () => {
      const h = harness();
      const getOctokit = tokenless(h);
      const report = await run(h.deps);
      expect(report?.verdict).toBe("pass");
      expect(h.summary).toHaveLength(1);
      expect(h.warnings.join("\n")).toContain("could not post the PR comment (the github-token input is empty)");
      expect(h.failed).toEqual([]);
      expect(getOctokit).not.toHaveBeenCalled();
    });
  });

  it("does not fail the step when fail-on-verdict is false", async () => {
    const h = harness({ inputs: { threshold: "80", "fail-on-verdict": "false" } });
    expect((await run(h.deps))?.verdict).toBe("fail");
    expect(h.failed).toEqual([]);
    expect(h.warnings.join("\n")).not.toContain("deprecated");
  });

  it("still reads fail-on-threshold, the old name of fail-on-verdict, with a deprecation warning", async () => {
    const h = harness({ inputs: { threshold: "80", "fail-on-threshold": "false" } });
    expect((await run(h.deps))?.verdict).toBe("fail");
    expect(h.failed).toEqual([]);
    expect(h.warnings).toContain('input "fail-on-threshold" is deprecated; rename it to "fail-on-verdict"');
  });

  it("fails the step on a fail verdict when neither fail-on-verdict nor fail-on-threshold is set", async () => {
    const h = harness({ inputs: { threshold: "80" } });
    expect((await run(h.deps))?.verdict).toBe("fail");
    expect(h.failed).toHaveLength(1);
  });

  it("prefers fail-on-verdict over fail-on-threshold when both are set", async () => {
    const h = harness({ inputs: { threshold: "80", "fail-on-verdict": "true", "fail-on-threshold": "false" } });
    expect((await run(h.deps))?.verdict).toBe("fail");
    expect(h.failed).toHaveLength(1);
    expect(h.warnings.join("\n")).toContain('input "fail-on-threshold" is deprecated and ignored');
  });

  it("reads defaults from .pharn/ci.yml; a stricter threshold input raises its threshold, a looser one does not lower it", async () => {
    const files = {
      [`${WORKSPACE}/.pharn/ci.yml`]: "coverage:\n  file: cov.info\n  threshold: 90\n",
      [`${WORKSPACE}/cov.info`]: fixture("golden/coverage.info"),
    };
    const fromConfig = harness({ files, inputs: { "coverage-file": "" } });
    expect((await run(fromConfig.deps))?.diffCoverage?.threshold).toBe(90);
    // ci.yml may only tighten: the config's 90 stays over a looser input of 70, and 71.43% fails it.
    const looser = harness({ files, inputs: { "coverage-file": "", threshold: "70" } });
    const looserReport = await run(looser.deps);
    expect(looserReport?.diffCoverage?.threshold).toBe(90);
    expect(looserReport?.verdict).toBe("fail");
    const stricter = harness({ files, inputs: { "coverage-file": "", threshold: "95" } });
    expect((await run(stricter.deps))?.diffCoverage?.threshold).toBe(95);
    // Without a config threshold, the input alone decides.
    const inputOnly = harness({
      files: { ...files, [`${WORKSPACE}/.pharn/ci.yml`]: "coverage:\n  file: cov.info\n" },
      inputs: { "coverage-file": "", threshold: "70" },
    });
    expect((await run(inputOnly.deps))?.verdict).toBe("pass");
  });

  it("fails the step when the config input names a file that does not exist", async () => {
    // A typo in `config:` must not silently drop a threshold held only in the config (F-08).
    const h = harness({ inputs: { config: ".pharn/c1.yml" } });
    expect(await run(h.deps)).toBeUndefined();
    expect(h.failed).toEqual(["pharn-guard: config file not found: .pharn/c1.yml"]);
    expect(h.outputs).toEqual({});
    expect(h.apiCalls).toEqual([]);
  });

  it("fails the step when the config input names the default path and it does not exist", async () => {
    const h = harness({ inputs: { config: ".pharn/ci.yml" } });
    expect(await run(h.deps)).toBeUndefined();
    expect(h.failed).toEqual(["pharn-guard: config file not found: .pharn/ci.yml"]);
  });

  it("runs without a config when the config input is empty and .pharn/ci.yml is absent", async () => {
    const h = harness({ inputs: { config: "", threshold: "" } });
    const report = await run(h.deps);
    expect(report?.diffCoverage?.threshold).toBeNull();
    expect(h.failed).toEqual([]);
  });

  it("reads the file the config input names, relative to the workspace", async () => {
    const files = { [`${WORKSPACE}/ci/pharn.yml`]: "coverage:\n  threshold: 90\n" };
    const h = harness({ files, inputs: { config: "ci/pharn.yml" } });
    expect((await run(h.deps))?.diffCoverage?.threshold).toBe(90);
  });

  it("reports a missing coverage file", async () => {
    const h = harness({ inputs: { "coverage-file": "nope.info", threshold: "80" } });
    const report = await run(h.deps);
    expect(report?.messages[0]?.code).toBe("COVERAGE_FILE_MISSING");
    expect(h.failed).toEqual(["pharn-guard: Coverage file not found: nope.info"]);
  });

  it("warns when there is no base on a push without a previous commit", async () => {
    const h = harness({ context: { eventName: "push", sha: "c1", payload: { before: "0".repeat(40) } } });
    const report = await run(h.deps);
    expect(report?.verdict).toBe("warn");
    expect(report?.messages[0]?.code).toBe("DIFF_UNAVAILABLE");
    expect(h.apiCalls).toEqual([]);
  });

  it("diffs against the previous commit on push", async () => {
    const h = harness({ context: { eventName: "push", sha: "c1", payload: { before: "f".repeat(40) } } });
    await run(h.deps);
    expect(h.gitCalls.find((a) => a[0] === "diff")?.at(-1)).toBe(`${"f".repeat(40)}...HEAD`);
  });

  const MERGE_GROUP_CONTEXT: ActionContext = {
    eventName: "merge_group",
    sha: "e".repeat(40),
    payload: { merge_group: { base_sha: "d".repeat(40), head_sha: "e".repeat(40) } },
  };

  it("diffs a merge queue run locally against merge_group.base_sha", async () => {
    const h = harness({ context: MERGE_GROUP_CONTEXT });
    const report = await run(h.deps);
    expect(h.gitCalls.find((a) => a[0] === "diff")?.at(-1)).toBe(`${"d".repeat(40)}...HEAD`);
    expect(report?.diffCoverage?.percent).toBe(71.43);
  });

  it("diffs a merge queue run through the API from merge_group.base_sha to merge_group.head_sha", async () => {
    const h = harness({ localGit: false, context: { ...MERGE_GROUP_CONTEXT, sha: "mq000" } });
    const report = await run(h.deps);
    expect(h.apiCalls).toContain(`compare ${"d".repeat(40)}...${"e".repeat(40)}`);
    expect(report?.messages.map((m) => m.code)).not.toContain("DIFF_UNAVAILABLE");
  });

  it("fails the step when an explicit base-ref resolves neither locally nor through the API", async () => {
    const h = harness({ inputs: { "base-ref": "mian" }, localGit: false, compareError: new Error("Not Found") });
    expect(await run(h.deps)).toBeUndefined();
    expect(h.apiCalls).toContain("compare mian...merge000");
    expect(h.failed).toHaveLength(1);
    expect(h.failed[0]).toContain('base-ref "mian" was not found in the checkout or through the GitHub API');
    expect(h.failed[0]).toContain("Not Found");
    expect(h.outputs).toEqual({});
  });

  it("warns when the diff cannot be fetched at all", async () => {
    const h = harness({ localGit: false, compareError: new Error("diff too large") });
    const report = await run(h.deps);
    expect(report?.messages[0]?.code).toBe("DIFF_UNAVAILABLE");
    expect(h.warnings.join("\n")).toContain("diff too large");
  });

  it.each([
    [{ "coverage-format": "clover" }, 'coverage-format "clover" is not supported (supported: lcov, cobertura, auto)'],
    [{ threshold: "abc" }, "threshold must be a number"],
    [{ comment: "maybe" }, "comment must be true or false"],
    [{ "fail-on-verdict": "maybe" }, 'fail-on-verdict must be true or false, got "maybe"'],
    [{ "fail-on-threshold": "maybe" }, 'fail-on-threshold must be true or false, got "maybe"'],
    [{ "require-agent-setup": "maybe" }, 'require-agent-setup must be true or false, got "maybe"'],
    [{ exclude: "src/**, /abs" }, 'exclude "/abs" must not start with "/"'],
    [{ "base-ref": "--output=/tmp/x" }, 'base-ref "--output=/tmp/x" must not start with "-"'],
    [{ "base-ref": "-x" }, 'base-ref "-x" must not start with "-"'],
  ])("fails clearly for invalid inputs %j", async (inputs, message) => {
    const h = harness({ inputs });
    expect(await run(h.deps)).toBeUndefined();
    expect(h.failed[0]).toContain(message);
  });

  // Replaces the old empty `coverage-file` failure row: with no coverage path set, the Action now looks for a
  // report, and reports COVERAGE_FILE_MISSING when it finds none.
  it("reports COVERAGE_FILE_MISSING without failing when coverage-file is empty and none is discovered", async () => {
    const h = harness({ inputs: { "coverage-file": "" } });
    h.deps.listDir = async () => null;
    const report = await run(h.deps);
    const missing = report?.messages.find((m) => m.code === "COVERAGE_FILE_MISSING");
    expect(missing?.text).toContain("coverage/lcov.info");
    expect(missing?.text).toContain("**/coverage.cobertura.xml");
    expect(h.failed).toEqual([]);
  });
});
