import { describe, expect, it } from "vitest";
import { parseTomlDocument } from "../src/dependencies/toml.js";
import { fixture } from "./helpers.js";

// The TOML reader copies the plain characters of a basic string (one-line or multi-line) a run at a time, from the
// previous escape or the opening quotes up to the next escape or the closing quotes. Before, it appended them one by
// one, which left a string per character for the garbage collector: a 1 MB multi-line string in `.codex/config.toml`
// took twice as long on some runs and grew faster than linearly (ac-codexmcp-growth.test.ts AC-15 failed CI with it).
// These pin the decoded values where a run starts or ends: at an escape, at the quotes, after a line-ending backslash.

/** Every top-level string of `text`, by key; null when the text does not parse. */
const strings = (text: string): Record<string, string> | null => {
  const document = parseTomlDocument(text);
  if (document === null) return null;
  const out: Record<string, string> = {};
  for (const [key, value] of document.root.entries) if (value.type === "string") out[key] = value.value;
  return out;
};

describe("TOML basic strings are decoded the same when copied a run at a time", () => {
  it("string-runs.toml: escapes at the start, at the end, next to each other and alone, one-line and multi-line", () => {
    expect(strings(fixture("toml/string-runs.toml"))).toEqual({
      plain: "no escapes at all",
      empty: "",
      edges: "\tstarts and ends with an escape\n",
      adjacent: 'a\\"é\u{1F600}b',
      only: "\\",
      ml_plain: "one\ntwo",
      ml_empty: "",
      ml_edges: "\tfirst\nlast\\",
      ml_adjacent: 'x"""y',
      ml_quotes: 'run "" and " inside"',
      ml_join: "head tail end",
      ml_crlf: "left right",
    });
  });

  it("a long multi-line string with one escape in the middle keeps every character around it", () => {
    const half = Array.from({ length: 5000 }, (_, i) => `line ${i} of the note, key = "value" [other.table]`).join(
      "\n",
    );
    expect(strings(`note = """\n${half}\\t${half}"""\n`)).toEqual({ note: `${half}\t${half}` });
    expect(strings(`note = "${"x".repeat(100_000)}\\n${"y".repeat(100_000)}"\n`)).toEqual({
      note: `${"x".repeat(100_000)}\n${"y".repeat(100_000)}`,
    });
  });
});
