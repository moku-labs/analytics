/**
 * @file The `issues` group of the read API (build stage 6): one issue with its days, phones,
 * screens, players and one sample read through the `store` seam, the page of issues of a range, and
 * the status a person sets. `players` is "players in the last 13 months", exact up to
 * `issuePlayersCap` (spec 04); an issue whose life has a sampled day is `estimated`.
 */
import { issuePlayersCap } from "../bounds";
import { rowsOf, whereOf } from "../sql";
import { readStored } from "../store";
import type { Done, ReadResult } from "../types";
import { listPageRows, ok, type ReadScope, refused } from "./guard";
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

/**
 * The row id of an issue from its id in a path: a positive integer, or `undefined`.
 *
 * @param issue - The id as given.
 * @returns The row id.
 */
function issueIdOf(issue: string): number | undefined {
  return /^[1-9]\d{0,15}$/.test(issue) ? Number(issue) : undefined;
}

/**
 * The fields of `IssueRow` from a stored row and its days.
 *
 * @param row - The stored row.
 * @param days - The count per day.
 * @returns The row as the read API returns it.
 */
function issueRowOf(row: Omit<StoredIssue, "estimated">, days: IssueRow["days"]): IssueRow {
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
    days
  };
}

/**
 * The sample of an issue: the record at `sample_index` of `sample_packet` and the records before
 * it, read through `store`; `undefined` when the packet is gone.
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
  return { record, trail: stored.records.slice(0, row.sample_index) };
}

/**
 * `issues.get`: the issue, its count per day, its phones and screens (sessions each), and one
 * sample with its trail. `404` for an id that names no issue.
 *
 * @param issue - The issue id of the path.
 * @param scope - The game database.
 * @returns The issue.
 * @example
 * await getIssue("41", scope); // { ok: true, value: { id: "41", players: 1000, playersCapped: true, … } }
 */
export async function getIssue(issue: string, scope: ReadScope): Promise<ReadResult<IssueView>> {
  const id = issueIdOf(issue);
  if (id === undefined) return refused(404, "not-found");
  const { database } = scope;
  const of = (sql: string) => database.prepare(sql).bind(id);
  const [found, days, phones, screens] = await database.batch([
    of(
      `SELECT i.*, EXISTS (SELECT 1 FROM days d WHERE d.day >= i.first_day AND d.day <= i.last_day
         AND d.estimated = 1) AS estimated FROM issues i WHERE i.issue = ?`
    ),
    of("SELECT day, SUM(count) AS count FROM issue_days WHERE issue = ? GROUP BY day ORDER BY day"),
    of(
      "SELECT device, SUM(count) AS count FROM issue_days WHERE issue = ? GROUP BY device ORDER BY count DESC, device"
    ),
    of(
      "SELECT screen, SUM(count) AS count FROM issue_days WHERE issue = ? GROUP BY screen ORDER BY count DESC, screen"
    )
  ]);
  const [row] = rowsOf<StoredIssue>(found);
  if (!row) return refused(404, "not-found");
  const sample = await sampleOf(database, row);
  return ok({
    ...issueRowOf(row, rowsOf<{ day: string; count: number }>(days)),
    estimated: row.estimated === 1,
    ...(row.file === null ? {} : { file: row.file }),
    ...(row.line === null ? {} : { line: row.line }),
    phones: rowsOf<{ device: string; count: number }>(phones),
    screens: rowsOf<{ screen: string; count: number }>(screens),
    ...(sample ? { sample } : {})
  });
}

/** The column an `issues.list` sort walks, and the form of its cursor key. */
const sortKeys = {
  last: { column: "i.last_day", key: /^\d{4}-\d{2}-\d{2}$/ },
  first: { column: "i.first_day", key: /^\d{4}-\d{2}-\d{2}$/ },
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
  if (!sortKeys[sort].key.test(key) || !/^[1-9]\d{0,15}$/.test(issue)) return;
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
 * The counts per day of the issues of a page, inside the range and the filters, and whether the
 * range has a day with sampled packets; one `batch()`.
 *
 * @param database - The game database.
 * @param input - The query.
 * @param page - The issues of the page.
 * @returns The counts by issue, and the estimate flag.
 */
async function readDays(
  database: D1Database,
  input: IssuesQuery,
  page: readonly StoredIssue[]
): Promise<{ counts: Map<number, IssueDayCount[]>; estimated: boolean }> {
  const { range, filters } = input;
  const ids = JSON.stringify(page.map(row => row.issue));
  const daysWhere = whereOf(filters, ["version", "platform"], 4);
  const [days, sampled] = await database.batch([
    database
      .prepare(
        `SELECT issue, day, SUM(count) AS count FROM issue_days WHERE issue IN (SELECT value FROM json_each(?1))
         AND day >= ?2 AND day <= ?3${daysWhere.sql} GROUP BY issue, day ORDER BY issue, day`
      )
      .bind(ids, range.from, range.to, ...daysWhere.values),
    database
      .prepare(
        "SELECT EXISTS (SELECT 1 FROM days WHERE day >= ?1 AND day <= ?2 AND estimated = 1) AS estimated"
      )
      .bind(range.from, range.to)
  ]);
  const [flag] = rowsOf<{ estimated: number }>(sampled);
  return {
    counts: Map.groupBy(rowsOf<IssueDayCount>(days), row => row.issue),
    estimated: flag?.estimated === 1
  };
}

/**
 * `issues.list`: the issues seen on a day of the range (with the version and platform filters),
 * `listPageRows` a page, in the order of the sort (newest or largest first, the id breaking ties),
 * a cursor `<key>:<issue>` for the next page. `ignored` issues are left out unless named. A row's
 * `days` are its counts inside the range. A page reads the `issues` table once, the `issue_days`
 * rows of the range of the issues it returns, and the `days` of the range.
 *
 * @param input - The query.
 * @param scope - The game database.
 * @returns The page.
 * @example
 * await listIssues({ project: "mm7k2", range, sort: "sessions" }, scope); // { ok: true, value: { estimated: false, rows: [ … ], more: true, cursor: "61:41" } }
 */
export async function listIssues(
  input: IssuesQuery,
  scope: ReadScope
): Promise<ReadResult<IssuePage>> {
  const { range, sort, filters } = input;

  // Read the cursor: a text that is not one of this sort is a bad input.
  const after = input.cursor === undefined ? undefined : afterOf(sort, input.cursor);
  if (input.cursor !== undefined && !after) return refused(400, "bad-input");

  // Build the filter SQL; each clause binds its values after the ones before it.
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
  const { counts, estimated } = await readDays(database, input, page);

  // Assemble the rows and the cursor of the next page.
  const rows = page.map(row =>
    issueRowOf(
      row,
      (counts.get(row.issue) ?? []).map(({ day, count }) => ({ day, count }))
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
 * @example
 * await setIssueStatus({ project: "mm7k2", issue: "41", status: "fixed" }, scope); // { ok: true, value: { done: true } }
 */
export async function setIssueStatus(
  input: IssueStatusInput,
  scope: ReadScope
): Promise<ReadResult<Done>> {
  const id = issueIdOf(input.issue);
  if (id === undefined) return refused(404, "not-found");
  const { database } = scope;
  const [found] = await database.batch([
    database.prepare("SELECT 1 AS found FROM issues WHERE issue = ?").bind(id),
    database
      .prepare("UPDATE issues SET status = ?2 WHERE issue = ?1 AND status <> ?2")
      .bind(id, input.status)
  ]);
  return rowsOf(found).length > 0 ? ok({ done: true }) : refused(404, "not-found");
}
