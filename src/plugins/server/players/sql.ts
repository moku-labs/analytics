/**
 * @file The statements of the player tables (spec 04 "Ingest, step 7"): the writes an accepted
 * packet adds to its batch, each gated on the row this very request wrote, so a repeat writes
 * nothing, and each idempotent, so a statement that changes nothing writes no row.
 */
import { issuePlayersCap } from "../issues/fingerprint";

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
 * The gate of every player statement: the packet row this very request wrote. Its three values
 * are bound last, in this order: packet, `received_at`, player.
 *
 * @example
 * database.prepare(`UPDATE players SET … WHERE player = ? AND ${gate}`).bind(player, ...gateOf(facts));
 */
export const gate =
  "EXISTS (SELECT 1 FROM packets WHERE packet = ? AND received_at = ? AND player = ?)";

/**
 * The day a packet is stored under (delta spec A3, "The rule everything rests on"): the handler's
 * clock day, or the newest day of `days` when that is later. A packet read on day D that commits
 * after the first packet of D+1 is stored on D+1, so the id range of a day holds every packet of it
 * and a day that has a later day never gains one. One seek of `days` (its key), no written row.
 * Bind the handler's day once in its place.
 *
 * @example
 * database.prepare(`INSERT INTO player_days (day, …) SELECT ${storedDay}, …`).bind(facts.day, …);
 */
export const storedDay = "MAX(?, COALESCE((SELECT MAX(day) FROM days), ''))";

/**
 * The values of the gate.
 *
 * @param facts - The packet's player facts.
 * @returns Packet, `received_at`, player.
 * @example
 * statement.bind(...values, ...gateOf(facts));
 */
export function gateOf(facts: PlayerFacts): [string, number, string] {
  return [facts.packet, facts.receivedAt, facts.player];
}

/**
 * The statement that sets one flag of the player's day once.
 *
 * @param database - The game database.
 * @param facts - The packet's player facts.
 * @param flag - The column, `crashed` or `paid`.
 * @returns The statement.
 */
function flagStatement(
  database: D1Database,
  facts: PlayerFacts,
  flag: "crashed" | "paid"
): D1PreparedStatement {
  return database
    .prepare(
      `UPDATE player_days SET ${flag} = 1 WHERE day = ${storedDay} AND player = ? AND ${flag} = 0 AND ${gate}`
    )
    .bind(facts.day, facts.player, ...gateOf(facts));
}

/**
 * Errors of one packet that write an issue-player pair (N29): the bound of the rows a packet of
 * invented errors can cost.
 *
 * @example
 * const raws = clean.errors.slice(0, pairErrors).map(entry => entry.raw);
 */
export const pairErrors = 3;

/**
 * The issue-player pairs of one accepted packet (spec 04 "Players per issue"): one
 * `INSERT OR IGNORE` per distinct raw fingerprint of the first `pairErrors` error entries, gated
 * on the row this request wrote and skipped once the raw fingerprint counts `issuePlayersCap`
 * players.
 *
 * @param database - The game database of the request.
 * @param raws - The raw fingerprints of the packet's error entries, in order.
 * @param facts - The packet's player facts.
 * @returns The statements: at most `pairErrors`.
 * @example
 * pairStatements(database, clean.errors.map(entry => entry.raw), facts).length; // 3 for 4 distinct errors
 */
export function pairStatements(
  database: D1Database,
  raws: readonly string[],
  facts: PlayerFacts
): D1PreparedStatement[] {
  return [...new Set(raws.slice(0, pairErrors))].map(raw =>
    database
      .prepare(
        `INSERT OR IGNORE INTO issue_players (raw, player, month) SELECT ?, ?, ? WHERE ${gate} AND COALESCE((SELECT players FROM issue_raw WHERE raw = ?), 0) < ?`
      )
      .bind(raw, facts.player, facts.month, ...gateOf(facts), raw, issuePlayersCap)
  );
}

/**
 * The player statements of one accepted packet, in batch order: insert the player, move its last
 * month, insert its day, then set `crashed` and `paid` when the flags say so. The player's own
 * facts (`first_day`, `first_week`, `last_month`) keep the handler's day; the `player_days` row and
 * its flags take the stored day (`storedDay`), the row of the packet's own batch.
 *
 * @param database - The game database of the request.
 * @param facts - The packet's player facts.
 * @returns The statements.
 * @example
 * playerStatements(database, facts).length; // 3 without flags, 5 with a crash and a purchase
 */
export function playerStatements(database: D1Database, facts: PlayerFacts): D1PreparedStatement[] {
  const { player, day, week, month, version, platform, country, sample } = facts;
  const statements = [
    database
      .prepare(
        `INSERT OR IGNORE INTO players (player, first_day, first_week, version, platform, country, last_month) SELECT ?, ?, ?, ?, ?, ?, ? WHERE ${gate}`
      )
      .bind(player, day, week, version, platform, country, month, ...gateOf(facts)),
    database
      .prepare(`UPDATE players SET last_month = ? WHERE player = ? AND last_month < ? AND ${gate}`)
      .bind(month, player, month, ...gateOf(facts)),
    database
      .prepare(
        `INSERT OR IGNORE INTO player_days (day, player, version, platform, country, sample) SELECT ${storedDay}, ?, ?, ?, ?, ? WHERE ${gate}`
      )
      .bind(day, player, version, platform, country, sample, ...gateOf(facts))
  ];
  if (facts.crashed) statements.push(flagStatement(database, facts, "crashed"));
  if (facts.paid) statements.push(flagStatement(database, facts, "paid"));
  return statements;
}
