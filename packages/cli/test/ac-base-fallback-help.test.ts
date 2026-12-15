import { describe, expect, it } from "vitest";
import { fakeDeps } from "./fake-deps.js";

// CORE-418: the --base line of the usage text names the default and the fallback refs, in order. main() is loaded
// inside the test body.

describe("pharn-guard --help", () => {
  it("AC-11: the --base line ends with Default: origin/main, else origin/master, main, master", async () => {
    const { main } = await import("../src/main.js");
    const deps = fakeDeps({});

    const code = await main(["--help"], deps);

    expect(code).toBe(0);
    const lines = deps.out.split(/\r?\n/).filter((line) => line.trim().startsWith("--base"));
    expect(lines, deps.out).toHaveLength(1);
    expect((lines[0] as string).trimEnd()).toMatch(/Default: origin\/main, else origin\/master, main, master$/);
  });
});
