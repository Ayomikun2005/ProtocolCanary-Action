import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { BUILD_OPTIONS } from "../../scripts/build-options.mjs";
import { BuildError, readSizeBudget, runBuild } from "../../scripts/build.mjs";

const REPO_ROOT = path.resolve(__dirname, "../..");
const SCRIPT = path.join(REPO_ROOT, "scripts", "build.mjs");

const tempDirs: string[] = [];

function makeProject(options: { guard?: unknown; guardText?: string; guardMissing?: boolean } = {}): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "build-scripts-test-"));
  tempDirs.push(dir);
  fs.mkdirSync(path.join(dir, "scripts"), { recursive: true });
  fs.mkdirSync(path.join(dir, "src"), { recursive: true });
  fs.mkdirSync(path.join(dir, "dist"), { recursive: true });
  fs.mkdirSync(path.join(dir, "tests", "fixtures"), { recursive: true });
  fs.writeFileSync(path.join(dir, "src", "main.ts"), "export const answer = 42;\nconsole.log(answer);\n");
  fs.copyFileSync(SCRIPT, path.join(dir, "scripts", "build.mjs"));
  fs.copyFileSync(path.join(REPO_ROOT, "scripts", "build-options.mjs"), path.join(dir, "scripts", "build-options.mjs"));
  if (!options.guardMissing) {
    const guardPath = path.join(dir, "tests", "fixtures", "bundle-guard.json");
    const text = options.guardText ?? JSON.stringify(options.guard ?? { sizeBudgetBytes: 10_000_000 });
    fs.writeFileSync(guardPath, text);
  }
  const link = path.join(dir, "node_modules");
  fs.symlinkSync(path.join(REPO_ROOT, "node_modules"), link, process.platform === "win32" ? "junction" : "dir");
  return dir;
}

const testBuildOptions = {
  ...BUILD_OPTIONS,
  sourcemap: false,
};

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("BUILD_OPTIONS", () => {
  it("pins the Action bundle target, platform, format, and bundling", () => {
    expect(BUILD_OPTIONS.entryPoints).toEqual(["src/main.ts"]);
    expect(BUILD_OPTIONS.outfile).toBe("dist/index.js");
    expect(BUILD_OPTIONS.bundle).toBe(true);
    expect(BUILD_OPTIONS.platform).toBe("node");
    expect(BUILD_OPTIONS.target).toBe("node20");
    expect(BUILD_OPTIONS.format).toBe("cjs");
  });
});

describe("build runner", () => {
  it("importing the module alone does not run the build", async () => {
    const dir = makeProject();
    const outfile = path.join(dir, "dist", "index.js");
    await import("../../scripts/build.mjs");
    expect(fs.existsSync(outfile)).toBe(false);
  });

  it("succeeds when the bundle is within the size budget", async () => {
    const dir = makeProject({ guard: { sizeBudgetBytes: 10_000_000 } });
    const result = await runBuild({
      cwd: dir,
      buildOptions: testBuildOptions,
      guardPath: path.join(dir, "tests", "fixtures", "bundle-guard.json"),
      log: { log: () => {}, error: () => {} },
    });
    expect(fs.existsSync(result.bundlePath)).toBe(true);
    expect(result.bundleBytes).toBeGreaterThan(0);
    expect(result.bundleBytes).toBeLessThanOrEqual(result.budgetBytes);
  });

  it("fails when the bundle exceeds the budget", async () => {
    const dir = makeProject({ guard: { sizeBudgetBytes: 1 } });
    await expect(
      runBuild({
        cwd: dir,
        buildOptions: testBuildOptions,
        guardPath: path.join(dir, "tests", "fixtures", "bundle-guard.json"),
        log: { log: () => {}, error: () => {} },
      }),
    ).rejects.toThrow(/budget exceeded/i);
  });

  it("fails clearly when bundle-guard.json is missing", async () => {
    const dir = makeProject({ guardMissing: true });
    await expect(
      runBuild({
        cwd: dir,
        buildOptions: testBuildOptions,
        guardPath: path.join(dir, "tests", "fixtures", "bundle-guard.json"),
        log: { log: () => {}, error: () => {} },
      }),
    ).rejects.toThrow(BuildError);
    await expect(
      runBuild({
        cwd: dir,
        buildOptions: testBuildOptions,
        guardPath: path.join(dir, "tests", "fixtures", "bundle-guard.json"),
        log: { log: () => {}, error: () => {} },
      }),
    ).rejects.toThrow(/bundle-guard\.json not found/i);
  });

  it.each([
    ["missing", {}],
    ["zero", { sizeBudgetBytes: 0 }],
    ["negative", { sizeBudgetBytes: -10 }],
    ["non-numeric string", { sizeBudgetBytes: "1000" }],
    ["null", { sizeBudgetBytes: null }],
  ])("rejects an invalid sizeBudgetBytes value (%s)", (_name, guard) => {
    const dir = makeProject({ guard });
    expect(() => readSizeBudget(path.join(dir, "tests", "fixtures", "bundle-guard.json"))).toThrow(
      /sizeBudgetBytes must be a positive finite number/,
    );
  });

  it("rejects a non-finite sizeBudgetBytes value", () => {
    const dir = makeProject({ guardText: '{"sizeBudgetBytes": Infinity}' });
    expect(() => readSizeBudget(path.join(dir, "tests", "fixtures", "bundle-guard.json"))).toThrow(
      /invalid bundle-guard\.json/,
    );
  });

  it("rejects invalid JSON in bundle-guard.json", () => {
    const dir = makeProject({ guardText: "{ not json" });
    expect(() => readSizeBudget(path.join(dir, "tests", "fixtures", "bundle-guard.json"))).toThrow(
      /invalid bundle-guard\.json/,
    );
  });

  it("direct CLI execution runs the build and exits 0 within budget", () => {
    const dir = makeProject({ guard: { sizeBudgetBytes: 10_000_000 } });
    const result = spawnSync(process.execPath, [path.join(dir, "scripts", "build.mjs")], {
      cwd: dir,
      encoding: "utf8",
    });
    expect(result.status).toBe(0);
    expect(fs.existsSync(path.join(dir, "dist", "index.js"))).toBe(true);
    expect(result.stdout).toContain("Built dist/index.js");
  });

  it("direct CLI execution exits non-zero when the guard file is missing", () => {
    const dir = makeProject({ guardMissing: true });
    const result = spawnSync(process.execPath, [path.join(dir, "scripts", "build.mjs")], {
      cwd: dir,
      encoding: "utf8",
    });
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("bundle-guard.json not found");
  });

  it("direct CLI execution exits non-zero when over budget", () => {
    const dir = makeProject({ guard: { sizeBudgetBytes: 1 } });
    const result = spawnSync(process.execPath, [path.join(dir, "scripts", "build.mjs")], {
      cwd: dir,
      encoding: "utf8",
    });
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("budget exceeded");
  });
});
