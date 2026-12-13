/**
 * @file The day's own cells, written by the nightly run for the day D that ended (spec 02, spec
 * 04 "Scheduled runs"): the four player cells once more, `players.retention` and the rolling 7 and
 * 30 days into `metrics`; and, once, `metrics_detail` (whole or folded as `stepDown` says) with the
 * same player cells and the fact cells of D's packets but `dropped.reason`. One `batch()`; every
 * cell replaces the one before it and an unchanged cell is not rewritten.
 */
import { counting } from "../sql";
import type { RunPlan } from "../types";
import { retentionDays, rollingDays } from "./bounds";
import { type Allowance, entryOf, type Night, rangeOf, spend } from "./night";
import { fourCells, playerCells, playerDay, setStatus } from "./sql";

/** The days back of each retention cell, as a table `n(n)`. */
const retentionTable = `n(n) AS (VALUES ${retentionDays.map(days => `(${days})`).join(", ")})`;

/** The players of D whose first day is N days back, as rows of `ret`. */
const retained = `ret AS (SELECT CAST(n.n AS TEXT) AS k1, pd.version, pd.platform, pd.country, pd.week, pd.sample
  FROM pd JOIN n ON pd.first_day = date(?1, '-' || n.n || ' days'))`;

/** Replaces a cell of `metrics` unless it holds the same numbers. */
const replaceMetric =
  "ON CONFLICT DO UPDATE SET count = excluded.count, sessions = excluded.sessions WHERE metrics.count <> excluded.count OR metrics.sessions <> excluded.sessions";

/** Replaces a cell of `metrics_detail` unless it holds the same numbers. */
const replaceDetail =
  "ON CONFLICT DO UPDATE SET count = excluded.count, sum = excluded.sum, sessions = excluded.sessions WHERE metrics_detail.count <> excluded.count OR metrics_detail.sum <> excluded.sum OR metrics_detail.sessions <> excluded.sessions";

/**
 * `players.retention` of D into `metrics`: `k1` is N for N of 1, 3, 7, 14 and 30.
 *
 * @param database - The game database.
 * @param day - The day D.
 * @returns The statement.
 */
function retentionCells(database: D1Database, day: string): D1PreparedStatement {
  return database
    .prepare(
      `WITH ${playerDay}, ${retentionTable}, ${retained}
       INSERT INTO metrics (day, metric, version, platform, k1, k2, count, sum, sessions)
       SELECT ?1, 'players.retention', version, platform, k1, '', SUM(sample), 0, COUNT(*) FROM ret
       WHERE true GROUP BY version, platform, k1 ${replaceMetric}`
    )
    .bind(day);
}

/**
 * `players.activeWeek` and `players.activeMonth` of D into `metrics`: the players seen in the 7
 * and the 30 days ending on D, each with its largest sample, by platform with version `''`.
 *
 * @param database - The game database.
 * @param day - The day D.
 * @returns The statement.
 */
function rollingCells(database: D1Database, day: string): D1PreparedStatement {
  return database
    .prepare(
      `WITH w(metric, back) AS (VALUES ('players.activeWeek', ?2), ('players.activeMonth', ?3)),
       seen AS (SELECT w.metric, d.player, d.platform, MAX(d.sample) AS sample FROM w
         JOIN player_days d ON d.day >= date(?1, '-' || w.back || ' days') AND d.day <= ?1
         GROUP BY w.metric, d.player, d.platform)
       INSERT INTO metrics (day, metric, version, platform, k1, k2, count, sum, sessions)
       SELECT ?1, metric, '', platform, '', '', SUM(sample), 0, COUNT(*) FROM seen
       WHERE true GROUP BY metric, platform ${replaceMetric}`
    )
    .bind(day, rollingDays.week - 1, rollingDays.month - 1);
}

/**
 * The detail of D's player cells: the four and `players.retention`, with the player's country
 * and first week, or `''` for both when folded.
 *
 * @param database - The game database.
 * @param day - The day D.
 * @param folded - Fold country and install week.
 * @returns The statement.
 */
function playerDetail(database: D1Database, day: string, folded: boolean): D1PreparedStatement {
  return database
    .prepare(
      `WITH ${playerDay}, ${fourCells}, ${retentionTable}, ${retained},
       cells AS (SELECT metric, version, platform, country, week, '' AS k1, sample FROM four
         UNION ALL SELECT 'players.retention', version, platform, country, week, k1, sample FROM ret)
       INSERT INTO metrics_detail (day, metric, version, platform, country, install_week, k1, k2, count, sum, sessions)
       SELECT ?1, metric, version, platform, IIF(?2, '', country), IIF(?2, '', week), k1, '', SUM(sample), 0, COUNT(*)
       FROM cells WHERE true GROUP BY 2, 3, 4, 5, 6, 7 ${replaceDetail}`
    )
    .bind(day, folded ? 1 : 0);
}

/**
 * The detail of D's fact cells, `dist.*` and `dropped.reason` left out: the cells of `metrics`
 * with the packet's country and install week, or `''` for both when folded. The split of the
 * losses is read by version and platform only, so it costs no detail row per country and install
 * week (and `needsOf` reserves none for it).
 *
 * @param database - The game database.
 * @param day - The day D.
 * @param range - D's packet ids.
 * @param range.first - D's first packet id.
 * @param range.next - The first id after D.
 * @param folded - Fold country and install week.
 * @returns The statement.
 */
function factDetail(
  database: D1Database,
  day: string,
  range: { first: number; next: number },
  folded: boolean
): D1PreparedStatement {
  return database
    .prepare(
      `INSERT INTO metrics_detail (day, metric, version, platform, country, install_week, k1, k2, count, sum, sessions)
       SELECT ?1, f.value ->> 0, p.version, p.platform, IIF(?2, '', p.country), IIF(?2, '', p.install_week),
         f.value ->> 1, f.value ->> 2, SUM((f.value ->> 3) * p.sample), SUM((f.value ->> 4) * p.sample), COUNT(*)
       FROM packets p, json_each(p.facts) f
       WHERE p.id >= ?3 AND p.id < ?4 AND p.player <> '' AND f.value ->> 0 NOT LIKE 'dist.%'
         AND f.value ->> 0 <> 'dropped.reason'
       GROUP BY 2, 3, 4, 5, 6, 7, 8 ${replaceDetail}`
    )
    .bind(day, folded ? 1 : 0, range.first, range.next);
}

/**
 * The statements of D's detail, once: the player cells, the fact cells and `days.detail`. None
 * when the plan has no detail, D had no packet or its detail is already written.
 *
 * @param database - The game database.
 * @param night - The night.
 * @param plan - What the night does.
 * @returns The statements.
 */
function detailStatements(
  database: D1Database,
  night: Night,
  plan: RunPlan
): D1PreparedStatement[] {
  const range = rangeOf(night, night.day);
  if (plan.detail === "none" || !range || entryOf(night, night.day)?.detail !== "none") return [];
  const folded = plan.detail === "folded";
  return [
    ...counting(database, [
      playerDetail(database, night.day, folded),
      factDetail(database, night.day, range, folded)
    ]),
    setStatus(database, night.day, "detail", plan.detail)
  ];
}

/**
 * Marks D estimated when one of its packets was sampled, for the read API's `estimated`.
 *
 * @param database - The game database.
 * @param night - The night.
 * @returns The statement, or none when D had no packet.
 */
function estimatedStatements(database: D1Database, night: Night): D1PreparedStatement[] {
  const range = rangeOf(night, night.day);
  if (!range) return [];
  return [
    database
      .prepare(
        "UPDATE days SET estimated = 1 WHERE day = ?1 AND estimated = 0 AND EXISTS (SELECT 1 FROM packets WHERE id >= ?2 AND id < ?3 AND sample > 1)"
      )
      .bind(night.day, range.first, range.next)
  ];
}

/**
 * Writes D's own cells and its detail in one `batch()`.
 *
 * @param database - The game database.
 * @param night - The night.
 * @param plan - What the night does.
 * @param allowance - The night's allowance; the batch's rows are taken from it.
 * @returns Resolves when the batch is written.
 * @example
 * await writeDayCells(database, night, stepDown(rowsLeft, needs), allowance);
 */
export async function writeDayCells(
  database: D1Database,
  night: Night,
  plan: RunPlan,
  allowance: Allowance
): Promise<void> {
  const statements = [
    ...counting(database, [
      playerCells(database, night.day),
      retentionCells(database, night.day),
      rollingCells(database, night.day)
    ]),
    ...detailStatements(database, night, plan),
    ...estimatedStatements(database, night)
  ];
  spend(allowance, await database.batch(statements));
}
