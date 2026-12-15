import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// CORE-418: the docs of the npm package `pharn-guard` (named `pharn-gate` until CORE-1218) and of the CLI's default base. Each test reads the tracked
// Markdown as text; where a sentence may wrap, line breaks are read as spaces (`fold`).

const ROOT = new URL("../../../", import.meta.url);
const read = (path: string) => readFileSync(new URL(path, ROOT), "utf8");
const fold = (text: string) => text.replace(/\s+/g, " ");

/** The text of the `## <prefix>…` section, from its heading up to the next `## ` heading or the end. */
function section(text: string, heading: RegExp): string {
  const lines = text.split("\n");
  const start = lines.findIndex((line) => heading.test(line));
  if (start === -1) return "";
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => /^## /.test(line));
  return [lines[start], ...(end === -1 ? rest : rest.slice(0, end))].join("\n");
}

/** The fenced code blocks of `text`, each as its lines between the fences. */
function fencedBlocks(text: string): string[][] {
  const blocks: string[][] = [];
  let open: string[] | null = null;
  for (const line of text.split("\n")) {
    if (/^\s*(```|~~~)/.test(line)) {
      if (open === null) open = [];
      else {
        blocks.push(open);
        open = null;
      }
    } else if (open !== null) open.push(line);
  }
  return blocks;
}

/** The top-level list items of `text` (a `- ` line and its indented continuation lines), each folded. */
function listItems(text: string): string[] {
  const items: string[] = [];
  let current: string[] | null = null;
  for (const line of text.split("\n")) {
    if (/^- /.test(line)) {
      if (current) items.push(fold(current.join("\n")));
      current = [line];
    } else if (current && /^\s+\S/.test(line)) current.push(line);
    else if (current) {
      items.push(fold(current.join("\n")));
      current = null;
    }
  }
  if (current) items.push(fold(current.join("\n")));
  return items;
}

describe("docs/cli.md", () => {
  it("AC-12: opens with Run it on your repository: npx pharn-guard@<version> check in at most three lines, then the build from source", () => {
    const doc = read("docs/cli.md");
    const lines = doc.split("\n");
    const title = lines.findIndex((line) => line.trim() === "# CLI");
    expect(title).toBeGreaterThanOrEqual(0);
    const afterTitle = lines.slice(title + 1);
    const firstHeading = afterTitle.find((line) => /^## /.test(line));
    expect(firstHeading?.trim()).toBe("## Run it on your repository");
    const beforeSection = afterTitle.slice(0, afterTitle.indexOf(firstHeading as string)).join("\n");
    expect(fencedBlocks(beforeSection), "no code block comes before that section").toEqual([]);

    const run = section(doc, /^## Run it on your repository\s*$/);
    const block = fencedBlocks(run)[0] ?? [];
    const commands = block.filter((line) => line.trim() !== "");
    expect(commands.length).toBeGreaterThan(0);
    expect(block.length).toBeLessThanOrEqual(3);
    const npx = commands.find((line) => line.includes("npx pharn-guard@<version> check"));
    expect(npx, block.join("\n")).toBeDefined();
    expect(
      commands.some((line) => line !== npx && /coverage/i.test(line)),
      "a command writes a coverage report",
    ).toBe(true);
    const runText = fold(run);
    expect(runText).toMatch(/published to npm/i);
    expect(runText).toMatch(/Node(?:\.js)? 24 or later/i);

    const sectionEnd = doc.indexOf(run) + run.length;
    const build = doc.indexOf("pnpm install && pnpm build");
    expect(build, "the build from source is in docs/cli.md").toBeGreaterThanOrEqual(0);
    expect(build, "the build from source comes after that section").toBeGreaterThanOrEqual(sectionEnd);
  });

  it("AC-13: the --base entry names the fallback order, the base: line, exit 2 when none resolves, and a base at HEAD", () => {
    const entry = listItems(read("docs/cli.md")).find((item) => item.startsWith("- `--base`"));
    expect(entry).toBeDefined();
    const text = entry as string;
    expect(text).toMatch(
      /origin\/main[\s\S]*?origin\/master[\s\S]*?(?<![\w/-])main(?![\w/-])[\s\S]*?(?<![\w/-])master(?![\w/-])/,
    );
    expect(text).toContain("base: <ref> (origin/main not found)");
    expect(text).toMatch(/exit(?:s| code| with)?\s+`?2`?/i);
    expect(text).toMatch(/\bnone\b/i);
    expect(text).toMatch(/\bHEAD\b/);
    expect(text).toMatch(/no change to measure/i);
  });
});

describe("docs/RELEASING.md", () => {
  it("AC-14: describes the npm step of a release and the npm one-time setup in order", () => {
    const doc = read("docs/RELEASING.md");
    const text = fold(doc);
    expect(text).toMatch(/(?:has no|holds no|without|no) `?id-token`?(?!: write)/i);
    expect(text).toContain("id-token: write");
    expect(text).toContain("npm-publish");
    expect(text).toContain("--provenance --access public --ignore-scripts");
    expect(text).toMatch(/skip(?:s|ped)?\b[^.]*already on npm/i);

    const setup = fold(section(doc, /^## One-time setup\s*$/));
    expect(setup).not.toBe("");
    // CORE-816: the name is held by the placeholder the owner published by hand (0.0.0), not by a hand publish of the
    // first release, and the Trusted Publisher is set before the first release, which the workflow publishes.
    const environment = setup.indexOf("npm-publish");
    const placeholder = setup.search(/placeholder/i);
    const trusted = setup.indexOf("Trusted Publisher");
    expect(environment, "the setup creates the environment npm-publish").toBeGreaterThanOrEqual(0);
    expect(setup.slice(Math.max(0, environment - 200), environment)).toMatch(/environment/i);
    expect(placeholder, "the placeholder that holds the name comes after the environment").toBeGreaterThan(environment);
    expect(trusted, "the Trusted Publisher comes after the placeholder").toBeGreaterThan(placeholder);
    const hand = setup.slice(environment + "npm-publish".length, trusted);
    expect(hand).toMatch(/by hand/i);
    expect(hand).toContain("pharn-guard");
    expect(hand).toContain("`0.0.0`");
    expect(hand).toMatch(/no provenance/i);
    expect(hand).toMatch(/no `bin`, no `main` and no scripts/);
    // npm expires a Trusted Publisher that has not published within 2 days, so it is added on the release day.
    expect(setup.slice(Math.max(0, trusted - 200), trusted)).toMatch(
      /on the day of the first release[\s\S]{0,60}before the release run/i,
    );
    expect(setup.slice(trusted)).toMatch(/within 2 days[^.]*expires[^.]*deleted and created again/i);
    const publisher = setup.slice(trusted, trusted + 500);
    expect(publisher).toContain("npmjs.com");
    expect(publisher).toContain("pharn-dev/pharn-guard");
    expect(publisher).toContain("release.yml");
    expect(publisher).toContain("npm-publish");
    // The old packages name the new one when they are deprecated (CORE-1218).
    expect(setup).toMatch(/npm deprecate pharn-ci "[^"]*\bpharn-guard\b[^"]*"/);
    expect(setup).toMatch(/npm deprecate pharn-gate "[^"]*\bpharn-guard\b[^"]*"/);
  });
});

describe("SECURITY.md", () => {
  it("AC-15: names npm as the CLI's second distribution channel, how to verify a copy, what the tarball holds, and the hand-published version", () => {
    const text = fold(read("SECURITY.md"));
    const channel = text.search(/second distribution channel/i);
    expect(channel).toBeGreaterThanOrEqual(0);
    expect(text.slice(Math.max(0, channel - 300), channel + 300)).toMatch(/\bnpm\b/);
    expect(text).toContain("npm audit signatures");
    const provenance = text.search(/provenance attestation/i);
    expect(provenance).toBeGreaterThanOrEqual(0);
    expect(text).toMatch(/provenance attestation[\s\S]{0,300}workflow run[\s\S]{0,200}commit/i);
    expect(text).toMatch(
      /tarball[\s\S]{0,60}only[\s\S]{0,80}bundle[\s\S]{0,200}LICENSE[\s\S]{0,100}README\.md[\s\S]{0,200}package\.json[\s\S]{0,100}no install scripts/i,
    );
    expect(text).toMatch(/published by hand[\s\S]{0,160}no provenance|no provenance[\s\S]{0,200}published by hand/i);
  });
});

describe("docs/THREAT-MODEL.md", () => {
  it("AC-16: a Partly enforced row for the npm package and a named residual risk that cites it", () => {
    const doc = read("docs/THREAT-MODEL.md");
    const table = section(doc, /^## 2\. /);
    const rows = table.split("\n").filter((line) => /^\|\s*[A-Z]+\d+\s*\|/.test(line));
    const npmRows = rows.filter((row) => /\bnpm\b/i.test(row.split("|")[2] ?? ""));
    expect(npmRows, "one row's surface is the npm package").toHaveLength(1);
    const row = npmRows[0] as string;
    expect(row).toMatch(/Trusted Publishing/);
    expect(row).toMatch(/\bno\b[^|.]{0,40}npm token[^|.]{0,40}stored/i);
    expect(row).toMatch(/installs nothing/i);
    expect(row).toMatch(/runs no package scripts/i);
    const residual = row.search(/Residual/);
    expect(residual).toBeGreaterThanOrEqual(0);
    expect(row.slice(residual)).toMatch(/dev dependencies installed/i);
    expect(row.trimEnd()).toMatch(/\|\s*Partly enforced\s*\|$/);

    const id = (row.match(/^\|\s*([A-Z]+\d+)\s*\|/) as RegExpMatchArray)[1] as string;
    const risks = section(doc, /^## 3\. /);
    const items = risks.split(/^(?=\d+\. )/m).filter((item) => /^\d+\. /.test(item));
    expect(items.length).toBeGreaterThan(0);
    expect(items.some((item) => new RegExp(`(?<![\\w-])${id}(?![\\w-])`).test(item))).toBe(true);
  });
});

describe("README.md", () => {
  it("AC-17: the CLI mention holds npx pharn-guard check and says it works from the first release published to npm", () => {
    const paragraphs = read("README.md")
      .split(/\n\s*\n/)
      .map(fold);
    const mention = paragraphs.find((paragraph) => paragraph.includes("npx pharn-guard check"));
    expect(mention).toBeDefined();
    expect(mention as string).toMatch(/first release published to npm/i);
  });
});

describe("CHANGELOG.md", () => {
  // The release PR moves the Unreleased entries under the new `## [X.Y.Z]` heading (docs/RELEASING.md), so the entries
  // are read from Unreleased or, once moved, from the release section that holds them, through every later release;
  // `Release verify` runs this test each time.
  it("AC-18: Unreleased / Added has an entry for the npm package and one for the base fallback, each naming CORE-418", () => {
    const lines = read("CHANGELOG.md").split("\n");
    /** The list items under `### Added` in the `## ` section that starts at line `start`. */
    const addedItems = (start: number): string[] => {
      const rest = lines.slice(start + 1);
      const end = rest.findIndex((line) => /^## /.test(line));
      const body = end === -1 ? rest : rest.slice(0, end);
      const added = body.findIndex((line) => line.trim() === "### Added");
      if (added === -1) return [];
      const after = body.slice(added + 1);
      const next = after.findIndex((line) => /^### /.test(line));
      return listItems((next === -1 ? after : after.slice(0, next)).join("\n"));
    };
    // Unreleased first, then each release section in order; the first whose Added list names CORE-418 is read.
    const starts = lines.flatMap((line, i) => (/^## \[(?:Unreleased|\d+\.\d+\.\d+)\]/.test(line) ? [i] : []));
    const items = starts.map(addedItems).find((list) => list.some((item) => item.includes("CORE-418"))) ?? [];
    expect(items.length, "Unreleased or a release section has an Added list naming CORE-418").toBeGreaterThan(0);

    const npm = items.findIndex(
      (item) => item.includes("CORE-418") && /\bnpm\b/.test(item) && item.includes("pharn-ci") && /publish/i.test(item),
    );
    const fallback = items.findIndex(
      (item) =>
        item.includes("CORE-418") &&
        item.includes("origin/master") &&
        /(?<![\w/-])main(?![\w/-])/.test(item) &&
        /(?<![\w/-])master(?![\w/-])/.test(item) &&
        item.includes("origin/main"),
    );
    expect(npm, "an entry says the CLI is published to npm as pharn-ci").toBeGreaterThanOrEqual(0);
    expect(fallback, "an entry names the fallback to origin/master, main and master").toBeGreaterThanOrEqual(0);
    expect(fallback).not.toBe(npm);
  });
});

describe("the docs no longer say the CLI is unpublished", () => {
  // "Not published to npm" or "not on npm" is allowed only about one version, named in the same sentence just before
  // it ("0.14.1 is not on npm", CORE-1210). Said of the CLI or the package, it is the old "the CLI is unpublished" text.
  it("AC-19: no tracked doc says not published to npm or not on npm except of a named version, and LIMITS Distribution names pharn-guard and the build from source", () => {
    const docs = execFileSync("git", ["ls-files", "-z", "--", "docs/*.md", "docs/**/*.md"], {
      cwd: fileURLToPath(ROOT),
      encoding: "utf8",
    })
      .split("\0")
      .filter((path) => path !== "");
    expect(docs).toContain("docs/LIMITS.md");
    for (const path of new Set(["README.md", "SECURITY.md", ...docs])) {
      const text = fold(read(path));
      for (const match of text.matchAll(/\bnot (?:published to|on) npm\b/gi)) {
        const before = text.slice(Math.max(0, match.index - 60), match.index);
        const sentence = before.slice(before.lastIndexOf(". ") + 1);
        expect(sentence, `${path} says "${match[0]}" without naming a version: "…${before}${match[0]}"`).toMatch(
          /(?<![\w.])\d+\.\d+\.\d+(?![\w.])/,
        );
      }
    }

    const distribution = fold(section(read("docs/LIMITS.md"), /^## 6\. Distribution\s*$/));
    expect(distribution).not.toBe("");
    expect(distribution).toMatch(/npm[^.]{0,60}`?pharn-guard`?(?![\w/@-])|npx pharn-guard\b/i);
    expect(distribution).toMatch(
      /before the first npm release[\s\S]{0,160}(?:built|build) from source|(?:built|build) from source[\s\S]{0,200}before the first npm release/i,
    );
  });
});
