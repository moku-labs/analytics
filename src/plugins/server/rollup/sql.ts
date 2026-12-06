/**
 * @file The statements of the scheduled runs (build stage 4, spec 02 "rollup", spec 04 "Scheduled
 * runs"): the upsert of fact cells from `packets, json_each(packets.facts)`, today's four player
 * cells, the watermark and the count of the day's metric rows. Every count is SQL; JavaScript only
 * binds values. A statement that changes nothing writes no row.
 */
import { issueStatements } from "../issues/sql";

/**
 * The id window of one hourly run: the packets above the watermark, at most `runPackets` of them.
 *
 * @example
 * const window: IdWindow = { after: 41_200, through: 42_400, day: "2026-12-05" };
 */
export type IdWindow = {
  /** The watermark: ids above it are new. */
  after: number;
  /** The last id the run takes. */
  through: number;
  /** Today, UTC: the day of the player cells. */
  day: string;
};

/**
 * The rows a batch wrote, as D1 reports them.
 *
 * @param results - The batch's results.
 * @returns The sum of `meta.rows_written`.
 * @example
 * rowsWritten(await database.batch(statements)); // 14
 */
export function rowsWritten(results: readonly D1Result[]): number {
  let rows = 0;
  for (const result of results) rows += result.meta.rows_written;
  return rows;
}

/**
 * The rows a batch read, as D1 reports them.
 *
 * @param results - The batch's results.
 * @returns The sum of `meta.rows_read`.
 * @example
 * rowsRead(await database.batch(statements)); // 41
 */
export function rowsRead(results: readonly D1Result[]): number {
  let rows = 0;
  for (const result of results) rows += result.meta.rows_read;
  return rows;
}

/**
 * Counts the rows the statement before it changed into `days.metrics_rows` of the newest day (the
 * day the rows are written on: today once today has a packet). It writes nothing when the
 * statement before it changed nothing.
 *
 * @param database - The game database.
 * @returns The statement; it goes right after a statement that writes metric rows.
 * @example
 * database.batch([upsert, countRows(database)]);
 */
export function countRows(database: D1Database): D1PreparedStatement {
  return database.prepare(
    "UPDATE days SET metrics_rows = metrics_rows + changes() WHERE changes() > 0 AND day = (SELECT MAX(day) FROM days)"
  );
}

/**
 * Puts `countRows` after each statement that writes metric rows.
 *
 * @param database - The game database.
 * @param statements - The writing statements.
 * @returns The statements, each followed by its count.
 * @example
 * database.batch(counting(database, [upsert, otherUpsert]));
 */
export function counting(
  database: D1Database,
  statements: D1PreparedStatement[]
): D1PreparedStatement[] {
  return statements.flatMap(statement => [statement, countRows(database)]);
}

/**
 * The chunk test of a packet's player in SQL (spec 04): `(unicode(c1) * 64 + unicode(c2)) % B`
 * equals the chunk, with `B` bound as `?4` and the chunk as `?5`. Distinct players of disjoint
 * chunks add up. The emptied newest row (`player = ''`, delta spec A3) has no code point: `NULL`,
 * so it is in no chunk.
 *
 * @example
 * `FROM packets p WHERE p.id >= ?2 AND p.id < ?3 AND ${inChunk}`;
 */
export const inChunk =
  "(unicode(substr(p.player, 1, 1)) * 64 + unicode(substr(p.player, 2, 1))) % ?4 = ?5";

/**
 * The metrics that get no players per cell: the player cells themselves, the packet counters, the
 * losses and the distributions (spec 04).
 *
 * @param column - The SQL expression of the metric name.
 * @returns The SQL condition.
 * @example
 * `WHERE ${notPerPlayer("metric")}`;
 */
export const notPerPlayer = (column: string): string =>
  `${column} NOT LIKE 'players.%' AND ${column} NOT LIKE 'packets.%' AND ${column} NOT LIKE 'dropped.%' AND ${column} NOT LIKE 'dist.%'`;

/**
 * The upsert of fact cells into `metrics` for the packets `?1 < id <= ?2`, added to what a cell
 * holds: `count` and `sum` times `sample`, and the packets behind a cell as `sessions`, grouped by
 * the packet's own day. The hourly run takes every fact but `dist.*`; the nightly count takes only
 * `dist.*`.
 *
 * @param database - The game database.
 * @param window - The ids after and through.
 * @param dist - Take only the `dist.*` facts.
 * @returns The statement.
 * @example
 * factCells(database, { after: 0, through: 1200 }, false);
 */
export function factCells(
  database: D1Database,
  window: Pick<IdWindow, "after" | "through">,
  dist: boolean
): D1PreparedStatement {
  const filter = dist ? "LIKE" : "NOT LIKE";
  return database
    .prepare(
      `INSERT INTO metrics (day, metric, version, platform, k1, k2, count, sum, sessions)
       SELECT p.day, f.value ->> 0, p.version, p.platform, f.value ->> 1, f.value ->> 2,
         SUM((f.value ->> 3) * p.sample), SUM((f.value ->> 4) * p.sample), COUNT(*)
       FROM packets p, json_each(p.facts) f
       WHERE p.id > ?1 AND p.id <= ?2 AND p.player <> '' AND f.value ->> 0 ${filter} 'dist.%'
       GROUP BY 1, 2, 3, 4, 5, 6
       ON CONFLICT DO UPDATE SET count = metrics.count + excluded.count,
         sum = metrics.sum + excluded.sum, sessions = metrics.sessions + excluded.sessions`
    )
    .bind(window.after, window.through);
}

/**
 * The player rows of a day, each with its first day and first week (`''` for a player row that
 * is gone), as a common table expression `pd` over the day `?1`.
 *
 * @example
 * `WITH ${playerDay} SELECT COUNT(*) FROM pd`;
 */
export const playerDay = `pd AS (SELECT d.player, d.version, d.platform, d.country, d.sample, d.crashed, d.paid,
  p.first_day, COALESCE(p.first_week, '') AS week
  FROM player_days d LEFT JOIN players p ON p.player = d.player WHERE d.day = ?1)`;

/**
 * The four player cells of a day as rows `(metric, version, platform, country, week, sample)`:
 * every player, the new ones, those with a crash, those who paid.
 *
 * @example
 * `WITH ${playerDay}, ${fourCells} SELECT * FROM four`;
 */
export const fourCells = `four AS (
  SELECT 'players.active' AS metric, version, platform, country, week, sample FROM pd
  UNION ALL SELECT 'players.new', version, platform, country, week, sample FROM pd WHERE first_day = ?1
  UNION ALL SELECT 'players.crashed', version, platform, country, week, sample FROM pd WHERE crashed = 1
  UNION ALL SELECT 'players.payers', version, platform, country, week, sample FROM pd WHERE paid = 1)`;

/**
 * Today's four player cells into `metrics`, replacing the earlier value (spec 04): `count` is
 * `SUM(sample)`, `sessions` the players. An unchanged cell is not rewritten.
 *
 * @param database - The game database.
 * @param day - The day of the cells.
 * @returns The statement.
 * @example
 * playerCells(database, "2026-12-05");
 */
export function playerCells(database: D1Database, day: string): D1PreparedStatement {
  return database
    .prepare(
      `WITH ${playerDay}, ${fourCells}
       INSERT INTO metrics (day, metric, version, platform, k1, k2, count, sum, sessions)
       SELECT ?1, metric, version, platform, '', '', SUM(sample), 0, COUNT(*) FROM four
       WHERE true GROUP BY metric, version, platform
       ON CONFLICT DO UPDATE SET count = excluded.count, sessions = excluded.sessions
       WHERE metrics.count <> excluded.count OR metrics.sessions <> excluded.sessions`
    )
    .bind(day);
}

/**
 * Sets a cursor of the scheduled runs; writes nothing when it already holds the value.
 *
 * @param database - The game database.
 * @param name - The cursor, such as `hourly` or `dist:2026-12-04`.
 * @param value - Its value.
 * @returns The statement.
 * @example
 * setCursor(database, "hourly", 42_400);
 */
export function setCursor(
  database: D1Database,
  name: string,
  value: number | string
): D1PreparedStatement {
  return database
    .prepare(
      "INSERT INTO cursors (name, value) VALUES (?1, ?2) ON CONFLICT (name) DO UPDATE SET value = excluded.value WHERE cursors.value IS NOT excluded.value"
    )
    .bind(name, value);
}

/**
 * Removes a cursor of the scheduled runs.
 *
 * @param database - The game database.
 * @param name - The cursor.
 * @returns The statement.
 * @example
 * dropCursor(database, "dist:2026-12-04");
 */
export function dropCursor(database: D1Database, name: string): D1PreparedStatement {
  return database.prepare("DELETE FROM cursors WHERE name = ?1").bind(name);
}

/**
 * Sets one status column of a day (`detail`, `players`, `dist`, `funnel`); writes nothing when it
 * already holds the value.
 *
 * @param database - The game database.
 * @param day - The day.
 * @param column - The column.
 * @param value - The status.
 * @returns The statement.
 * @example
 * setStatus(database, "2026-12-04", "dist", "full");
 */
export function setStatus(
  database: D1Database,
  day: string,
  column: "detail" | "players" | "dist" | "funnel",
  value: string
): D1PreparedStatement {
  return database
    .prepare(`UPDATE days SET ${column} = ?2 WHERE day = ?1 AND ${column} IS NOT ?2`)
    .bind(day, value);
}

/**
 * The statements of one hourly run of one game, in batch order: today's player cells, the fact
 * cells of the window (without `dist.*`) and the window's error rows of the attached issues
 * (`issues`, `issue_days`, `issue_raw`, the players of `issue_raw` and `issues`), each counted
 * into `days.metrics_rows`, then the new watermark. One transaction: a failed run changes
 * nothing and the next one repeats it.
 *
 * @param database - The game database.
 * @param window - The id window; with `through` equal to `after` only the player cells run.
 * @returns The statements.
 * @example
 * await database.batch(hourlyStatements(database, { after: 41_200, through: 42_400, day: "2026-12-05" }));
 */
export function hourlyStatements(database: D1Database, window: IdWindow): D1PreparedStatement[] {
  const players = counting(database, [playerCells(database, window.day)]);
  if (window.through <= window.after) return players;
  return [
    ...players,
    ...counting(database, [
      factCells(database, window, false),
      ...issueStatements(database, window)
    ]),
    setCursor(database, "hourly", window.through)
  ];
}
