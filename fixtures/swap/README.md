# Swap check fixtures (CORE-786)

- `junit/vitest-head.xml`, `junit/vitest-base.xml`: what vitest 5.1.2 (`vitest run --globals --reporter=junit`) wrote
  for one test file run against the fixed sources (head) and the old sources (base). On the base: a failed assertion
  (`adds`), an exception raised in `src/calc.ts` (`parses the empty text as zero`), an exception in the test file itself
  (`looks a key up`), a missing export (`uses an export the change adds`), a fixture the change adds (`reads a fixture
  the change adds`, ENOENT), a per-test timeout (`answers in time`), a test that passes on both sides (`parses a
  number`), and a file that cannot load because it imports a module the change adds (`test/missing.test.ts`). The
  machine paths are replaced with `/repo`, the host name and the timestamps with fixed values.
- `junit/pytest-head.xml`, `junit/pytest-base.xml`: the same, written by pytest 9.0.2 (`--junitxml`,
  `--continue-on-collection-errors`, `PYTHONPATH=src`). On the base: a failed assertion, a `ValueError` raised in
  `src/calc/__init__.py`, a `TypeError` in the test file, a missing attribute, a missing keyword parameter, a missing
  fixture file (`FileNotFoundError`) and a collection error (`tests.test_missing`). Paths are replaced with `/repo`,
  `/venv` and `/python3.13`.
- `junit/pytest-timeout-base.xml`, `junit/pytest-timeout-head.xml`: **hand-written**, not captured. pytest has no
  per-test timeout of its own; the failure follows the message pytest-timeout raises through `pytest.fail`
  (`Failed: Timeout (>…s) from pytest-timeout.`), which was not installed where the other files were made.
- `junit/vitest-library-base.xml`, `junit/pytest-library-base.xml`: **hand-written** from the shapes above (review of
  PR #409). An exception raised inside an installed package that the base tree links in from the head checkout, so its
  frame carries the head's path (`/head/node_modules/.pnpm/...`, `/head/.venv/lib/python3.13/site-packages/...`): once
  below a source frame (`src/calc.ts`, `src/calc/__init__.py`), once below the test file only; and (vitest) an
  exception whose innermost frame is the head's own source (`/head/src/calc.ts`).
- `changes/*.raw`: `git diff --raw -z -M --no-abbrev` output with each NUL written as a newline (the tests turn the
  newlines back into NULs). The object ids are placeholders.
- `reports/*.json`: swap report files for `parseSwapReport` and `pharn-guard check --swap-report`.
