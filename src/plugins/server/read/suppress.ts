/**
 * @file The under-5 rule (§7, §12): a cell built from fewer than 5 sessions, or a player value of
 * fewer than 5 players, is not returned as a number. For `players.*` cells the `sessions` column
 * holds players; for player values the rule reads `behind`.
 */
import type { PlayersWhy, Suppressed } from "../types";

/**
 * The smallest group returned as a number.
 *
 * @example
 * const shown = sessions >= smallGroup; // 5 sessions and up
 */
export const smallGroup = 5;

/**
 * A number, or the hidden form when its group is small.
 *
 * @param _value - The number.
 * @param _sessions - Sessions (or players) behind it.
 * @throws {Error} Always, until build stage 4.
 * @example
 * suppress(412, 4); // { value: null, suppressed: true }
 */
export function suppress(_value: number, _sessions: number): number | Suppressed {
  throw new Error("not implemented");
}

/**
 * A player value, or `null` with `"few"` when fewer than 5 players are behind it.
 *
 * @param _players - The value, already multiplied by the sample.
 * @param _behind - The plain number of players.
 * @throws {Error} Always, until build stage 4.
 * @example
 * playersOf(8, 4); // { players: null, playersWhy: "few" }
 */
export function playersOf(
  _players: number,
  _behind: number
): { players: number | null; playersWhy: PlayersWhy | null } {
  throw new Error("not implemented");
}
