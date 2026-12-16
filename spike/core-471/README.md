# CORE-471 spike material (not for merge)

The prototype is `packages/cli/src/swapCheck.ts` and the `--swap-*` and `--head-junit` flags in
`packages/cli/src/testCommand.ts`. The result and its design notes are `docs/spikes/swap-check.md` on `main`.

- `junit-vitest.xml`, `junit-pytest.xml`: what vitest 5.1.2 and pytest 9.0.2 write for a failed assertion, an exception
  in the test body, a missing named export or attribute, a missing module, a syntax error and (pytest) a fixture error.
  Machine paths are replaced with `/repo` and `/venv`.
- `replay.sh`: replays one commit as a pull request (head = the commit, base = its parent) in two-run or base-only mode.
- `click-batch.sh`, `pg-batch.sh`, `app-batch.sh`: the commits and variants the spike ran. Set `SPIKE_DIR` to a scratch
  directory that holds the clones, the venv and `pg-swap.mjs` (a copy of `packages/cli/dist/index.js` built here).
- `analyze.py`, `tables.py`: recompute each replay's result from the stored base cases and the head JUnit with the final
  rules (timeouts indeterminate, a missing fixture `cannot-run`), and print the tables of the doc.
