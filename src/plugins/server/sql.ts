/**
 * @file The D1 helpers more than one module of the server plugin uses: the rows of a statement,
 * the rows a batch wrote or read, the count of metric rows after each writing statement, the place
 * filters as SQL, and today's packet count from the day's first and the table's last id.
 */
import type { Filters } from "./read/types";

/**
 * The rows of one statement of a batch, typed by the table they come from.
 *
 * @param result - The statement's result.
 * @returns Its rows.
 */
export function rowsOf<T>(result: D1Result | undefined): T[] {
  return (result?.results ?? []) as T[];
}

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
 * The cursor a batch that adds counts is gated on (delta S1.2): the value the run read before it,
 * `null` when the row did not exist; for the first chunk of a day also the day's status column
 * that must still be unset. When another run moved the cursor meanwhile, every gated statement of
 * the batch changes nothing, so two runs over the same packets add them once.
 *
 * @example
 * const gate: Gate = { name: "hourly", was: 41_200 };
 */
export type Gate = {
  /** The cursor, such as `hourly` or `dist:2026-12-04`. */
  name: string;
  /** Its value as the run read it. */
  was: number | string | null;
  /** The first chunk of a day: this status column of `days` must still be `NULL`. */
  unset?: { column: "dist" | "players"; day: string };
};

/**
 * The condition of a gate in SQL, its placeholders numbered from `at`, and their values. The
 * compare is null-safe: a cursor row that does not exist yet reads `NULL`.
 *
 * @param gate - The gate.
 * @param at - The number of its first placeholder.
 * @returns The `…` of `AND …` and the values to bind from `?at` on.
 * @example
 * gateOf({ name: "hourly", was: null }, 3); // { sql: "(SELECT value FROM cursors WHERE name = ?3) IS ?4", values: ["hourly", null] }
 */
export function gateOf(
  gate: Gate,
  at: number
): { sql: string; values: (string | number | null)[] } {
  const cursor = `(SELECT value FROM cursors WHERE name = ?${at}) IS ?${at + 1}`;
  if (!gate.unset) return { sql: cursor, values: [gate.name, gate.was] };
  const status = `(SELECT ${gate.unset.column} FROM days WHERE day = ?${at + 2}) IS NULL`;
  return { sql: `${cursor} AND ${status}`, values: [gate.name, gate.was, gate.unset.day] };
}

/**
 * The values of a filter as a list: none, one, or the list given.
 *
 * @param value - The filter value.
 * @returns The list.
 * @example
 * listOf("android"); // ["android"]
 */
export function listOf<T>(value: T | T[] | undefined): T[] {
  if (value === undefined) return [];
  return Array.isArray(value) ? value : [value];
}

/**
 * The stored columns of the place filters and groups.
 *
 * @example
 * placeColumns.installWeek; // "install_week"
 */
export const placeColumns: Readonly<Record<string, string>> = Object.freeze({
  version: "version",
  platform: "platform",
  country: "country",
  installWeek: "install_week"
});

/** The place filters, in the order their SQL is written. */
const placeFilters = ["version", "platform", "country", "installWeek"] as const;

/**
 * The SQL of the place filters to apply, as `IN` lists bound as JSON from `?first` on.
 *
 * @param filters - The filters.
 * @param applied - The filter names to apply.
 * @param first - The number of the first placeholder.
 * @returns The `AND …` text and its values.
 * @example
 * whereOf({ version: "1.0.3" }, ["version"], 4); // { sql: " AND version IN (SELECT value FROM json_each(?4))", values: ['["1.0.3"]'] }
 */
export function whereOf(
  filters: Filters | undefined,
  applied: readonly string[],
  first: number
): { sql: string; values: string[] } {
  let sql = "";
  const values: string[] = [];
  for (const name of placeFilters) {
    const list = listOf<string>(filters?.[name]);
    if (list.length === 0 || !applied.includes(name)) continue;
    values.push(JSON.stringify(list));
    sql += ` AND ${placeColumns[name]} IN (SELECT value FROM json_each(?${first + values.length - 1}))`;
  }
  return { sql, values };
}

/**
 * Today's count from the row that reads the day's first and the table's last packet id.
 *
 * @param row - `{ first, last }` as read, or `undefined`.
 * @param row.first - The day's first packet id, or `null` before the day's first packet.
 * @param row.last - The table's last packet id, or `null` on an empty table.
 * @returns The packets of the day.
 * @example
 * usedOf({ first: 41_201, last: 41_230 }); // 30
 */
export function usedOf(row: { first: number | null; last: number | null } | undefined): number {
  const first = row?.first;
  const last = row?.last;
  if (typeof first !== "number" || typeof last !== "number") return 0;
  return last - first + 1;
}
