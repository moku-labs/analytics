/**
 * @file The `players` group of the read API (spec 04; build stage 6): unique counts over a range and
 * one player's data by the exact id, through the players module. The audit row holds a hash of the
 * id.
 */
import type { ReadPlayersApi, ServerContext } from "../types";

/**
 * Builds the `players` group of the read API.
 *
 * @param _ctx - The plugin context.
 * @throws {Error} Always, until build stage 6.
 */
export function createReadPlayersApi(_ctx: ServerContext): ReadPlayersApi {
  throw new Error("not implemented");
}
