/**
 * @file The `records` group of the read API (build stage 6): the record search and one stored
 * packet, both through the store module and audited with the packet ids returned.
 */
import type { ReadRecordsApi, ServerContext } from "../types";

/**
 * Builds the `records` group of the read API.
 *
 * @param _ctx - The plugin context.
 * @throws {Error} Always, until build stage 6.
 */
export function createReadRecordsApi(_ctx: ServerContext): ReadRecordsApi {
  throw new Error("not implemented");
}
