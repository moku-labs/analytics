/**
 * @file The audit module (`record`: build stage 4, `list`: stage 6): one row of the shared database
 * per call. `record` never throws: a failed write is logged and the read still answers. A call that
 * names a player records a hash of the id, never the id.
 */
import type { AuditApi, ServerContext } from "../types";

/**
 * The first 16 hex characters of `sha256` of a player id: what an audit row holds instead of it.
 *
 * @param _player - The exact player id.
 * @throws {Error} Always, until build stage 4.
 * @example
 * await playerHash("Qm3x0c1bq7yJfT2aV9dKzA"); // 16 hex characters
 */
export function playerHash(_player: string): Promise<string> {
  throw new Error("not implemented");
}

/**
 * Builds the audit module over the shared database.
 *
 * @param _ctx - The plugin context.
 * @throws {Error} Always, until build stage 4.
 */
export function createAuditApi(_ctx: ServerContext): AuditApi {
  throw new Error("not implemented");
}
