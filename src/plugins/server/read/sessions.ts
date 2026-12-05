/**
 * @file The `sessions` group of the read API (build stage 4): session health from the
 * `sessions.*`, `perf.*`, `players.crashed` and `dist.*` cells. `crashFree` counts what `isCrash`
 * of the protocol counts.
 */
import type { ReadSessionsApi, ServerContext } from "../types";

/**
 * Builds the `sessions` group of the read API.
 *
 * @param _ctx - The plugin context.
 * @throws {Error} Always, until build stage 4.
 */
export function createReadSessionsApi(_ctx: ServerContext): ReadSessionsApi {
  throw new Error("not implemented");
}
