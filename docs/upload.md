# Upload to pharn.dev (optional)

When the job grants `id-token: write` and the organization installed the Pharn GitHub App, the Action uploads the run
to pharn.dev, so the app can keep the history of runs and comment on the pull request itself. The `upload` input
(`auto` by default, or `never`) is in the [Action reference](action.md); it is read only from the workflow,
never from `.pharn/ci.yml`, so a pull request cannot turn it on or off. A run on the default branch (`push`) is
uploaded like any other, with `event: push` and no pull request number (`prNumber: null`); pharn.dev joins it to the
merged pull request by its merge commit ([Runs on the default branch](action.md#runs-on-the-default-branch)).

**Turn it on.** The [quick start](../README.md#quick-start) workflow grants no `id-token: write`, so a first run
uploads nothing and makes no call to pharn.dev. To opt in, grant the job that permission, as the `permissions:` block
below does, and install the Pharn GitHub App for the repository. `upload: never` keeps an
[org policy](policy.md) and drops the upload.

```yaml
# .github/workflows/pharn-guard.yml
name: pharn-guard
on:
  pull_request:
  push:
    branches: [main] # your default branch: its runs record what landed

permissions:
  contents: read
  pull-requests: write
  id-token: write # lets pharn-guard fetch the org policy and, with the default upload: auto, upload the redacted run

jobs:
  pharn-guard:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          fetch-depth: 0
      - uses: actions/setup-node@949feb2413d6458794dcd2491c4babbbce0c15c1 # v7.1.0
        with:
          node-version: 24
      - run: npm ci
      - run: npx vitest run --coverage --coverage.reporter=lcov
      - uses: pharn-dev/pharn-guard@v0.16.0 # or, better, the tag's full commit SHA
        timeout-minutes: 5
        with:
          coverage-file: coverage/lcov.info
          threshold: 80
          test-integrity: block
```

**What is sent.** One gzip archive of two files, `report.json` and `meta.json`, and three requests: one `POST` to ask
the app for a signed storage URL, one `PUT` of the archive to that URL, and one `POST` to register the run. Only the OIDC
token (to the app, never to storage) and these two files leave the job. `report.json` is the report with every string
redacted by the [secret shapes](checks/secrets.md), every message and signal text cut to 2048 bytes, and the
test-integrity excerpts (`base` and `head`) dropped. `meta.json` is the run metadata ([`schema/upload-meta.v1.json`](../schema/upload-meta.v1.json)).
On a pull request run (a `pull_request` run or a pr-number run) whose pull request names incidents with the
`Pharn-Incident: <id>` commit trailer or a `pharn/incident-<id>` label, `meta.json` and the report's `meta` carry them
as `fixes`: at most 10 distinct ids of the form `^[A-Za-z0-9_-]{1,64}$`, sorted (label ids kept first). The key is absent when the pull
request names none, and a push run never sets it. The ids are a claim that links the run to an incident, not proof
([Incidents a pull request fixes](output.md#incidents-a-pull-request-fixes)); they are not sent in the two `POST`
bodies.
`report.json` includes the paths of the changed files and the positions of their added lines, as numbers (the
`changes` object of [Report v2](output.md#changed-files); what such a number can and cannot be tied to is in
[Changed lines](LIMITS.md#changed-lines)); it is left out of the uploaded copy when that is what makes the report fit
the limit below.
Never file contents, the text of a diff, coverage files or logs. With [`junit-paths`](checks/flaky-tests.md) the archive
also holds `junit/results.xml`, a minimal JUnit document rebuilt from the parsed test cases (names, status, time, and
failure messages redacted and cut to 2048 bytes), never the runner's own file or its output; the org's
`settings.uploadJunit: false` leaves it out. The archive is limited to 5 MiB of `report.json`, 25 MiB of
`junit/results.xml` and the size the app names. A `report.json` over 5 MiB that has a `changes` list is built a second
time without it and, when that fits, uploaded that way; the uploaded report and the job's report then carry one
`UPLOAD_CHANGES_OMITTED` info message, and the job's `report.json` keeps the list. A report that is still too large (or
has no list) is not uploaded and adds one `UPLOAD_TOO_LARGE` warning (the check ran in full).

**What the job sees.** The signed URL and the token are masked and never logged. An upload that succeeds sets the
`run-url` output and logs one line without a URL. The App's answer to `POST /api/v1/runs` says whether it commented:
only when its `commentUrl` is an `https` URL of at most 2,048 characters (the App posted or edited its comment before
answering) does `pharn-guard` post no comment of its own, and a comment an earlier run of the same workflow and job left
is updated to one line that points to the run on pharn.dev, so the pull request never shows that run's verdict beside
the App's comment. When `commentUrl` is `null`, missing (an older app) or anything else, `pharn-guard` posts or updates
its own comment exactly as a run without an upload does, so a missing App comment no longer leaves the pull request
without one (if GitHub refuses that comment too, the run logs one warning, as without an upload). The
value is only checked, never written to the log, the report, the comment or an output. With `comment: false` nothing
is posted either way. The job summary
and `report.json` still carry the report. An upload fails open: whatever goes wrong (a timeout, a non-2xx answer, an
unexpected answer, an exception) ends in one warning that names a reason, never fails the check and never changes its
verdict, except that `UPLOAD_TOO_LARGE` can turn a pass into a warn. The whole upload ends within 90 s of its start:
each request and the `PUT` is cut off at the time left, and running out is one more failed upload (a reason ending
in `:deadline`).

**When nothing is uploaded.** With `upload: never`, without `id-token: write` (a fork pull request never gets it), when
the OIDC token request fails or times out, or on a `pull_request_target` run (its default checkout is the base branch,
which Pharn Guard refuses to measure), nothing is sent and the report says `meta.upload.status: skipped`. A failed token
request is one info line in the job log and never a message or a verdict change: the upload never fails the check. A report without a `meta` block (no run metadata)
is never sent and carries no upload status. When the app answers the policy request or the upload with `404`
(the organization has not installed the Pharn GitHub App for the repository), the PR comment and the job summary
end with a one-line hint to install it, once, and nothing else changes.

What this does not cover is in [`docs/LIMITS.md`](LIMITS.md), and the trust boundaries are in
[`docs/THREAT-MODEL.md`](THREAT-MODEL.md). The app comments as `pharn[bot]`; for one upload the
Action's verdict and the App's never both appear: the Action posts no verdict only when the App says it commented, and
then an earlier Action comment stays only as the one-line pointer to the run.
