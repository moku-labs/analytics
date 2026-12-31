/**
 * @file What the read API knows of the days of a range, from the game database's `days` table:
 * whether a day was sampled, how far its detail, its players per cell and its distributions are
 * counted, and the scale of a `part` day. Every answer of `metrics.query` and `sessions.health`
 * carries `estimated` and `detail` from here.
 */
import { rowsOf } from "../sql";
import type { PlayersWhy, Range } from "../types";
import type { Detail } from "./types";

/**
 * One `days` row as the read API reads it.
 *
 * @example
 * const state: DayState = { day: "2026-12-04", detail: "full", estimated: 0, players: "part", scale: 2, dist: "full", funnel: "full" };
 */
export type DayState = {
  /** The UTC day. */
  day: string;
  /** `full`, `folded` or `none`. */
  detail: string;
  /** 1 when a packet of the day had `sample > 1`. */
  estimated: number;
  /** The players per cell: `full`, `part`, `raw-cut`, `allowance`, or `null` until tried. */
  players: string | null;
  /** `B / done` of a `part` day. */
  scale: number | null;
  /** The distributions: `full`, `raw-cut`, `allowance`, or `null` until counted. */
  dist: string | null;
};

/**
 * The days of a range and the last day whose detail is written, in one batch with the query.
 *
 * @param database - The game database.
 * @param range - The range.
 * @param written - What `through` counts: the detail, or the distributions of `dist.*`.
 * @returns The two statements: the days, then `through`.
 * @example
 * const [cells, days, through] = await database.batch([cellsStatement, ...dayStatements(database, range)]);
 */
export function dayStatements(
  database: D1Database,
  range: Range,
  written: "detail" | "dist" = "detail"
): D1PreparedStatement[] {
  const done = written === "dist" ? "dist = 'full'" : "detail <> 'none'";
  return [
    database
      .prepare(
        "SELECT day, detail, estimated, players, players_scale AS scale, dist FROM days WHERE day >= ?1 AND day <= ?2 ORDER BY day"
      )
      .bind(range.from, range.to),
    database.prepare(`SELECT MAX(day) AS through FROM days WHERE ${done}`)
  ];
}

/**
 * The days of a range and `through` from the results of `dayStatements`.
 *
 * @param days - The result of the days statement.
 * @param through - The result of the `through` statement.
 * @returns The days, and the last day whose detail is written (`""` when none is).
 * @example
 * const known = daysOf(results[1], results[2]);
 */
export function daysOf(
  days: D1Result | undefined,
  through: D1Result | undefined
): { days: DayState[]; through: string } {
  const [last] = rowsOf<{ through: string | null }>(through);
  return { days: rowsOf<DayState>(days), through: last?.through ?? "" };
}

/**
 * How far the detail of a range is written. A `days` row exists only for a day with a packet, so a
 * day before `through` whose detail is still `none` is one the nights missed: only the night of the
 * day before is ever tried again. A day after `through` is not named: its night may still run.
 *
 * @param days - The days of the range.
 * @param through - The last day whose detail is written.
 * @returns `through`, the folded days and the missed days.
 * @example
 * detailOf(days, "2026-12-04"); // { through: "2026-12-04", folded: [], missing: ["2026-12-02"] }
 */
export function detailOf(days: readonly DayState[], through: string): Detail {
  const folded = days.filter(day => day.detail === "folded");
  const missing = days.filter(day => day.detail === "none" && day.day < through);
  return { through, folded: folded.map(day => day.day), missing: missing.map(day => day.day) };
}

/**
 * Whether a day of the range had sampled packets.
 *
 * @param days - The days of the range.
 * @returns Whether one did.
 * @example
 * sampled(days); // false
 */
export function sampled(days: readonly DayState[]): boolean {
  return days.some(day => day.estimated === 1);
}

/**
 * Why a day has no player values, or `undefined` when its players per cell are counted: today
 * and a completed day the night has not counted yet are `"today"`.
 *
 * @param state - The day's row, or `undefined` for a day with no packet.
 * @param day - The day.
 * @param today - Today, UTC.
 * @returns The reason, or `undefined`.
 * @example
 * dayWhy(state, "2026-12-05", "2026-12-05"); // "today"
 */
export function dayWhy(
  state: DayState | undefined,
  day: string,
  today: string
): PlayersWhy | undefined {
  if (day >= today) return "today";
  const players = state?.players;
  if (players === "full" || players === "part") return;
  if (players === "raw-cut" || players === "allowance") return players;
  return "today";
}

/**
 * The scale of a day's player values: `B / done` of a `part` day, else 1.
 *
 * @param state - The day's row.
 * @returns The scale.
 * @example
 * scaleOf(state); // 2
 */
export function scaleOf(state: DayState | undefined): number {
  return state?.players === "part" && state.scale ? state.scale : 1;
}
