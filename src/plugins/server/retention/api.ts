/**
 * @file The retention module (build stage 2), decision D12, spec 04, bounded by delta S1.1: called
 * by `rollup.daily` per game, by the hourly run for a night the daily run did not reach, and by
 * `projects.run`. One read (the ids held, the database size, the day starts), then a first
 * `batch()` that cuts the packets by term and by size, at most 3 days of them a night, with the
 * `runs` row; then a second that deletes the rows past their terms, at most `playerCallIds` rows a
 * statement, and writes `days.raw`. A failure of the second never undoes the cut. What a bound
 * leaves is found again by the next run. Retention always deletes: the archive is not built in v1.
 */
import type { WorkerEnv } from "@moku-labs/worker";
import {
  addDeleteRows,
  deleteOld,
  deleteRowsName,
  playerDaysKept,
  playersBudgetShare
} from "../bounds";
import { addDays, addMonths, dayMs, dayOf, isoWeek } from "../calendar";
import { rowsOf, rowsWritten } from "../sql";
import { warnOnce } from "../state";
import { dropBelow, playerCallIds } from "../store";
import type {
  ProjectRow,
  ProjectsModule,
  RetentionModule,
  RetentionReport,
  RunOptions,
  ServerContext
} from "../types";

/**
 * Days of packets one nightly run deletes at most (N12); a backlog is worked off over several
 * nights.
 *
 * @example
 * "SELECT first_id FROM days WHERE first_id > ? ORDER BY first_id LIMIT 1 OFFSET " + (retentionDaysPerRun - 1);
 */
export const retentionDaysPerRun = 3;

/**
 * Months after which a `players` row goes whatever its last month (D21): a row whose first day is
 * in the month this many months back, or earlier, is deleted.
 *
 * @example
 * const month25 = addMonths(thisMonth, -playersMonthsAtMost); // "2024-11" in 2026-12
 */
export const playersMonthsAtMost = 25;

/**
 * The first day after a month: a `first_day` before it is in the month or earlier, compared as
 * text on the column itself (no `substr`, so the same rows a month prefix selects).
 *
 * @param month - The month, `YYYY-MM`.
 * @returns The first day of the next month, `YYYY-MM-DD`.
 */
function firstDayAfter(month: string): string {
  return `${addMonths(month, 1)}-01`;
}

/** The ids held and where the term and the 3-day bound cut, as one read gives them. */
type Held = { low: number; high: number; size: number; term: number; bound: number };

/** A delete with a row bound, and the bound it ran with: it says `more` when it took all of it. */
type Bounded = { statement: D1PreparedStatement; bound: number };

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
 * The read before the batches: the ids held with the database size, the first id inside
 * `hotDays` and the start of the day 3 days after the oldest held one.
 *
 * @param database - The game database.
 * @param firstHotDay - The first day inside `hotDays`.
 * @returns What is held, or `undefined` without packets.
 */
async function heldOf(database: D1Database, firstHotDay: string): Promise<Held | undefined> {
  // Read the ids held, the first id inside the term and the start of the 3-day bound at once.
  const [held, term, bound] = await database.batch([
    database.prepare("SELECT MIN(id) AS low, MAX(id) AS high FROM packets"),
    database.prepare("SELECT MIN(first_id) AS id FROM days WHERE day >= ?").bind(firstHotDay),
    database
      .prepare(
        "SELECT first_id AS id FROM days WHERE first_id > (SELECT MIN(id) FROM packets) ORDER BY first_id LIMIT 1 OFFSET ?"
      )
      .bind(retentionDaysPerRun - 1)
  ]);

  // No packets held: nothing to cut.
  const [ids] = rowsOf<{ low: number | null; high: number | null }>(held);
  const low = ids?.low;
  const high = ids?.high;
  if (typeof low !== "number" || typeof high !== "number") return;

  // A term or a bound with no day past it cuts after the highest id.
  const after = high + 1;
  const [termRow] = rowsOf<{ id: number | null }>(term);
  const [boundRow] = rowsOf<{ id: number }>(bound);
  const size = held?.meta.size_after ?? 0;
  return { low, high, size, term: termRow?.id ?? after, bound: boundRow?.id ?? after };
}

/**
 * The months that bound a night's `players` deletes, and what the shared tenth leaves.
 *
 * @example
 * const terms: PlayerTerms = { firstMonth: "2025-11", month25: "2024-11", rest: 130, term: 4 };
 */
export type PlayerTerms = {
  /** The first month that stays by `last_month` (`retention.months` back). */
  firstMonth: string;
  /** Rows whose first day is in this month or earlier go (`playersMonthsAtMost` back). */
  month25: string;
  /** The rows of the tenth that `deletes.rows` of today leaves; by hand, `playerCallIds`. */
  rest: number;
  /** The rows the `last_month` delete will take, at most `rest`. */
  term: number;
};

/**
 * The read before the batches for the deletes of the shared tenth (delta spec A4, C): today's
 * `deletes.rows`, and how many `players` rows past `months` (not already past 25 months) the
 * rest of the tenth takes, counted with the statement's own limit. By hand the rest is
 * `playerCallIds` whatever the counter holds.
 *
 * @param database - The game database.
 * @param row - The project row.
 * @param today - Server UTC day.
 * @param byHand - Past the day's tenth.
 * @returns The terms.
 */
async function playerTermsOf(
  database: D1Database,
  row: ProjectRow,
  today: string,
  byHand: boolean
): Promise<PlayerTerms> {
  const firstMonth = addMonths(today.slice(0, 7), -row.retention.months);
  const month25 = addMonths(today.slice(0, 7), -playersMonthsAtMost);
  const rest =
    "MAX(0, ?5 - ?6 * COALESCE((SELECT value FROM counters WHERE day = ?1 AND name = ?2), 0))";
  const share = byHand ? playerCallIds : Math.floor(row.budget / playersBudgetShare);
  // By hand the rows deleted today do not shrink the share: the counter is multiplied by 0.
  const countedAgainstTenth = byHand ? 0 : 1;
  const found = await database
    .prepare(
      `SELECT ${rest} AS rest, (SELECT COUNT(*) FROM (SELECT 1 FROM players
         WHERE last_month < ?3 AND first_day >= ?4 LIMIT ${rest})) AS term`
    )
    .bind(today, deleteRowsName, firstMonth, firstDayAfter(month25), share, countedAgainstTenth)
    .first<{ rest: number; term: number }>();
  return { firstMonth, month25, rest: found?.rest ?? 0, term: found?.term ?? 0 };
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
        "DELETE FROM players WHERE player IN (SELECT player FROM players WHERE first_day < ? LIMIT ?)"
      )
      .bind(firstDayAfter(terms.month25), playerCallIds),
    database
      .prepare(
        "DELETE FROM players WHERE player IN (SELECT player FROM players WHERE last_month < ? LIMIT ?)"
      )
      .bind(terms.firstMonth, terms.rest),
    ...issueTermStatements(database, terms.firstMonth, Math.max(0, terms.rest - terms.term))
  ];
}

/**
 * Whether the player and issue deletes took a whole bound: the 25-month delete, the `last_month`
 * delete, the issue pairs and the raw fingerprints (whose bound is what the pairs left).
 *
 * A delete whose bound is 0 (the tenth used up) ran with nothing to take and says nothing.
 *
 * @param terms - The months and the rest of the tenth.
 * @param changes - The rows the four deletes removed, in their order.
 * @returns `true` when one of them may have left rows behind.
 * @example
 * playersMore({ firstMonth: "2025-11", month25: "2024-11", rest: 0, term: 0 }, [0, 0, 0, 0]); // false
 */
export function playersMore(terms: PlayerTerms, changes: readonly number[]): boolean {
  const [old = 0, idle = 0, pairs = 0, raws = 0] = changes;
  const issueRows = Math.max(0, terms.rest - terms.term);
  const bounds = [
    { bound: playerCallIds, changed: old },
    { bound: terms.rest, changed: idle },
    { bound: issueRows, changed: pairs },
    { bound: Math.max(0, issueRows - pairs), changed: raws }
  ];
  return bounds.some(({ bound, changed }) => bound > 0 && changed >= bound);
}

/** The tables deleted by term, with their primary key and the column the term reads. */
const termTables = Object.freeze([
  { table: "quarantine", key: "rowid", by: "day", cut: "hot" },
  { table: "counters", key: "day, name", by: "day", cut: "hot" },
  { table: "metrics", key: "day, metric, version, platform, k1, k2", by: "day", cut: "month" },
  {
    table: "metrics_detail",
    key: "day, metric, version, platform, country, install_week, k1, k2",
    by: "day",
    cut: "month"
  },
  {
    table: "metric_players",
    key: "day, metric, version, platform, k1, k2",
    by: "day",
    cut: "month"
  },
  {
    table: "issue_days",
    key: "issue, day, version, platform, device, screen",
    by: "day",
    cut: "month"
  },
  { table: "funnel_players", key: "week, track, step", by: "week", cut: "week" }
] as const);

/**
 * The deletes by term, each of at most `playerCallIds` rows by its primary key: quarantine and
 * counters past `hotDays`, the metric tables and `issue_days` past `months`, the funnel's weeks
 * past `months` (an ISO week `YYYY-Www` compared with the week of the first day kept).
 *
 * @param database - The game database.
 * @param row - The project row.
 * @param today - Server UTC day.
 * @returns The bounded statements.
 */
function termDeletes(database: D1Database, row: ProjectRow, today: string): Bounded[] {
  const firstMonth = addMonths(today.slice(0, 7), -row.retention.months);
  const cuts = {
    hot: addDays(today, 1 - row.retention.hotDays),
    month: `${firstMonth}-01`,
    week: isoWeek(`${firstMonth}-01`)
  };
  return termTables.map(({ table, key, by, cut }) => ({
    statement: database
      .prepare(
        `DELETE FROM ${table} WHERE (${key}) IN (SELECT ${key} FROM ${table} WHERE ${by} < ? LIMIT ?)`
      )
      .bind(cuts[cut], playerCallIds),
    bound: playerCallIds
  }));
}

/**
 * The statements past the bounded deletes: `player_days` and `player_calendar` past 32 days (at
 * most 3 days of each), the `calendar` cursor written once (the day of the first run that kept the
 * calendar; never moved after), and `days.raw`.
 *
 * @param database - The game database.
 * @param today - Server UTC day.
 * @returns The statements.
 */
function closingStatements(database: D1Database, today: string): D1PreparedStatement[] {
  const firstKept = addDays(today, 1 - playerDaysKept);
  return [
    database
      .prepare(
        "DELETE FROM player_days WHERE day < ? AND day < (SELECT date(MIN(day), '+3 days') FROM player_days)"
      )
      .bind(firstKept),
    database
      .prepare(
        "DELETE FROM player_calendar WHERE day < ? AND day < (SELECT date(MIN(day), '+3 days') FROM player_calendar)"
      )
      .bind(firstKept),
    database
      .prepare("INSERT OR IGNORE INTO cursors (name, value) VALUES ('calendar', ?)")
      .bind(today),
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
         MAX(0, (SELECT COUNT(*) FROM players WHERE last_month < ?5 AND first_day >= ?6) - ?7)
         + MAX(0, (SELECT COUNT(*) FROM players WHERE first_day < ?6) - ?8))`
    )
    .bind(
      dayOf(now),
      now,
      Date.now(),
      left,
      terms.firstMonth,
      firstDayAfter(terms.month25),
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
 * @returns The rows written here (the receipts deleted and the counter's row), and whether the
 * receipts delete took its whole bound.
 */
async function closeDeletes(
  database: D1Database,
  today: string,
  rest: number,
  written: readonly number[]
): Promise<{ rows: number; more: boolean }> {
  // Delete the receipts the tenth still allows (the 25-month delete is not held by it).
  const spent = written.slice(1).reduce((sum, rows) => sum + rows, 0);
  const bound = rest - spent;
  const receipts = bound > 0 ? await deleteOld(database, today, bound).run() : undefined;
  const receiptRows = receipts?.meta.rows_written ?? 0;

  // Count everything the work deleted into today's `deletes.rows`.
  const deleted = written.reduce((sum, rows) => sum + rows, 0) + receiptRows;
  const counted = deleted > 0 ? await addDeleteRows(database, today, deleted).run() : undefined;
  const more = bound > 0 && (receipts?.meta.changes ?? 0) >= bound;
  return { rows: receiptRows + (counted?.meta.rows_written ?? 0), more };
}

/**
 * Where the night cuts the packets: the first id that stays, and the ids past the cut that the
 * 3-day bound leaves for the following nights.
 *
 * @param held - What is held, or `undefined` without packets.
 * @param maxBytes - `retention.maxBytes`.
 * @returns The cut and what is left.
 */
function cutOf(held: Held | undefined, maxBytes: number): { cut: number; left: number } {
  const target = held
    ? Math.max(held.term, cutBySize(held.size, held.low, held.high, maxBytes))
    : 0;
  const cut = held ? Math.min(target, held.bound) : 0;
  return { cut, left: Math.max(0, target - cut) };
}

/**
 * Deletes the project's audit rows past `auditDays` from the shared database, at most
 * `playerCallIds` of them a call.
 *
 * @param projects - The projects module.
 * @param env - The worker bindings.
 * @param project - The project id.
 * @param before - Rows older than this time go, ms.
 * @returns Whether the delete took its whole bound.
 */
async function pruneAudit(
  projects: ProjectsModule,
  env: WorkerEnv,
  project: string,
  before: number
): Promise<boolean> {
  const result = await projects
    .shared()
    .run(
      env,
      "DELETE FROM audit WHERE rowid IN (SELECT rowid FROM audit WHERE project = ? AND at < ? LIMIT ?)",
      project,
      before,
      playerCallIds
    );
  return result.meta.changes >= playerCallIds;
}

/** What the second batch did: the rows it wrote, the rows of its four player deletes, `more`. */
type TermsDone = { rows: number; work: number[]; more: boolean };

/**
 * The second batch: the bounded deletes by term, `player_days`, `player_calendar`, the `calendar`
 * cursor and `days.raw`, then the player and issue deletes.
 *
 * @param database - The game database.
 * @param row - The project row.
 * @param today - Server UTC day.
 * @param terms - The months and the rest of the tenth.
 * @returns What it did; it rejects when the batch fails, which then changed nothing.
 */
async function termsBatch(
  database: D1Database,
  row: ProjectRow,
  today: string,
  terms: PlayerTerms
): Promise<TermsDone> {
  const bounded = termDeletes(database, row, today);
  const work = playerTermStatements(database, terms);
  const results = await database.batch([
    ...bounded.map(each => each.statement),
    ...closingStatements(database, today),
    ...work
  ]);
  const changes = results.map(result => result.meta.changes);
  const termsMore = bounded.some((each, index) => (changes[index] ?? 0) >= each.bound);
  const workMore = playersMore(terms, changes.slice(-work.length));
  return {
    rows: rowsWritten(results),
    work: results.slice(-work.length).map(result => result.meta.rows_written),
    more: termsMore || workMore
  };
}

/**
 * Builds the retention module over the game databases.
 *
 * @param ctx - The plugin context.
 * @param projects - The projects module.
 * @returns The module.
 */
export function createRetentionApi(ctx: ServerContext, projects: ProjectsModule): RetentionModule {
  /**
   * The second batch, then the receipts, the counter and the audit rows. A failed batch is logged
   * and answers `more` with no rows: the cut before it stays.
   *
   * @param env - The worker bindings.
   * @param input - The project, its row, the day, the time and the player terms.
   * @param input.project - The project id.
   * @param input.row - The project row.
   * @param input.today - Server UTC day.
   * @param input.now - Server time, ms.
   * @param input.terms - The months and the rest of the tenth.
   * @returns The rows written and whether work is left.
   */
  const deleteTerms = async (
    env: WorkerEnv,
    input: { project: string; row: ProjectRow; today: string; now: number; terms: PlayerTerms }
  ): Promise<{ rows: number; more: boolean }> => {
    const { project, row, today, now, terms } = input;
    const raw = projects.db(project).prepare(env);
    let done: TermsDone;
    try {
      done = await termsBatch(raw, row, today, terms);
    } catch (error) {
      const note = error instanceof Error ? error.message : "failed";
      ctx.log.warn("analytics:retention-failed", { project, note });
      return { rows: 0, more: true };
    }
    const closing = await closeDeletes(raw, today, terms.rest, done.work);
    const before = now - row.retention.auditDays * dayMs;
    const auditMore = await pruneAudit(projects, env, project, before);
    return { rows: done.rows + closing.rows, more: done.more || closing.more || auditMore };
  };

  const run = async (
    env: WorkerEnv,
    project: string,
    now: number,
    options?: RunOptions
  ): Promise<RetentionReport> => {
    // Find the project; an unknown one has nothing to cut.
    const found = await projects.lookup(env, project);
    if (!found) return { cut: 0, deleted: 0, left: 0, rows: 0, more: false };
    const { row } = found;
    if (row.retention.archive) warnOnce(ctx, "analytics:archive-not-available");
    const today = dayOf(now);
    const raw = projects.db(project).prepare(env);

    // Decide the cut of the packets by term, by size and by the 3-day bound.
    const held = await heldOf(raw, addDays(today, 1 - row.retention.hotDays));
    const { cut, left } = cutOf(held, row.retention.maxBytes);
    const terms = await playerTermsOf(raw, row, today, options?.byHand === true);

    // The first batch: the packets past the cut and the `runs` row, nothing else.
    const packets = dropBelow(raw, cut);
    const cutResults = await raw.batch([
      packets.empty,
      packets.drop,
      runStatement(raw, now, left, terms)
    ]);
    const deleted = (cutResults[0]?.meta.changes ?? 0) + (cutResults[1]?.meta.changes ?? 0);

    // The second batch, the terms, and what closes the night's deletes.
    const rest = await deleteTerms(env, { project, row, today, now, terms });
    const rows = rowsWritten(cutResults) + rest.rows;
    return { cut, deleted, left, rows, more: left > 0 || rest.more };
  };
  return { run };
}
