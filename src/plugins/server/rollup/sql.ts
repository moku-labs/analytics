/**
 * @file The statements of the scheduled runs (build stage 4, spec 02 "rollup", spec 04 "Scheduled
 * runs"): the upsert of fact cells from `packets, json_each(packets.facts)`, today's four player
 * cells and the watermark; the count of the day's metric rows is `counting` of the root `sql.ts`.
 * Every count is SQL; JavaScript only binds values. A statement that changes nothing writes no row.
 */
import { retentionDays } from "../bounds";
import { issueStatements } from "../issue-statements";
import { counting, type Gate, gateOf } from "../sql";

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
 * `dist.*`. Gated on the cursor the run read: a run that lost the race adds nothing.
 *
 * @param database - The game database.
 * @param window - The ids after and through.
 * @param dist - Take only the `dist.*` facts.
 * @param gate - The cursor the run read.
 * @returns The statement.
 * @example
 * factCells(database, { after: 0, through: 1200 }, false, { name: "hourly", was: 0 });
 */
export function factCells(
  database: D1Database,
  window: Pick<IdWindow, "after" | "through">,
  dist: boolean,
  gate: Gate
): D1PreparedStatement {
  const filter = dist ? "LIKE" : "NOT LIKE";
  const gated = gateOf(gate, 3);
  return database
    .prepare(
      `INSERT INTO metrics (day, metric, version, platform, k1, k2, count, sum, sessions)
       SELECT p.day, f.value ->> 0, p.version, p.platform, f.value ->> 1, f.value ->> 2,
         SUM((f.value ->> 3) * p.sample), SUM((f.value ->> 4) * p.sample), COUNT(*)
       FROM packets p, json_each(p.facts) f
       WHERE p.id > ?1 AND p.id <= ?2 AND p.player <> '' AND f.value ->> 0 ${filter} 'dist.%'
         AND ${gated.sql}
       GROUP BY 1, 2, 3, 4, 5, 6
       ON CONFLICT DO UPDATE SET count = metrics.count + excluded.count,
         sum = metrics.sum + excluded.sum, sessions = metrics.sessions + excluded.sessions`
    )
    .bind(window.after, window.through, ...gated.values);
}

/**
 * The player rows of a day, each with its first day and first week (`''` for a player row that
 * is gone) and the version, platform and country the player started with (`start_*`, SQL `NULL` for
 * a player row that is gone), as a common table expression `pd` over the day `?1`.
 *
 * @example
 * `WITH ${playerDay} SELECT COUNT(*) FROM pd`;
 */
export const playerDay = `pd AS (SELECT d.player, d.version, d.platform, d.country, d.sample, d.crashed, d.paid,
  p.first_day, COALESCE(p.first_week, '') AS week,
  p.version AS start_version, p.platform AS start_platform, p.country AS start_country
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

/** The days back of each retention cell, as a table `n(n)`. */
const retentionTable = `n(n) AS (VALUES ${retentionDays.map(days => `(${days})`).join(", ")})`;

/**
 * The players of the day whose first day is N days back, N of `retentionDays`, as rows
 * `(k1, version, platform, country, week, sample)` of `ret`, `k1` being N. Version, platform and
 * country are those the player started with, as `players.new` filed the player on the first day, so
 * the cohort and its returns hold the same people under any filter. The match on `first_day` leaves
 * out a player whose `players` row is gone, so none of the three is ever `NULL` here.
 *
 * @example
 * `WITH ${playerDay}, ${retained} SELECT version, platform, k1, COUNT(*) FROM ret GROUP BY 1, 2, 3`;
 */
export const retained = `${retentionTable},
  ret AS (SELECT CAST(n.n AS TEXT) AS k1, pd.start_version AS version, pd.start_platform AS platform,
    pd.start_country AS country, pd.week, pd.sample
  FROM pd JOIN n ON pd.first_day = date(?1, '-' || n.n || ' days'))`;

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
 * Moves a cursor of the scheduled runs to a value, but only while it holds the value the run
 * read (and, for a day's first chunk, while the day's status is unset): the last statement of a
 * gated batch. Writes nothing when it already holds the value.
 *
 * @param database - The game database.
 * @param gate - The cursor and the value the run read.
 * @param value - Its new value.
 * @returns The statement.
 * @example
 * moveCursor(database, { name: "hourly", was: 41_200 }, 42_400);
 */
export function moveCursor(
  database: D1Database,
  gate: Gate,
  value: number | string
): D1PreparedStatement {
  const gated = gateOf(gate, 3);
  return database
    .prepare(
      `INSERT INTO cursors (name, value) SELECT ?1, ?2 WHERE ${gated.sql}
       ON CONFLICT (name) DO UPDATE SET value = excluded.value WHERE cursors.value IS NOT excluded.value`
    )
    .bind(gate.name, value, ...gated.values);
}

/**
 * Removes a cursor of the scheduled runs; with a gate, only while it holds the value the run read.
 *
 * @param database - The game database.
 * @param name - The cursor.
 * @param gate - The value the run read, if the removal closes a gated batch.
 * @returns The statement.
 * @example
 * dropCursor(database, "dist:2026-12-04");
 */
export function dropCursor(database: D1Database, name: string, gate?: Gate): D1PreparedStatement {
  if (!gate) return database.prepare("DELETE FROM cursors WHERE name = ?1").bind(name);
  return database
    .prepare("DELETE FROM cursors WHERE name = ?1 AND value IS ?2")
    .bind(name, gate.was);
}

/**
 * Sets one status column of a day (`detail`, `players`, `dist`, `funnel`); writes nothing when it
 * already holds the value. With a gate, only while the cursor holds the value the run read.
 *
 * @param database - The game database.
 * @param day - The day.
 * @param column - The column.
 * @param value - The status.
 * @param gate - The cursor the run read, if the status closes a gated batch.
 * @returns The statement.
 * @example
 * setStatus(database, "2026-12-04", "dist", "full");
 */
export function setStatus(
  database: D1Database,
  day: string,
  column: "detail" | "players" | "dist" | "funnel",
  value: string,
  gate?: Gate
): D1PreparedStatement {
  const sql = `UPDATE days SET ${column} = ?2 WHERE day = ?1 AND ${column} IS NOT ?2`;
  if (!gate) return database.prepare(sql).bind(day, value);
  const gated = gateOf(gate, 3);
  return database.prepare(`${sql} AND ${gated.sql}`).bind(day, value, ...gated.values);
}

/**
 * The statements of one hourly run of one game, in batch order: today's player cells, the fact
 * cells of the window (without `dist.*`) and the window's error rows of the attached issues
 * (`issues`, `issue_days`, `issue_raw`, the players of `issue_raw` and `issues`), each counted
 * into `days.metrics_rows`, then the new watermark. One transaction: a failed run changes
 * nothing and the next one repeats it. Every statement that adds, and the watermark, is gated on
 * the watermark the run read, so a second run over the same packets adds nothing.
 *
 * @param database - The game database.
 * @param window - The id window; with `through` equal to `after` only the player cells run.
 * @param was - The watermark the run read, `null` before the first run.
 * @returns The statements.
 * @example
 * await database.batch(hourlyStatements(database, { after: 41_200, through: 42_400, day: "2026-12-05" }, 41_200));
 */
export function hourlyStatements(
  database: D1Database,
  window: IdWindow,
  was: number | null
): D1PreparedStatement[] {
  const players = counting(database, [playerCells(database, window.day)]);
  if (window.through <= window.after) return players;
  const gate: Gate = { name: "hourly", was };
  return [
    ...players,
    ...counting(database, [
      factCells(database, window, false, gate),
      ...issueStatements(database, window, gate)
    ]),
    moveCursor(database, gate, window.through)
  ];
}
