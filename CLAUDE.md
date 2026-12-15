@AGENTS.md

## Additional notes for Claude Code

- Run a single test file or test: `pnpm vitest run packages/core/test/lcov.test.ts` or `pnpm vitest run -t "name substring"`. Tests resolve `@pharn-guard/core` to source, so no build is needed first.
- Data flow: CLI and action gather inputs (parsed coverage, the diff parsed from local git or the compare API's diff text, `git ls-files`, config, and the repository sources through node-io `gatherSources()`) and call `check()` in `packages/core/src/check.ts`. It returns a Report v2 (`schema/report.v2.json`, `schemaVersion: 2` in `packages/core/src/report.ts`), and `render/markdown.ts` turns that into the PR comment or summary. A missing or empty coverage file, or an unavailable diff, yields a report with a `missing` reason instead of throwing.
- Coverage formats live in `packages/core/src/coverage/` (lcov, cobertura). `detect.ts` picks the format and `parseCoverageCounted()` parses it; adapters reach both through `readCoverageChunks()` in `src/chunkInputs.ts`. Add new formats there.
