/**
 * @file The `quality` group of the read API (`summary`: build stage 4, `quarantine`: stage 6):
 * `counters`, `days`, the quality metrics and the last retention run; the quarantine rows.
 */
import type { ReadQualityApi, ServerContext } from "../types";

/**
 * Builds the `quality` group of the read API.
 *
 * @param _ctx - The plugin context.
 * @throws {Error} Always, until build stage 4.
 */
export function createReadQualityApi(_ctx: ServerContext): ReadQualityApi {
  throw new Error("not implemented");
}
