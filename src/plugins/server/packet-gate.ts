/**
 * @file The gate of the player statements (spec 04 "Ingest, step 7"): the packet row this very
 * request wrote, and its values. A leaf of the player statements, so the calendar and the facts
 * share it without importing each other.
 */
import type { PlayerFacts } from "./types";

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
