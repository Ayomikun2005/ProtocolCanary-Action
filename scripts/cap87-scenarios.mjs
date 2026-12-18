#!/usr/bin/env node
// Counts CAP-87 Engine scenarios from `cargo test -- --list` output and checks
// those counts against the documented counts in docs/cap87-conformance.md.
// Usage: node scripts/cap87-scenarios.mjs <listing-file> <docs-file>
import fs from "node:fs";

const PARAMETER_SETS = ["ml_dsa_44", "ml_dsa_65", "ml_dsa_87"];

/**
 * Parse `cargo test -- --list` output into total and per-parameter-set counts.
 * Every enumerated test must belong to exactly one ML-DSA parameter set.
 */
export function parseCap87Listing(listing) {
  const counts = { total: 0, ml_dsa_44: 0, ml_dsa_65: 0, ml_dsa_87: 0 };
  for (const rawLine of String(listing).split(/\r?\n/)) {
    const line = rawLine.trim();
    const match = /^(.+): test$/.exec(line);
    if (match === null) {
      continue;
    }
    const name = match[1];
    const setMatch = /ml[_-]?dsa[_-]?(44|65|87)/i.exec(name);
    if (setMatch === null) {
      throw new Error(`CAP-87 test ${JSON.stringify(name)} does not name an ML-DSA parameter set`);
    }
    counts[`ml_dsa_${setMatch[1]}`] += 1;
    counts.total += 1;
  }
  return counts;
}

/**
 * Read the documented Engine scenario counts from docs/cap87-conformance.md.
 */
export function parseDocumentedCap87Counts(markdown) {
  const text = String(markdown);
  const total = /(\d+)\s+Engine scenarios\b/i.exec(text);
  const perSet = /(\d+)\s+each for ML-DSA-44,\s*ML-DSA-65,\s*and\s*ML-DSA-87/i.exec(text);
  if (total === null || perSet === null) {
    throw new Error("docs/cap87-conformance.md must state the Engine scenario total and per-parameter-set breakdown");
  }
  const each = Number(perSet[1]);
  return { total: Number(total[1]), ml_dsa_44: each, ml_dsa_65: each, ml_dsa_87: each };
}

/** Throws when the harness enumeration and documented counts disagree. */
export function verifyCap87Counts(actual, documented) {
  const keys = ["total", ...PARAMETER_SETS];
  const mismatches = keys.filter((key) => actual[key] !== documented[key]);
  if (mismatches.length > 0) {
    const detail = mismatches
      .map((key) => `${key}: harness=${String(actual[key])} docs=${String(documented[key])}`)
      .join("; ");
    throw new Error(`CAP-87 scenario count drift between test harness and docs: ${detail}`);
  }
  return actual;
}

function main(argv) {
  const listingPath = argv[0];
  const docsPath = argv[1];
  if (listingPath === undefined || docsPath === undefined) {
    throw new Error("usage: cap87-scenarios.mjs <listing-file> <docs-file>");
  }
  const actual = parseCap87Listing(fs.readFileSync(listingPath, "utf8"));
  const documented = parseDocumentedCap87Counts(fs.readFileSync(docsPath, "utf8"));
  verifyCap87Counts(actual, documented);
  process.stdout.write(
    [
      `total=${String(actual.total)}`,
      `ml_dsa_44=${String(actual.ml_dsa_44)}`,
      `ml_dsa_65=${String(actual.ml_dsa_65)}`,
      `ml_dsa_87=${String(actual.ml_dsa_87)}`,
      "",
    ].join("\n"),
  );
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main(process.argv.slice(2));
}
