// A stand-in for `vitest run` in the swap check's CLI tests (CORE-786): it writes the JUnit shapes vitest 5 writes
// (fixtures/swap/junit/vitest-*.xml) without vitest itself. Usage:
//   node vitest.mjs --out <junit.xml> [--hang] [file...]
// With no file it runs every `test/**/*.test.mjs` below the working directory. A test file calls the global `it(name,
// fn)`. Each run appends `<cwd>\n` to the file $SWAP_RUN_LOG, so a test can count the runs and tell the trees apart.
// --hang never ends (for the base run's timeout). Exits 1 when a test failed.
import { appendFileSync, mkdirSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const args = process.argv.slice(2);
let out = "out/junit.xml";
let hang = false;
const files = [];
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--out") out = args[++i];
  else if (args[i] === "--hang") hang = true;
  else if (args[i] === "run") continue;
  else files.push(args[i]);
}

function walk(dir) {
  const found = [];
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name.startsWith(".")) continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) found.push(...walk(path));
    else if (name.endsWith(".test.mjs")) found.push(path);
  }
  return found;
}

const esc = (text) =>
  String(text).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");

/** The stack's frames as vitest prints them: ` ❯ [name] path:line:col`, paths relative to the working directory. */
function frames(error) {
  const lines = [];
  for (const line of String(error.stack ?? "").split("\n").slice(1)) {
    const match = /^\s+at (?:(\S+) \()?(?:file:\/\/)?([^()\s]+?):(\d+):(\d+)\)?$/.exec(line);
    if (match === null || match[2].startsWith("node:") || match[2].includes("/runners/vitest.mjs")) continue;
    const path = match[2].startsWith(process.cwd()) ? relative(process.cwd(), match[2]) : match[2];
    lines.push(` ❯ ${match[1] ? `${match[1]} ` : ""}${path}:${match[3]}:${match[4]}`);
  }
  return lines.join("\n");
}

async function main() {
  const chosen = files.length > 0 ? files.map((f) => resolve(f)) : walk(process.cwd()).sort();
  const suites = [];
  let failed = false;
  for (const file of chosen) {
    const rel = relative(process.cwd(), file);
    const tests = [];
    globalThis.it = (name, fn) => tests.push({ name, fn });
    const cases = [];
    try {
      await import(pathToFileURL(file).href);
    } catch (error) {
      failed = true;
      cases.push(
        `<testcase classname="${esc(rel)}" name="${esc(rel)}" time="0"><failure message="${esc(error.message)}" type="Error">\nError: ${esc(error.message)}\n ❯ ${esc(rel)}:1:1\n</failure></testcase>`,
      );
      suites.push(`<testsuite name="${esc(rel)}" tests="1">${cases.join("")}</testsuite>`);
      continue;
    }
    for (const test of tests) {
      try {
        await test.fn();
        cases.push(`<testcase classname="${esc(rel)}" name="${esc(test.name)}" time="0.001"></testcase>`);
      } catch (error) {
        failed = true;
        const type = error.code === "ERR_ASSERTION" ? "AssertionError" : error.name;
        cases.push(
          `<testcase classname="${esc(rel)}" name="${esc(test.name)}" time="0.001"><failure message="${esc(error.message)}" type="${esc(type)}">\n${esc(type)}: ${esc(error.message)}\n${esc(frames(error))}\n</failure></testcase>`,
        );
      }
    }
    suites.push(`<testsuite name="${esc(rel)}" tests="${tests.length}">${cases.join("")}</testsuite>`);
  }
  mkdirSync(dirname(resolve(out)), { recursive: true });
  writeFileSync(resolve(out), `<?xml version="1.0" encoding="UTF-8" ?>\n<testsuites name="vitest tests">${suites.join("")}</testsuites>\n`);
  process.exitCode = failed ? 1 : 0;
}

if (process.env.SWAP_RUN_LOG) appendFileSync(process.env.SWAP_RUN_LOG, `${process.cwd()}\n`);
if (hang && files.length > 0) setInterval(() => {}, 1000);
else await main();
