/**
 * @file The read module (build stage 4: metrics, sessions, quality summary; stage 6: the rest):
 * composes the read groups, and `guarded`, the four steps every read method runs: the role table,
 * the input check, the query, the audit row.
 */
import type { WorkerEnv } from "@moku-labs/worker";
import type { Actor, ReadApi, ReadResult, ServerContext } from "../types";
import type { ReadMethod } from "./roles";

/**
 * A read method as the API exposes it.
 *
 * @example
 * const query: ReadCall<MetricsQuery, MetricsAnswer> = app.analytics.read.metrics.query;
 */
export type ReadCall<I, T> = (env: WorkerEnv, actor: Actor, input: I) => Promise<ReadResult<T>>;

/**
 * Wraps the query of one read method: refuses a role the table does not allow with `403` (and
 * audits the refusal), refuses input the check rejects with `400`, runs the query, answers a D1
 * error with `503` `stale`, and writes the audit row. Never throws.
 *
 * @param _ctx - The plugin context.
 * @param _method - The method, for the role table and the audit row.
 * @param _check - The hand-written input guard.
 * @param _run - The query.
 * @throws {Error} Always, until build stage 4.
 */
export function guarded<I, T>(
  _ctx: ServerContext,
  _method: ReadMethod,
  _check: (input: unknown) => input is I,
  _run: ReadCall<I, T>
): ReadCall<I, T> {
  throw new Error("not implemented");
}

/**
 * Builds the read API from its groups.
 *
 * @param _ctx - The plugin context.
 * @throws {Error} Always, until build stage 4.
 */
export function createReadApi(_ctx: ServerContext): ReadApi {
  throw new Error("not implemented");
}
