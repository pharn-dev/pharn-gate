import ucs2length from "ajv/dist/runtime/ucs2length.js";
import { describe, expect, it } from "vitest";
import { codePointCount, cutCodePoints, detailWithPath, elidePath, MAX_DETAIL_CHARS } from "../src/text.js";

// CORE-1257: the shared bound for a finding detail that interpolates a repo path. It counts characters as the schema's
// `maxLength` does (Ajv's `ucs2length`: code points, a lone surrogate counting one) and never splits a surrogate pair.

const ajvLength = (ucs2length as unknown as { default: (text: string) => number }).default ?? ucs2length;

describe("codePointCount", () => {
  it("counts as Ajv's maxLength does", () => {
    for (const text of ["", "abc", "a😀b", "\uD800", "\uDC00", "\uD800\uD800", "x\uD800", "😀\uDC00😀"]) {
      expect(codePointCount(text)).toBe(ajvLength(text));
    }
  });
});

describe("cutCodePoints", () => {
  it("keeps text that fits and cuts whole code points, the marker inside the limit", () => {
    expect(cutCodePoints("ab😀cd", 5)).toBe("ab😀cd");
    expect(cutCodePoints("ab😀cd", 4)).toBe("ab😀…");
    expect(cutCodePoints("ab😀cd", 4, { marker: false })).toBe("ab😀c");
    expect(cutCodePoints("abc", 0)).toBe("…");
    expect(cutCodePoints("abc", 0, { marker: false })).toBe("");
  });
});

describe("elidePath", () => {
  it("returns a path that fits unchanged", () => {
    expect(elidePath("a/b/c.json", 10)).toBe("a/b/c.json");
  });

  it("drops the start and keeps as many last segments as fit, each whole, after …/", () => {
    expect(elidePath("aaaa/bbbb/c.json", 13)).toBe("…/bbbb/c.json");
    expect(elidePath("aaaa/bbbb/c.json", 12)).toBe("…/c.json");
    expect(elidePath("aaaa/bbbb/c.json", 10)).toBe("…/c.json");
  });

  it("keeps the directories nearest the file", () => {
    expect(elidePath("root/deep/tree/a/b/package-lock.json", 25)).toBe("…/a/b/package-lock.json");
  });

  it("tells apart two lockfiles that differ only in depth", () => {
    const tree = "long-directory-name/".repeat(5);
    const atRoot = elidePath(`${tree}package-lock.json`, 40);
    const inMember = elidePath(`${tree}a/b/package-lock.json`, 40);
    expect(atRoot).toBe("…/long-directory-name/package-lock.json");
    expect(inMember).toBe("…/a/b/package-lock.json");
    expect(atRoot).not.toBe(inMember);
  });

  it("keeps half of each end when the file name does not fit, or there is no slash", () => {
    expect(elidePath("abcdefghij", 5)).toBe("ab…ij");
    expect(elidePath("a/very-long-file-name.json", 7)).toBe("a/v…son");
  });

  it("never splits a surrogate pair, stays within the limit and is empty below 1", () => {
    expect(elidePath("😀😀😀😀/x", 4)).toBe("…/x");
    const whole = elidePath("😀😀/😀😀/x", 6);
    expect(whole).toBe("…/😀😀/x");
    expect(codePointCount(whole)).toBe(6);
    const halves = elidePath("😀😀/😀😀😀😀😀", 5);
    expect(halves).toBe("😀😀…😀😀");
    expect(codePointCount(halves)).toBe(5);
    expect(elidePath("😀😀😀😀😀😀", 4)).toBe("😀😀…😀");
    expect(elidePath("abc", 0)).toBe("");
  });
});

describe("detailWithPath", () => {
  it("keeps the fixed words whole and the detail within 300 characters", () => {
    expect(detailWithPath("the lockfile ", "app/package-lock.json", " did not")).toBe(
      "the lockfile app/package-lock.json did not",
    );
    const long = detailWithPath("the lockfile ", `${"d/".repeat(400)}package-lock.json`, " did not");
    expect(long).toBe(`the lockfile …/${"d/".repeat(130)}package-lock.json did not`);
    expect(codePointCount(long)).toBe(MAX_DETAIL_CHARS);
    const short = detailWithPath("the lockfile ", `${"dd/".repeat(300)}package-lock.json`, " did not");
    expect(short).toBe(`the lockfile …/${"dd/".repeat(86)}package-lock.json did not`);
    expect(codePointCount(short)).toBe(298); // stops short rather than cut a directory
  });
});
