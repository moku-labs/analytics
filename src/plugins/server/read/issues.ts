/**
 * @file The `issues` group of the read API (build stage 6): one issue with its days, phones,
 * screens, players and one sample read through the `store` seam, the page of issues of a range, and
 * the status a person sets. `players` is "players in the last 13 months", exact up to
 * `issuePlayersCap` (spec 04); an issue whose life has a sampled day is `estimated`.
 */
import { issuePlayersCap } from "../bounds";
import { addDays, dayOf } from "../calendar";
import { rowsOf, whereOf } from "../sql";
import { readStored } from "../store";
import { none } from "../suppress";
import type { Done, ReadResult } from "../types";
import {
  issueDays,
  issuePhones,
  issueScreens,
  listPageRows,
  ok,
  type ReadScope,
  refused
} from "./guard";
import { buildOf } from "./records";
import type {
  IssuePage,
  IssueRow,
  IssueStatus,
  IssueStatusInput,
  IssuesQuery,
  IssueView
} from "./types";

/** An `issues` row as stored, with whether a day of its life had sampled packets. */
type StoredIssue = {
  issue: number;
  type: string;
  message: string;
  frame: string;
  file: string | null;
  line: number | null;
  mapped: number;
  first_day: string;
  last_day: string;
  first_version: string;
  last_version: string;
  sessions: number;
  status: IssueStatus;
  sample_packet: number | null;
  sample_index: number | null;
  players: number;
  estimated: number;
};

/** The form of an issue id: a positive integer of at most 16 digits. */
const issueIdPattern = /^[1-9]\d{0,15}$/;

/** The form of a day, `2026-12-07`. */
const dayPattern = /^\d{4}-\d{2}-\d{2}$/;

/**
 * The row id of an issue from its id in a path: a positive integer, or `undefined`.
 *
 * @param issue - The id as given.
 * @returns The row id.
 */
function issueIdOf(issue: string): number | undefined {
  return issueIdPattern.test(issue) ? Number(issue) : undefined;
}

/**
 * The fields of `IssueRow` from a stored row and its days.
 *
 * @param row - The stored row.
 * @param days - The count per day.
 * @param screen - The screen with the most packets, or `null`.
 * @returns The row as the read API returns it.
 */
function issueRowOf(
  row: Omit<StoredIssue, "estimated">,
  days: IssueRow["days"],
  screen: IssueRow["screen"]
): IssueRow {
  return {
    id: String(row.issue),
    type: row.type,
    message: row.message,
    frame: row.frame,
    mapped: row.mapped === 1,
    firstDay: row.first_day,
    lastDay: row.last_day,
    firstVersion: row.first_version,
    lastVersion: row.last_version,
    sessions: row.sessions,
    players: Math.min(row.players, issuePlayersCap),
    playersCapped: row.players >= issuePlayersCap,
    status: row.status,
    screen,
    days
  };
}

/**
 * The sample of an issue: the record at `sample_index` of `sample_packet`, the records before it
 * and the build and commit of that packet (`buildOf`), read through `store`; `undefined` when the
 * packet is gone.
 *
 * @param database - The game database.
 * @param row - The stored issue.
 * @returns The sample.
 */
async function sampleOf(
  database: D1Database,
  row: StoredIssue
): Promise<IssueView["sample"] | undefined> {
  if (row.sample_packet === null || row.sample_index === null) return;
  const stored = await readStored(database, row.sample_packet);
  const record = stored?.records[row.sample_index];
  if (!stored || !record) return;
  return { record, trail: stored.records.slice(0, row.sample_index), ...buildOf(stored) };
}

/** A row of the `screens` statement of `issues.get`: the packets of a screen and its last day. */
type ScreenCount = { screen: string; count: number; last: string };

/**
 * The screen with the most packets, a tie to the one seen last, then to the smaller name; an
 * empty screen never wins. The rows come ordered by packets, then by name (the order of the SQL),
 * so a later row replaces the best only when it has the same packets and a later day. The rows
 * hold the top screen even when the LIMIT of the listed ones cuts it (see `issueStatements`).
 *
 * @param screens - The screens of the issue's last `issueDays` days, most packets first.
 * @returns The screen, or `undefined` when the issue has none.
 */
function topScreenOf(screens: readonly ScreenCount[]): string | undefined {
  let best: ScreenCount | undefined;
  for (const row of screens) {
    if (row.screen === "") continue;
    if (!best || (row.count === best.count && row.last > best.last)) best = row;
  }
  return best?.screen;
}

/**
 * The statements of `issues.get`, in one `batch()`: the issue and whether a day of its life was
 * sampled, then its counts per day, per phone and per screen (with the last day of each screen)
 * over the last `issueDays` days ending `today`. The days of the issue are scanned three times,
 * once for each count. The phones are the first `issuePhones` by packets, then name. The screens
 * statement ranks each screen twice, by packets then name for the list and by packets, last day
 * then name for the top screen, and returns the first `issueScreens` of the list and the top
 * screen when the list cuts it (a tie on packets is decided by the last day, so the top screen can
 * be past the cut): at most `issueScreens + 1` rows, listed rows first.
 *
 * @param database - The game database.
 * @param id - The row id of the issue.
 * @param today - Today, UTC; the last of the days read.
 * @returns The statements: issue, days, phones, screens.
 */
function issueStatements(database: D1Database, id: number, today: string): D1PreparedStatement[] {
  const from = addDays(today, 1 - issueDays);
  const inWindow = (sql: string) => database.prepare(sql).bind(id, from, today);
  const life = "FROM issue_days WHERE issue = ?1 AND day >= ?2 AND day <= ?3";
  return [
    database
      .prepare(
        `SELECT i.*, EXISTS (SELECT 1 FROM days d WHERE d.day >= i.first_day AND d.day <= i.last_day
         AND d.estimated = 1) AS estimated FROM issues i WHERE i.issue = ?`
      )
      .bind(id),
    inWindow(`SELECT day, SUM(count) AS count ${life} GROUP BY day ORDER BY day`),
    inWindow(
      `SELECT device, SUM(count) AS count ${life} GROUP BY device ORDER BY count DESC, device LIMIT ${issuePhones}`
    ),
    inWindow(
      `SELECT screen, count, last FROM (
         SELECT screen, SUM(count) AS count, MAX(day) AS last,
           ROW_NUMBER() OVER (ORDER BY SUM(count) DESC, screen) AS listed,
           ROW_NUMBER() OVER (PARTITION BY screen = '' ORDER BY SUM(count) DESC, MAX(day) DESC, screen) AS place
         ${life} GROUP BY screen)
       WHERE listed <= ${issueScreens} OR (screen <> '' AND place = 1) ORDER BY count DESC, screen`
    )
  ];
}

/**
 * `issues.get`: the issue, its count per day, its phones and screens (sessions each), and one
 * sample with its trail. The days, phones, screens and the top screen are taken over the last
 * `issueDays` days ending today; at most `issuePhones` phones and `issueScreens` screens are
 * listed. `404` for an id that names no issue.
 *
 * @param issue - The issue id of the path.
 * @param scope - The game database.
 * @param now - Server time, ms; its day is "today".
 * @returns The issue.
 */
export async function getIssue(
  issue: string,
  scope: ReadScope,
  now: number
): Promise<ReadResult<IssueView>> {
  // Refuse an id that is not a row id.
  const id = issueIdOf(issue);
  if (id === undefined) return refused(404, "not-found");

  // Read the issue with its counts, and refuse an id that names no issue.
  const { database } = scope;
  const [found, days, phones, screens] = await database.batch(
    issueStatements(database, id, dayOf(now))
  );
  const [row] = rowsOf<StoredIssue>(found);
  if (!row) return refused(404, "not-found");

  // Read the sample, then assemble the view; its top screen comes from the screens already read.
  const sample = await sampleOf(database, row);
  const counted = rowsOf<ScreenCount>(screens);
  const top = topScreenOf(counted);
  return ok({
    ...issueRowOf(row, rowsOf<{ day: string; count: number }>(days), top ?? none),
    estimated: row.estimated === 1,
    ...(row.file === null ? {} : { file: row.file }),
    ...(row.line === null ? {} : { line: row.line }),
    phones: rowsOf<{ device: string; count: number }>(phones),
    screens: counted.slice(0, issueScreens).map(({ screen, count }) => ({ screen, count })),
    ...(sample ? { sample } : {})
  });
}

/** The column an `issues.list` sort walks, and the form of its cursor key. */
const sortKeys = {
  last: { column: "i.last_day", key: dayPattern },
  first: { column: "i.first_day", key: dayPattern },
  sessions: { column: "i.sessions", key: /^\d{1,16}$/ }
} as const;

/**
 * The cursor of the page after a row: the sort key and the issue id, `<key>:<issue>`.
 *
 * @param sort - The sort.
 * @param row - The last row of the page.
 * @returns The cursor.
 */
function cursorOf(sort: IssuesQuery["sort"], row: StoredIssue): string {
  const key = { last: row.last_day, first: row.first_day, sessions: row.sessions }[sort];
  return `${key}:${row.issue}`;
}

/**
 * The key and the id of a cursor, or `undefined` for a text that is not one of this sort.
 *
 * @param sort - The sort.
 * @param cursor - The cursor as given.
 * @returns The key and the issue id.
 */
function afterOf(
  sort: IssuesQuery["sort"],
  cursor: string
): { key: string | number; issue: number } | undefined {
  const [key, issue, ...rest] = cursor.split(":");
  if (key === undefined || issue === undefined || rest.length > 0) return;
  if (!sortKeys[sort].key.test(key) || !issueIdPattern.test(issue)) return;
  return { key: sort === "sessions" ? Number(key) : key, issue: Number(issue) };
}

/** The count of one issue on one day, as the `issue_days` rows sum. */
type IssueDayCount = { issue: number; day: string; count: number };

/**
 * The `AND i.status …` clause of `issues.list`: the statuses named, or every status but `ignored`.
 * A named list is bound as the next parameter of `values`.
 *
 * @param status - The statuses asked for, if any.
 * @param values - The bound values so far; the list is pushed onto it.
 * @returns The SQL.
 */
function statusClause(status: IssuesQuery["status"], values: (string | number)[]): string {
  if (!status) return "AND i.status <> 'ignored'";
  values.push(JSON.stringify(status));
  return `AND i.status IN (SELECT value FROM json_each(?${values.length}))`;
}

/**
 * The `AND (sort key, issue) < (…)` clause of a page after a cursor, or `""` for the first page.
 * The key and the id are bound as the next two parameters of `values`.
 *
 * @param sort - The sort.
 * @param after - The cursor, if any.
 * @param values - The bound values so far; the key and the id are pushed onto it.
 * @returns The SQL.
 */
function keysetClause(
  sort: IssuesQuery["sort"],
  after: ReturnType<typeof afterOf>,
  values: (string | number)[]
): string {
  if (!after) return "";
  values.push(after.key);
  const key = `?${values.length}`;
  values.push(after.issue);
  const issue = `?${values.length}`;
  return `AND (${sortKeys[sort].column}, i.issue) < (${key}, ${issue})`;
}

/**
 * The counts per day of the issues of a page, inside the range and the filters, the screen of
 * each (the one with the most packets, a tie to the one seen last, then to the smaller name; an
 * empty screen never wins), and whether the range has a day with sampled packets; one `batch()`.
 * The screen statement ranks the rows of each issue in SQL, so it returns at most one row for
 * each issue of the page.
 *
 * @param database - The game database.
 * @param input - The query.
 * @param page - The issues of the page.
 * @returns The counts and the screen by issue, and the estimate flag.
 */
async function readDays(
  database: D1Database,
  input: IssuesQuery,
  page: readonly StoredIssue[]
): Promise<{
  counts: Map<number, IssueDayCount[]>;
  screens: Map<number, string>;
  estimated: boolean;
}> {
  // Bind the page's ids and the filters the issue_days rows are read with.
  const { range, filters } = input;
  const ids = JSON.stringify(page.map(row => row.issue));
  // ?1 to ?3 are the ids and the range, so the filters start at ?4.
  const daysWhere = whereOf(filters, ["version", "platform"], 4);

  // Read the counts, the screen of each issue and the estimate flag in one batch.
  const [days, screens, sampled] = await database.batch([
    database
      .prepare(
        `SELECT issue, day, SUM(count) AS count FROM issue_days WHERE issue IN (SELECT value FROM json_each(?1))
         AND day >= ?2 AND day <= ?3${daysWhere.sql} GROUP BY issue, day ORDER BY issue, day`
      )
      .bind(ids, range.from, range.to, ...daysWhere.values),
    database
      .prepare(
        `SELECT issue, screen FROM (
           SELECT issue, screen, ROW_NUMBER() OVER (
             PARTITION BY issue ORDER BY SUM(count) DESC, MAX(day) DESC, screen) AS place
           FROM issue_days WHERE issue IN (SELECT value FROM json_each(?1))
             AND day >= ?2 AND day <= ?3 AND screen <> ''${daysWhere.sql}
           GROUP BY issue, screen) WHERE place = 1`
      )
      .bind(ids, range.from, range.to, ...daysWhere.values),
    database
      .prepare(
        "SELECT EXISTS (SELECT 1 FROM days WHERE day >= ?1 AND day <= ?2 AND estimated = 1) AS estimated"
      )
      .bind(range.from, range.to)
  ]);

  // Take the estimate flag, and index the counts and the screens by issue.
  const [flag] = rowsOf<{ estimated: number }>(sampled);
  return {
    counts: Map.groupBy(rowsOf<IssueDayCount>(days), row => row.issue),
    screens: new Map(
      rowsOf<{ issue: number; screen: string }>(screens).map(row => [row.issue, row.screen])
    ),
    estimated: flag?.estimated === 1
  };
}

/**
 * `issues.list`: the issues seen on a day of the range (with the version and platform filters), a
 * page of at most `listPageRows` issues, in the order of the sort (newest or largest first, the id
 * breaking ties), with a cursor `<key>:<issue>` for the next page. `ignored` issues are left out
 * unless named. A row's
 * `days` are its counts inside the range, and its `screen` the one with the most packets inside
 * the range and the filters. A page reads the `issues` table once, the `issue_days` rows of the
 * range of the issues it returns (the counts and the screens, in one `batch()`), and the `days` of
 * the range.
 *
 * @param input - The query.
 * @param scope - The game database.
 * @returns The page.
 */
export async function listIssues(
  input: IssuesQuery,
  scope: ReadScope
): Promise<ReadResult<IssuePage>> {
  const { range, sort, filters } = input;

  // Read the cursor: a text that is not one of this sort is a bad input.
  const after = input.cursor === undefined ? undefined : afterOf(sort, input.cursor);
  if (input.cursor !== undefined && !after) return refused(400, "bad-input");

  // Build the filter SQL; each clause binds its values after the ones before it. ?1 and ?2 are
  // the range, so the filters start at ?3.
  const where = whereOf(filters, ["version", "platform"], 3);
  const values: (string | number)[] = [range.from, range.to, ...where.values];
  const status = statusClause(input.status, values);
  const keyset = keysetClause(sort, after, values);

  // Read the page, with one row more to know whether another page follows.
  const { database } = scope;
  const found = await database
    .prepare(
      `SELECT i.* FROM issues i WHERE EXISTS (SELECT 1 FROM issue_days d WHERE d.issue = i.issue
         AND d.day >= ?1 AND d.day <= ?2${where.sql}) ${status} ${keyset}
       ORDER BY ${sortKeys[sort].column} DESC, i.issue DESC LIMIT ${listPageRows + 1}`
    )
    .bind(...values)
    .all<StoredIssue>();
  const more = found.results.length > listPageRows;
  const page = found.results.slice(0, listPageRows);

  // Read the days of the page's issues and whether the range has a sampled day.
  const { counts, screens, estimated } = await readDays(database, input, page);

  // Assemble the rows and the cursor of the next page.
  const rows = page.map(row =>
    issueRowOf(
      row,
      (counts.get(row.issue) ?? []).map(({ day, count }) => ({ day, count })),
      screens.get(row.issue) ?? none
    )
  );
  const last = page.at(-1);
  return ok({
    estimated,
    rows,
    more,
    ...(more && last ? { cursor: cursorOf(sort, last) } : {})
  });
}

/**
 * `issues.setStatus`: one `UPDATE` that writes nothing when the status is already that one. `404`
 * for an id that names no issue.
 *
 * @param input - The issue and the status.
 * @param scope - The game database.
 * @returns `{ done: true }`.
 */
export async function setIssueStatus(
  input: IssueStatusInput,
  scope: ReadScope
): Promise<ReadResult<Done>> {
  // An id that is not an issue's is no issue.
  const id = issueIdOf(input.issue);
  if (id === undefined) return refused(404, "not-found");

  // One batch: the check and the write. `found` comes from the `SELECT 1` because the `UPDATE`
  // changes no row when the status is already the one asked for, which says nothing about the
  // issue; the `UPDATE` writes only on a change.
  const { database } = scope;
  const [found] = await database.batch([
    database.prepare("SELECT 1 AS found FROM issues WHERE issue = ?").bind(id),
    database
      .prepare("UPDATE issues SET status = ?2 WHERE issue = ?1 AND status <> ?2")
      .bind(id, input.status)
  ]);

  // The issue exists when the check found it; otherwise it is a 404.
  return rowsOf(found).length > 0 ? ok({ done: true }) : refused(404, "not-found");
}
