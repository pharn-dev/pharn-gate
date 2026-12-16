Fixtures for the level of CONFIG_CHANGED_IN_DIFF (CORE-415), read by packages/core/test/config-change-fixtures.test.ts.

config/base.yml is the Pharn Guard config at the merge base (config C). The other files in config/ are the copy the
change leaves: threshold-raised, exclusion-removed and mode-block only tighten it (the message is a note, `info`);
threshold-lowered loosens it (the message stays a warning).

workflow/w.yml is the workflow .github/workflows/ci.yml at the merge base (workflow W). The other files in workflow/
are the copy the change leaves: w-node-24 and w-coverage are edits outside the guarded places (`info`); w-threshold-10,
w-contents-write, w-push-trigger and w-coverage-exclude edit a guarded place (`warn`). w-coverage-overwrite (a step added
to the test job that writes the coverage file before the pharn-guard step), w-checkout-ref (a checkout `ref:` in the test
job) and w-setup-owner (`actions/setup-node` swapped for `someone/setup-node`) change what the test job runs (`warn`):
in a job that runs tests only a setup action's `with:` values or ref may change.

Every edit is one contiguous block against its base file, so the test builds the diff of a pair in git's
`--unified=0` form (one hunk, no context lines). coverage.info is the one lcov record of src/a.ts; files.txt lists the
tracked files.
