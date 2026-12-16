import { isJsTsExtension } from "../jsTsExtensions.js";
import type { SwapRunner } from "./types.js";

/** The extensions a runner's command word may carry besides the JavaScript and TypeScript ones. */
const COMMAND_EXTENSIONS: ReadonlySet<string> = new Set(["cmd", "exe", "py"]);

/** The basename of a command word, without a JavaScript, TypeScript, `.cmd`, `.exe` or `.py` extension. */
function commandName(word: string): string {
  const base = word.slice(Math.max(word.lastIndexOf("/"), word.lastIndexOf("\\")) + 1);
  const dot = base.lastIndexOf(".");
  if (dot <= 0) return base;
  const ext = base.slice(dot + 1);
  return isJsTsExtension(ext) || COMMAND_EXTENSIONS.has(ext) ? base.slice(0, dot) : base;
}

/**
 * The runner a test command runs, read from its words (the program and its arguments, as `pharn-guard test` got them
 * after `--`): the first word whose basename is `vitest`, `jest`, `pytest` or `py.test` (with or without a JavaScript or
 * TypeScript, `.cmd`, `.exe` or `.py` extension, so `node_modules/.bin/vitest` and `pnpm exec vitest run` count), or `-m
 * pytest`. Null when there is none: a package script (`npm test`, `pnpm run test`) hides the runner, and the swap
 * check does not guess.
 */
export function swapRunner(command: readonly string[]): SwapRunner | null {
  for (let i = 0; i < command.length; i++) {
    const word = command[i] as string;
    if (word === "-m" && command[i + 1] === "pytest") return "pytest";
    const name = commandName(word);
    if (name === "vitest" || name === "jest") return name;
    if (name === "pytest" || name === "py.test") return "pytest";
  }
  return null;
}

/**
 * The words appended to the command on the base: the changed test files (relative to the command's directory) and the
 * one flag each runner needs to run exactly them. jest reads its positional words as regular expressions, so
 * `--runTestsByPath` makes them paths; pytest stops after collection when one file cannot be imported, so
 * `--continue-on-collection-errors` keeps one file that cannot load on the base from hiding the others. vitest reads
 * the words as file filters and needs nothing.
 */
export function swapBaseArgs(runner: SwapRunner, files: readonly string[]): string[] {
  if (runner === "jest") return ["--runTestsByPath", ...files];
  if (runner === "pytest") return ["--continue-on-collection-errors", ...files];
  return [...files];
}
