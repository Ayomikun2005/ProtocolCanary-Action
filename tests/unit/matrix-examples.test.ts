import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { execFileSync } from "node:child_process";

import { describe, expect, it } from "vitest";

/**
 * #367 / #368: structural validation of the example matrix workflows and a
 * real execution test of the aggregation script embedded in
 * matrix-aggregation.yml. Like reusable-workflow.test.ts (#366), the repo has
 * no YAML parser dependency, so validation uses a small indentation-aware
 * line reader. The embedded script is extracted verbatim from the workflow
 * source and executed with `node`, so the tested code is exactly the shipped
 * code.
 */
const CHECK_PATH = path.join(
  __dirname,
  "..",
  "..",
  ".github",
  "workflows",
  "examples",
  "matrix-check.yml",
);
const AGGREGATION_PATH = path.join(
  __dirname,
  "..",
  "..",
  ".github",
  "workflows",
  "examples",
  "matrix-aggregation.yml",
);
const CHECK_SOURCE = fs.readFileSync(CHECK_PATH, "utf8");
const AGGREGATION_SOURCE = fs.readFileSync(AGGREGATION_PATH, "utf8");

/** Collects upload-artifact step names and returns the literal (not
 * matrix-templated) ones that appear more than once — i.e. names that would
 * overwrite each other across parallel matrix legs. */
function duplicateUploadArtifactNames(source: string): string[] {
  const lines = source.split(/\r?\n/);
  const names: string[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? "";
    if (!/uses:\s*actions\/upload-artifact@/.test(line)) {
      continue;
    }
    for (let next = index + 1; next < lines.length; next += 1) {
      const candidate = lines[next] ?? "";
      if (/uses:/.test(candidate)) {
        break;
      }
      const match = /^\s*name:\s*(.+)$/.exec(candidate);
      if (match !== null) {
        names.push((match[1] ?? "").trim());
        break;
      }
    }
  }
  const literal = names.filter((name) => !name.includes("matrix."));
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const name of literal) {
    if (seen.has(name)) {
      duplicates.add(name);
    }
    seen.add(name);
  }
  return [...duplicates];
}

describe("example matrix-check workflow (#367)", () => {
  it("declares a collision-safe parallel matrix of project roots", () => {
    expect(CHECK_SOURCE).toContain("strategy:");
    expect(CHECK_SOURCE).toContain("fail-fast: false");
    expect(CHECK_SOURCE).toContain("matrix:");

    const targets = [...CHECK_SOURCE.matchAll(/- target:\s*(\S+)/g)].map((m) => m[1]);
    const roots = [...CHECK_SOURCE.matchAll(/project-root:\s*(\S+)/g)].map((m) => m[1]);
    expect(targets.length).toBeGreaterThanOrEqual(2);
    expect(roots.length).toBe(targets.length);
    expect(new Set(targets).size).toBe(targets.length);
    expect(new Set(roots).size).toBe(roots.length);
  });

  it("gives every leg a matrix-templated, collision-free artifact name", () => {
    expect(CHECK_SOURCE).toContain("name: report-${{ matrix.target }}");
    expect(duplicateUploadArtifactNames(CHECK_SOURCE)).toEqual([]);
  });

  it("disables the Action's fixed-name report upload to avoid cross-leg overwrites", () => {
    expect(CHECK_SOURCE).toContain('upload-report: "false"');
  });

  it("fails validation when matrix jobs declare duplicate literal artifact names (negative test)", () => {
    const colliding = [
      "jobs:",
      "  payments-leg:",
      "    steps:",
      "      - uses: actions/upload-artifact@v4",
      "        with:",
      "          name: report-payments",
      "  ledger-leg:",
      "    steps:",
      "      - uses: actions/upload-artifact@v4",
      "        with:",
      "          name: report-payments",
    ].join("\n");
    expect(duplicateUploadArtifactNames(colliding)).toEqual(["report-payments"]);

    // The same file made collision-free by templating the name per matrix
    // target must pass — the check keys on literal duplicates only.
    const fixed = colliding.replaceAll("name: report-payments", "name: report-${{ matrix.target }}");
    expect(duplicateUploadArtifactNames(fixed)).toEqual([]);
  });
});

describe("example matrix-aggregation workflow (#368)", () => {
  it("aggregates with always() after the matrix and downloads every report artifact", () => {
    expect(AGGREGATION_SOURCE).toContain("needs: canary-matrix");
    expect(AGGREGATION_SOURCE).toContain("if: always()");
    expect(AGGREGATION_SOURCE).toContain("uses: actions/download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333 # v8.0.2");
    expect(AGGREGATION_SOURCE).toContain("pattern: report-*");
    expect(AGGREGATION_SOURCE).toContain("merge-multiple: false");
    expect(AGGREGATION_SOURCE).toContain("EXPECTED_TARGETS:");
    expect(AGGREGATION_SOURCE).toContain("GITHUB_STEP_SUMMARY");
    expect(duplicateUploadArtifactNames(AGGREGATION_SOURCE)).toEqual([]);
  });

  /** Pulls the heredoc body of the embedded `node - <<'NODE'` step out of
   * the workflow source, so the test runs exactly what ships. */
  function extractAggregationScript(source: string): string {
    const lines = source.split(/\r?\n/);
    const start = lines.findIndex((line) => line.trim() === "node - <<'NODE'");
    expect(start, "workflow must embed the aggregation script via `node - <<'NODE'`").toBeGreaterThan(-1);
    const end = lines.findIndex((line, index) => index > start && line.trim() === "NODE");
    expect(end, "the embedded script must close with a NODE heredoc terminator").toBeGreaterThan(start);
    return lines.slice(start + 1, end).join("\n");
  }

  function runAggregation(fixture: (reportsDir: string) => void): string {
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "matrix-agg-"));
    try {
      const reportsDir = path.join(workspace, "matrix-reports");
      fs.mkdirSync(reportsDir, { recursive: true });
      fixture(reportsDir);

      const scriptPath = path.join(workspace, "aggregate.cjs");
      fs.writeFileSync(scriptPath, extractAggregationScript(AGGREGATION_SOURCE));
      const summaryPath = path.join(workspace, "summary.md");

      execFileSync(
        process.execPath,
        [scriptPath],
        {
          cwd: workspace,
          env: {
            ...process.env,
            EXPECTED_TARGETS: "payments ledger escrow",
            REPORTS_DIR: reportsDir,
            GITHUB_STEP_SUMMARY: summaryPath,
          },
        },
      );
      return fs.readFileSync(summaryPath, "utf8");
    } finally {
      fs.rmSync(workspace, { recursive: true, force: true });
    }
  }

  it("renders a consolidated table and highlights a missing target instead of crashing", () => {
    const summary = runAggregation((reportsDir) => {
      const payments = path.join(reportsDir, "report-payments");
      fs.mkdirSync(payments, { recursive: true });
      fs.writeFileSync(path.join(payments, "canary-status-payments.txt"), "target=payments\nstatus=pass\n");

      const ledger = path.join(reportsDir, "report-ledger");
      fs.mkdirSync(ledger, { recursive: true });
      fs.writeFileSync(
        path.join(ledger, "report.json"),
        JSON.stringify({
          status: "fail",
          results: [{ status: "pass" }, { status: "fail" }, { status: "error" }],
        }),
      );
      // report-escrow/ intentionally absent: the leg never uploaded.
    });

    expect(summary).toContain("| Target | Status | Passed | Warnings | Failures | Errors |");
    expect(summary).toContain("| payments | pass |");
    expect(summary).toContain("| ledger | fail | 1 | 0 | 1 | 1 |");
    expect(summary).toContain("| escrow | **missing** (no report for this target) |");
  });

  it("marks an unparseable report invalid without crashing (negative test)", () => {
    const summary = runAggregation((reportsDir) => {
      const payments = path.join(reportsDir, "report-payments");
      fs.mkdirSync(payments, { recursive: true });
      fs.writeFileSync(path.join(payments, "report.json"), "{ not valid json");
    });

    expect(summary).toContain("| payments | invalid |");
    expect(summary).toContain("**missing**");
  });

  it("aggregates successfully even when every expected artifact is missing", () => {
    const summary = runAggregation(() => {
      /* no artifacts at all */
    });
    expect(summary).toContain("**missing**");
    expect(summary).toContain("| payments | **missing**");
  });
});
describe("example matrix aggregation JSON-first behavior (#828) and checkout credentials (#829)", () => {
  const WORKFLOW_SOURCE = fs.readFileSync(AGGREGATION_PATH, "utf8");
  const CHECK_SOURCE_TEXT = fs.readFileSync(CHECK_PATH, "utf8");

  function extractScript(source: string): string {
    const lines = source.split(/\r?\n/);
    const start = lines.findIndex((line) => line.trim() === "node - <<'NODE'");
    const end = lines.findIndex((line, index) => index > start && line.trim() === "NODE");
    return lines.slice(start + 1, end).join("\n");
  }

  function runWith(fixture: (reportsDir: string) => void): string {
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "matrix-agg-jsonfirst-"));
    try {
      const reportsDir = path.join(workspace, "matrix-reports");
      fs.mkdirSync(reportsDir, { recursive: true });
      fixture(reportsDir);
      const scriptPath = path.join(workspace, "aggregate.cjs");
      fs.writeFileSync(scriptPath, extractScript(WORKFLOW_SOURCE));
      const summaryPath = path.join(workspace, "summary.md");
      execFileSync(process.execPath, [scriptPath], {
        cwd: workspace,
        env: {
          ...process.env,
          EXPECTED_TARGETS: "payments ledger escrow",
          REPORTS_DIR: reportsDir,
          GITHUB_STEP_SUMMARY: summaryPath,
        },
      });
      return fs.readFileSync(summaryPath, "utf8");
    } finally {
      fs.rmSync(workspace, { recursive: true, force: true });
    }
  }

  it("uses a valid JSON report even when the leg status text file says something else", () => {
    const summary = runWith((reportsDir) => {
      const payments = path.join(reportsDir, "report-payments");
      fs.mkdirSync(payments, { recursive: true });
      fs.writeFileSync(path.join(payments, "canary-status-payments.txt"), "target=payments\nstatus=pass\n");
      fs.writeFileSync(
        path.join(payments, "report.json"),
        JSON.stringify({ status: "fail", results: [{ status: "pass" }, { status: "error" }] }),
      );
    });

    expect(summary).toContain("| payments | fail | 1 | 0 | 0 | 1 |");
    expect(summary).not.toContain("| payments | pass |");
  });

  it("keeps malformed JSON invalid even when a status file claims a pass", () => {
    const summary = runWith((reportsDir) => {
      const payments = path.join(reportsDir, "report-payments");
      fs.mkdirSync(payments, { recursive: true });
      fs.writeFileSync(path.join(payments, "canary-status-payments.txt"), "status=pass\n");
      fs.writeFileSync(path.join(payments, "report.json"), "{ broken");
    });

    expect(summary).toContain("| payments | invalid |");
    expect(summary).not.toContain("| payments | pass |");
  });

  it("marks an incomplete JSON report explicitly instead of passing", () => {
    const summary = runWith((reportsDir) => {
      const payments = path.join(reportsDir, "report-payments");
      fs.mkdirSync(payments, { recursive: true });
      fs.writeFileSync(path.join(payments, "report.json"), JSON.stringify({ status: "pass" }));
    });

    expect(summary).toContain("| payments | incomplete |");
  });

  it("retains the status file as an explicit fallback only when no JSON report exists", () => {
    const summary = runWith((reportsDir) => {
      const payments = path.join(reportsDir, "report-payments");
      fs.mkdirSync(payments, { recursive: true });
      fs.writeFileSync(path.join(payments, "canary-status-payments.txt"), "status=warning\n");
    });

    expect(summary).toContain("| payments | warning |");
  });

  it("sets persist-credentials: false on every checkout in the example workflows", () => {
    for (const source of [WORKFLOW_SOURCE, CHECK_SOURCE_TEXT]) {
      expect(source).toMatch(/uses: actions\/checkout@[^\r\n]+\r?\n\s+with:\r?\n\s+persist-credentials: false/);
    }
  });
});

describe("CAP-87 conformance workflows (#787, #788)", () => {
  const REPO_ROOT = path.join(__dirname, "..", "..");
  const PINNED_PATH = path.join(REPO_ROOT, ".github", "workflows", "cap87-conformance.yml");
  const CURRENT_PATH = path.join(REPO_ROOT, ".github", "workflows", "cap87-current-main.yml");
  const PINNED = fs.readFileSync(PINNED_PATH, "utf8");
  const CURRENT = fs.readFileSync(CURRENT_PATH, "utf8");

  it("declares optional engine-ref and fixtures-ref dispatch inputs with empty defaults", () => {
    expect(PINNED).toMatch(/workflow_dispatch:\s*\n\s+inputs:\s*\n\s+engine-ref:/);
    expect(PINNED).toMatch(/\n\s+fixtures-ref:/);
    expect(PINNED).toContain("default: \"\"");
    expect(PINNED).toContain("a25a2338dc417ea4c90c405d6bfe796ec2d6af0b");
    expect(PINNED).toContain("734eb11a279e204c327b6e1094e0fcf6bf9ddc76");
  });

  it("keeps read-only permissions and records requested/resolved revisions as evidence", () => {
    for (const source of [PINNED, CURRENT]) {
      expect(source).toContain("permissions:");
      expect(source).toContain("contents: read");
      expect(source).not.toMatch(/contents:\s*write|pull-requests:\s*write|write-all/);
      expect(source).toContain("rev-parse --verify HEAD");
      expect(source).toContain("GITHUB_STEP_SUMMARY");
      expect(source).toContain("actions/upload-artifact@");
    }
  });

  it("adds a scheduled, manually dispatchable current-main lane separate from the pinned baseline", () => {
    expect(CURRENT).toMatch(/on:\s*\n\s+schedule:/);
    expect(CURRENT).toMatch(/workflow_dispatch:/);
    expect(CURRENT).toContain("repository: StellarCanary/Protocol-Canary");
    expect(CURRENT).toContain("repository: StellarCanary/ProtocolCanary-Fixtures");
    expect(CURRENT).toMatch(/ref: main/);
    expect(CURRENT).not.toMatch(/stellar\.org|soroban-testnet|\bPAT\b|\bsecrets\./);
  });
});
