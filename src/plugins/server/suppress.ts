/**
 * @file The under-5 rule (§7, §12): a cell built from fewer than 5 sessions, or a player value of
 * fewer than 5 players, is not returned as a number. For `players.*` cells the `sessions` column
 * holds players; for player values the rule reads `behind`.
 */
import type { PlayersWhy, Suppressed } from "./read/types";

/**
 * The smallest group returned as a number.
 *
 * @example
 * const shown = sessions >= smallGroup; // 5 sessions and up
 */
export const smallGroup = 5;

/**
 * The JSON `null` of the read answers: a value that is not given (contract 10).
 *
 * @example
 * const row = { players: none, playersWhy: "today" };
 */
// oxlint-disable-next-line unicorn/no-null -- the read contract's JSON carries null for a value not given
export const none = null;

/**
 * A player value with the reason it is missing, or the value with no reason.
 *
 * @example
 * const players: PlayersValue = { players: 8, playersWhy: none };
 */
export type PlayersValue = { players: number | null; playersWhy: PlayersWhy | null };

/**
 * Whether a group is too small to be returned as a number.
 *
 * @param sessions - Sessions (or players) behind it.
 * @returns `true` below 5.
 * @example
 * isSmall(4); // true
 */
export function isSmall(sessions: number): boolean {
  return sessions < smallGroup;
}

/**
 * A number, or the hidden form when its group is small.
 *
 * @param value - The number.
 * @param sessions - Sessions (or players) behind it.
 * @returns The number, or `{ value: null, suppressed: true }`.
 * @example
 * suppress(412, 4); // { value: null, suppressed: true }
 */
export function suppress(value: number, sessions: number): number | Suppressed {
  return isSmall(sessions) ? { value: none, suppressed: true } : value;
}

/**
 * A player value, or `null` with `"few"` when fewer than 5 players are behind it.
 *
 * @param players - The value, already multiplied by the sample.
 * @param behind - The plain number of players.
 * @returns The value with no reason, or `null` with `"few"`.
 * @example
 * playersOf(8, 4); // { players: null, playersWhy: "few" }
 */
export function playersOf(players: number, behind: number): PlayersValue {
  return isSmall(behind) ? missing("few") : { players, playersWhy: none };
}

/**
 * A player value that is not given, with its reason.
 *
 * @param why - Why there is no value.
 * @returns `null` with the reason.
 * @example
 * missing("today"); // { players: null, playersWhy: "today" }
 */
export function missing(why: PlayersWhy): PlayersValue {
  return { players: none, playersWhy: why };
}
