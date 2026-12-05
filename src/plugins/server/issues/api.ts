/**
 * @file The issues module (build stage 5): after the hourly batch, raw fingerprints with no issue
 * yet are resolved through the source maps and attached to the issue of their grouping key, or a
 * new issue is made. An issue seen in a newer version after `fixed` becomes `returned`.
 */
import type { WorkerEnv } from "@moku-labs/worker";
import type { ServerContext } from "../types";

/**
 * What the issues module gives the hourly run.
 *
 * @example
 * const resolved = await issues.resolve(env, "mm7k2", 6);
 */
export type IssuesModule = {
  /** Resolves at most `limit` raw fingerprints of one game; resolves to how many were done. */
  resolve(env: WorkerEnv, project: string, limit: number): Promise<number>;
};

/**
 * Builds the issues module over the game databases and the sourcemaps module.
 *
 * @param _ctx - The plugin context.
 * @throws {Error} Always, until build stage 5.
 */
export function createIssuesApi(_ctx: ServerContext): IssuesModule {
  throw new Error("not implemented");
}
