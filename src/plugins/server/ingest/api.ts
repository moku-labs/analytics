/**
 * @file The ingest module (build stage 2): `accept`, the order of work of spec 02 "ingest", each
 * step naming its refusal and its cost.
 */
import type { IngestApi, ServerContext } from "../types";

/**
 * Builds the ingest module: size, project, signature, rate limit, budget, format, then one
 * `batch()` on the game database. A failure from the format check on answers `200` `counted`.
 *
 * @param _ctx - The plugin context.
 * @throws {Error} Always, until build stage 2.
 */
export function createIngestApi(_ctx: ServerContext): IngestApi {
  throw new Error("not implemented");
}
