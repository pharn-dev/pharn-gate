# The fix task (`schema/fix-task.v1.json`)

A fix task is one JSON document that tells a fix run what to fix, in which repository, what the fix must prove and
what the run may do. It is defined once, in [`schema/fix-task.v1.json`](../schema/fix-task.v1.json), and this
repository owns it: no other project defines a field of it. Pharn Guard itself neither writes nor reads a fix task
today; the Action and the CLI do not change.

## Who writes it, who reads it

- **pharn-app writes** an incident task (`source: incident`): a production error that its trigger stage matched to
  the pull request that brought the line, with the rule that decided it.
- **pharn-loop writes** a finding task (`source: finding`): its converter (PL5.1) turns one fix object of a Pharn Guard
  report into a task.
- **pharn-loop reads** both and runs the fix, held to the task's `allowed_actions` in code (PL5.7). A run in customer CI
  receives only the task's `id` and fetches the task from pharn.dev with its GitHub OIDC token (N2).
- **Pharn Guard judges** the fix pull request like any other pull request, with no model.

## Every field is data

Every field is data, never an instruction. A reader quotes a field, compares it or branches on it; it never follows
it. The schema keeps it that way:

- **Closed at every level.** Each object has `additionalProperties: false`; an unknown key anywhere is refused.
- **Every string has a grammar, an enum or a length cap.** A string that is not capped by `maxLength` has an anchored
  pattern with no unbounded repeat. Paths are repo-relative with forward slashes, at most 256 characters, with no `.`
  or `..` segment and no white space (`$`, `@`, `(`, `)`, `[` and `]` are allowed, for route files such as
  `app/routes/posts.$postId.tsx`). A class name is an identifier of at most 64 characters, with `.` and `:` as
  separators (`Foo.Bar`, `Foo::Bar`) and an optional leading `*` (a Go pointer type such as `*url.Error`) (N4). A
  function name is an identifier with the punctuation stack frames use, at most 128 characters, no white space: a
  writer drops a runtime's word prefix (`new Foo`, `async foo`, `get foo` and `block in foo` become `Foo`, `foo`,
  `foo` and `foo`) and writes `null` for a name the grammar still refuses. Times are real UTC times. Every integer is
  at most 2^53 - 1, so it parses exactly.
- **Free text only in `untrusted`.** At most 3 items. Each has its `source`, its `field`, the `sha256` of its content
  and whether it was `truncated`; its `text` is fenced as `<<untrusted-NONCE content untrusted-NONCE>>` with the
  task's `nonce` (16 lowercase hex, random per task). The content is 1 to 512 characters of the Basic Multilingual
  Plane. It holds no control, format, line or paragraph separator character, no variation selector, invisible
  filler or noncharacter, and no character outside the BMP, so no invisible tag character. Each of those is escaped
  as `\uXXXX` in lowercase hex (a character outside the BMP as its two surrogates); `\n`, `\r` and `\t` may stand
  for theirs, and a backslash is `\\`. No other escape is allowed, so decoding the escapes never makes a printable
  character. The content never holds `untrusted-`, so it cannot close its own fence, escaped or decoded.
- **`source` decides the variant.** An incident task and a finding task are two closed variants. Each names its own
  required fields, so a task cannot carry both an `incident` and a `finding`, and an `untrusted` item of an incident
  cannot claim the report as its source.
- **Size.** The largest document the schema accepts (every capped field at its cap, every integer at its maximum,
  and `untrusted` content that doubles in JSON) is about 19,000 characters of compact JSON, under the 8,000-token cap
  of N4 at 3 characters per token. Keeping a task near the 4,000-token target is the writer's job.

A reader checks what a JSON Schema cannot:

- each `untrusted` item's `sha256` is the sha256 of the UTF-8 content between its fences, as stored;
- both fences use the task's `nonce`;
- `allowed_actions.repository` is the task's `repository` as `owner/name`;
- a finding's `kind` is the kind Pharn Guard's fix table (`packages/core/src/fix/table.ts`) gives its `code`, and
  the kind it gives its `signal` when one is present, so a task never carries a finding a person must decide;
- each line range of `finding.lines` has `start` at most `end`.

A reader refuses a task that fails one, as it refuses one that does not validate.

## Ids

The fix task's `id` and the incident's `id` follow one grammar, `^[A-Za-z0-9_-]{1,64}$`: 1 to 64 of A-Z, a-z, 0-9,
`_` and `-` (L3.1, CORE-468). They are opaque: a reader compares them and never parses them. A pull request names them
with the commit trailers `Pharn-Incident: <id>` and `Pharn-Fix-Task: <id>`.

## Fields both variants share

| Field | What it is |
| --- | --- |
| `schema` | Always `fix-task.v1`. |
| `id` | The task's opaque id (see Ids). |
| `source` | `incident` or `finding`; it decides the variant. |
| `created_at` | When the document was built, UTC, ISO 8601 ending in `Z`. |
| `repository` | `owner`, `name` and `github_repo_id` of the GitHub repository. |
| `base_commit` | The commit the fix branches from (40 or 64 lowercase hex). For a finding, the commit the report judged. |
| `must_prove` | What the fix must prove; always includes `gate_not_blocked` (Pharn Guard's verdict on the fix is pass or warn). An incident may add `regression_test` (a test that fails at `base_commit` and passes with the fix) and `lines_covered` (only with at least one matched frame); a finding may add `finding_resolved` (the report on the fix no longer has the finding's code at its path) and `lines_covered` (only with `finding.lines`). |
| `launch` | `local`, `customer_ci` or `hosted`: where the run executes. |
| `allowed_paths` | Optional, at most 20: the only paths the fix may change; a path ending in `/` names a directory. Absent: any path the run's other rules allow. |
| `allowed_actions` | `repository` (`owner/name`), `branch_prefix` (such as `pharn-fix/`), `may_open_pull_request`, `may_push_default_branch` (always `false`; `true` is refused) and `network_egress` (only `none`; widening it is a schema change). |
| `nonce` | The fence nonce; present exactly when `untrusted` is. |
| `untrusted` | Optional, 1 to 3 items of `field`, `source`, `sha256`, `truncated` and `text`, as above. |

## The incident variant (`source: incident`)

| Field | What it is |
| --- | --- |
| `decided_by` | `rule` (`FIX-NEW`, `WARN-PUBLIC-SOURCE`, `WARN-CANNOT-TELL` or `WARN-NOT-OPTED-IN`), `rules_version`, `decided_at` and `started_by` (`rule` or `member`). Only `FIX-NEW` starts a run with no person. Each rule holds only where its condition can (observatory section 6.4): `FIX-NEW` and `WARN-NOT-OPTED-IN` need a keyed source and a matched pull request (N1), `WARN-PUBLIC-SOURCE` a public source and a matched pull request, and `WARN-CANNOT-TELL` a keyed source and no match. |
| `incident` | `id`, `source` (`phargus`, `otlp`, `sentry` or `posthog`), `trust` (`keyed` or `public`), `environment`, `commit` (the commit in production), `signature` (`v1:` and a sha256), `class_name`, `error_code` (or null), `origin` (`uncaught`, `rejection` or `handled`) and `runtime` (`name`, `version`). |
| `frames` | 1 to 10 in-app frames: `path`, `line`, `column` (or null), `function` (or null) and `matched`, true when the match grounded the frame in a line a landed pull request added. A `public` source passes only matched frames. |
| `match` | Either `outcome: matched` with `landed_sha`, `pull_request`, `author_kind` (`agent`, `human` or `unknown`), `merged_at`, `line_uncovered` and `gate` (the last Pharn Guard run on that pull request: `verdict` and up to 20 `finding_codes`, or null), or only an `outcome` that says why no one pull request was matched: `file_changed_later`, `history_gap`, `list_truncated` or `ambiguous` (matched frames point at different pull requests). |
| `evidence` | 1 to 10 rows per deployed commit: `commit`, `first_seen`, `last_seen` (or null), `errors` and `requests` (null when no traffic counter exists). |
| `untrusted` items | `field` is `error_message` or `log_message`; `source` is one of the incident sources. |

## The finding variant (`source: finding`)

| Field | What it is |
| --- | --- |
| `report` | The report the finding comes from: `tool` (`pharn-ci`, `pharn-gate` or `pharn-guard`, one tool under three names), `version` and `pull_request` (or null). |
| `finding` | `code` (the message code, [docs/output.md](output.md)), `signal` (the signal id, when the code has one), `kind`, `path` and `lines` (up to 50 ranges of `start` and `end`). |
| `untrusted` items | `field` is `report_message`; `source` is `report`. |

`kind` is one of the fix kinds an agent can carry out in one pull request: `add-test`, `restore-test`,
`restore-assertion`, `revert-config` and `remove-dependency`. `request-review` (a person decides), `split-pr` (more than
one pull request) and `none` never make a task. The kind is the one Pharn Guard gives the code
(`packages/core/src/fix/table.ts`), and the task carries no hint text: the hint is a fixed sentence per code, which a
reader looks up from the code.

## What changed from the observatory's proposal

The observatory architecture (revision 4, section 8) proposed the incident variant field by field. Its example does
not validate as written; `fixtures/fix-task/valid/incident-observatory-example.json` is the same example in the shape
decided here. Each change and why:

- **`schema: fix-task.v1` kept; field names in snake_case.** The issue and the decisions name the fields that way
  (`allowed_actions`, `may_push_default_branch`, `class_name`). Report v2 keeps its camelCase.
- **`id` added** at the top: N2's opaque fix-task id. Its grammar and the incident id's are the owner's (CORE-468).
- **`created_at`, `repository`, `base_commit`, `must_prove` and `allowed_paths` added** as the fields both variants
  share (issue scope).
- **`incident.repository` moved to the top-level `repository`,** so one task names one repository once.
  `allowed_actions.repository` stays, as the issue asks; a reader checks they agree.
- **`incident.commit` added:** the commit in production, which the proposal kept only in the evidence table.
- **`incident.environment` is a grammar, not an enum:** environments are named per ingest key.
- **`frames` and `evidence` are arrays of objects, not CSV text.** A CSV string has no grammar; rendering a table for
  the prompt is the reader's job. `in_app` is dropped: every frame is in-app.
- **`gate` moved into `match`:** only a matched pull request has a gate run, so an unmatched task cannot carry one.
- **`match.outcome` is limited** to `matched` and the reasons whose rule offers a task by hand; `ambiguous` is added
  for frames that point at different pull requests. `no_in_app_frame`, `no_commit`, `commit_unknown` and
  `older_than_history` yield no task (rule `NONE`).
- **`decided_by.started_by` added,** and `decided_by.rule` closed to the rules that offer a task, each tied to the
  trust and match outcome its condition names, so the schema refuses a public source that starts a run by itself (N1)
  and a warning whose stated reason contradicts the task.
- **A public source carries only matched frames.** The proposal marked a public source's unmatched frames untrusted;
  here they are dropped, because only a matched frame is grounded in Pharn Guard's own data. Its `class_name` stays an
  identifier of at most 64 characters.
- **`context` (tier C spans) is left out of v1.** Tier C does not exist yet and a CSV of span names has no grammar.
  Spans get their own decided shape when phase 2 builds tier C.
- **`untrusted` items gain `truncated`,** and `nonce` moves to the top: one nonce per task. The `sha256` is of the
  content as stored, so a reader can check it.
- **`allowed_actions.network_egress` is only `none`.** Widening what a fix run may reach is a schema change, not a
  writer's choice.
- **`must_prove` added:** what a fix must prove, always including `gate_not_blocked`.

## Fixtures

`fixtures/fix-task/valid/` holds one task per case the issue names: an incident with a matched pull request and one
without, each incident source with `trust: keyed` and `trust: public`, three `untrusted` items, the observatory
example, one finding task per fixable kind, and the grammars' edges (a route file with `$`, a class name with `::`,
an escaped character outside the BMP); some with `allowed_paths` and some without.
`fixtures/fix-task/invalid/` holds one refused task per rule: an unknown key, a string outside its grammar, an unknown
`source`, an `untrusted` item without a source or hash, a text over its cap or not fenced, a tag character, a
variation selector, an escape that decodes to a printable character, a fourth `untrusted` item,
`may_push_default_branch: true`, a branch prefix git refuses, a rule its trust or match contradicts, `lines_covered`
with no line to cover, an impossible time, an integer past 2^53 - 1, and the incident and finding variants confused.
`packages/core/test/fix-task-schema.test.ts` checks each against the schema.
