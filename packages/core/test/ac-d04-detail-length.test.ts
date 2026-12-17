import { describe, expect, it } from "vitest";
import { checkDependencies } from "../src/dependencies/check.js";
import { resolveDependencySettings } from "../src/dependencies/settings.js";
import { parseUnifiedDiff } from "../src/diff/unified.js";
import type { Report } from "../src/report.js";
import type { TestSources } from "../src/testSources.js";
import { dependencyCaseUnder, run } from "./dependencies-helpers.js";
import { withoutFix } from "./without-fix.js";

// CORE-1257: a D04 detail names the lockfile by its repo path. Under a deep directory the detail went past the 300
// characters schema/report.v2.json allows (`/dependencies/signals/<n>/detail`), so the report failed validation. The
// lockfile path in the detail is now shortened from its start to `…/` and its last whole directories, keeping the fixed
// words whole: the dropped start repeats the finding's own `path` (the manifest), which stays complete, and the kept end
// shows which directory holds the lockfile. The schema counts code points, so the bound does too.

/** The directory of the issue: `subproject/` 23 times, which made a 316-character detail. */
const DIR = `${"subproject/".repeat(22)}subproject`;

const brief = (report: Report) =>
  (report.dependencies?.signals ?? []).map((s) => [
    s.id,
    s.severity,
    s.path,
    s.line,
    s.name ?? null,
    s.version ?? null,
  ]);
const d04Messages = (report: Report) => withoutFix(report.messages.filter((m) => m.code === "DEPENDENCY_D04"));
const detailOf = (report: Report) => report.dependencies?.signals[0]?.detail ?? "";
const codePoints = (text: string) => [...text].length;

describe("CORE-1257: D04 details under a long directory path stay within 300 characters", () => {
  it("AC-1: an unchanged lockfile next to a modified manifest keeps its meaning, block severity and full path", () => {
    const report = run(dependencyCaseUnder("d04-long-path-lock-untouched", DIR));
    expect(brief(report)).toEqual([["D04", "block", `${DIR}/package.json`, 6, null, null]]);
    const detail = detailOf(report);
    expect(detail).toBe(`dependencies changed but the lockfile …/${"subproject/".repeat(21)}package-lock.json did not`);
    expect(codePoints(detail)).toBeLessThanOrEqual(300);
    expect(report.verdict).toBe("fail");
    expect(d04Messages(report)).toEqual([
      {
        level: "error",
        code: "DEPENDENCY_D04",
        text: `1 lockfile drift finding: a manifest's dependencies and its lockfile do not agree, or a lockfile gives a version a different hash than the merge base did: \`${DIR}/package.json:6\`.`,
      },
    ]);
  });

  it("AC-2: an updated lockfile that does not record the new spec keeps its meaning, severity, name and full path", () => {
    const report = run(dependencyCaseUnder("d04-long-path-not-recorded", DIR));
    expect(brief(report)).toEqual([["D04", "block", `${DIR}/package.json`, 7, "left-pad", "^1.3.0"]]);
    const detail = detailOf(report);
    expect(detail).toBe(
      `the lockfile …/${"subproject/".repeat(20)}package-lock.json does not record this dependency as declared`,
    );
    expect(codePoints(detail)).toBeLessThanOrEqual(300);
    expect(report.verdict).toBe("fail");
    expect(d04Messages(report)[0]?.level).toBe("error");
  });

  it("AC-3: a short path is unchanged, and a path that exactly fills the room is not shortened", () => {
    expect(detailOf(run(dependencyCaseUnder("d04-long-path-lock-untouched", "app")))).toBe(
      "dependencies changed but the lockfile app/package-lock.json did not",
    );
    expect(detailOf(run(dependencyCaseUnder("d04-long-path-not-recorded", "app")))).toBe(
      "the lockfile app/package-lock.json does not record this dependency as declared",
    );
    const fills = detailOf(run(dependencyCaseUnder("d04-long-path-lock-untouched", "x".repeat(236))));
    expect(fills).toBe(`dependencies changed but the lockfile ${"x".repeat(236)}/package-lock.json did not`);
    expect(codePoints(fills)).toBe(300);
    const over = detailOf(run(dependencyCaseUnder("d04-long-path-lock-untouched", "x".repeat(237))));
    // The single 237-character directory cannot fit whole beside the file name, so it is dropped: the manifest `path`
    // shows it.
    expect(over).toBe("dependencies changed but the lockfile …/package-lock.json did not");
    expect(codePoints(over)).toBeLessThanOrEqual(300);
  });

  it("AC-4: counts code points as the schema does and never splits a surrogate pair", () => {
    const dir = Array(130).fill("📦").join("/");
    const report = run(dependencyCaseUnder("d04-long-path-lock-untouched", dir));
    expect(brief(report)).toEqual([["D04", "block", `${dir}/package.json`, 6, null, null]]);
    const detail = detailOf(report);
    expect(detail).toBe(`dependencies changed but the lockfile …/${"📦/".repeat(117)}package-lock.json did not`);
    expect(codePoints(detail)).toBeLessThanOrEqual(300);
    expect(detail.length).toBeGreaterThan(300);
    expect(/\p{Cs}/u.test(detail)).toBe(false);
  });

  it("a lockfile in a directory above the manifest shows its own directory, unlike one beside the manifest", () => {
    const manifest = `${DIR}/packages/app/package.json`;
    const above = run(dependencyCaseUnder("d04-long-path-ancestor-lock", DIR));
    const beside = run(dependencyCaseUnder("d04-long-path-lock-untouched", `${DIR}/packages/app`));
    expect(brief(above)).toEqual([["D04", "block", manifest, 6, null, null]]);
    expect(brief(beside)).toEqual([["D04", "block", manifest, 6, null, null]]);
    expect(detailOf(above)).toBe(
      `dependencies changed but the lockfile …/${"subproject/".repeat(21)}package-lock.json did not`,
    );
    expect(detailOf(beside)).toBe(
      `dependencies changed but the lockfile …/${"subproject/".repeat(20)}packages/app/package-lock.json did not`,
    );
    expect(above.verdict).toBe("fail");
  });

  it("checkDependencies itself bounds the AC-1 detail and keeps the lockfile's directory, file name and full path", () => {
    const input = dependencyCaseUnder("d04-long-path-lock-untouched", DIR);
    const result = checkDependencies({
      diff: parseUnifiedDiff((input.diff as { text: string }).text),
      sources: input.dependencySources as TestSources,
      repoFiles: input.repoFiles,
      settings: resolveDependencySettings(),
    });
    const signals = result?.report.signals ?? [];
    expect(signals.map((s) => [s.id, s.severity, s.path, s.line])).toEqual([
      ["D04", "block", `${DIR}/package.json`, 6],
    ]);
    const detail = signals[0]?.detail ?? "";
    expect(codePoints(detail)).toBeLessThanOrEqual(300);
    // The kept end is the lockfile's own directory (`subproject/`) and its file name; the cut start is in `path`.
    expect(detail).toBe(`dependencies changed but the lockfile …/${"subproject/".repeat(21)}package-lock.json did not`);
  });
});
