import * as fs from "node:fs";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import {
  parseCap87Listing,
  parseDocumentedCap87Counts,
  verifyCap87Counts,
} from "../../scripts/cap87-scenarios.mjs";

const root = path.resolve(".");

function sampleListing(): string {
  const lines = ["cap87_ml_dsa_env: 27 tests, 0 benchmarks"];
  for (const set of ["ml_dsa_44", "ml_dsa_65", "ml_dsa_87"]) {
    for (let i = 1; i <= 9; i += 1) {
      lines.push(`test ${set}_verify_scenario_${String(i)}: test`);
    }
  }
  return `${lines.join("\n")}\n`;
}

describe("CAP-87 Engine scenario counting (#786)", () => {
  it("counts 27 Engine scenarios as 9 per parameter set from cargo test --list", () => {
    expect(parseCap87Listing(sampleListing())).toEqual({
      total: 27,
      ml_dsa_44: 9,
      ml_dsa_65: 9,
      ml_dsa_87: 9,
    });
  });

  it("rejects a harness test that does not name an ML-DSA parameter set", () => {
    expect(() => parseCap87Listing("test unknown_scenario: test\n")).toThrow(/does not name an ML-DSA parameter set/);
  });

  it("documents 27 Engine scenarios (9 each) separately from 24 public vectors (8 each)", () => {
    const docs = fs.readFileSync(path.join(root, "docs/cap87-conformance.md"), "utf8");
    expect(parseDocumentedCap87Counts(docs)).toEqual({
      total: 27,
      ml_dsa_44: 9,
      ml_dsa_65: 9,
      ml_dsa_87: 9,
    });
    expect(docs).toMatch(/27 Engine scenarios/);
    expect(docs).toMatch(/24 vectors/);
    expect(docs).toMatch(/local .*conformance/i);
    expect(docs).toMatch(/does \*\*not\*\* establish live Stellar network compatibility/);
  });

  it("detects drift between the reported Engine count and the harness count", () => {
    const actual = parseCap87Listing(sampleListing());
    expect(() => verifyCap87Counts(actual, { total: 27, ml_dsa_44: 9, ml_dsa_65: 9, ml_dsa_87: 9 })).not.toThrow();
    expect(() => verifyCap87Counts(actual, { total: 24, ml_dsa_44: 9, ml_dsa_65: 9, ml_dsa_87: 9 })).toThrow(
      /scenario count drift/,
    );
    expect(() =>
      verifyCap87Counts(actual, { total: 27, ml_dsa_44: 10, ml_dsa_65: 9, ml_dsa_87: 8 }),
    ).toThrow(/scenario count drift/);
  });

  it("workflow derives the Engine count from the test runner and labels both counts separately", () => {
    const workflow = fs.readFileSync(path.join(root, ".github/workflows/cap87-conformance.yml"), "utf8");
    expect(workflow).toContain("cargo test --manifest-path engine/tests/cap87-env/Cargo.toml --test cap87_ml_dsa_env -- --list");
    expect(workflow).toContain("node scripts/cap87-scenarios.mjs engine-cap87-tests.txt docs/cap87-conformance.md");
    expect(workflow).toContain("Engine Soroban Env tests (${ENGINE_SCENARIOS} scenarios: ML-DSA-44 ${ENGINE_ML_DSA_44}, ML-DSA-65 ${ENGINE_ML_DSA_65}, ML-DSA-87 ${ENGINE_ML_DSA_87})");
    expect(workflow).toContain("Independent public-vector verification (24 vectors)");
    expect(workflow).not.toContain("Engine Soroban Env tests (24 scenarios)");
  });
});
