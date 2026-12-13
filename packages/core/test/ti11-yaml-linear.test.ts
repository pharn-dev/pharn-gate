import { describe, expect, it } from "vitest";
import { chainParts } from "../src/signals/ti11Keys.js";
import { indentOf, keyValueWhole, stripCommentWhole } from "../src/signals/yamlLines.js";
import { measureGrowth, threadCpuMs } from "./growth.js";

// CodeQL js/polynomial-redos alerts 40 and 41: the `&&`/`;` split of a TI11 run line (`\s*(?:&&|;)\s*`) and the
// `key: value` pattern of the YAML line readers (`\s+(.*)$` after the colon). The linear replacements must give exactly
// what the regexes gave, line terminators and Unicode spaces included, and grow linearly on the alerts' witnesses:
// 400,000 characters must take under 8 times as long as 100,000 (near 4 is linear, near 16 quadratic), measured on this
// thread's CPU time, and the slowest call must finish within 15 s of CPU time.

/** The split as it was. */
const SPLIT = (text: string) => text.split(/\s*(?:&&|;)\s*/);

/** `keyValueWhole` as it was. */
function KEY_VALUE(line: string): { key: string; value: string; indent: number } | null {
  const match = /^(-\s+)?([A-Za-z0-9_.-]+|"[^"]*"|'[^']*')\s*:(?:\s+(.*))?$/.exec(stripCommentWhole(line));
  if (match === null) return null;
  const rawKey = match[2] as string;
  return {
    key: rawKey.startsWith('"') || rawKey.startsWith("'") ? rawKey.slice(1, -1) : rawKey,
    value: (match[3] ?? "").trim(),
    indent: indentOf(line) + (match[1] === undefined ? 0 : match[1].length),
  };
}

describe("chainParts", () => {
  const cases = [
    "",
    "npm test",
    "npm test && npm run lint",
    "npm test&&npm run lint",
    "npm test ; npm run lint",
    "  npm test  &&  x  ",
    "a ; ; b",
    "a &&& b",
    "&& a",
    "a &&",
    ";",
    "a\t&&\nb",
    "a &&　b",
    "a ; b",
    "a ﻿&& b",
    "a   b",
  ];
  it.each(cases)("matches the split on %j", (text) => {
    expect(chainParts(text)).toEqual(SPLIT(text));
  });
});

describe("keyValueWhole", () => {
  const cases = [
    "",
    "key:",
    "key: value",
    "key:value",
    "key :  value  ",
    "  - key: value",
    "- : x",
    "-: x",
    '"quoted key": 30',
    "'single': x",
    "key: value # comment",
    "key:\tvalue",
    "key:  value　",
    "key:   ",
    "key: value\r",
    "key: value ",
    "key:  value",
    "key:\n\nvalue",
    "key: a\nb",
    "key: ",
    "key: \r",
    "no colon here",
    "key:: x",
    "url: http://x",
  ];
  it.each(cases)("matches the regex on %j", (line) => {
    expect(keyValueWhole(line)).toEqual(KEY_VALUE(line));
  });
});

const SMALL = 100_000;
const LARGE = 400_000;

/** `prefix`, then `unit` repeated, then `suffix`, `size` characters in all. */
const sized = (prefix: string, unit: string, suffix: string, size: number) =>
  `${prefix}${unit.repeat(Math.ceil((size - prefix.length - suffix.length) / unit.length))}`.slice(
    0,
    size - suffix.length,
  ) + suffix;

async function linear(label: string, small: string, large: string, read: (text: string) => unknown) {
  let slowest = 0;
  const timed = (text: string) => () => {
    const start = threadCpuMs();
    read(text);
    slowest = Math.max(slowest, threadCpuMs() - start);
  };
  const growth = await measureGrowth(timed(small), timed(large));
  expect(slowest, `${label}: the slowest call finishes within 15 s of CPU time`).toBeLessThan(15_000);
  expect(growth.ratio, `${label}: ${growth.detail}`).toBeLessThan(8);
}

describe("the TI11 and YAML line readers run in linear time", { timeout: 300_000 }, () => {
  const shapes: [string, (size: number) => string, (text: string) => unknown, unknown][] = [
    // Alert 40: a run of spaces that no separator follows.
    ['"a" + spaces + "b", split', (size) => sized("a", " ", "b", size), chainParts, null],
    // Alert 41: "-: ", white space, then a value a line terminator cuts.
    ['"-: " + spaces + "x" + U+2028 + "y"', (size) => sized("-: ", "  ", "x\u{2028}y", size), keyValueWhole, null],
    ['"-: " + spaces + "x" + CR + "y"', (size) => sized("-: ", "  ", "x\ry", size), keyValueWhole, null],
    [
      '"-: " + spaces + "x"',
      (size) => sized("-: ", "  ", "x", size),
      keyValueWhole,
      { key: "-", value: "x", indent: 0 },
    ],
  ];
  for (const [label, make, read, expected] of shapes) {
    it(`${label}: 400,000 characters take under 8 times as long as 100,000`, async () => {
      const small = make(SMALL);
      const large = make(LARGE);
      expect(small).toHaveLength(SMALL);
      expect(large).toHaveLength(LARGE);
      for (const text of [small, large]) {
        const result = read(text);
        if (read === chainParts) expect(result).toEqual([text]);
        else expect(result).toEqual(expected);
      }
      await linear(label, small, large, read);
    });
  }
});
