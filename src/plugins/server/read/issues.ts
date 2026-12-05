/**
 * @file The `issues` group of the read API (build stage 6): `issues` and `issue_days` with the
 * filters, one issue with a sample read through the store, and the status a person sets.
 */
import type { ReadIssuesApi, ServerContext } from "../types";

/**
 * Builds the `issues` group of the read API.
 *
 * @param _ctx - The plugin context.
 * @throws {Error} Always, until build stage 6.
 */
export function createReadIssuesApi(_ctx: ServerContext): ReadIssuesApi {
  throw new Error("not implemented");
}
