import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Ajv2020 } from "ajv/dist/2020.js";
import { describe, expect, it } from "vitest";
import { FIX_KINDS, MESSAGE_FIXES, SIGNAL_FIXES } from "../src/fix/table.js";

// CORE-798: schema/fix-task.v1.json, the one fix task for an incident and for a finding of a report. The schema,
// the fixtures and docs/fix-task.md are read inside each test body.

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const read = (path: string) => readFileSync(new URL(path, `file://${ROOT}`), "utf8");
const DIR = "fixtures/fix-task/";
const ID = "https://pharn.dev/schemas/ci/fix-task.v1.json";

type Json = Record<string, unknown>;
type Errors = Array<{ instancePath: string; keyword: string }>;

function compile() {
  const schema = JSON.parse(read("schema/fix-task.v1.json")) as Json;
  const ajv = new Ajv2020({ strict: true, allErrors: true, validateFormats: false });
  const validate = ajv.compile(schema);
  const variant = (name: string) => {
    const v = ajv.getSchema(`${ID}#/$defs/${name}`);
    if (v === undefined) throw new Error(`no $defs/${name}`);
    return v;
  };
  return { schema, validate, incident: variant("incident_task"), finding: variant("finding_task") };
}

const fixtures = (kind: "valid" | "invalid") =>
  readdirSync(new URL(`${DIR}${kind}/`, `file://${ROOT}`))
    .filter((name) => name.endsWith(".json"))
    .sort()
    .map((name) => [name.slice(0, -".json".length), JSON.parse(read(`${DIR}${kind}/${name}`)) as Json] as const);

/** Every schema node with its path, not descending into `if`/`then`/`else` overlays when `overlays` is false. */
function nodes(value: unknown, overlays: boolean, path = "$", out: Array<[string, Json]> = []): Array<[string, Json]> {
  if (Array.isArray(value)) {
    for (const [i, v] of value.entries()) nodes(v, overlays, `${path}[${i}]`, out);
  } else if (value !== null && typeof value === "object") {
    const node = value as Json;
    out.push([path, node]);
    for (const [key, v] of Object.entries(node)) {
      if (!overlays && (key === "if" || key === "then" || key === "else")) continue;
      if (key === "properties" && v !== null && typeof v === "object") {
        // Property names are not keywords: descend into each property's schema.
        for (const [name, sub] of Object.entries(v as Json)) nodes(sub, overlays, `${path}.properties.${name}`, out);
      } else {
        nodes(v, overlays, `${path}.${key}`, out);
      }
    }
  }
  return out;
}

/** The leaf errors of a validation: the combinators only repeat what their branches say. */
function leaves(errors: Errors | null | undefined): string[] {
  const out = (errors ?? [])
    .filter((e) => !["if", "oneOf", "anyOf", "allOf"].includes(e.keyword))
    .map((e) => `${e.instancePath} ${e.keyword}`);
  return [...new Set(out)].sort();
}

/** Every object inside a document, with a setter that adds a key to it. */
function objectsOf(value: unknown, path = "", out: Array<[string, Json]> = []): Array<[string, Json]> {
  if (Array.isArray(value)) {
    for (const [i, v] of value.entries()) objectsOf(v, `${path}/${i}`, out);
  } else if (value !== null && typeof value === "object") {
    out.push([path, value as Json]);
    for (const [key, v] of Object.entries(value as Json)) objectsOf(v, `${path}/${key}`, out);
  }
  return out;
}

/** The `properties` of a `$defs` entry. */
function propertiesOf(schema: Json, name: string): Json {
  const def = (schema.$defs as Record<string, Json | undefined>)[name];
  if (def === undefined) throw new Error(`no $defs/${name}`);
  return def.properties as Json;
}

const FENCE = /^<<untrusted-([0-9a-f]{16}) ([\s\S]*) untrusted-([0-9a-f]{16})>>$/;
const sha256 = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");

describe("schema/fix-task.v1.json", { timeout: 60_000 }, () => {
  it("compiles strictly, has its $id under https://pharn.dev/schemas/ci/, and is one of two closed variants", () => {
    const { schema } = compile();
    expect(schema.$id).toBe(ID);
    expect(schema.$schema).toBe("https://json-schema.org/draft/2020-12/schema");
    expect(schema).not.toHaveProperty("properties");
    expect(schema.oneOf).toEqual([{ $ref: "#/$defs/incident_task" }, { $ref: "#/$defs/finding_task" }]);
    expect(propertiesOf(schema, "incident_task").source).toEqual({ const: "incident" });
    expect(propertiesOf(schema, "finding_task").source).toEqual({ const: "finding" });
  });

  it("is closed at every level: every object schema outside the if/then overlays has additionalProperties false", () => {
    const { schema } = compile();
    const objects = nodes(schema, false).filter(
      ([path, node]) => path !== "$" && ("properties" in node || node.type === "object"),
    );
    expect(objects.length).toBeGreaterThanOrEqual(15);
    for (const [path, node] of objects) expect(node.additionalProperties, path).toBe(false);
    // The overlays only narrow properties a closed object already declares.
    for (const [path, node] of nodes(schema, true)) {
      if (!("additionalProperties" in node) && "properties" in node) {
        expect(path, "an open object outside the overlays").toMatch(/\.(if|then)\b/);
      }
    }
  });

  it("gives every string a grammar or a cap, and every string without maxLength a pattern with no unbounded repeat", () => {
    const { schema } = compile();
    let strings = 0;
    for (const [path, node] of nodes(schema, true)) {
      const type = node.type;
      const isString = type === "string" || (Array.isArray(type) && type.includes("string"));
      if (!isString) continue;
      strings += 1;
      const bounded = "pattern" in node || "maxLength" in node || "enum" in node || "const" in node;
      expect(bounded, path).toBe(true);
      if (!("maxLength" in node) && !("enum" in node) && !("const" in node)) {
        const pattern = node.pattern as string;
        expect(pattern.startsWith("^") && pattern.endsWith("$"), `${path} is anchored`).toBe(true);
        // A + or * inside a character class is a literal character, not a repeat.
        const repeats = pattern.replace(/\[(?:\\.|[^\]\\])*\]/g, "[]");
        expect(/[*+]/.test(repeats), `${path} has a bounded length`).toBe(false);
      }
    }
    expect(strings).toBeGreaterThanOrEqual(20);
  });

  it("names exactly the fixable fix kinds of the report: every kind but request-review, split-pr and none", () => {
    const { schema } = compile();
    const finding = propertiesOf(schema, "finding_task").finding as Json;
    const kinds = ((finding.properties as Json).kind as Json).enum as string[];
    expect(kinds).toEqual(FIX_KINDS.filter((k) => !["request-review", "split-pr", "none"].includes(k)));
  });

  it("accepts every valid fixture, and they cover the cases the issue names", () => {
    const { validate } = compile();
    const valid = fixtures("valid");
    for (const [name, doc] of valid) expect(validate(doc), `${name}: ${JSON.stringify(validate.errors)}`).toBe(true);

    const names = valid.map(([name]) => name);
    for (const name of ["incident-matched-pr", "incident-no-pr", "incident-observatory-example"]) {
      expect(names).toContain(name);
    }
    const incidents = valid.filter(([, d]) => d.source === "incident").map(([, d]) => d);
    const findings = valid.filter(([, d]) => d.source === "finding").map(([, d]) => d);
    expect(incidents.some((d) => (d.match as Json).outcome === "matched")).toBe(true);
    expect(incidents.some((d) => (d.match as Json).outcome !== "matched")).toBe(true);
    for (const source of ["phargus", "otlp", "sentry", "posthog"]) {
      for (const trust of ["keyed", "public"]) {
        expect(names, `${source} ${trust}`).toContain(`incident-${source}-${trust}`);
        const doc = valid.find(([n]) => n === `incident-${source}-${trust}`)?.[1] as Json;
        expect((doc.incident as Json).source).toBe(source);
        expect((doc.incident as Json).trust).toBe(trust);
      }
    }
    for (const kind of ["add-test", "restore-test", "restore-assertion", "revert-config", "remove-dependency"]) {
      expect(
        findings.filter((d) => (d.finding as Json).kind === kind),
        kind,
      ).toHaveLength(1);
    }
    for (const docs of [incidents, findings]) {
      expect(docs.some((d) => "allowed_paths" in d)).toBe(true);
      expect(docs.some((d) => !("allowed_paths" in d))).toBe(true);
    }
    expect(valid.some(([, d]) => Array.isArray(d.untrusted) && d.untrusted.length === 3)).toBe(true);
  });

  it("keeps the valid fixtures honest on what a reader checks beyond the schema", () => {
    for (const [name, doc] of fixtures("valid")) {
      const repo = doc.repository as Json;
      expect((doc.allowed_actions as Json).repository, name).toBe(`${repo.owner}/${repo.name}`);
      for (const item of (doc.untrusted as Json[] | undefined) ?? []) {
        const fence = FENCE.exec(item.text as string);
        expect(fence, name).not.toBeNull();
        expect(fence?.[1], `${name}: opening fence`).toBe(doc.nonce);
        expect(fence?.[3], `${name}: closing fence`).toBe(doc.nonce);
        expect(item.sha256, `${name}: sha256 of the content`).toBe(sha256(fence?.[2] ?? ""));
      }
      if (doc.source === "finding") {
        // The kind is the one core gives the code (and the signal id), so the converter cannot pick another.
        const finding = doc.finding as Json;
        const code = finding.code as keyof typeof MESSAGE_FIXES;
        expect(MESSAGE_FIXES[code]?.kind, name).toBe(finding.kind);
        if (finding.signal !== undefined) {
          expect(SIGNAL_FIXES[finding.signal as keyof typeof SIGNAL_FIXES]?.kind, name).toBe(finding.kind);
        }
        for (const range of (finding.lines as Json[] | undefined) ?? []) {
          expect(range.start as number, `${name}: start <= end`).toBeLessThanOrEqual(range.end as number);
        }
      }
    }
  });

  it("refuses every invalid fixture for its own reason", () => {
    const { validate, incident, finding } = compile();
    const EXPECTED: Record<string, string[]> = {
      "base-commit-grammar": ["/base_commit pattern"],
      "branch-prefix-git-refused": ["/allowed_actions/branch_prefix pattern"],
      "branch-prefix-grammar": ["/allowed_actions/branch_prefix pattern"],
      "cannot-tell-matched": ["/match/outcome enum"],
      "class-name-sentence": ["/incident/class_name pattern"],
      "class-name-too-long": ["/incident/class_name pattern"],
      "finding-kind-none": ["/finding/kind enum"],
      "finding-kind-request-review": ["/finding/kind enum"],
      "finding-kind-split-pr": ["/finding/kind enum"],
      "finding-with-incident": [" additionalProperties"],
      "finding-without-finding": [" required"],
      "fix-new-not-matched": ["/match/outcome const"],
      "frames-eleven": ["/frames maxItems"],
      "function-with-space": ["/frames/0/function pattern"],
      "id-grammar": ["/id pattern"],
      "id-too-long": ["/id pattern"],
      "incident-id-grammar": ["/incident/id pattern"],
      "incident-with-finding": [" additionalProperties"],
      "incident-without-incident": [" required"],
      "integer-over-max": ["/frames/0/line maximum"],
      "lines-covered-no-lines": ["/finding required"],
      "lines-covered-no-matched-frame": ["/frames contains", "/frames/0/matched const", "/frames/1/matched const"],
      "match-outcome-none": ["/match required", "/match/outcome const", "/match/outcome enum"],
      "matched-without-pr": ["/match additionalProperties", "/match required", "/match/outcome enum"],
      "may-push-default-branch": ["/allowed_actions/may_push_default_branch const"],
      "message-code-grammar": ["/finding/code pattern"],
      "must-prove-without-gate": ["/must_prove contains", "/must_prove/0 const"],
      "must-prove-wrong-variant": ["/must_prove/0 enum"],
      "network-egress-any": ["/allowed_actions/network_egress enum"],
      "not-matched-with-pr": ["/match additionalProperties", "/match required", "/match/outcome const"],
      "path-absolute": ["/finding/path pattern"],
      "path-dotdot": ["/frames/0/path pattern"],
      "public-source-rule-keyed": ["/incident/trust const"],
      "public-started-by-rule": ["/frames/1/matched const", "/incident/trust const"],
      "public-unmatched-frame": ["/frames/1/matched const"],
      "schema-wrong": ["/schema const"],
      "signal-p12": ["/finding/signal pattern"],
      "signature-grammar": ["/incident/signature pattern"],
      "started-by-rule-not-fix-new": ["/decided_by/rule const"],
      "timestamp-impossible": ["/created_at pattern"],
      "unknown-incident-source": ["/incident/source enum"],
      "unknown-key-allowed-actions": ["/allowed_actions additionalProperties"],
      "unknown-key-finding": ["/finding additionalProperties"],
      "unknown-key-frame": ["/frames/0 additionalProperties"],
      "unknown-key-incident": ["/incident additionalProperties"],
      "unknown-key-top": [" additionalProperties"],
      "unknown-source": ["/source const"],
      "unknown-trust": ["/incident/trust const", "/incident/trust enum"],
      "untrusted-bidi": ["/untrusted/0/text pattern"],
      "untrusted-closes-fence": ["/untrusted/0/text pattern"],
      "untrusted-escape-printable": ["/untrusted/0/text pattern"],
      "untrusted-fence-mismatch": ["/untrusted/0/text pattern"],
      "untrusted-fourth-item": ["/untrusted maxItems"],
      "untrusted-no-sha256": ["/untrusted/0 required"],
      "untrusted-no-source": ["/untrusted/0 required"],
      "untrusted-raw-control-char": ["/untrusted/0/text pattern"],
      "untrusted-raw-newline": ["/untrusted/0/text pattern"],
      "untrusted-source-wrong-variant": ["/untrusted/0/source enum"],
      "untrusted-tag-character": ["/untrusted/0/text pattern"],
      "untrusted-text-over-cap": ["/untrusted/2/text maxLength"],
      "untrusted-unfenced": ["/untrusted/0/text pattern"],
      "untrusted-variation-selector": ["/untrusted/0/text pattern"],
      "untrusted-without-nonce": [" dependentRequired"],
    };
    const invalid = fixtures("invalid");
    expect(invalid.map(([name]) => name)).toEqual(Object.keys(EXPECTED).sort());
    for (const [name, doc] of invalid) {
      expect(validate(doc), name).toBe(false);
      // Against the variant its source names (an unknown source fails both): only the expected errors, so a
      // fixture is refused for the reason it is named after and not for an incidental one.
      const variant = doc.source === "finding" ? finding : incident;
      expect(variant(doc), name).toBe(false);
      expect(leaves(variant.errors as Errors), name).toEqual(EXPECTED[name]);
    }
  });

  it("refuses an unknown key added to any object of any valid fixture", () => {
    const { validate } = compile();
    let checked = 0;
    for (const [name, doc] of fixtures("valid")) {
      const count = objectsOf(doc).length;
      for (let i = 0; i < count; i += 1) {
        const copy = structuredClone(doc);
        const [path, target] = objectsOf(copy)[i] as [string, Json];
        target.unexpected = true;
        expect(validate(copy), `${name}${path}`).toBe(false);
        checked += 1;
      }
    }
    expect(checked).toBeGreaterThanOrEqual(150);
  });

  it("bounds the largest document it accepts below the 8,000-token cap (N4) at 3 characters per token", () => {
    const { validate } = compile();
    const base = JSON.parse(read(`${DIR}valid/incident-untrusted-three.json`)) as Json;
    const hex = (n: number, i: number) => `${i.toString(16)}`.padStart(n, "a");
    const path = (i: number) => `${"p".repeat(250)}/${String(i).padStart(5, "0")}`;
    const nonce = base.nonce as string;
    // Every capped field at its cap, every integer at its maximum, and content whose every character doubles in JSON.
    const big = Number.MAX_SAFE_INTEGER;
    const owner = "o".repeat(39);
    const repo = "r".repeat(100);
    const content = '"'.repeat(512);
    const max: Json = {
      ...base,
      id: "i".repeat(64),
      created_at: "2026-12-14T10:02:12.000Z",
      repository: { owner, name: repo, github_repo_id: big },
      allowed_paths: Array.from({ length: 20 }, (_, i) => `${path(i)}/`),
      allowed_actions: {
        ...(base.allowed_actions as Json),
        repository: `${owner}/${repo}`,
        branch_prefix: `${"b".repeat(32)}/`,
      },
      decided_by: { ...(base.decided_by as Json), rules_version: 65535, decided_at: "2026-12-14T10:02:11.000Z" },
      incident: {
        ...(base.incident as Json),
        id: "n".repeat(64),
        environment: `e${"e".repeat(31)}`,
        class_name: `*E${"x".repeat(62)}`,
        error_code: "C".repeat(64),
        origin: "rejection",
        runtime: { name: `r${"r".repeat(31)}`, version: `1${"v".repeat(31)}` },
      },
      frames: Array.from({ length: 10 }, (_, i) => ({
        path: path(i),
        line: big,
        column: big,
        function: `f${"n".repeat(127)}`,
        matched: true,
      })),
      match: {
        ...(base.match as Json),
        pull_request: big,
        merged_at: "2026-12-13T16:40:00.000Z",
        gate: {
          verdict: "fail",
          finding_codes: Array.from({ length: 20 }, (_, i) => `C${String(i).padStart(63, "X")}`),
        },
      },
      evidence: Array.from({ length: 10 }, (_, i) => ({
        commit: hex(64, i),
        first_seen: "2026-12-13T16:52:00.000Z",
        last_seen: "2026-12-14T10:01:00.000Z",
        errors: big,
        requests: big,
      })),
      untrusted: Array.from({ length: 3 }, () => ({
        field: "error_message",
        source: "posthog",
        sha256: sha256(content),
        truncated: true,
        text: `<<untrusted-${nonce} ${content} untrusted-${nonce}>>`,
      })),
    };
    expect(validate(max), JSON.stringify(validate.errors)).toBe(true);
    // A string one character past any cap, or an integer past its maximum, is refused: so this is the largest.
    expect(validate({ ...max, id: "i".repeat(65) })).toBe(false);
    expect(validate({ ...max, repository: { owner, name: repo, github_repo_id: big + 1 } })).toBe(false);
    // 18,948 characters today; the docs page names the bound.
    expect(JSON.stringify(max).length).toBeLessThanOrEqual(24_000);
  });

  it("is described by docs/fix-task.md: who writes it, who reads it, that every field is data, and every field name", () => {
    const { schema } = compile();
    const page = read("docs/fix-task.md");
    expect(page).toContain("schema/fix-task.v1.json");
    expect(page).toMatch(/pharn-app writes/);
    expect(page).toMatch(/pharn-loop/);
    expect(page).toMatch(/every field is data/i);
    expect(page).toContain("^[A-Za-z0-9_-]{1,64}$");
    const names = new Set<string>();
    for (const [path] of nodes(schema, false)) {
      const m = /\.properties\.([a-z_]+)$/.exec(path);
      if (m) names.add(m[1] as string);
    }
    for (const name of names) expect(page, name).toContain(`\`${name}\``);
  });
});
