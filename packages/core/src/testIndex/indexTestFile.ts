import { byCodeUnit } from "../text.js";
import { readConstAliases } from "./constAliases.js";
import type { FocusMove, TestFocus } from "./focus.js";
import { fnv1a32Hex } from "./hash.js";
import { parseTestFile } from "./parse.js";
import type { RunnerNames } from "./runnerNames.js";
import { scriptKindOf } from "./scriptKind.js";
import { bodySlice, normalizeFile } from "./text.js";
import {
  MAX_TEST_BODY_CHARS,
  MAX_TEST_INDEX_CHARS,
  MAX_TEST_INDEX_SYNTAX_ERRORS,
  type TestBlock,
  type TestIndexRefusalReason,
  type TestIndexResult,
} from "./types.js";
import { type BlockDraft, type WalkResult, walkTestFile } from "./walk.js";

const byPair = (a: [string, string], b: [string, string]): number => byCodeUnit(a[0], b[0]);

function refuse(reason: TestIndexRefusalReason): TestIndexResult {
  return { parsed: false, reason };
}

/** The parser ran out of stack: a deeply nested file, not a bug. */
function isStackOverflow(error: unknown): boolean {
  return error instanceof RangeError && /call stack/i.test(error.message);
}

/** Turns the walk's drafts into blocks, normalizing the whole file once for the bodies. */
function buildBlocks(text: string, walked: WalkResult): TestBlock[] {
  const needsBodies = walked.drafts.some((d: BlockDraft) => d.bodyStart >= 0);
  const normal = needsBodies ? normalizeFile(text, walked.ranges) : null;
  return walked.drafts.map((d) => {
    const body =
      normal !== null && d.bodyStart >= 0 ? bodySlice(normal.normalized, normal.map, d.bodyStart, d.bodyEnd) : "";
    return {
      kind: d.kind,
      name: d.name,
      nameDynamic: d.nameDynamic,
      path: d.path,
      line: d.line,
      endLine: d.endLine,
      modifiers: d.modifiers,
      body: body.length > MAX_TEST_BODY_CHARS ? body.slice(0, MAX_TEST_BODY_CHARS) : body,
      bodyHash: fnv1a32Hex(body),
      assertionCount: d.assertions.length,
      assertions: d.assertions,
      guards: d.guards,
      ...(d.guarded === null ? {} : { guarded: d.guarded }),
      ...(d.emptyTable ? { emptyTable: true as const } : {}),
      ...(d.bodySkip === null ? {} : { bodySkip: d.bodySkip }),
    };
  });
}

/**
 * Indexes a JS or TS test file: its describe, test and hook blocks with names, modifiers, bodies and assertion
 * chains, and its module mocks. Syntax only: the text is parsed with TypeScript's `createSourceFile` and nothing is
 * evaluated, resolved or type-checked. A file that cannot be indexed because of its content (not a string, too large,
 * too deep, too many syntax errors, or one the parser threw on) comes back as `{ parsed: false, reason }`. It throws
 * only when Pharn Guard's own code fails, so a bug of ours is never reported as a refusal of the file.
 */
export function indexTestFile(path: string, text: string): TestIndexResult {
  return indexTestFileWithImports(path, text).result;
}

/**
 * `indexTestFile`, plus the distinct module specifiers the file loads at run time when it was indexed (see
 * `importSpecifier`: static and dynamic imports, `export … from` and `require` of a string literal, never a type-only
 * import or a mock path), in source order and at most 1000; empty when it was refused. One parse gives both. `runner`
 * (the runner names the file imports and calls as globals) is present only on a parsed file: a refusal is exactly
 * `{ result, imports }`. `aliases` (name and spelling pairs, sorted by name) are the same-file top-level `const` aliases
 * of a runner spelling the file binds exactly once (`readConstAliases`); present only on a parsed file that has one.
 * `focus` (every focusing call in source order, `walkTestFile`) is present only on a parsed file, whatever its count of
 * syntax errors up to the refusal cap, and never on a refusal; `focusMoves` (the `FocusMove` of each, at the same
 * index) is present with it. Only TI04 reads them.
 */
export function indexTestFileWithImports(
  path: string,
  text: string,
): {
  result: TestIndexResult;
  imports: string[];
  runner?: RunnerNames;
  aliases?: Array<[string, string]>;
  focus?: TestFocus[];
  focusMoves?: FocusMove[];
} {
  if (typeof path !== "string" || typeof text !== "string") return { result: refuse("parser-threw"), imports: [] };
  if (text.length > MAX_TEST_INDEX_CHARS) return { result: refuse("too-large"), imports: [] };
  const parsed = parseTestFile(scriptKindOf(path), text);
  if (!parsed.ok) return { result: refuse(isStackOverflow(parsed.threw) ? "too-deep" : "parser-threw"), imports: [] };
  const { sourceFile, syntaxErrors } = parsed;
  if (syntaxErrors > MAX_TEST_INDEX_SYNTAX_ERRORS) return { result: refuse("syntax-error-heavy"), imports: [] };
  const aliases = readConstAliases(sourceFile);
  const walked = walkTestFile(sourceFile, aliases);
  if (walked === "too-deep") return { result: refuse("too-deep"), imports: [] };
  const named = [...aliases].map(([name, alias]): [string, string] => [name, alias.spelling]).sort(byPair);
  return {
    result: { parsed: true, syntaxErrors, tests: buildBlocks(text, walked), mocks: walked.mocks },
    imports: walked.imports,
    runner: walked.runner,
    focus: walked.focus,
    focusMoves: walked.focusMoves,
    ...(named.length === 0 ? {} : { aliases: named }),
  };
}
