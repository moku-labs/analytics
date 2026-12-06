/**
 * @file The limits and counter names more than one module of the server plugin reads: the
 * subrequests of an invocation, the players an issue counts, the days `player_days` keeps, the
 * share of the budget delete work takes, the counters of delete work (delta spec A4), the funnel's
 * window, the 30-day life of a receipt, and the counted statements that go with them. Each in one
 * named constant so the owner's different answer changes one place.
 */
import { addDays } from "./calendar";

/**
 * Subrequests one invocation may make on the Cloudflare Free plan.
 *
 * @example
 * const left = subrequests - 2 - 2 * games; // 2 queries of the shared database, 2 per game
 */
export const subrequests = 50;

/**
 * Frames of the stack a grouping key takes (N7).
 *
 * @example
 * const top = topPositions(frames); // at most topFrames lines
 */
export const topFrames = 3;

/**
 * Players an issue counts at most (N28); at the cap `playersCapped` is `true`.
 *
 * @example
 * const capped = players >= issuePlayersCap;
 */
export const issuePlayersCap = 1000;

/**
 * Raw fingerprints one hourly run may resolve: `floor((subrequests - 2 - 2 * games) / 6)`, at
 * least 0. Six is two ranged reads for each of the top 3 frames.
 *
 * @param games - The configured games.
 * @returns The bound of the run, over all games.
 * @example
 * resolveLimit(3); // 7: floor((50 - 2 - 6) / 6)
 */
export function resolveLimit(games: number): number {
  return Math.max(0, Math.floor((subrequests - 2 - 2 * games) / (2 * topFrames)));
}

/**
 * Days `player_days` rows are kept, today included (N22): the longest unique range, 31 days,
 * plus the running day.
 *
 * @example
 * const firstKept = addDays(today, 1 - playerDaysKept);
 */
export const playerDaysKept = 32;

/**
 * The share of the day's packet budget that the nightly delete of `players` rows may take (N27).
 *
 * @example
 * const playersPerNight = Math.floor(row.budget / playersBudgetShare); // a tenth of the budget
 */
export const playersBudgetShare = 10;

/**
 * The `counters` name of the rows written by delete work of a day (delta spec A4): one number for
 * the nightly deletes by term and the admin deletes, read by the next one.
 *
 * @example
 * "SELECT value FROM counters WHERE day = ? AND name = '" + deleteRowsName + "'";
 */
export const deleteRowsName = "deletes.rows";

/**
 * The upsert that adds the rows written by one batch of delete work to `deletes.rows` of the day,
 * itself included (it writes one row). Run it only when the batch wrote rows, so a night that
 * deleted nothing writes nothing.
 *
 * @param database - The game database.
 * @param day - Server UTC day.
 * @param rows - `meta.rows_written` of the batch.
 * @returns The statement.
 * @example
 * if (written > 0) await addDeleteRows(database, today, written).run();
 */
export function addDeleteRows(
  database: D1Database,
  day: string,
  rows: number
): D1PreparedStatement {
  return database
    .prepare(
      "INSERT INTO counters (day, name, value) VALUES (?, ?, ?) ON CONFLICT (day, name) DO UPDATE SET value = value + excluded.value"
    )
    .bind(day, deleteRowsName, rows + 1);
}

/**
 * Days after which a request is not held by the row allowance (N43); the read allowance stays.
 *
 * @example
 * const old = addDays(today, -overdueDays); // a forget row of this day or older is overdue
 */
export const overdueDays = 7;

/**
 * The `counters` name of the requests taken today (delta spec A4): the only counter that gates
 * intake.
 *
 * @example
 * "SELECT value FROM counters WHERE day = ? AND name = '" + requestsName + "'";
 */
export const requestsName = "deletes.requests";

/**
 * The `counters` name of the rows read by forget steps today, held under `limits.forgetRead`.
 *
 * @example
 * "SELECT value FROM counters WHERE day = ? AND name = '" + readName + "'";
 */
export const readName = "deletes.read";

/**
 * Days back from the night's day where the funnel's install weeks may begin (N34): the weeks that
 * began in the last 28 days.
 *
 * @example
 * const from = addDays(day, -funnelDays); // 27 days before the day, so 28 days with it
 */
export const funnelDays = 27;

/**
 * Days a receipt lives and a proof is accepted (N44): one number for two rules, so a row is kept
 * exactly as long as it can still catch a second presentation of its purchase. Google's Voided
 * Purchases API looks back 30 days at most.
 *
 * @example
 * const firstDayKept = addDays(today, -receiptDays); // "2026-11-05" on 2026-12-05
 */
export const receiptDays = 30;

/**
 * The nightly delete of receipts past their 30 days (delta spec H): rows whose purchase day is
 * more than 30 days back, at most `rows` of them.
 *
 * @param database - The game database.
 * @param today - Server UTC day of the run.
 * @param rows - The rows of the shared tenth that are left.
 * @returns The statement.
 * @example
 * const written = (await deleteOld(raw, "2026-12-05", 40).run()).meta.rows_written;
 */
export function deleteOld(database: D1Database, today: string, rows: number): D1PreparedStatement {
  return database
    .prepare(
      "DELETE FROM receipts WHERE purchase IN (SELECT purchase FROM receipts WHERE day < ? LIMIT ?)"
    )
    .bind(addDays(today, -receiptDays), rows);
}
