/**
 * @file The under-5 rule (§7, §12): a cell built from fewer than 5 sessions, or a player value of
 * fewer than 5 players, is not returned as a number. For `players.*` cells the `sessions` column
 * holds players; for player values the rule reads `behind`.
 *
 * Debug builds (delta P1): a row whose every summed cell has a version ending in `-dev` is a
 * debug row and is returned as numbers with `debug: true`. Any other row is judged by its real
 * part: the sessions (or players) of versions that are not debug versions. Without that, a debug
 * row of 3 shown beside a mixed total of 5 would give the 2 real ones away. That case is its own
 * named path (`shown`, `playersShown`, `isHidden`, each taking a `RowPart` whose `debug` and `real`
 * have no default), so a caller of `suppress`, `playersOf` or `isSmall` keeps the rule and cannot
 * skip it by a default.
 */
import type { PlayersWhy, Suppressed } from "./types";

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
 * The end of the version of a debug build (delta P1).
 *
 * @example
 * const debug = version.endsWith(debugSuffix); // "0.1.0-dev" is a debug version
 */
export const debugSuffix = "-dev";

/**
 * The SQL test that a version is a debug version (it ends with `debugSuffix`: `"0.1.0-dev"` is
 * one, `"0.1.0"` and `"0.1.0-devel"` are not): 1 or 0.
 *
 * @param column - The column of the version.
 * @returns The expression.
 * @example
 * database.prepare(`SELECT player, MAX(${devSql()}) AS dev FROM player_days GROUP BY player`);
 */
export function devSql(column = "version"): string {
  return `(substr(${column}, -${debugSuffix.length}) = '${debugSuffix}')`;
}

/**
 * The SQL aggregate that is 1 when every row of a group has a debug version, else 0. A group
 * always holds at least one row, so a group with no row cannot be called debug.
 *
 * @param column - The column of the version.
 * @returns The aggregate, for a `SELECT` list.
 * @example
 * database.prepare(`SELECT day, ${debugSql()} AS debug FROM metrics GROUP BY day`);
 */
export function debugSql(column = "version"): string {
  return `MIN(${devSql(column)})`;
}

/**
 * The SQL aggregate of the `sessions` of the rows of a group whose version is not a debug version:
 * the real part the rule reads in a row that is not a debug row. `SUM` adds them up; `MAX` takes
 * the largest, for a group of one version whose cells overlap (delta R1).
 *
 * @param aggregate - `SUM` or `MAX`.
 * @returns The aggregate, for a `SELECT` list.
 * @example
 * database.prepare(`SELECT day, SUM(sessions) AS sessions, ${realSql("SUM")} AS real FROM metrics GROUP BY day`);
 */
export function realSql(aggregate: "SUM" | "MAX"): string {
  return `${aggregate}(IIF(${devSql()}, 0, sessions))`;
}

/**
 * What the rule reads of a row: whether it is a debug row, and its real part.
 *
 * @example
 * const part: RowPart = { debug: false, real: cell.real }; // 3 dev + 2 real sessions: real 2, hidden
 */
export type RowPart = {
  /** Whether the row is a debug row: every value is shown. */
  debug: boolean;
  /**
   * The sessions (or players) behind the value that are of versions other than debug versions;
   * the total in a row with no debug cell.
   */
  real: number;
};

/**
 * Whether a group is hidden by the under-5 rule: its real part is small and it is not a debug
 * row.
 *
 * @param part - The row's verdict and the real sessions (or players) behind the value.
 * @returns `true` below 5 real ones unless the row is a debug row.
 * @example
 * isHidden({ debug: false, real: 2 }); // true: 3 dev + 2 real sessions
 */
export function isHidden(part: RowPart): boolean {
  return !part.debug && isSmall(part.real);
}

/**
 * A number of a row: the number itself in a debug row, else what `suppress` gives for its real
 * part.
 *
 * @param value - The number.
 * @param part - The row's verdict and the real sessions (or players) behind the value.
 * @returns The number, or `{ value: null, suppressed: true }`.
 * @example
 * shown(412, { debug: true, real: 0 }); // 412
 */
export function shown(value: number, part: RowPart): number | Suppressed {
  return part.debug ? value : suppress(value, part.real);
}

/**
 * A player value of a row: the value itself in a debug row, else what `playersOf` gives for its
 * real players.
 *
 * @param players - The value, already multiplied by the sample.
 * @param part - The row's verdict and the plain number of real players behind the value.
 * @returns The value with no reason, or `null` with `"few"`.
 * @example
 * playersShown(2, { debug: true, real: 0 }); // { players: 2, playersWhy: null }
 */
export function playersShown(players: number, part: RowPart): PlayersValue {
  return part.debug ? { players, playersWhy: none } : playersOf(players, part.real);
}

/**
 * The `debug` key of a row: `{ debug: true }` for a debug row, nothing for any other row.
 *
 * @param debug - Whether the row is a debug row.
 * @returns The key to spread into the row.
 * @example
 * const row = { day, count: 2, ...debugKey(true) }; // { day, count: 2, debug: true }
 */
export function debugKey(debug: boolean): { debug?: true } {
  return debug ? { debug: true } : {};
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
