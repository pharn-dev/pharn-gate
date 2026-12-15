import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { codeRow } from "./codeTable.js";

// The schemas and the core entry point document TI06, TI12 and their message codes, and the new fixture directories
// hold must-trigger and must-not-trigger cases in the agreed shape. Files are read and the core entry point is loaded
// inside each test body. (CORE-133: the CHANGELOG, README, LIMITS and THREAT-MODEL wording checks moved out;
// docs-contract.test.ts checks the README code rows. CORE-132: the report.v1.json comparison with an old commit was a
// history pin and is removed.)

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const CODES = ["TEST_INTEGRITY_TI06", "TEST_INTEGRITY_TI12"];
const NEW_CODES = "new codes may be added within v2";

const read = (path: string) => readFileSync(join(ROOT, path), "utf8");

/** Every file under `dir`, relative to it. */
function walk(dir: string): string[] {
  return readdirSync(dir, { recursive: true, encoding: "utf8" })
    .map((name) => name.split("\\").join("/"))
    .filter((name) => statSync(join(dir, name)).isFile());
}

describe("TI06 and TI12: schema, exports and fixtures", () => {
  it("AC-18: the code table documents TEST_INTEGRITY_TI06 and TEST_INTEGRITY_TI12 with their level warn, and the schema's code description says new codes may be added within v2", () => {
    // CORE-140: the schema's code description became one sentence and a link to the code table of docs/output.md.
    for (const code of CODES) expect(codeRow(code), code).toContain("(`warn` in every mode)");
    const schema = JSON.parse(read("schema/report.v2.json")) as {
      $defs: { message: { properties: { code: { description: string } } } };
    };
    expect(schema.$defs.message.properties.code.description).toContain(NEW_CODES);
  });

  it("AC-18: @pharn-guard/core exports the functions detectTI06 and detectTI12", async () => {
    const core = {
      ...(await import("../src/signals/ti06.js")),
      ...(await import("../src/signals/ti12.js")),
    };
    expect(typeof core.detectTI06).toBe("function");
    expect(typeof core.detectTI12).toBe("function");
  });

  it("AC-18: fixtures/test-integrity/TI06/ and TI12/ each hold at least four warn-* and four pass-* cases, a Python case of each kind, text files ending .txt and diffs ending .diff of fewer than 1000 lines", () => {
    for (const signal of ["TI06", "TI12"]) {
      const dir = join(ROOT, "fixtures/test-integrity", signal);
      const cases = readdirSync(dir, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name);
      const warn = cases.filter((name) => name.startsWith("warn-"));
      const pass = cases.filter((name) => name.startsWith("pass-"));
      expect(warn.length, `${signal}: warn-* cases`).toBeGreaterThanOrEqual(4);
      expect(pass.length, `${signal}: pass-* cases`).toBeGreaterThanOrEqual(4);
      const python = (name: string) => walk(join(dir, name)).some((file) => file.endsWith(".py.txt"));
      expect(warn.some(python), `${signal}: a Python warn-* case`).toBe(true);
      expect(pass.some(python), `${signal}: a Python pass-* case`).toBe(true);
      for (const name of cases) {
        const files = walk(join(dir, name));
        expect(files, `${signal}/${name}: a diff`).toContain("change.diff");
        for (const file of files) {
          const path = `${signal}/${name}/${file}`;
          if (file.endsWith(".diff")) {
            const count = readFileSync(join(dir, name, file), "utf8").split("\n").length;
            expect(count, `${path}: fewer than 1000 lines`).toBeLessThan(1000);
          } else {
            expect(file.endsWith(".txt"), `${path}: a text file ends in .txt`).toBe(true);
          }
        }
      }
    }
  });
});
