import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { Report } from "../src/report.js";

// CORE-443: the comment's footer explains a refused upload — fixed words per code, the code itself, and a link only
// when it is an https origin plus `/` or `/<slug>/repos`. Without a refusal the rendering is byte-identical.

const ROOT = new URL("../../../", import.meta.url);
const read = (path: string) => readFileSync(new URL(path, ROOT), "utf8");
const golden = () => JSON.parse(read("fixtures/golden/report.json")) as Report;

const REPOS = "https://pharn.dev/acme-team/repos";

// Core's index loads cold, which can take seconds on a loaded host.
describe("the refused-upload line in the rendering", { timeout: 60_000 }, () => {
  it("puts one line and an empty line before the footer's ---, and nothing else moves", async () => {
    const { renderMarkdown } = await import("@pharn-guard/core");
    const report = golden();
    const plain = renderMarkdown(report);

    const refused = renderMarkdown(report, { uploadRefusal: { code: "repo_not_enabled", url: REPOS } });
    const lines = refused.split("\n");
    const footer = lines.lastIndexOf("---");
    expect(lines[footer - 2]).toBe(
      `The run was not uploaded to pharn.dev: this repository is not checked by Pharn (\`repo_not_enabled\`). [Turn it on in the workspace's repository list](${REPOS}).`,
    );
    expect(lines[footer - 1]).toBe("");
    expect([...lines.slice(0, footer - 2), ...lines.slice(footer)].join("\n")).toBe(plain);
  });

  it("has fixed words for each code and links pharn.dev's root as such", async () => {
    const { renderMarkdown } = await import("@pharn-guard/core");
    const report = golden();
    expect(renderMarkdown(report, { uploadRefusal: { code: "repo_over_plan_limit", url: REPOS } })).toContain(
      `this repository is over the workspace plan's repository limit (\`repo_over_plan_limit\`). [Open the workspace's repository list](${REPOS}).`,
    );
    expect(
      renderMarkdown(report, { uploadRefusal: { code: "installation_suspended", url: "https://pharn.dev/" } }),
    ).toContain(
      "the Pharn GitHub App installation is suspended (`installation_suspended`). [Open pharn.dev](https://pharn.dev/).",
    );
  });

  it("drops a link that is not an https origin with / or /<slug>/repos, and renders nothing for an unknown code", async () => {
    const { renderMarkdown } = await import("@pharn-guard/core");
    const report = golden();
    for (const url of [
      "http://pharn.dev/acme/repos",
      "https://pharn.dev/acme/settings",
      "https://pharn.dev/a)[x](https://evil.example/repos",
      "https://pharn.dev/acme/repos?x=1",
      "javascript:alert(1)",
    ]) {
      const text = renderMarkdown(report, { uploadRefusal: { code: "repo_not_enabled", url } });
      const line = text.split("\n").find((l) => l.startsWith("The run was not uploaded to pharn.dev:"));
      expect(line, url).toBe(
        "The run was not uploaded to pharn.dev: this repository is not checked by Pharn (`repo_not_enabled`).",
      );
    }
    const unknown = renderMarkdown(report, {
      uploadRefusal: { code: "something_new" as "repo_not_enabled", url: REPOS },
    });
    expect(unknown).toBe(renderMarkdown(report));
  });
});
