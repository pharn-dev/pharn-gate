# CLI

## Run it on your repository

```bash
npx vitest run --coverage --coverage.reporter=lcov
npx pharn-guard@<version> check --coverage coverage/lcov.info --threshold 80
```

`<version>` is a version published to npm (from the first release published to npm as `pharn-guard`, 0.15.0; the npm
package is `pharn-guard`). The CLI needs Node 24 or later. `npx` fetches the package from the npm registry, which is
npm's request, not the CLI's: the CLI itself makes no network call. `npm audit signatures` checks only the packages
installed in the project it runs in, so to verify a copy, install the same version in a project
(`npm install --save-dev pharn-guard@<version>`) and run `npm audit signatures` there
([SECURITY.md](../SECURITY.md#security-surface)).

The `pharn-guard` package also installs the `pharn-gate` and `pharn-ci` commands until 1.0. Its help and messages name
the tool pharn-guard; the report's `tool.name` is still `pharn-gate` until pharn.dev accepts the new name (CORE-1223). The old npm packages `pharn-gate` (up to 0.14.0, CORE-1210) and `pharn-ci` (up
to 0.13.0) are deprecated, with their published versions left on npm. 0.14.1, released on GitHub only, is
[built from source](#build-from-source) at its tag.

## Build from source

```bash
pnpm install && pnpm build
node packages/cli/dist/index.js check --coverage coverage/lcov.info --threshold 80
```

## Usage

```text
pharn-guard check [--coverage <file|glob>]... [--coverage-format lcov|cobertura|auto] [--coverage-root <dir>]
               [--base <ref>] [--threshold <n>] [--format md|json] [--config <path>]
               [--exclude <glob>]... [--require-agent-setup] [--expect-agent-setup <tool>]...
               [--test-integrity block|warn|off] [--dependencies auto|lookup|never]
               [--dependency-allowed-host <host>]... [--policy-file <path>]
               [--no-policy] [--junit <file|glob>]... [--quarantine-file <path>] [-h|--help] [-v|--version]
pharn-guard test [--junit <file|glob>]... [--quarantine-file <path>] [--dry-run] -- <command> [args...]
```

- `--coverage <file|glob>` is repeatable. A glob (`*`, `**`, `?`) is relative to the current
  directory; entries in `coverage.file` are relative to the repo root. The files are merged with
  hits summed ([Coverage files and globs](config.md#coverage-files-and-globs) for the rules and limits).
  Without the flag and without `coverage.file`, the CLI auto-discovers the report from the repo
  root (the five paths in the [Quick start](quick-start.md)) and prints `coverage: <path>
  (auto-discovered)` on stderr; more than one kind found exits `2`. Workflows that rely on it are in
  [`examples/workflows/`](../examples/workflows/).
- `--coverage-root <dir>` is the directory that relative coverage paths start from, for a
  package-relative report in a monorepo (`SF:src/a.ts` with `--coverage-root packages/core` is
  `packages/core/src/a.ts`). The flag wins over `coverage.root`, which wins over none (the repo
  root). The value is repo-relative: no `..`, not absolute, not starting with `-`. Absolute
  coverage paths are never remapped ([`docs/LIMITS.md`](LIMITS.md), section 7).
- `--coverage-format` defaults to `coverage.format` from the config, then `auto`, which reads lcov
  or Cobertura XML from the start of the file. The chosen format is printed on stderr, for example
  `coverage: cobertura (auto-detected)`.
- `--base` defaults to `origin/main`; the diff is `git diff --unified=0 <base>...HEAD`. Without `--base`, when
  `origin/main` does not resolve, the CLI asks for `origin/master`, then `main`, then `master`, and takes the first that
  resolves in the local repository (it never fetches). It then prints `base: <ref> (origin/main not found)` on stderr.
  When none of the four resolves, the run exits `2` with a message that names `--base <branch>`. A `--base` you name
  never falls back: if it does not resolve, the run exits `2`. When the base taken is the commit `HEAD` is on (a local
  repository with no remote and `HEAD` on `main`), the run reports that there is no change to measure.
- `--threshold <n>` defaults to `coverage.threshold` from the config. When both are set the larger applies: the config
  may raise the flag, never lower it.
- `--exclude <glob>` leaves matching changed files out of diff coverage. Repeat it for several
  patterns; they are added to `coverage.exclude`, never replacing it
  ([Excluding files](config.md#excluding-files)).
- `--require-agent-setup` fails the check (exit `1`) when the repo has no agent setup files. Absent,
  `setup.require` from the config decides, then off. The flag cannot turn off a requirement the
  config turns on.
- `--expect-agent-setup <tool>` is repeatable and adds to `setup.expect`: a tool no setup file
  configures is listed in `agentSetup.missing` and reported as `AGENT_SETUP_EXPECTED_MISSING`, a
  warning, or an error with `--require-agent-setup`. Names come from the fixed tool list
  (`claude-code`, `cursor`, `copilot`, `codex`, `gemini`, ...); an unknown one exits `2`.
- `--test-integrity <mode>` sets the test-integrity mode (`block`, `warn` or `off`; default `warn`). The
  `test_integrity.mode` config key can only make it stricter than the flag; an invalid value exits `2`.
- `--dependencies <mode>` sets [dependency safety](checks/dependencies.md) (`auto`, `lookup` or `never`; default `auto`).
  The CLI makes no network call, so it runs D04 and D05 only and `lookup` runs as `auto`; an invalid value exits `2`.
- `--dependency-allowed-host <host>` is repeatable and names a registry host your team runs, so
  [D05](checks/dependencies.md) accepts its URLs besides the four public hosts. Each value is an exact host name matched
  case-insensitively: no scheme, path, port, user name or wildcard, at most 50 in all, and a URL on it still has to be
  `https` with no user name, password or port. A value that is not a host name exits `2` before any git call. An app
  policy's list replaces it, and the CLI never fetches a policy.
- `--policy-file <path>` applies an [org policy](policy.md) document, relative to the repo root, over the flags and
  the config. It can only tighten them; a path that is empty, absolute, outside the repo, through a symbolic link,
  missing, over 1 MiB or not a valid policy exits `2`. `--no-policy` applies none and is the same as no flag; giving
  both exits `2`. When the change edits the file, the CLI also reads it at the base commit and applies the stricter of
  the two copies, key by key ([Changing a `file:` policy](policy.md#org-policy)). The CLI never fetches a policy.
- `--junit <file|glob>` is repeatable and reads JUnit XML relative to the current directory into the report's `flaky`
  object and the Flaky section; `--quarantine-file <path>` names a JSON array of test ids treated as quarantined. A
  pattern outside the current directory, or a quarantine file that is missing, over 1 MiB or not such an array, exits
  `2`. `pharn-guard test` wraps a test command with the same two flags. It exits `0` for a failed command only when
  every failed test is quarantined and every matched JUnit file was written by this run: a file whose modification
  time and sha256 are both unchanged since before the command started is stale, and keeps the command's code, with
  one stderr line naming it. A quarantined failure next to an unrelated one keeps the command's code too. See
  [Flaky tests and JUnit results](checks/flaky-tests.md).
- `--format json` prints only the report to stdout, for agents and scripts.
- Exit codes: `0` pass or warn, `1` fail, `2` usage or runtime error.
