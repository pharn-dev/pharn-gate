// Stages the npm package `pharn-guard` (CORE-418, renamed CORE-788 and CORE-1218) into <dir>: the CLI bundle as index.js, the repository LICENSE, the
// npm README (packages/cli/npm-README.md) and a generated package.json. It installs nothing, runs neither the bundle nor
// npm, and makes no network call; Node built-ins only. Every input is read before anything is written.
//   index.js      a byte copy of the bundle (mode 0755); the bundle must start with `#!/usr/bin/env node`
//   LICENSE       a byte copy of the repository's
//   README.md     a byte copy of packages/cli/npm-README.md
//   package.json  generated: name pharn-guard, the version and description of packages/cli/package.json, bin pharn-guard
//                 and the pharn-gate and pharn-ci aliases kept until 1.0, no scripts, no private key and no dependencies
// The bundle is packages/cli/dist/index.js (resolved from this script's location) unless --bundle <path> names one,
// resolved against the current directory. <dir> is created when missing and must be empty.
// Exit codes: 0 staged, 1 an input file is missing or unusable (the bundle, its shebang, or a tracked input),
// 2 usage, or <dir> already holds something.
// Run from the repo root:
//   node scripts/npm-package.mjs <dir> [--bundle <path>]
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const USAGE = "usage: node scripts/npm-package.mjs <dir> [--bundle <path>]";
const ROOT = fileURLToPath(new URL("../", import.meta.url));
const DEFAULT_BUNDLE = fileURLToPath(new URL("../packages/cli/dist/index.js", import.meta.url));
const SHEBANG = "#!/usr/bin/env node";

function fail(code, message) {
  process.stderr.write(`${message}\n`);
  process.exit(code);
}

let parsed;
try {
  parsed = parseArgs({
    args: process.argv.slice(2),
    allowPositionals: true,
    strict: true,
    options: { bundle: { type: "string" } },
  });
} catch (err) {
  fail(2, `${err instanceof Error ? err.message : String(err)}\n${USAGE}`);
}
if (parsed.positionals.length !== 1) fail(2, USAGE);
const dir = resolve(parsed.positionals[0]);
const bundlePath = parsed.values.bundle === undefined ? DEFAULT_BUNDLE : resolve(parsed.values.bundle);

// Every read, before any write.
let bundle;
try {
  bundle = readFileSync(bundlePath);
} catch (err) {
  fail(
    1,
    `cannot read the CLI bundle ${bundlePath} (${err instanceof Error ? err.message : String(err)}); run pnpm build first`,
  );
}
if (!bundle.subarray(0, SHEBANG.length + 1).equals(Buffer.from(`${SHEBANG}\n`))) {
  fail(1, `the CLI bundle ${bundlePath} does not start with "${SHEBANG}"; run pnpm build to rebuild it`);
}

function readTracked(relative) {
  const path = join(ROOT, relative);
  try {
    return readFileSync(path);
  } catch (err) {
    return fail(1, `cannot read ${path}: ${err instanceof Error ? err.message : String(err)}`);
  }
}

const license = readTracked("LICENSE");
const readme = readTracked("packages/cli/npm-README.md");
let cliManifest;
try {
  cliManifest = JSON.parse(readTracked("packages/cli/package.json").toString("utf8"));
} catch (err) {
  fail(
    1,
    `cannot parse ${join(ROOT, "packages/cli/package.json")}: ${err instanceof Error ? err.message : String(err)}`,
  );
}
if (typeof cliManifest?.version !== "string" || typeof cliManifest?.description !== "string") {
  fail(1, `${join(ROOT, "packages/cli/package.json")} has no string version and description`);
}

const manifest = {
  name: "pharn-guard",
  version: cliManifest.version,
  description: cliManifest.description,
  keywords: ["ci", "github-action", "coverage", "diff-coverage", "ai-agents", "code-review", "security", "cli"],
  homepage: "https://github.com/pharn-dev/pharn-guard#readme",
  bugs: { url: "https://github.com/pharn-dev/pharn-guard/issues" },
  repository: { type: "git", url: "git+https://github.com/pharn-dev/pharn-guard.git" },
  license: "Apache-2.0",
  type: "module",
  bin: { "pharn-guard": "index.js", "pharn-gate": "index.js", "pharn-ci": "index.js" },
  files: ["index.js", "LICENSE", "README.md"],
  engines: { node: ">=24" },
};

// The target: created when missing, refused when it holds anything, so no stale file ends up beside the package.
if (existsSync(dir) && readdirSync(dir).length > 0)
  fail(2, `${dir} is not empty; stage into an empty or new directory`);
mkdirSync(dir, { recursive: true });
writeFileSync(join(dir, "index.js"), bundle);
chmodSync(join(dir, "index.js"), 0o755);
writeFileSync(join(dir, "LICENSE"), license);
writeFileSync(join(dir, "README.md"), readme);
writeFileSync(join(dir, "package.json"), `${JSON.stringify(manifest, null, 2)}\n`);
process.stdout.write(`${dir}\n`);
