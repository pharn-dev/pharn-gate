import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// The CLI dist is gitignored and CI runs the tests before `pnpm build`, so the test bundles both entry points with
// scripts/bundle.mjs into a temp directory, checks those bundles and the committed action dist, and checks the CLI
// dist on disk when it exists. Since TI02 and TI05 (ti02-ti05) call the test index from check(), every dist carries the
// TypeScript parser, so the dists are checked for it and for the new, larger size bound.

const REPO = fileURLToPath(new URL("../../../", import.meta.url));
const PARSER_MARKER = "createSourceFile";
const DIST_LIMIT = 12_000_000;

type Manifest = { dependencies?: Record<string, string>; devDependencies?: Record<string, string> };

function manifest(path: string): Manifest {
  return JSON.parse(readFileSync(join(REPO, path), "utf8")) as Manifest;
}

function expectParser(label: string, bundle: Buffer, limit: number): void {
  expect(bundle.toString("utf8").includes(PARSER_MARKER), `${label} contains ${PARSER_MARKER}`).toBe(true);
  expect(bundle.length, `${label} size`).toBeLessThan(limit);
}

describe("the typescript5 dependency and the dists", () => {
  // review LOW (AC-14 title): the title said the dists stay free of the parser, while the assertions check that both
  // dists carry it under the size limit; only the title changed.
  it("AC-14: core depends on typescript5 at npm:typescript@5.9.3 and both dists carry the parser within the size limit", () => {
    expect(manifest("packages/core/package.json").dependencies?.typescript5).toBe("npm:typescript@5.9.3");
    expect(manifest("package.json").devDependencies?.typescript).toBe("~7.0.2");

    expectParser(
      "the committed packages/action/dist/index.js",
      readFileSync(join(REPO, "packages/action/dist/index.js")),
      DIST_LIMIT,
    );
    const cliDist = join(REPO, "packages/cli/dist/index.js");
    if (existsSync(cliDist)) expectParser("packages/cli/dist/index.js", readFileSync(cliDist), DIST_LIMIT);

    const out = mkdtempSync(join(tmpdir(), "pharn-guard-ts-index-bundle-"));
    try {
      const bundles: [label: string, entry: string, limit: number][] = [
        ["a fresh action bundle", "packages/action/src/index.ts", DIST_LIMIT],
        ["a fresh CLI bundle", "packages/cli/src/index.ts", DIST_LIMIT],
      ];
      for (const [label, entry, limit] of bundles) {
        const outfile = join(out, `${label.replace(/\W+/g, "-")}.js`);
        execFileSync(process.execPath, [join(REPO, "scripts/bundle.mjs"), join(REPO, entry), outfile], { cwd: REPO });
        expectParser(label, readFileSync(outfile), limit);
      }
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  }, 120_000);
});
