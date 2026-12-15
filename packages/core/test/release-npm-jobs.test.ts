import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// CORE-418: the two npm jobs of .github/workflows/release.yml, read as text. This holds the split the docs and
// threat-model row G3 describe: the job that installs and builds has no id-token, the only job with id-token: write
// publishes a prebuilt tarball with Trusted Publishing and installs nothing. It reads the workflow and nothing
// else: no release is run and npm is never reached.

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const workflow = readFileSync(`${ROOT}.github/workflows/release.yml`, "utf8");

/** The lines without a YAML comment (a whole line or the end of one), so a comment cannot satisfy or fail a check. */
function withoutComments(lines: string[]): string {
  return lines
    .filter((line) => !/^\s*#/.test(line))
    .map((line) => line.replace(/\s+#\s.*$/, ""))
    .join("\n");
}

/** The lines of one job (`  <id>:` up to the next job), without comments. */
function job(id: string): string {
  const lines = workflow.split("\n");
  const start = lines.indexOf(`  ${id}:`);
  expect(start, `release.yml has a job ${id}`).toBeGreaterThan(-1);
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    if (/^ {2}[A-Za-z][\w-]*:$/.test(lines[i] as string)) {
      end = i;
      break;
    }
  }
  return withoutComments(lines.slice(start, end));
}

const code = withoutComments(workflow.split("\n"));

const REQUIRED_CHECKS = [
  "ci",
  "Action pins",
  "gitleaks",
  "Analyze (javascript-typescript)",
  "Socket Security: Project Report",
  "Socket Security: Pull Request Alerts",
];

describe("release.yml npm jobs (CORE-418)", () => {
  it("names the two jobs as the docs do, and no job name collides with a required check", () => {
    expect(job("npm-pack")).toContain("    name: Release npm pack");
    expect(job("npm-publish")).toContain("    name: Release npm publish");
    const names = [...code.matchAll(/^ {4}name: (.+)$/gm)].map((match) => (match[1] as string).trim());
    expect(names.length).toBeGreaterThanOrEqual(5);
    for (const required of REQUIRED_CHECKS) expect(names, required).not.toContain(required);
  });

  it("gives id-token: write to the publish job only, and contents: write to the tag job only", () => {
    expect(code.match(/id-token: write/g) ?? []).toHaveLength(1);
    expect(job("npm-publish")).toContain("id-token: write");
    expect(job("npm-pack")).not.toContain("id-token");
    expect(code.match(/contents: write/g) ?? []).toHaveLength(1);
    expect(job("publish")).toContain("contents: write");
    expect(job("npm-publish")).toContain("contents: read");
    expect(job("npm-pack")).toContain("contents: read");
  });

  it("builds the tarball in a job that runs after verify, runs on a dry run, and stages it with the script", () => {
    const pack = job("npm-pack");
    expect(pack).toMatch(/needs: verify\b/);
    expect(pack).not.toMatch(/^\s+if:/m);
    expect(pack).toContain("pnpm install --frozen-lockfile");
    expect(pack).toContain("pnpm build");
    expect(pack).toContain("node scripts/npm-package.mjs");
    expect(pack).toContain("npm pack");
    expect(pack).toContain("--version");
    expect(pack).toContain("actions/upload-artifact@");
    expect(pack).toContain("name: npm-tarball");
  });

  it("publishes in the npm-publish environment, after the tag exists, never on a dry run", () => {
    const publish = job("npm-publish");
    expect(publish).toMatch(/needs: \[verify, npm-pack, publish\]/);
    expect(publish).toMatch(/if: \$\{\{ !inputs\.dry_run \}\}/);
    expect(publish).toContain("environment: npm-publish");
    expect(publish).toContain("actions/download-artifact@");
    expect(publish).toContain("name: npm-tarball");
  });

  it("publishes the prebuilt tarball with provenance and no package script, from a job that installs nothing", () => {
    const publish = job("npm-publish");
    expect(publish).toContain("--provenance --access public --ignore-scripts");
    expect(publish).toContain("registry.npmjs.org/pharn-gate/");
    expect(publish).toContain("registry-url: https://registry.npmjs.org");
    expect(publish).not.toContain("actions/checkout");
    expect(publish).not.toMatch(/\bpnpm\b|npm ci|npm install|npm i |npx /);
  });

  // CORE-1210: `pharn-gate` on npm is deprecated, and a new version would be `latest` without the deprecation, so the
  // publish job fails before it checks the registry, downloads the tarball or publishes. CORE-1218 removes the step
  // when it renames the package to `pharn-guard`.
  it("refuses the deprecated pharn-gate before the registry check, the download and the publish", () => {
    const publish = job("npm-publish");
    const lines = publish.split("\n");
    const start = lines.findIndex((line) => line.trim() === "- name: Refuse the deprecated package");
    expect(start, "npm-publish has a step named Refuse the deprecated package").toBeGreaterThan(-1);
    const rest = lines.slice(start + 1);
    const next = rest.findIndex((line) => /^ {6}- /.test(line));
    const step = (next === -1 ? rest : rest.slice(0, next)).join("\n");
    expect(step).not.toMatch(/^\s+if:/m);
    expect(step).toContain("::error::pharn-gate on npm is deprecated");
    expect(step).toMatch(/^\s+exit 1$/m);

    const refuse = publish.indexOf("- name: Refuse the deprecated package");
    for (const later of ["- name: Registry check", "actions/download-artifact@", "- name: Publish"]) {
      const at = publish.indexOf(later);
      expect(at, `npm-publish has ${later}`).toBeGreaterThan(-1);
      expect(refuse, `the refusal comes before ${later}`).toBeLessThan(at);
    }
  });

  it("keeps no npm token anywhere in the workflow", () => {
    expect(code).not.toMatch(/NODE_AUTH_TOKEN|NPM_TOKEN|secrets\./);
  });
});
