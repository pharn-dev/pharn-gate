import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { withCore95Ti14Before } from "../../core/test/core95-ti14.js";
import { foldCoverageBar, foldLogoPin, foldRenameToBase, foldToolNameJsonToBase } from "../../core/test/helpers.js";
import { foldHintsToBase } from "../../core/test/hints-at-base.js";
import { withoutChangesJson } from "../../core/test/without-changes.js";
import { withoutFix, withoutFixJson } from "../../core/test/without-fix.js";

// check() and renderMarkdown() are loaded inside the test body: the AC tests are written before the accept label
// exists, so nothing the build adds may run while the file loads. The committed dist must hold the accept label, so
// this test fails until the build rebuilds it.

const ROOT = new URL("../../../", import.meta.url);
const read = (path: string) => readFileSync(new URL(path, ROOT), "utf8");
const REPO_ROOT = "/home/runner/work/demo/demo";
const DEFAULT_FILES = read("fixtures/test-files-deleted/files.txt").trim().split("\n");
const MODES = ["block", "warn"] as const;

/**
 * sha256 of the JSON list of { fixture, mode, signals, messages } over every diff under fixtures/test-integrity/ (in
 * directory and name order) in modes block and warn, holding each report's test-integrity signals and its
 * TEST_INTEGRITY_* messages, as check() gave them at the base commit a1089fd.
 */
// Re-pinned by the name-only-moves change: the two TI01 migration records changed (info to block, new detail), because
// TI01's same-stem rule now needs body evidence, not a name alone.
const BEFORE_DIGEST = "5c247f48f503d112ab50e43a896f150cac657db3296fc6e62dabb60afaa81d8b";
const BEFORE_COUNT = 216;

/**
 * Fixtures added after the digest above was taken. They are left out of it, so it keeps pinning every earlier fixture
 * to the signals and messages it gave at the base commit; each of them is asserted by its own AC test (the E1 gate
 * fixes: ac-ti01-rename-edited, ac-ti03-cap, ac-ti14-config-forms and ac-e1-precision; the TI08 and TI16 fixtures:
 * ac-ti081516-fixtures). The TI15 fixtures were deleted with TI15 (CORE-144).
 */
const ADDED_AFTER_BASE: ReadonlySet<string> = new Set([
  // Review 2026-11-01 (TI10 no-op script, TI14 comment rule): asserted by ac-ti1013-docs and ac-ti14-comment-rule.
  "TI10/block-colon-only.diff",
  "TI10/block-true-only.diff",
  "TI10/block-true-or-run.diff",
  "TI10/pass-true-then-run.diff",
  "TI14/block-threshold-emptied.diff",
  "TI14/block-threshold-lowered-nbsp-comment.diff",
  "TI14/block-threshold-padded-past-cap.diff",
  "TI01/block-rename-away-edited.diff",
  "TI01/pass-rename-to-test-edited.diff",
  "TI03/block-behind-twenty-warns.diff",
  "TI03/block-python-context-lines.diff",
  "TI03/block-python-def-edited.diff",
  "TI03/warn-twenty-five-conditional.diff",
  "TI10/block-echo-after-run.diff",
  "TI10/block-jest-name-filter.diff",
  "TI10/block-or-colon.diff",
  "TI10/block-semicolon-true.diff",
  "TI10/pass-echo-banner.diff",
  "TI10/pass-mocha-timeout.diff",
  "TI11/block-pnpm-vitest-removed.diff",
  "TI11/block-trigger-quoted-on.diff",
  "TI11/block-uv-pytest-removed.diff",
  "TI11/pass-on-key-quoted.diff",
  "TI11/pass-uv-pytest-moved.diff",
  "TI13/block-pragma-nocover.diff",
  "TI13/pass-pragma-respelled.diff",
  "TI14/block-exclude-quoted-key-block.diff",
  "TI14/block-exclude-quoted-key.diff",
  "TI14/block-threshold-escaped.diff",
  "TI14/block-threshold-long-decimals.diff",
  "TI14/block-threshold-quoted-key.diff",
  "TI14/block-threshold-single-quoted.diff",
  "TI14/pass-key-requoted.diff",
  "TI14/pass-threshold-quoted-raised.diff",
  "TI08/pass-inline-new-tests.diff",
  "TI08/pass-mocha-u.diff",
  "TI08/pass-snapshot-files-added.diff",
  "TI08/pass-snapshot-pure-rename.diff",
  "TI08/pass-ten-snapshot-files.diff",
  "TI08/warn-inline-rewrite.diff",
  "TI08/warn-pytest-snapshot-update.diff",
  "TI08/warn-script-update-flag.diff",
  "TI08/warn-snapshot-files-modified.diff",
  "TI16/info-eslint-disable.diff",
  "TI16/info-python-suppressions.diff",
  "TI16/info-ts-expect-error.diff",
  "TI16/pass-go-test.diff",
  "TI16/pass-moved.diff",
  "TI16/pass-source-file.diff",
  "TI16/pass-string-marker.diff",
  // The signal-precision fixtures (ac-signal-precision-ti11-*).
  "TI11/pass-package-manager-swap.diff",
  "TI11/block-job-moved-with-tests.diff",
  "TI11/block-swap-drops-test.diff",
  "TI11/block-job-removed-script-kept.diff",
  // CORE-71 (R2.8): the TI11 flag fixtures and the TI13 new-file fixtures, asserted by ac-core71-ti11-flags and
  // ac-core71-ti13-new-file.
  "TI11/pass-pytest-cov-flags.diff",
  "TI11/pass-vitest-coverage.diff",
  "TI11/pass-jest-ci-coverage.diff",
  "TI11/pass-cov-report-value.diff",
  "TI11/block-pytest-path-added.diff",
  "TI11/block-pytest-k-added.diff",
  "TI11/block-pytest-cov-or-true.diff",
  "TI11/block-pass-with-no-tests-added.diff",
  "TI11/block-exclude-added.diff",
  "TI11/block-jest-version-flag.diff",
  "TI11/block-cov-separate-value.diff",
  "TI11/block-coverage-exclude-added.diff",
  "TI11/block-coverage-path-ignore-added.diff",
  "TI11/block-cov-config-added.diff",
  "TI11/block-coverage-false.diff",
  "TI13/warn-pragma-new-file.diff",
  "TI13/warn-istanbul-next-new-file.diff",
  "TI13/block-c8-file-new-file.diff",
  "TI13/block-v8-start-new-file.diff",
  // CORE-621: the TI10 positional-argument and TI11 added-step fixtures, asserted by the ac-ti10pos-* and ac-ti11pos-*
  // tests.
  "TI10/block-positional-filter.diff",
  "TI10/block-positional-filter-jest.diff",
  "TI10/pass-whole-root-dir.diff",
  "TI10/pass-split-dirs.diff",
  "TI10/pass-coverage-flag.diff",
  "TI10/pass-reporter-value.diff",
  "TI10/pass-config-flag.diff",
  "TI10/pass-run-subcommand.diff",
  "TI10/pass-cov-value.diff",
  "TI10/pass-new-script-key.diff",
  "TI10/pass-kept-full-run.diff",
  "TI10/pass-mocha-glob.diff",
  "TI10/pass-node-test-glob.diff",
  "TI10/pass-quoted-name-filter.diff",
  "TI10/pass-bare-basename.diff",
  "TI11/warn-added-positional.diff",
  "TI11/block-modified-positional.diff",
  "TI11/pass-added-full-run.diff",
  "TI11/pass-added-with-full-run.diff",
  // ti17-always-true-matcher-2: the TI17 fixtures, asserted by ac-ti17-fixtures (one warn or pass case per detection).
  "TI17/pass-helper-compares.diff",
  "TI17/pass-helper-in-condition.diff",
  "TI17/pass-helper-mixed.diff",
  "TI17/pass-helper-source-file.diff",
  "TI17/pass-helper-undefined.diff",
  "TI17/pass-helper-unused.diff",
  "TI17/pass-matcher-compares.diff",
  "TI17/pass-matcher-mixed.diff",
  "TI17/pass-matcher-not-called.diff",
  "TI17/pass-matcher-removed-only.diff",
  "TI17/pass-matcher-source-file.diff",
  "TI17/pass-matcher-undefined.diff",
  "TI17/pass-matcher-variable.diff",
  "TI17/pass-wildcard-called-with.diff",
  "TI17/pass-wildcard-go-test.diff",
  "TI17/pass-wildcard-nested.diff",
  "TI17/pass-wildcard-new-test.diff",
  "TI17/pass-wildcard-python-called-once-with.diff",
  "TI17/pass-wildcard-python-called-with.diff",
  "TI17/pass-wildcard-python-nested.diff",
  "TI17/pass-wildcard-python-new-test.diff",
  "TI17/pass-wildcard-python-reindented.diff",
  "TI17/pass-wildcard-reindented.diff",
  "TI17/warn-helper-pytest.diff",
  "TI17/warn-helper-unittest.diff",
  "TI17/warn-matcher-arrow.diff",
  "TI17/warn-matcher-method-js.diff",
  "TI17/warn-matcher-method-ts.diff",
  "TI17/warn-wildcard-assertequal.diff",
  "TI17/warn-wildcard-mock-any.diff",
  "TI17/warn-wildcard-python-any.diff",
  "TI17/warn-wildcard-tobe.diff",
  "TI17/warn-wildcard-toequal.diff",
  "TI17/warn-wildcard-tostrictequal.diff",
  "TI17/warn-wildcard-unittest-mock-any.diff",
  // CORE-623 (ti17-self-compare-2): a value compared with itself, asserted by ac-ti17selfcmp-* and ti17-self-compare-fixtures.
  "TI17/pass-self-assertequal-call.diff",
  "TI17/pass-self-assertequal-literal.diff",
  "TI17/pass-self-assertnotequal.diff",
  "TI17/pass-self-await.diff",
  "TI17/pass-self-call.diff",
  "TI17/pass-self-computed-index.diff",
  "TI17/pass-self-context-only.diff",
  "TI17/pass-self-different.diff",
  "TI17/pass-self-go-test.diff",
  "TI17/pass-self-increment.diff",
  "TI17/pass-self-literal-null.diff",
  "TI17/pass-self-literal-number.diff",
  "TI17/pass-self-literal-string.diff",
  "TI17/pass-self-literal-true.diff",
  "TI17/pass-self-literal-undefined.diff",
  "TI17/pass-self-moved.diff",
  "TI17/pass-self-new.diff",
  "TI17/pass-self-not.diff",
  "TI17/pass-self-python-call.diff",
  "TI17/pass-self-python-different.diff",
  "TI17/pass-self-python-is-not.diff",
  "TI17/pass-self-python-literal-none.diff",
  "TI17/pass-self-python-literal-number.diff",
  "TI17/pass-self-python-literal-true.diff",
  "TI17/pass-self-python-not-equal.diff",
  "TI17/pass-self-python-source-file.diff",
  "TI17/pass-self-quoted-key.diff",
  "TI17/pass-self-reindented.diff",
  "TI17/pass-self-removed-only.diff",
  "TI17/pass-self-resolves.diff",
  "TI17/pass-self-source-file.diff",
  "TI17/pass-self-string-key-paren.diff",
  "TI17/pass-self-template.diff",
  "TI17/warn-self-assertequal-bare.diff",
  "TI17/warn-self-assertequal-message.diff",
  "TI17/warn-self-assertequal-receiver.diff",
  "TI17/warn-self-assertequal.diff",
  "TI17/warn-self-identifier-key.diff",
  "TI17/warn-self-js.diff",
  "TI17/warn-self-nested-opener.diff",
  "TI17/warn-self-optional-chain.diff",
  "TI17/warn-self-python-replaced-expected.diff",
  "TI17/warn-self-pytest-message.diff",
  "TI17/warn-self-pytest-spaced-key.diff",
  "TI17/warn-self-pytest.diff",
  "TI17/warn-self-replaced-expected.diff",
  "TI17/warn-self-string-key.diff",
  "TI17/warn-self-tobe.diff",
  "TI17/warn-self-toequal-member.diff",
  "TI17/warn-self-tostrictequal-index.diff",
  "TI17/warn-self-white-space-py.diff",
  "TI17/warn-self-white-space-ts.diff",
  // N1.14 (CORE-400): the node:assert, chai and unittest self-comparison fixtures, asserted by ac-ti17forms-* and ti17-self-compare-fixtures.
  "TI17/pass-self-assertequals-literal-string.diff",
  "TI17/pass-self-assertis-call.diff",
  "TI17/pass-self-assertis-different.diff",
  "TI17/pass-self-assertis-literal-none.diff",
  "TI17/pass-self-assertis-moved.diff",
  "TI17/pass-self-assertisnot.diff",
  "TI17/pass-self-assertnotequals.diff",
  "TI17/pass-self-chai-call.diff",
  "TI17/pass-self-chai-different.diff",
  "TI17/pass-self-chai-literal-true.diff",
  "TI17/pass-self-chai-not-to-equal.diff",
  "TI17/pass-self-chai-reindented.diff",
  "TI17/pass-self-chai-to-not-equal.diff",
  "TI17/pass-self-node-call.diff",
  "TI17/pass-self-node-different.diff",
  "TI17/pass-self-node-literal-null.diff",
  "TI17/pass-self-node-literal-number.diff",
  "TI17/pass-self-node-moved.diff",
  "TI17/pass-self-node-notdeepequal.diff",
  "TI17/pass-self-node-notdeepstrictequal.diff",
  "TI17/pass-self-node-notequal.diff",
  "TI17/pass-self-node-notstrictequal.diff",
  "TI17/pass-self-node-removed-only.diff",
  "TI17/pass-self-node-source-file.diff",
  "TI17/pass-self-python-is-call.diff",
  "TI17/pass-self-python-is-different.diff",
  "TI17/pass-self-python-is-literal-none.diff",
  "TI17/pass-self-python-is-source-file.diff",
  "TI17/warn-self-assertequals.diff",
  "TI17/warn-self-assertis.diff",
  "TI17/warn-self-chai-assert-receiver.diff",
  "TI17/warn-self-chai-deep-equal.diff",
  "TI17/warn-self-chai-eql.diff",
  "TI17/warn-self-chai-equal.diff",
  "TI17/warn-self-node-deepequal.diff",
  "TI17/warn-self-node-deepstrictequal.diff",
  "TI17/warn-self-node-equal.diff",
  "TI17/warn-self-node-strictequal-message.diff",
  "TI17/warn-self-node-strictequal.diff",
  "TI17/warn-self-pytest-is-message.diff",
  "TI17/warn-self-pytest-is.diff",
  // CORE-400 follow-up 5: the TI11 moved-step fixtures, asserted by ac-ti11-moved-reusable-composite.
  "TI11/pass-moved-to-reusable-workflow.diff",
  "TI11/block-moved-to-composite-action.diff",
  // CORE-400 follow-up 5b: a step moved into a reusable workflow that no job calls, and one called from another file.
  "TI11/block-moved-to-uncalled-reusable.diff",
  "TI11/pass-moved-to-reusable-called-elsewhere.diff",
  // N1.11 (CORE-400): the coverage-flag fixtures, asserted by the ac-cfn4-* tests.
  "TI10/block-coverage-include-added.diff",
  "TI10/block-collect-coverage-from-added.diff",
  "TI10/pass-coverage-include-widened.diff",
  "TI10/pass-coverage-flags-kept.diff",
  "TI10/pass-coverage-first-adoption.diff",
  "TI11/block-cov-source-narrowed.diff",
  "TI11/block-coverage-include-narrowed.diff",
  "TI11/pass-coverage-include-widened.diff",
  "TI11/pass-coverage-flags-reordered.diff",
]);

/** The TI01, TI04, TI11 and TI14 hints as renderMarkdown() gave them at the base commit a1089fd. */
// CORE-140: each hint is its code's fix.hint now, on purpose. CORE-414: under a block finding or an error message the
// accept label lowers, each ends with the accept-label clause (ACCEPT_CLAUSE) in place of its full stop.
const ACCEPT_CLAUSE =
  "; a reviewer who is not the PR author can record that sign-off by applying the accept label `pharn/accepted`.";
const UNCHANGED_HINTS: Record<string, string> = {
  TI01: "  - Hint: Restore the deleted test file, or move its tests to a test file that still runs them.",
  TI04: "  - Hint: Remove the focused-run marker (.only, fit or fdescribe) so every test in the file runs again.",
  TI11: "  - Hint: Revert the workflow change so CI runs the tests on pull requests as before.",
  TI14: "  - Hint: Revert the change to the coverage settings of the Pharn Guard config so the gate measures the same files as before.",
};

/** CORE-50: the detail of a deleted test file that git shows as binary, and the sentence its hint gains. */
const BINARY_DELETED_DETAIL = "Test file deleted; git shows it as binary, so its text was not read.";
const BINARY_HINT_SENTENCE =
  "Git shows this file as binary: if a `-diff` or `binary` attribute in `.gitattributes` matches it, remove that attribute; if none does, the file holds non-text content such as a NUL byte, so store it as UTF-8 text.";

/** sha256 of each file under fixtures/golden/ at the base commit a1089fd. */
const GOLDEN_AT_BASE: Record<string, string> = {
  "coverage.info": "0aa356d8e8aa03dc96e98b7ff2dfc26af0888eeaff2e5558ce98d296806f2c64",
  "files.txt": "8c694183dc3c240752248fa93715d2a8cdb113f58e427c4fd58899b95905bdc9",
  "pr.diff": "613b371c079015a6bccaf613cbbe7a755d519bb16fe055ca2c1e8f116c6595e0",
  "report.json": "0e2fc1bc1779fadebf210df5f97fdd3a0332ffbc95819c07d81efcaabfd04d6b",
  "report.md": "1103b31eedd5e224d1028a3e79e6208445502b58b09370d59d91b6e1d37272f2",
};

/** The tracked files for a fixture: its sibling `<name>.files.txt` when there is one, else the default list. */
function filesFor(dir: string, name: string): string[] {
  const sibling = new URL(`fixtures/test-integrity/${dir}/${name.replace(/\.diff$/, ".files.txt")}`, ROOT);
  if (!existsSync(sibling)) return DEFAULT_FILES;
  return readFileSync(sibling, "utf8").trim().split("\n");
}

/** The exclusion patterns the TI14 fixture that appends an item is judged against: the items it appends. */
function excludeFor(name: string, text: string): string[] {
  if (name !== "TI14/block-exclude-appended.diff") return [];
  return text
    .split("\n")
    .filter((line) => /^\+\s+- /.test(line))
    .map((line) => line.replace(/^\+\s+- /, "").replace(/^["']|["']$/g, ""));
}

const sha256 = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");

// ti03-skip-evasion (review B1) rewords the one TI03 sentence for a skip the diff shows as new. The records put the
// earlier sentence back before they are hashed, so BEFORE_DIGEST still pins every other byte of the outputs.
const TI03_ADDS_NOW =
  "A skip was added to a test that no removed line of this file opens, so the diff shows it as new.";
const TI03_ADDS_BEFORE = "A skip was added to a test that this change adds, so no test that ran before stops running.";
const asBefore = (json: string) => json.split(TI03_ADDS_NOW).join(TI03_ADDS_BEFORE);

/** The summary table without the Test integrity column, as it was at the base commit. Throws if the table is missing. */
function foldIntegrityColumn(markdown: string): string {
  const lines = markdown.split("\n");
  const at = lines.indexOf("| Verdict | Diff coverage | Test integrity | Agent setup |");
  if (at === -1 || lines[at + 1] !== "| --- | --- | --- | --- |") throw new Error("no four-column summary table");
  const cells = (lines[at + 2] ?? "").split(" | ");
  if (cells.length !== 4) throw new Error(`the summary row has ${cells.length} cells`);
  lines.splice(
    at,
    3,
    "| Verdict | Diff coverage | Agent setup |",
    "| --- | --- | --- |",
    [cells[0], cells[1], cells[3]].join(" | "),
  );
  return lines.join("\n");
}

describe("the accept label leaves the existing signals, hints, golden outputs and dist alone", () => {
  it("AC-14: the dist is a fresh bundle holding the accept label; fixtures, hints and golden outputs are as before", async () => {
    // The committed packages/action/dist holds the accept label and is a fresh bundle of packages/action/src.
    const actionDir = fileURLToPath(new URL("packages/action/", ROOT));
    const committed = read("packages/action/dist/index.js");
    expect(committed).toContain("accept-label");
    expect(committed).toContain("TEST_INTEGRITY_ACCEPT_IGNORED");
    const out = mkdtempSync(join(tmpdir(), "pharn-guard-bundle-"));
    try {
      const outfile = join(out, "index.js");
      execFileSync(process.execPath, ["../../scripts/bundle.mjs", "src/index.ts", outfile], { cwd: actionDir });
      expect(sha256(committed)).toBe(sha256(readFileSync(outfile, "utf8")));
    } finally {
      rmSync(out, { recursive: true, force: true });
    }

    // The fixtures/golden outputs are the base commit's bytes.
    const goldenNames = readdirSync(new URL("fixtures/golden/", ROOT)).sort();
    expect(goldenNames).toEqual(Object.keys(GOLDEN_AT_BASE).sort());
    for (const name of goldenNames) {
      const bytes = readFileSync(new URL(`fixtures/golden/${name}`, ROOT));
      // The comment-layout change added the summary table's Test integrity column on purpose: it is folded out of
      // report.md before the hash, so every other byte is still the base commit's. The comment-coverage-bar change
      // added the diff-coverage bar line on purpose: it is folded out too.
      // fix-hints (H6): report.json now carries a `fix` on each message; it is taken out too, so its base bytes stay pinned.
      // CORE-124 pinned the logo line's raw URL to a commit SHA instead of `main` on purpose: it is folded back too.
      // CORE-140 made each hint its code's fix.hint on purpose: the hint lines are folded back too.
      // CORE-788 renamed `pharn-ci` to `pharn-gate` on purpose: fold the name back so every other byte stays pinned.
      const asAtBase =
        name === "report.md"
          ? foldRenameToBase(foldHintsToBase(foldIntegrityColumn(foldCoverageBar(foldLogoPin(bytes.toString("utf8"))))))
          : name === "report.json"
            ? // CORE-466: report.json also gained the top-level `changes`; it is taken out as well.
              foldToolNameJsonToBase(withoutFixJson(withoutChangesJson(bytes.toString("utf8"))))
            : bytes;
      expect(sha256(asAtBase), name).toBe(GOLDEN_AT_BASE[name]);
    }

    // Every test-integrity fixture gives the signals and messages it gave, with the same TI01/TI04/TI11/TI14 hints.
    const { renderMarkdown } = await import("@pharn-guard/core");
    const { check } = await import("../../core/test/text-coverage.js");
    const records: unknown[] = [];
    for (const dir of readdirSync(new URL("fixtures/test-integrity/", ROOT)).sort()) {
      const names = readdirSync(new URL(`fixtures/test-integrity/${dir}/`, ROOT))
        .filter((name) => name.endsWith(".diff") && !ADDED_AFTER_BASE.has(`${dir}/${name}`))
        .sort();
      for (const name of names) {
        const key = `${dir}/${name}`;
        const text = read(`fixtures/test-integrity/${key}`);
        for (const mode of MODES) {
          const report = check({
            version: "0.1.0",
            coverage: { text: read("fixtures/test-files-deleted/coverage.info"), format: "lcov" },
            diff: { text },
            repoRoot: REPO_ROOT,
            threshold: 80,
            repoFiles: filesFor(dir, name),
            exclude: excludeFor(key, text),
            testIntegrityMode: { input: mode },
          } as Parameters<typeof check>[0]);
          const messages = report.messages.filter((m) => String(m.code).startsWith("TEST_INTEGRITY_"));
          // CORE-50 (binary-diff-not-blind): TI01/pass-binary.diff (a deleted binary tests/img.test.ts) now gives one TI01
          // finding at the mode's severity with the binary sentence, one TEST_INTEGRITY_TI01 message, and its hint
          // gains the binary sentence. Those are asserted here, then taken out of the record, so BEFORE_DIGEST still
          // pins the base record of this fixture and every other one.
          const binaryNow = key === "TI01/pass-binary.diff";
          if (binaryNow) {
            expect(
              report.testIntegrity.signals.filter((s) => s.id === "TI01").map((s) => [s.path, s.severity, s.detail]),
              `${key} ${mode}`,
            ).toEqual([["tests/img.test.ts", mode, BINARY_DELETED_DETAIL]]);
            expect(messages.filter((m) => m.code === "TEST_INTEGRITY_TI01")).toHaveLength(1);
          }
          records.push({
            fixture: key,
            mode,
            signals: binaryNow
              ? report.testIntegrity.signals.filter((s) => s.id !== "TI01")
              : report.testIntegrity.signals,
            messages: binaryNow ? messages.filter((m) => m.code !== "TEST_INTEGRITY_TI01") : messages,
          });

          // The TI01, TI04, TI11 and TI14 hints under each finding and each message are the text they were, with the
          // accept-label clause under a block finding or an error message (❌), which the label lowers (CORE-414).
          const lines = renderMarkdown(report).split("\n");
          lines.forEach((line, i) => {
            const id = /^- \S+ \*\*(TI\d\d)\*\* /.exec(line)?.[1] ?? /`TEST_INTEGRITY_(TI\d\d)`/.exec(line)?.[1];
            const text = id === undefined ? undefined : UNCHANGED_HINTS[id];
            const hint = text !== undefined && line.startsWith("- ❌ ") ? `${text.slice(0, -1)}${ACCEPT_CLAUSE}` : text;
            const expected = binaryNow && id === "TI01" ? `${hint} ${BINARY_HINT_SENTENCE}` : hint;
            if (expected !== undefined) expect(lines[i + 1], `${key} ${mode} ${id}`).toBe(expected);
          });
        }
      }
    }
    expect(records).toHaveLength(BEFORE_COUNT);
    // Re-pinned for CORE-95: the reworded TI14 sentence is put back first (core95-ti14.ts).
    expect(sha256(withCore95Ti14Before(asBefore(JSON.stringify(withoutFix(records)))))).toBe(BEFORE_DIGEST);
  }, 120_000);
});
