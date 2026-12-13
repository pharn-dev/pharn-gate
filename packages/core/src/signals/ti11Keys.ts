import { PM_FLAGS, PM_PLAIN_FLAGS, PM_VALUE_FLAG_EQUALS, PM_VALUE_FLAGS } from "./packageManagerFlags.js";
import { stripComment, stripCommentWhole } from "./yamlLines.js";

/**
 * TI11's test-command keys (`ti11.ts`): which parts of a workflow line run tests, and the key each part is compared
 * by. The package-manager workspace flags come from `packageManagerFlags.ts`, the list TI10's positional reader reads.
 */

/** A runner a package manager or a launcher starts: `pnpm vitest`, `pnpm exec jest`, `npx mocha`, `bun x vitest`. */
const JS_LAUNCHER = String.raw`(?:(?:npx|bunx|yarn|pnpm${PM_FLAGS}(?:\s+(?:exec|dlx))?|bun\s+x|npm\s+exec)\s+)?`;
/** A Python environment wrapper: `uv run`, `poetry run`, `pipenv run`, `pdm run`, `hatch run`, `rye run`. */
export const PY_WRAPPER = String.raw`(?:(?:uv|poetry|pipenv|pdm|hatch|rye)\s+run\s+)?`;

/**
 * A command that runs tests: a package-manager test script (`npm t`, `pnpm -r test`, `pnpm --filter core test`), a JS
 * runner (`vitest`, `jest`, `mocha`, directly or through a launcher), `node --test`, `bun test`, `deno test`, `pytest`,
 * `python -m unittest`, `tox` or `nox` (directly or through an environment wrapper), `go test`, Playwright.
 */
const TEST_COMMAND_PARTS: readonly string[] = [
  String.raw`(?:npm|pnpm|yarn|bun)${PM_FLAGS}\s+(?:run\s+)?(?:test|t)(?::[\w:-]+)?(?:\s|$)`,
  String.raw`${JS_LAUNCHER}(?:vitest|jest|mocha)(?:\s|$)`,
  String.raw`node\s+(?:\S+\s+)*?--test(?:\s|=|$)`,
  String.raw`(?:bun|deno)\s+test(?:\s|$)`,
  String.raw`${PY_WRAPPER}(?:python3?\s+-m\s+)?pytest(?:\s|$)`,
  String.raw`${PY_WRAPPER}python3?\s+-m\s+unittest(?:\s|$)`,
  String.raw`${PY_WRAPPER}(?:tox|nox)(?:\s|$)`,
  String.raw`go\s+test(?:\s|$)`,
  String.raw`${JS_LAUNCHER}playwright\s+test(?:\s|$)`,
];
const TEST_COMMAND = new RegExp(`^(?:${TEST_COMMAND_PARTS.map((part) => `(?:${part})`).join("|")})`);

/** A line after its comment, a leading `- ` and a `run:` key are removed, with white space collapsed. */
function commandText(line: string, strip: (line: string) => string): string {
  const text = strip(line)
    .replace(/^-\s+/, "")
    .replace(/^run\s*:\s*/, "");
  return text.replace(/\s+/g, " ").trim();
}

const PACKAGE_MANAGERS: ReadonlySet<string> = new Set(["npm", "pnpm", "yarn", "bun"]);
const RUNNERS: ReadonlySet<string> = new Set(["vitest", "jest", "mocha"]);

/** The index in `tokens` where a runner command starts after a launcher, or -1 when the part is not a launcher form. */
function runnerStart(tokens: readonly string[]): number {
  const first = tokens[0] as string;
  let start = -1;
  if (first === "npx" || first === "bunx") start = 1;
  else if (first === "bun" || first === "npm") start = tokens[1] === (first === "bun" ? "x" : "exec") ? 2 : -1;
  else if (first === "pnpm") start = tokens[1] === "exec" || tokens[1] === "dlx" ? 2 : 1;
  else if (first === "yarn") start = 1;
  else start = 0;
  if (start < 0) return -1;
  const runner = tokens[start];
  if (runner === undefined) return -1;
  if (RUNNERS.has(runner) || (runner === "playwright" && tokens[start + 1] === "test")) return start;
  return -1;
}

/** The key of a test part: the runner command without its launcher, the script run with its flags, else the text. */
function keyOf(part: string): string {
  const tokens = part.split(" ");
  const runner = runnerStart(tokens);
  if (runner >= 0) return tokens.slice(runner).join(" ");

  const manager = tokens[0] as string;
  if (!PACKAGE_MANAGERS.has(manager)) return part;
  let i = 1;
  const flags: string[] = [];
  for (;;) {
    const token = tokens[i];
    if (token === undefined) break;
    if (PM_PLAIN_FLAGS.has(token)) {
      flags.push(token);
      i += 1;
    } else if (PM_VALUE_FLAGS.has(token) && tokens[i + 1] !== undefined) {
      flags.push(token, tokens[i + 1] as string);
      i += 2;
    } else if (PM_VALUE_FLAG_EQUALS.test(token)) {
      flags.push(token);
      i += 1;
    } else {
      break;
    }
  }
  let ran = false;
  if (tokens[i] === "run" || (manager === "npm" && tokens[i] === "run-script")) {
    ran = true;
    i += 1;
  }
  let script = tokens[i];
  if (script === undefined || !/^(?:test|t)(?::[\w:-]+)?$/.test(script)) return part;
  // `bun test` starts bun's own runner, not a package script.
  if (manager === "bun" && !ran) return part;
  if (!ran && script === "t") script = "test";
  i += 1;
  if (tokens[i] === "--") i += 1;
  return ["run", ...flags, script, ...tokens.slice(i)].join(" ");
}

/** The keys of the test parts of a line that runs tests (a `&&` or `;` chain counts part by part), empty when none does. */
export function testKeysOf(line: string): string[] {
  return keysOfText(commandText(line, stripComment));
}

/** `testKeysOf` over the whole line: the same keys, with no cut at 400 characters (a parsed copy's `run` text). */
export function testKeysOfWhole(line: string): string[] {
  return keysOfText(commandText(line, stripCommentWhole));
}

function keysOfText(text: string): string[] {
  if (text === "") return [];
  return chainParts(text)
    .filter((part) => TEST_COMMAND.test(part))
    .map(keyOf);
}

/**
 * The parts of a `&&` or `;` chain, as `text.split(/\s*(?:&&|;)\s*\/)` gives them, in linear time. That split was
 * polynomial (CodeQL js/polynomial-redos): its leading `\s*` was retried from every space of a long run of spaces that
 * no separator follows. Here the text is split on the separators alone, and the white space next to each one is trimmed:
 * `trim` removes exactly the characters `\s` matches.
 */
export function chainParts(text: string): string[] {
  const parts = text.split(/&&|;/);
  const last = parts.length - 1;
  return parts.map((part, index) => {
    const start = index === 0 ? part : part.trimStart();
    return index === last ? start : start.trimEnd();
  });
}
