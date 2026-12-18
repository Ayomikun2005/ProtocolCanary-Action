// Bundles src/main.ts into a single dist/index.js the Action runs from
// directly, so consumers never run `npm install`/`npm run build` inside
// their own workflow (see CONTRIBUTING.md).
//
// esbuild, not @vercel/ncc: the pinned @actions/* packages (core 3.x,
// artifact 6.x) ship as ESM-only. ncc's webpack-based bundler cannot
// bundle an ESM-only dependency into a CommonJS `runs.using: node24`
// action (it emits a "Cannot find Module" stub at runtime); esbuild
// handles ESM-into-CJS interop correctly.
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

import { BUILD_OPTIONS } from "./build-options.mjs";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(SCRIPT_DIR, "..");
export const DEFAULT_GUARD_PATH = path.resolve(REPO_ROOT, "tests/fixtures/bundle-guard.json");

/** A build failure with a clear, actionable message. */
export class BuildError extends Error {
  constructor(message) {
    super(message);
    this.name = "BuildError";
  }
}

const fmtKB = (n) => `${(n / 1024).toFixed(1)} KiB`;

/**
 * Validates the bundle-guard configuration before a build. A missing file,
 * invalid JSON, or a non-positive/non-finite budget is a hard failure rather
 * than an unhandled TypeError.
 */
export function readSizeBudget(guardPath = DEFAULT_GUARD_PATH) {
  if (!fs.existsSync(guardPath)) {
    throw new BuildError(
      `bundle-guard.json not found: ${guardPath}. Cannot verify the bundle size budget.`,
    );
  }
  let guard;
  try {
    guard = JSON.parse(fs.readFileSync(guardPath, "utf8"));
  } catch (error) {
    throw new BuildError(
      `invalid bundle-guard.json at ${guardPath}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  const budgetBytes = guard?.sizeBudgetBytes;
  if (typeof budgetBytes !== "number" || !Number.isFinite(budgetBytes) || budgetBytes <= 0) {
    throw new BuildError(
      `invalid bundle-guard.json at ${guardPath}: sizeBudgetBytes must be a positive finite number (got ${JSON.stringify(budgetBytes)}).`,
    );
  }
  return budgetBytes;
}

/**
 * Runs the build and enforces the bundle-size budget. Importable by tests and
 * other scripts; importing this module never runs a build by itself.
 */
export async function runBuild({
  buildOptions = BUILD_OPTIONS,
  guardPath = DEFAULT_GUARD_PATH,
  cwd = REPO_ROOT,
  log = console,
} = {}) {
  const budgetBytes = readSizeBudget(guardPath);
  await build({ ...buildOptions, absWorkingDir: cwd });

  const bundlePath = path.resolve(cwd, buildOptions.outfile);
  const bundleBytes = fs.statSync(bundlePath).size;
  log.log(
    `Built ${buildOptions.outfile} — ${bundleBytes.toLocaleString()} bytes (${fmtKB(bundleBytes)}) / budget ${budgetBytes.toLocaleString()} bytes (${fmtKB(budgetBytes)})`,
  );

  if (bundleBytes > budgetBytes) {
    log.error(
      `\nBundle size budget exceeded: ${bundleBytes.toLocaleString()} bytes is ${(bundleBytes - budgetBytes).toLocaleString()} bytes over the ${budgetBytes.toLocaleString()}-byte budget.`,
    );
    log.error(
      `Raise bundle-guard.json sizeBudgetBytes deliberately, with a reason, when the bundle legitimately grows.`,
    );
    throw new BuildError(
      `Bundle size budget exceeded: ${bundleBytes} bytes is over the ${budgetBytes}-byte budget.`,
    );
  }
  return { bundlePath, bundleBytes, budgetBytes };
}

const isDirectExecution =
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectExecution) {
  runBuild().catch((error) => {
    console.error(`error: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  });
}
