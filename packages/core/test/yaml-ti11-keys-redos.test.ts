import { describe, expect, it } from "vitest";
import { testKeysOf, testKeysOfWhole } from "../src/signals/ti11Keys.js";
import { keyValue, keyValueWhole } from "../src/signals/yamlLines.js";

// CodeQL js/polynomial-redos alerts 40 and 41, fixed in `chainParts` and `keyValueOf` (#372). Both read lines a pull
// request carries (workflow `run:` lines and YAML lines). `ti11-yaml-linear.test.ts` checks the helpers against the old
// patterns and their growth; these tests pin the public readers `testKeysOf` and `keyValue` on ordinary lines and on the
// two hostile shapes: a long run of spaces with no `&&` or `;`, and `-: ` with a long run of spaces before a U+2028.

const SPACES = " ".repeat(200_000);

describe("testKeysOf splits a command chain", () => {
  it("keeps the test parts of a `&&` and `;` chain, with or without spaces around the separator", () => {
    expect(testKeysOf("run: npm ci && npm test")).toEqual(["run test"]);
    expect(testKeysOf("- run: pnpm install&&pnpm test ;npx vitest run")).toEqual(["run test", "vitest run"]);
    expect(testKeysOf("run: npm   test   ;   echo done")).toEqual(["run test"]);
    expect(testKeysOf("run: echo hi")).toEqual([]);
    expect(testKeysOf("")).toEqual([]);
  });

  it("handles a long run of spaces with no separator in linear time", () => {
    expect(testKeysOfWhole(`run: a${SPACES}b`)).toEqual([]);
    expect(testKeysOfWhole(`run: npm test${SPACES}&&${SPACES}echo done`)).toEqual(["run test"]);
  });
});

describe("keyValue reads `key: value`", () => {
  it("returns the key, the trimmed value and the indent", () => {
    expect(keyValue("threshold: 30")).toEqual({ key: "threshold", value: "30", indent: 0 });
    expect(keyValue("  name:    spaced value   ")).toEqual({ key: "name", value: "spaced value", indent: 2 });
    expect(keyValue("- run:\tpnpm test")).toEqual({ key: "run", value: "pnpm test", indent: 2 });
    expect(keyValue('"exclude":')).toEqual({ key: "exclude", value: "", indent: 0 });
    expect(keyValue("key:value")).toBeNull();
  });

  it("handles `-: ` and a long run of spaces before a failing end in linear time", () => {
    expect(keyValueWhole(`-: ${SPACES}x\u2028y`)).toBeNull();
    expect(keyValueWhole(`-: ${SPACES}x`)).toEqual({ key: "-", value: "x", indent: 0 });
  });
});
