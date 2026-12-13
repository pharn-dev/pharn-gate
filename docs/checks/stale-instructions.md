# Stale agent instructions

Agents follow their instruction files literally, so an instruction that names a script, path or file the repository no
longer has produces a confidently wrong PR. pharn-gate checks the agent instruction files the inventory finds (the
instruction kinds: `CLAUDE.md`, `AGENTS.md`, `GEMINI.md`, `.cursor/rules`, `.claude/rules`,
`.github/copilot-instructions.md`, `CONVENTIONS.md` and the others in [the table](../how-it-works.md#what-pharn-gate-is); at most 50 files):

- **SI01** (`warn`): a command in an inline code span or a shell block whose script is not in the root `package.json`
  (`npm run x`, `pnpm x`, `pnpm run x`, `yarn x`, `yarn run x`, `bun run x`) or whose target is not in the root
  `Makefile` (`make x`). pnpm's and yarn's own commands (`install`, `test`, `add`, `exec`, `dlx`, ...) and the binaries
  of the dependencies (`pnpm vitest`) are not scripts. Only the instruction files that apply to the whole repository
  are compared, and only when the root manifest exists and can be read.
- **SI02** (`warn`): a path in an inline code span (a token with a `/` or a known file extension) that is not a tracked
  file or directory, from the root or from the file's directory, or as the end of a tracked path (`src/check.ts`
  matches `packages/core/src/check.ts`).
- **SI03** (`warn`): a file the instructions tell the agent to read that is not tracked: a relative Markdown link
  `[text](path)` and a Claude-style `@path` import.
- **Hook commands** (SI01 and SI02, since the release after 0.13.0): the command hooks (`type: "command"`) of the agent
  settings files the org-policy settings model reads, `.claude/settings.json` and `.claude/settings.local.json` at the
  root or nested (at most 50 files), in the shell form (`command`) and the exec form (`command` plus `args`). A hook
  that runs `npm run x`, `pnpm x`, `pnpm run x`, `yarn x`, `yarn run x`, `bun run x` or `make x` whose script or target
  is missing is SI01, by the rules above; only the root settings files are compared with the root manifests. A hook
  that runs or passes a repository file that is not tracked is SI02: a word anchored on `${CLAUDE_PROJECT_DIR}` (also
  `"${CLAUDE_PROJECT_DIR}"` and `$CLAUDE_PROJECT_DIR`) or on `./`, or a word with a known file extension, read from the
  project directory (the repository root for a root settings file; for a nested one, its own directory or the root).
  The finding names the settings file and the line of the `command` string, or of the `args` element in the exec form.
  A shell-form command is read only when it is one plain command: a pipe, `&&`, `||`, `;`, a subshell, a redirect, a
  glob, a backtick, a backslash, a comment or any other `$VAR` makes it name nothing, and so does a bare binary on the
  `PATH`, an absolute or `~` path, and the arguments of `touch`, `mkdir`, `rm`, `cp`, `mv`, `ln`, `tee`, `echo` and
  `printf`. No org policy is needed, and P06 still counts a stale hook as present. `npm run x` is compared with the
  scripts alone, in hooks and instruction files alike: npm runs no binary through `run`. `npm run x --if-present` is
  not compared, since npm then exits 0 when there is no `x` script.
- **SI04**: not emitted since the release after v0.11.0. It reported an instruction file whose last commit was more
  than 90 days older than HEAD's commit while the change edited a file it named; it needed the history, so on the
  default shallow checkout it was silent, and it cost a `git log` call per file. The `SETUP_STALE_SI04` code stays in
  the schema, so an older report that holds it still validates.

**Diff-aware.** A finding is reported only when the change touches the instruction or settings file itself, or deletes
or renames the path or file an instruction or hook names, or removes the `package.json` script or `Makefile` target it
names. Otherwise
the section stays empty, so the same repo-wide notes do not repeat on every pull request. Without a diff nothing is
checked. The findings are in the report's `setupHealth.stale` (the instruction or settings file, the line, the kind,
the signal id and the command or path when it is made of repo-path characters only), one `SETUP_STALE_<ID>` message
per signal names up to 5 locations, and the comment lists them, hook commands included, under **📄 Instructions**. A
`warn` never fails the check.

**What is read.** This is a read of the Markdown instruction files: their committed text at `HEAD` (`git cat-file`,
never the working tree, never a file a symlink points to; 50 files, 256 KiB each), the root `package.json` and
`Makefile` at `HEAD` (and at the merge base when the change edits them). No commit time is read. Only inline code spans, shell-fenced blocks, link targets and `@` imports are read;
prose, other fenced blocks (examples), indented code, HTML comments, frontmatter and lines or sections with words
such as `not`, `never`, `deprecated`, `removed` or `example` are not. URLs, globs, `<placeholders>`, `$VARS`, `~/`
and absolute paths, `node_modules` and build output, flags, versions, scoped package names and `.env` or `.local`
files are never read as paths. The agent settings files are read the same way, in a read of their own: their committed
text at `HEAD` (50 files, 512 KiB each), and only when the change touches a settings file or the root `package.json`
or `Makefile`, or deletes or renames a file (otherwise no hook can be reported, so none is read), through the
depth-checked JSON reader of the org-policy settings rules; only
the `type`, `command` and `args` of each handler under `hooks` are read, never `env`, a permission rule or any other
key, and the inventory still reads no agent setup file. Nothing read leaves the job except the paths, line numbers and
the command or path the report names. The Action reads the files only when the diff came from the local checkout. What the check misses is in
[docs/LIMITS.md](../LIMITS.md#stale-agent-instructions).
