export declare const REPO_ROOT: string;
export declare const DEFAULT_GUARD_PATH: string;
export declare class BuildError extends Error {
  constructor(message: string);
}
export declare function readSizeBudget(guardPath?: string): number;
export declare function runBuild(options?: {
  buildOptions?: Record<string, unknown>;
  guardPath?: string;
  cwd?: string;
  log?: { log: (...args: unknown[]) => void; error: (...args: unknown[]) => void };
}): Promise<{ bundlePath: string; bundleBytes: number; budgetBytes: number }>;
