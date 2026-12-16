import type { Report } from "@pharn-guard/core";
import { describe, expect, it } from "vitest";
import { expectValidReport } from "../../core/test/schema.js";
import { fixture, harness, WORKSPACE } from "./harness.js";

// CORE-786 (L3.5): the Action's `swap-report` input reads the file a `pharn-guard test --swap-check` step wrote into
// report.json's swapCheck. A file that is missing, a link, too large or not a valid swap check is a SWAP_REPORT_UNUSABLE
// warning, never a failed step and never a swapCheck. Without the input the report is the one it was. The input is the
// workflow's: no `.pharn/ci.yml` key reads or names it.

const PROOF = fixture("swap/reports/proof.json");

async function actionRun(inputs: Record<string, string>, files: Record<string, string>, links: string[] = []) {
  const { run } = await import("../src/run.js");
  const h = harness({ inputs: { policy: "never", upload: "never", ...inputs }, files });
  const all: Record<string, string> = {
    [`${WORKSPACE}/coverage/lcov.info`]: fixture("golden/coverage.info"),
    ...files,
  };
  h.deps.lstat = async (path) =>
    links.includes(path)
      ? { kind: "symlink", size: 10 }
      : all[path] === undefined
        ? null
        : { kind: "file", size: Buffer.byteLength(all[path] as string) };
  await run(h.deps);
  const written = h.written[h.outputs["report-path"] ?? ""];
  if (written === undefined) throw new Error(`no report was written; failed: ${JSON.stringify(h.failed)}`);
  const report = JSON.parse(written) as Report;
  expectValidReport(report);
  return { h, report };
}

describe("action: the swap-report input", { timeout: 120_000 }, () => {
  it("reads the swap check into report.json's swapCheck with an info note, relative to the workspace", async () => {
    const { h, report } = await actionRun(
      { "swap-report": "out/swap.json" },
      { [`${WORKSPACE}/out/swap.json`]: PROOF },
    );
    expect(report.swapCheck).toEqual(JSON.parse(PROOF));
    expect(report.messages.find((m) => m.code === "SWAP_CHECK_RESULT")?.level).toBe("info");
    expect(h.failed).toEqual([]);
    expect(h.infos).toContain("pharn-guard: read the swap check: proof");
  });

  it("adds nothing without the input, even when a swap report file exists", async () => {
    const { report } = await actionRun({}, { [`${WORKSPACE}/out/swap.json`]: PROOF });
    expect(report.swapCheck).toBeUndefined();
    expect(report.messages.some((m) => m.code.startsWith("SWAP_"))).toBe(false);
  });

  it("has no .pharn/ci.yml key: a pull request cannot name a swap report there", async () => {
    const { run } = await import("../src/run.js");
    const h = harness({
      inputs: { policy: "never", upload: "never" },
      files: { [`${WORKSPACE}/out/swap.json`]: PROOF, [`${WORKSPACE}/.pharn/ci.yml`]: "swap_report: out/swap.json\n" },
    });
    await run(h.deps);
    expect(h.failed).toEqual(['pharn-guard: .pharn/ci.yml: unknown top-level key "swap_report"']);
  });

  it("turns a missing, linked, broken or forged file into a warning and never a swapCheck or a failed step", async () => {
    const path = `${WORKSPACE}/out/swap.json`;
    const cases: Array<[Record<string, string>, string[], string]> = [
      [{}, [], "the file does not exist"],
      [{ [path]: PROOF }, [path], "it is not a regular file"],
      [{ [path]: "{" }, [], "it is not JSON"],
      [
        { [path]: fixture("swap/reports/inconsistent-proof.json") },
        [],
        "its result does not follow from its own cases",
      ],
      [{ [path]: " ".repeat(1_048_577) }, [], "it is larger than 1 MiB"],
    ];
    for (const [files, links, words] of cases) {
      const { h, report } = await actionRun(
        { "swap-report": "out/swap.json", "fail-on-verdict": "true" },
        files,
        links,
      );
      expect(report.swapCheck).toBeUndefined();
      const warning = report.messages.find((m) => m.code === "SWAP_REPORT_UNUSABLE");
      expect(warning?.level).toBe("warn");
      expect(warning?.text).toContain(words);
      expect(h.failed).toEqual([]);
    }
  });
});
