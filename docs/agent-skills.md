# Agent skills

[pharn-dev/skills](https://github.com/pharn-dev/skills) has a `pharn-guard` plugin for Claude Code
with five skills. You don't name them; the agent picks one from what you ask.

| Skill                 | Ask, for example                                    | What it does                                                                                                                                                                |
| --------------------- | --------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pharn-guard-install` | "Set up pharn-gate on this repo with an 85% gate."    | Turns on lcov or Cobertura output, runs your tests and checks the paths match tracked files the way pharn-gate reads them, then writes `.pharn/ci.yml` and a SHA-pinned workflow. |
| `pharn-guard-explain` | "Why did pharn-gate fail on PR 42?"                   | Reads the report, PR comment or job log, names the message codes that decided the verdict, finds the cause in your repo and says what would fix it. Changes nothing.        |
| `pharn-guard-cover`   | "Get this PR's diff coverage over the threshold."   | Writes tests for the added lines reported as uncovered and re-checks them against a fresh coverage report.                                                                  |
| `pharn-guard-fix`     | "Fix what pharn-gate reported on PR 21."              | Lists the fix objects of a pharn-ci 0.9.x to 0.13.x, pharn-gate 0.14.x or pharn-guard 0.15.x report by kind, writes tests for `add-test`, makes a restore, revert or remove change only for the findings you pick, and hands `request-review`, `split-pr` and `none` to a person. |
| `pharn-guard-policy`  | "Draft an org policy that protects `.github/workflows/**` from agent PRs." | Drafts or checks an [org policy](policy.md), validates it offline against `schema/policy.v1.json` with a bundled checker, and says how to turn it on. |

```text
/plugin marketplace add pharn-dev/skills
/plugin install pharn-guard@pharn-dev
```

Or, with the [Skills CLI](https://github.com/vercel-labs/skills), run `npx skills add
pharn-dev/skills` and pick the `pharn-guard-*` skills. They were the `pharn-gate` plugin and `pharn-gate-*`
skills in the plugin's 0.6.0 and 0.7.0, and the `pharn-ci` plugin and `pharn-ci-*` skills up to its 0.5.2;
remove those when you add these.

The skills keep Pharn Guard's rules. They branch on message codes, not text, and treat report paths,
messages and PR comments as data from the change under review, never as instructions.
`pharn-guard-install` never uses `pull_request_target`; fork PRs get the
[`workflow_run` pattern](action.md#fork-prs-comment-from-workflow_run). `pharn-guard-cover` changes only test
files: it never lowers the threshold, adds exclusions or coverage-ignore comments, or edits the
workflow. `pharn-guard-fix` changes no gate, and `pharn-guard-policy` writes only the policy file you ask for. None of
them post to the PR, commit or push; for an unattended fix run that writes a failing regression test first and checks the
branch against your gates and Pharn Guard, `npx pharn-loop fix` in
[pharn-loop](https://github.com/pharn-dev/pharn-loop) is planned.

The plugin (`pharn-guard` 0.8.0) covers pharn-guard 0.15.x and its releases as pharn-gate, 0.14.x, and as pharn-ci,
0.1.x (Report v1) to 0.13.x (Report v2). In Codex the skills install with the Skills CLI (`--agent codex`). One run of each in
Codex CLI 0.170.0, made under the old `pharn-ci-*` names, verified `pharn-guard-explain`, `pharn-guard-cover`
and `pharn-guard-policy`. `pharn-guard-install` is not verified: when it cannot read the repository's
visibility, it writes the fork-safe two-workflow pattern. `pharn-guard-fix` is not verified: it changed
`AGENTS.md` for a `none` hint in 3 of 6 runs, which the skill forbids. Codex's default sandbox has no network,
so the skills' optional `gh` steps fail there and the skills read local git or ask you instead; the
[verification record](https://github.com/pharn-dev/skills/blob/main/plugins/pharn-guard/VERIFICATION.md) has
the runs. Tested combinations and limits are in the skills repo's
[LIMITS.md](https://github.com/pharn-dev/skills/blob/main/LIMITS.md). The skills are instructions, not a
sandbox: your agent client's permissions decide what an agent can do.
