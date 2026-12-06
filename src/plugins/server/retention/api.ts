/**
 * @file The retention module (build stage 2), decision D12, spec 04: called by `rollup.daily` per
 * game. One read (the ids held, the database size, the day starts), then one `batch()` that cuts
 * by term and by size, at most 3 days of packets a night, deletes the rows past their terms,
 * writes a `runs` row and `days.raw`. Retention always deletes: the archive is not built in v1.
 */
import type { WorkerEnv } from "@moku-labs/worker";
import { addDays, addMonths, dayOf } from "../calendar";
import { type ProjectsModule, rowsOf } from "../projects/api";
import { deleteOld } from "../receipts/ledger";
import { warnOnce } from "../state";
import { dropBelow, playerCallIds } from "../store/api";
import type { ProjectRow, ServerContext } from "../types";

/**
 * Days of packets one nightly run deletes at most (N12); a backlog is worked off over several
 * nights.
 *
 * @example
 * "SELECT first_id FROM days WHERE first_id > ? ORDER BY first_id LIMIT 1 OFFSET " + (retentionDaysPerRun - 1);
 */
export const retentionDaysPerRun = 3;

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
 * Months after which a `players` row goes whatever its last month (D21): a row whose first day is
 * in the month this many months back, or earlier, is deleted.
 *
 * @example
 * const month25 = addMonths(thisMonth, -playersMonthsAtMost); // "2024-11" in 2026-12
 */
export const playersMonthsAtMost = 25;

const dayMs = 86_400_000;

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
 * What one retention run did for one game.
 *
 * @example
 * const report: RetentionReport = { cut: 12_000, deleted: 1300, left: 0, rows: 1340 };
 */
export type RetentionReport = {
  /** Packets below this id are past the cut. */
  cut: number;
  /** Packets deleted this run. */
  deleted: number;
  /** Packet ids past the cut still to delete on the following nights. */
  left: number;
  /** Rows the run wrote, deletions included. */
  rows: number;
};

/**
 * What the retention module gives `rollup.daily`.
 *
 * @example
 * const report = await retention.run(env, "mm7k2", Date.now());
 */
export type RetentionModule = {
  /** Runs retention for one game. */
  run(env: WorkerEnv, project: string, now: number): Promise<RetentionReport>;
};

/** The ids held and where the term and the 3-day bound cut, as one read gives them. */
type Held = { low: number; high: number; size: number; term: number; bound: number };

/**
 * The id below which packets are past the cut by size: bytes per packet is the database size over
 * the packets held, and the database may hold `maxBytes` over that many packets.
 *
 * @param sizeBytes - `meta.size_after` of the database.
 * @param lowestId - The lowest packet id held.
 * @param highestId - The highest packet id held.
 * @param maxBytes - `retention.maxBytes`.
 * @returns The first id that stays.
 * @example
 * cutBySize(1_000_000, 1, 1000, 500_000); // 501: the database may hold 500 packets
 */
export function cutBySize(
  sizeBytes: number,
  lowestId: number,
  highestId: number,
  maxBytes: number
): number {
  if (sizeBytes <= maxBytes) return lowestId;
  const perPacket = sizeBytes / (highestId - lowestId + 1);
  return highestId + 1 - Math.floor(maxBytes / perPacket);
}

/**
 * The read before the batch: the ids held with the database size, the first id inside `hotDays`
 * and the start of the day 3 days after the oldest held one.
 *
 * @param database - The game database.
 * @param firstHotDay - The first day inside `hotDays`.
 * @returns What is held, or `undefined` without packets.
 */
async function heldOf(database: D1Database, firstHotDay: string): Promise<Held | undefined> {
  const [held, term, bound] = await database.batch([
    database.prepare("SELECT MIN(id) AS low, MAX(id) AS high FROM packets"),
    database.prepare("SELECT MIN(first_id) AS id FROM days WHERE day >= ?").bind(firstHotDay),
    database
      .prepare(
        "SELECT first_id AS id FROM days WHERE first_id > (SELECT MIN(id) FROM packets) ORDER BY first_id LIMIT 1 OFFSET ?"
      )
      .bind(retentionDaysPerRun - 1)
  ]);
  const [ids] = rowsOf<{ low: number | null; high: number | null }>(held);
  const low = ids?.low;
  const high = ids?.high;
  if (typeof low !== "number" || typeof high !== "number") return;
  const after = high + 1;
  const [termRow] = rowsOf<{ id: number | null }>(term);
  const [boundRow] = rowsOf<{ id: number }>(bound);
  const size = held?.meta.size_after ?? 0;
  return { low, high, size, term: termRow?.id ?? after, bound: boundRow?.id ?? after };
}

/**
 * The issue rows past `months` (spec 04 "Players per issue"): pairs whose month is more than
 * `months` back and the pairs of raw fingerprints last seen before then, then those raw
 * fingerprints once no pair is left. Both statements together delete at most `rows` (N27).
 *
 * @param database - The game database.
 * @param firstMonth - The first month that stays, `YYYY-MM`.
 * @param rows - The rows the night may delete.
 * @returns The statements.
 */
function issueTermStatements(
  database: D1Database,
  firstMonth: string,
  rows: number
): D1PreparedStatement[] {
  return [
    database
      .prepare(
        "DELETE FROM issue_players WHERE (raw, player) IN (SELECT ip.raw, ip.player FROM issue_players ip LEFT JOIN issue_raw r ON r.raw = ip.raw WHERE ip.month < ?1 OR r.last_day < ?2 LIMIT ?3)"
      )
      .bind(firstMonth, `${firstMonth}-01`, rows),
    database
      .prepare(
        "DELETE FROM issue_raw WHERE raw IN (SELECT r.raw FROM issue_raw r WHERE r.last_day < ?1 AND NOT EXISTS (SELECT 1 FROM issue_players ip WHERE ip.raw = r.raw) LIMIT MAX(0, ?2 - changes()))"
      )
      .bind(`${firstMonth}-01`, rows)
  ];
}

/**
 * The months that bound a night's `players` deletes, and what the shared tenth leaves.
 *
 * @example
 * const terms: PlayerTerms = { firstMonth: "2025-11", month25: "2024-11", rest: 130, term: 4 };
 */
type PlayerTerms = {
  /** The first month that stays by `last_month` (`retention.months` back). */
  firstMonth: string;
  /** Rows whose first day is in this month or earlier go (`playersMonthsAtMost` back). */
  month25: string;
  /** The rows of the tenth that `deletes.rows` of today leaves. */
  rest: number;
  /** The rows the `last_month` delete will take, at most `rest`. */
  term: number;
};

/**
 * The read before the batch for the deletes of the shared tenth (delta spec A4, C): today's
 * `deletes.rows`, and how many `players` rows past `months` (not already past 25 months) the
 * rest of the tenth takes, counted with the statement's own limit.
 *
 * @param database - The game database.
 * @param row - The project row.
 * @param today - Server UTC day.
 * @returns The terms.
 */
async function playerTermsOf(
  database: D1Database,
  row: ProjectRow,
  today: string
): Promise<PlayerTerms> {
  const firstMonth = addMonths(today.slice(0, 7), -row.retention.months);
  const month25 = addMonths(today.slice(0, 7), -playersMonthsAtMost);
  const rest =
    "MAX(0, ?5 - COALESCE((SELECT value FROM counters WHERE day = ?1 AND name = ?2), 0))";
  const found = await database
    .prepare(
      `SELECT ${rest} AS rest, (SELECT COUNT(*) FROM (SELECT 1 FROM players
         WHERE last_month < ?3 AND substr(first_day, 1, 7) > ?4 LIMIT ${rest})) AS term`
    )
    .bind(today, deleteRowsName, firstMonth, month25, Math.floor(row.budget / playersBudgetShare))
    .first<{ rest: number; term: number }>();
  return { firstMonth, month25, rest: found?.rest ?? 0, term: found?.term ?? 0 };
}

/**
 * The deletes of `players` and of issue rows (delta spec B, C): first every row whose first day is
 * 25 months back or more (a legal maximum, not held by the tenth, `playerCallIds` rows a night),
 * then the rows past `months` within the rest of the tenth, then the issue rows within what the
 * players left of it.
 *
 * @param database - The game database.
 * @param terms - The months and the rest of the tenth.
 * @returns The statements.
 */
function playerTermStatements(database: D1Database, terms: PlayerTerms): D1PreparedStatement[] {
  return [
    database
      .prepare(
        "DELETE FROM players WHERE player IN (SELECT player FROM players WHERE substr(first_day, 1, 7) <= ? LIMIT ?)"
      )
      .bind(terms.month25, playerCallIds),
    database
      .prepare(
        "DELETE FROM players WHERE player IN (SELECT player FROM players WHERE last_month < ? LIMIT ?)"
      )
      .bind(terms.firstMonth, terms.rest),
    ...issueTermStatements(database, terms.firstMonth, Math.max(0, terms.rest - terms.term))
  ];
}

/**
 * The statements past the packets that are not delete work of the tenth: quarantine and counters
 * past `hotDays`, metrics past `months`, `player_days` past 32 days (at most 3 days of them), and
 * `days.raw`.
 *
 * @param database - The game database.
 * @param row - The project row.
 * @param today - Server UTC day.
 * @returns The statements.
 */
function termStatements(
  database: D1Database,
  row: ProjectRow,
  today: string
): D1PreparedStatement[] {
  const firstHotDay = addDays(today, 1 - row.retention.hotDays);
  const firstMonth = addMonths(today.slice(0, 7), -row.retention.months);
  const firstMonthDay = `${firstMonth}-01`;
  const byDay = (table: string, cut: string) =>
    database.prepare(`DELETE FROM ${table} WHERE day < ?`).bind(cut);
  return [
    byDay("quarantine", firstHotDay),
    byDay("counters", firstHotDay),
    ...["metrics", "metrics_detail", "metric_players", "issue_days"].map(table =>
      byDay(table, firstMonthDay)
    ),
    database.prepare("DELETE FROM funnel_players WHERE week < ?").bind(firstMonth),
    database
      .prepare(
        "DELETE FROM player_days WHERE day < ? AND day < (SELECT date(MIN(day), '+3 days') FROM player_days)"
      )
      .bind(addDays(today, 1 - playerDaysKept)),
    database.prepare(
      "UPDATE days SET raw = (SELECT day FROM days WHERE first_id <= (SELECT MIN(id) FROM packets) ORDER BY first_id DESC LIMIT 1) WHERE day = (SELECT MAX(day) FROM days) AND raw IS NOT (SELECT day FROM days WHERE first_id <= (SELECT MIN(id) FROM packets) ORDER BY first_id DESC LIMIT 1)"
    )
  ];
}

/**
 * The `runs` row, right after the packets' delete: `rows` is that delete's count, the note says
 * what is left for the following nights; `playersLeft` counts both terms of `players`.
 *
 * @param database - The game database.
 * @param now - Server time, ms.
 * @param left - Packet ids past the cut still held.
 * @param terms - The months and the rest of the tenth.
 * @returns The statement.
 */
function runStatement(
  database: D1Database,
  now: number,
  left: number,
  terms: PlayerTerms
): D1PreparedStatement {
  return database
    .prepare(
      `INSERT INTO runs (day, kind, started_at, finished_at, rows, note) SELECT ?1, 'retention', ?2, ?3, changes(), json_object('packetsLeft', ?4, 'playersLeft',
         MAX(0, (SELECT COUNT(*) FROM players WHERE last_month < ?5 AND substr(first_day, 1, 7) > ?6) - ?7)
         + MAX(0, (SELECT COUNT(*) FROM players WHERE substr(first_day, 1, 7) <= ?6) - ?8))`
    )
    .bind(
      dayOf(now),
      now,
      Date.now(),
      left,
      terms.firstMonth,
      terms.month25,
      terms.rest,
      playerCallIds
    );
}

/**
 * Closes the night's delete work of the shared tenth (delta spec A4, C, H): the receipts past
 * their 30 days go last, with what the players and the issues left of the tenth, then the day's
 * `deletes.rows` counter takes every row the work deleted. The first delete of the work (players
 * past 25 months) is not held by the tenth, so it is not subtracted from what is left.
 *
 * @param database - The game database.
 * @param today - Server UTC day.
 * @param rest - The rows of the tenth that today's counter left before the night's batch.
 * @param written - The rows the four delete statements of the batch wrote, in their order.
 * @returns The rows written here: the receipts deleted and the counter's row.
 */
async function closeDeletes(
  database: D1Database,
  today: string,
  rest: number,
  written: readonly number[]
): Promise<number> {
  const spent = written.slice(1).reduce((sum, rows) => sum + rows, 0);
  const receipts = rest > spent ? await deleteOld(database, today, rest - spent).run() : undefined;
  const receiptRows = receipts?.meta.rows_written ?? 0;
  const deleted = written.reduce((sum, rows) => sum + rows, 0) + receiptRows;
  const counted = deleted > 0 ? await addDeleteRows(database, today, deleted).run() : undefined;
  return receiptRows + (counted?.meta.rows_written ?? 0);
}

/**
 * Builds the retention module over the game databases.
 *
 * @param ctx - The plugin context.
 * @param projects - The projects module.
 * @returns The module.
 */
export function createRetentionApi(ctx: ServerContext, projects: ProjectsModule): RetentionModule {
  const run = async (env: WorkerEnv, project: string, now: number): Promise<RetentionReport> => {
    const found = await projects.lookup(env, project);
    if (!found) return { cut: 0, deleted: 0, left: 0, rows: 0 };
    const { row } = found;
    if (row.retention.archive) warnOnce(ctx, "analytics:archive-not-available");
    const today = dayOf(now);
    const database = projects.db(project);
    const raw = database.prepare(env);
    const held = await heldOf(raw, addDays(today, 1 - row.retention.hotDays));
    const target = held
      ? Math.max(held.term, cutBySize(held.size, held.low, held.high, row.retention.maxBytes))
      : 0;
    const cut = held ? Math.min(target, held.bound) : 0;
    const left = Math.max(0, target - cut);
    const terms = await playerTermsOf(raw, row, today);
    const work = playerTermStatements(raw, terms);
    const packets = dropBelow(raw, cut);
    const results = await database.batch(env, [
      packets.empty,
      packets.drop,
      runStatement(raw, now, left, terms),
      ...termStatements(raw, row, today),
      ...work
    ]);
    const written = results.slice(-work.length).map(result => result.meta.rows_written);
    const closing = await closeDeletes(raw, today, terms.rest, written);
    await projects
      .shared()
      .run(
        env,
        "DELETE FROM audit WHERE project = ? AND at < ?",
        project,
        now - row.retention.auditDays * dayMs
      );
    const rows = results.reduce((sum, result) => sum + result.meta.rows_written, 0) + closing;
    return {
      cut,
      deleted: (results[0]?.meta.changes ?? 0) + (results[1]?.meta.changes ?? 0),
      left,
      rows
    };
  };
  return { run };
}
