/**
 * @file The statements of the player tables (spec 04 "Ingest, step 7"): the four writes an accepted
 * packet adds to its batch, each gated on the row this very request wrote, so a repeat writes
 * nothing.
 */

/**
 * What the player statements of one accepted packet need.
 *
 * @example
 * const facts: PlayerFacts = { packet: "p-7f3a", player: "Qm3x0c1bq7yJfT2aV9dKzA", receivedAt: 1796472000000, day: "2026-12-05", week: "2026-W49", month: "2026-12", version: "1.0.3", platform: "android", country: "UA", sample: 1, crashed: false, paid: true };
 */
export type PlayerFacts = {
  /** The packet id, for the gate. */
  packet: string;
  /** The player id. */
  player: string;
  /** The request's `received_at`, ms, for the gate. */
  receivedAt: number;
  /** Server UTC day. */
  day: string;
  /** ISO week of the server day. */
  week: string;
  /** `"YYYY-MM"` of the server day. */
  month: string;
  /** App version. */
  version: string;
  /** Platform. */
  platform: string;
  /** `from.region`. */
  country: string;
  /** `session.sample`. */
  sample: number;
  /** `flags.crashed` of the check. */
  crashed: boolean;
  /** `flags.paid` of the check. */
  paid: boolean;
};

/**
 * The player statements of one accepted packet, in batch order: insert the player, move its last
 * month, insert its day, then set `crashed` and `paid` when the flags say so.
 *
 * @param _database - The game database of the request.
 * @param _facts - The packet's player facts.
 * @throws {Error} Always, until build stage 2.
 * @example
 * playerStatements(database, facts).length; // 3 without flags, 5 with a crash and a purchase
 */
export function playerStatements(
  _database: D1Database,
  _facts: PlayerFacts
): D1PreparedStatement[] {
  throw new Error("not implemented");
}
