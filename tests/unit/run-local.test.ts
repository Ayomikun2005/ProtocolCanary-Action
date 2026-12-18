import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

/*
 * Issue #437: the local runner script's contract, exercised the way its
 * users would: by spawning `node scripts/run-local.mjs` as a subprocess.
 *
 * The Action scenarios use tests/fixtures/mock-canary.cjs as the engine and
 * the same MOCK_CANARY_SCENARIO selection end-to-end.test.ts uses. Nothing
 * here touches a network and nothing installs anything — the script itself
 * refuses to.
 *
 * On Windows a Node script cannot be the executable the Action looks for
 * (`stellar-canary.exe` there), so the process-level Action scenarios, like
 * their end-to-end.test.ts counterparts, are skipped on win32.
 */

const SCRIPT = path.join(__dirname, "..", "..", "scripts", "run-local.mjs");
const MOCK_ENGINE = path.join(__dirname, "..", "fixtures", "mock-canary.cjs");
const DIST = path.join(__dirname, "..", "..", "dist", "index.js");

interface RunResult {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

function runScript(
  args: string[],
  options: { timeoutMs?: number; signal?: NodeJS.Signals; env?: Record<string, string>; scriptPath?: string } = {},
): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [options.scriptPath ?? SCRIPT, ...args], {
      env: { ...process.env, ...options.env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.on("error", reject);
    child.on("close", (code, signal) => {
      resolve({ code: code ?? (signal !== null ? 128 : 1), stdout, stderr });
    });
    if (options.signal !== undefined) {
      setTimeout(() => child.kill(options.signal), options.timeoutMs);
    }
  });
}

function commonActionArgs(tmpDir: string, engine: string = MOCK_ENGINE): string[] {
  const fixturesDir = path.join(tmpDir, "fixtures-checked-for-existence");
  fs.mkdirSync(fixturesDir, { recursive: true });
  return [
    "--engine",
    engine,
    "--fixtures-dir",
    fixturesDir,
    "--input",
    "version=0.1.0",
    "--input",
    "upload-report=false",
    "--input",
    "timeout-minutes=1",
    // #433: the engine runs with an explicit allow-list, so the mock's
    // scenario switch travels through the same `engine-env-passthrough`
    // input a workflow would use.
    "--input",
    "engine-env-passthrough=MOCK_CANARY_SCENARIO",
  ];
}

// The number of `canary-run-local-*` temp dirs the script creates must not
// change across a run: it cleans up on every path, including failures.
function listTemp(): string[] {
  return fs.readdirSync(os.tmpdir()).filter((entry) => entry.startsWith("canary-run-local-"));
}

// The process-level scenarios drive the built Action against the mock engine,
// which cannot run as `stellar-canary.exe` on Windows (same reason
// end-to-end.test.ts is skipIf(win32)); they also need a built dist/.
// Evaluated at collection time, before the negative suite moves dist/.
const skipProcessScenarios = process.platform === "win32" || !fs.existsSync(DIST);

describe("scripts/run-local.mjs (local runner script)", () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "run-local-test-"));
    // Scenario selection travels from this process to the child Action via
    // the environment, exactly as it does on a runner.
    for (const key of ["MOCK_CANARY_SCENARIO", "GITHUB_OUTPUT", "GITHUB_STEP_SUMMARY", "GITHUB_ENV", "RUNNER_TEMP", "CARGO_HOME"]) {
      delete process.env[key];
    }
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("--help documents every option", async () => {
    const result = await runScript(["--help"]);
    expect(result.code).toBe(0);
    const expected = [
      "--engine",
      "--fixtures-dir",
      "--input",
      "--protocol",
      "--help",
      "GITHUB_OUTPUT",
      "GITHUB_STEP_SUMMARY",
      "GITHUB_ENV",
      "RUNNER_TEMP",
      "Action-owned install root",
      "npm run build",
    ];
    for (const token of expected) {
      expect(result.stdout).toContain(token);
    }
  });

  it("without --engine it exits non-zero, says so, and installs nothing", async () => {
    const before = listTemp();
    const result = await runScript(["--input", "version=0.1.0"]);
    expect(result.code).not.toBe(0);
    expect(result.stderr).toContain("--engine");
    expect(result.stderr).toContain("never installs");
    expect(listTemp()).toEqual(before);
  });

  it.skipIf(skipProcessScenarios)("pass: prints status=pass, the summary, and exits 0", async () => {
    const before = listTemp();
    const result = await runScript([...commonActionArgs(tmpDir)], { env: { MOCK_CANARY_SCENARIO: "pass" } });

    expect(result.code).toBe(0);
    expect(result.stdout).toContain("status=pass");
    expect(result.stdout).toContain("✅ **PASS**");
    expect(result.stdout).toContain("=== Action outputs ===");
    expect(result.stdout).toContain("=== Job summary");
    expect(result.stdout).toContain("=== Annotations on stdout ===");
    expect(result.stdout).toContain("Action exit code: 0");
    expect(listTemp()).toEqual(before);
  }, 60_000);

  it.skipIf(skipProcessScenarios)("fail: exits with the Action's non-zero status and prints the annotations", async () => {
    const before = listTemp();
    const result = await runScript([...commonActionArgs(tmpDir)], { env: { MOCK_CANARY_SCENARIO: "fail" } });

    expect(result.code).toBe(1);
    expect(result.stdout).toContain("status=fail");
    expect(result.stdout).toContain("❌ **NOT READY**");
    expect(result.stdout).toContain("::error");
    expect(result.stdout).toContain("Action exit code: 1");
    expect(listTemp()).toEqual(before);
  }, 60_000);

  it.skipIf(skipProcessScenarios)("forwards valid config file to the Action environment", async () => {
    const configFile = path.join(tmpDir, "valid-config.toml");
    fs.writeFileSync(configFile, "# canary config\n");

    const wrapperEngine = path.join(tmpDir, "mock-canary-wrapper.cjs");
    const capturedArgsFile = path.join(tmpDir, "captured-check-args.json");
    const wrapperContent = `#!/usr/bin/env node
"use strict";
const fs = require("node:fs");
const { spawnSync } = require("node:child_process");

const args = process.argv.slice(2);
if (args[0] === "check") {
  fs.writeFileSync(${JSON.stringify(capturedArgsFile)}, JSON.stringify(args));
}
const child = spawnSync(process.execPath, [${JSON.stringify(MOCK_ENGINE)}, ...args], {
  stdio: "inherit",
  env: process.env,
});
process.exit(child.status ?? (child.signal !== null ? 1 : 0));
`;
    fs.writeFileSync(wrapperEngine, wrapperContent, { mode: 0o755 });

    const before = listTemp();
    const result = await runScript(
      [
        ...commonActionArgs(tmpDir, wrapperEngine),
        "--input",
        `config=${configFile}`,
      ],
      { env: { MOCK_CANARY_SCENARIO: "pass" } },
    );

    expect(result.code).toBe(0);
    expect(result.stdout).toContain("status=pass");

    expect(fs.existsSync(capturedArgsFile)).toBe(true);
    const capturedArgs = JSON.parse(fs.readFileSync(capturedArgsFile, "utf8")) as string[];
    const configFlagIndex = capturedArgs.indexOf("--config");
    expect(configFlagIndex).toBeGreaterThanOrEqual(0);
    expect(capturedArgs[configFlagIndex + 1]).toBe(configFile);

    expect(listTemp()).toEqual(before);
  }, 60_000);
});

describe("scripts/run-local.mjs negative cases", () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "run-local-test-"));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("a missing dist/index.js is a clear error naming 'npm run build'", async () => {
    // Give the script a private root with no dist bundle. Renaming the real
    // committed bundle races with bundle-guard.test.ts, which reads it in a
    // different Vitest worker.
    const isolatedScript = path.join(tmpDir, "scripts", "run-local.mjs");
    fs.mkdirSync(path.dirname(isolatedScript), { recursive: true });
    fs.copyFileSync(SCRIPT, isolatedScript);
    const result = await runScript(["--engine", MOCK_ENGINE, "--input", "version=0.1.0"], {
      scriptPath: isolatedScript,
    });
    expect(result.code).not.toBe(0);
    expect(result.stderr).toContain("npm run build");
  });

  it("a fixtures directory that does not exist is rejected without running the Action", async () => {
    const result = await runScript([
      "--engine",
      MOCK_ENGINE,
      "--fixtures-dir",
      path.join(tmpDir, "absolutely-not-here"),
      "--input",
      "version=0.1.0",
    ]);
    expect(result.code).not.toBe(0);
    expect(result.stderr).toContain("does not exist");
  });

  it("an --input without '=' is rejected with usage guidance and exit code 2", async () => {
    const result = await runScript(["--engine", MOCK_ENGINE, "--input", "version"]);
    expect(result.code).toBe(2);
    expect(result.stderr).toContain("NAME=VALUE");
  });

  it("an --input with no following value is a usage error (exit 2)", async () => {
    const result = await runScript(["--engine", MOCK_ENGINE, "--input"]);
    expect(result.code).toBe(2);
    expect(result.stderr).toContain("--input requires a value");
  });

  it("an --input with an empty name is rejected with exit code 2", async () => {
    const result = await runScript(["--engine", MOCK_ENGINE, "--input", "=value"]);
    expect(result.code).toBe(2);
    expect(result.stderr).toContain("NAME=VALUE");
  });

  it("an --input with an empty value is rejected with exit code 2", async () => {
    const before = listTemp();
    const result = await runScript(["--engine", MOCK_ENGINE, "--input", "version="]);
    expect(result.code).toBe(2);
    expect(result.stderr).toContain("non-empty value");
    expect(result.stderr).toContain("version");
    expect(listTemp()).toEqual(before);
  });

  it("accepts space-separated --input NAME=VALUE pairs", async () => {
    // Parsing succeeded if the run gets past argument handling to the engine
    // path check; only the parse contract is asserted here.
    const result = await runScript([
      "--engine",
      path.join(tmpDir, "no-such-engine"),
      "--input",
      "version=0.1.0",
      "--input",
      "allow-empty=true",
    ]);
    expect(result.code).toBe(2);
    expect(result.stderr).toContain("engine path does not exist");
    expect(result.stderr).not.toContain("NAME=VALUE");
    expect(result.stderr).not.toContain("non-empty value");
  });

  it("an engine path that does not exist is rejected without running the Action", async () => {
    const result = await runScript(["--engine", path.join(tmpDir, "no-such-engine")]);
    expect(result.code).not.toBe(0);
    expect(result.stderr).toContain("does not exist");
  });

  it("an unknown option is rejected with exit code 2 and points at --help", async () => {
    const result = await runScript(["--nonsense"]);
    expect(result.code).toBe(2);
    expect(result.stderr).toContain("--help");
  });

  it("a config path that does not exist is rejected without running the Action", async () => {
    const before = listTemp();
    const result = await runScript([
      "--engine",
      MOCK_ENGINE,
      "--input",
      "config=nonexistent.toml",
    ]);
    expect(result.code).toBe(2);
    expect(result.stderr).toContain("config path does not exist (or is not a file)");
    expect(listTemp()).toEqual(before);
  });

  it("a directory passed as config is rejected without running the Action", async () => {
    const before = listTemp();
    const result = await runScript([
      "--engine",
      MOCK_ENGINE,
      "--input",
      `config=${tmpDir}`,
    ]);
    expect(result.code).toBe(2);
    expect(result.stderr).toContain("config path does not exist (or is not a file)");
    expect(listTemp()).toEqual(before);
  });

  it.skipIf(skipProcessScenarios)("an interrupt during the run kills the child, cleans up, and exits non-zero", async () => {
    const fixturesDir = path.join(tmpDir, "fixtures");
    fs.mkdirSync(fixturesDir, { recursive: true });
    const before = listTemp();
    const result = await runScript(
      [
        "--engine",
        MOCK_ENGINE,
        "--fixtures-dir",
        fixturesDir,
        "--input",
        "version=0.1.0",
        "--input",
        "upload-report=false",
        "--input",
        "engine-env-passthrough=MOCK_CANARY_SCENARIO",
      ],
      // The mock's "timeout" scenario keeps the engine alive ~10s (and the
      // Action's own timeout-minutes=1 floor would end it at a minute); a
      // SIGINT into the script must end the whole run promptly, with the
      // temporary environment removed.
      { timeoutMs: 1500, signal: "SIGINT", env: { MOCK_CANARY_SCENARIO: "timeout" } },
    );
    expect(result.code).toBe(130);
    expect(listTemp()).toEqual(before);
  }, 60_000);

  it.skipIf(skipProcessScenarios)("SIGTERM is forwarded, cleans up, and exits with the interrupt code", async () => {
    const fixturesDir = path.join(tmpDir, "fixtures");
    fs.mkdirSync(fixturesDir, { recursive: true });
    const before = listTemp();
    const result = await runScript(
      [
        "--engine",
        MOCK_ENGINE,
        "--fixtures-dir",
        fixturesDir,
        "--input",
        "version=0.1.0",
        "--input",
        "upload-report=false",
        "--input",
        "engine-env-passthrough=MOCK_CANARY_SCENARIO",
      ],
      { timeoutMs: 1500, signal: "SIGTERM", env: { MOCK_CANARY_SCENARIO: "timeout" } },
    );
    expect(result.code).toBe(130);
    expect(listTemp()).toEqual(before);
  }, 60_000);

  it.skipIf(skipProcessScenarios)("propagates a non-zero Action exit code from an execution failure", async () => {
    const before = listTemp();
    const result = await runScript([...commonActionArgs(tmpDir)], {
      env: { MOCK_CANARY_SCENARIO: "internal-error" },
    });
    expect(result.code).not.toBe(0);
    expect(result.code).not.toBe(2);
    expect(result.stdout).toContain("Action exit code:");
    expect(listTemp()).toEqual(before);
  }, 60_000);
});
