/**
 * @file The `projects` group of the read API (build stage 6): the "All games" cards, one project,
 * and the set-methods, each one `UPDATE` or `INSERT` of the shared database that drops the
 * isolate's cache entry.
 */
import type { ReadProjectsApi, ServerContext } from "../types";

/**
 * Builds the `projects` group of the read API.
 *
 * @param _ctx - The plugin context.
 * @throws {Error} Always, until build stage 6.
 */
export function createReadProjectsApi(_ctx: ServerContext): ReadProjectsApi {
  throw new Error("not implemented");
}
