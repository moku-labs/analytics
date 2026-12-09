/**
 * @file `metrics.query` over the cells of `metrics`, or of `metrics_detail` when a `country` or
 * `installWeek` filter or group asks for it (spec 02 "read", spec 04 "Players per metric cell"):
 * one grouped `SELECT` per call, the under-5 rule on every value, and a player value only where a
 * row is exactly one stored row of `metric_players`. Unique counts are never added up: any other
 * row is `null` with `"filter"`.
 *
 * The `sessions` of a row that sums cells over a key it is not grouped by (`k1`, `k2`) is a lower
 * bound (delta R1): one packet can be in several of those cells, so per day, version, platform
 * (and country and install week on the detail table) the largest `sessions` is taken, then summed.
 * `perPlayer` is also hidden with fewer than 5 active players (delta R2). A row whose every cell is
 * of a debug build is shown with `debug: true` (delta P1), except the windows of `players.active`.
 * Any other row is judged by its real part: the sessions of its cells of real versions, and for
 * its player value the players of the stored row less those of the debug versions' stored rows of
 * the same key and platform level (a lower bound). A window of `players.active` keeps the rule on
 * its total.
 */
import type { Schema } from "../../../protocol";
import { listOf, placeColumns, rowsOf, whereOf } from "../sql";
import {
  debugKey,
  debugSql,
  debugSuffix,
  isHidden,
  missing,
  none,
  type PlayersValue,
  playersShown,
  type RowPart,
  realSql,
  shown
} from "../suppress";
import type { Filters, PlayersWhy } from "../types";
import { type DayState, dayStatements, daysOf, dayWhy, detailOf, sampled, scaleOf } from "./days";
import type { MetricShape } from "./roles";
import type { MetricRow, MetricsAnswer, MetricsQuery } from "./types";

/**
 * One group of `by` besides `day`, with its SQL over the stored row.
 *
 * @example
 * const group: Group = { name: "currency", column: "k1" };
 */
export type Group = {
  /** The name in `by` and in the row. */
  name: string;
  /** Its SQL. */
  column: string;
};

/**
 * A grouped cell: the day, the group values `g0`, `g1`, … and the sums; `debug` is 1 when every
 * stored cell summed into it has a debug version, `mixed` 1 when some do and some do not, `real`
 * the `sessions` of the cells of real versions.
 */
type Grouped = {
  day: string;
  count: number;
  sum: number;
  sessions: number;
  real: number;
  debug?: number;
  mixed?: number;
  [group: `g${number}`]: string;
};

/**
 * The active players of a group: as counted, the plain number of those of real versions, and
 * whether every `players.active` cell of the group has a debug version.
 */
type Active = { count: number; real: number; debug: boolean };

/** One row of `metric_players`. */
type PlayerCell = {
  day: string;
  version: string;
  platform: string;
  k1: string;
  k2: string;
  players: number;
  behind: number;
};

/** Joins the parts of a map key; no day, group value or metric holds it. */
const unitSeparator = "\u001F";

/** The filters only `metrics_detail` carries: asking for one, or grouping by it, reads that table. */
const detailFilters: readonly (keyof Filters)[] = ["country", "installWeek"];

/** The windows of `players.active` and the cells that hold them. */
const windowMetrics: Readonly<Record<string, string>> = Object.freeze({
  week: "players.activeWeek",
  month: "players.activeMonth"
});

/**
 * The groups of `by` besides `day`, each once, in the order given.
 *
 * @param shape - The metric's shape.
 * @param by - The names asked for.
 * @returns The groups.
 * @example
 * groupsOf(shapeOf("economy.spend"), ["day", "currency"]); // [{ name: "currency", column: "k1" }]
 */
export function groupsOf(shape: MetricShape, by: readonly string[] = []): Group[] {
  const groups: Group[] = [];
  for (const name of by) {
    if (groups.some(group => group.name === name)) continue;
    const index = shape.keys.indexOf(name);
    const column = index === -1 ? placeColumns[name] : shape.columns[index];
    if (column !== undefined && name !== "day") groups.push({ name, column });
  }
  return groups;
}

/**
 * The filters given that the answer did not apply, by name.
 *
 * @param filters - The filters.
 * @param names - The names that are not applied.
 * @returns The names given among them.
 * @example
 * ignoredOf({ version: "1.0.3" }, ["version"]); // ["version"]
 */
export function ignoredOf(
  filters: Filters | undefined,
  names: readonly (keyof Filters)[]
): string[] {
  return names.filter(name => listOf(filters?.[name]).length > 0);
}

/** The columns of a stored cell besides the day and the keys: a packet has one value of each. */
const placeOf = {
  metrics: "version, platform",
  detail: "version, platform, country, install_week"
};

/**
 * The grouped `SELECT` of one metric's cells over the range. The inner query sums the cells of one
 * day, group and place (version, platform, and country and install week on the detail table),
 * taking the largest `sessions` of the cells it folds over `k1` or `k2`; the outer one adds the
 * places up. Version is a place, so an inner group is of one version: its `real` is its
 * `sessions`, or 0 for a debug version. It reads the same cells as one plain grouped `SELECT` of
 * the metric and the range.
 *
 * @param database - The game database.
 * @param source - The table, the stored metric name and the filters to apply.
 * @param source.table - `metrics` or `metrics_detail`.
 * @param source.metric - The stored metric name.
 * @param source.applied - The filter names to apply.
 * @param query - The query.
 * @param groups - The groups.
 * @returns The statement.
 */
function cellsStatement(
  database: D1Database,
  source: { table: string; metric: string; applied: readonly string[] },
  query: MetricsQuery,
  groups: readonly Group[]
): D1PreparedStatement {
  const where = whereOf(query.filters, source.applied, 4);
  const columns = groups.map((group, index) => `${group.column} AS g${index}, `).join("");
  const order = ["day", ...groups.map((_group, index) => `g${index}`)].join(", ");
  const places = source.table === "metrics" ? placeOf.metrics : placeOf.detail;
  return database
    .prepare(
      `SELECT ${order}, SUM(count) AS count, SUM(sum) AS sum, SUM(sessions) AS sessions,
         SUM(real) AS real, MIN(debug) AS debug, MAX(debug) > MIN(debug) AS mixed
       FROM (SELECT day, ${columns}SUM(count) AS count, SUM(sum) AS sum, MAX(sessions) AS sessions,
           ${realSql("MAX")} AS real, ${debugSql()} AS debug
         FROM ${source.table} WHERE metric = ?1 AND day >= ?2 AND day <= ?3${where.sql}
         GROUP BY ${order}, ${places})
       GROUP BY ${order} ORDER BY ${order}`
    )
    .bind(source.metric, query.range.from, query.range.to, ...where.values);
}

/**
 * The number fields of a `game.<name>` event in the schemas of the project, each once, in the order
 * the schemas list them.
 *
 * @param schemas - The project's schemas.
 * @param metric - The metric, `game.<name>`.
 * @returns The field names.
 * @example
 * fieldsOf([schema], "game.album.packOpened"); // ["cards"]
 */
export function fieldsOf(schemas: readonly Schema[], metric: string): string[] {
  const names = new Set<string>();
  for (const schema of schemas) {
    const kinds = Object.hasOwn(schema.fields, metric) ? schema.fields[metric] : undefined;
    for (const [field, kind] of Object.entries(kinds ?? {})) {
      if (kind === "number") names.add(field);
    }
  }
  return [...names];
}

/**
 * The grouped `SELECT` of the `game.<name>#<field>` cells of an event: the sum of each field per
 * day and group, the same groups and filters as the event's own cells.
 *
 * @param database - The game database.
 * @param source - The table, the event and the filters to apply.
 * @param source.table - `metrics` or `metrics_detail`.
 * @param source.metric - The event, `game.<name>`.
 * @param source.applied - The filter names to apply.
 * @param query - The query.
 * @param groups - The groups.
 * @param fields - The number fields.
 * @returns The statement; its rows carry `field` and `sum`.
 */
function sumsStatement(
  database: D1Database,
  source: { table: string; metric: string; applied: readonly string[] },
  query: MetricsQuery,
  groups: readonly Group[],
  fields: readonly string[]
): D1PreparedStatement {
  const where = whereOf(query.filters, source.applied, 4);
  const columns = groups.map((group, index) => `${group.column} AS g${index}, `).join("");
  const order = ["day", ...groups.map((_group, index) => `g${index}`), "metric"].join(", ");
  return database
    .prepare(
      `SELECT day, ${columns}metric, SUM(sum) AS sum
       FROM ${source.table} WHERE metric IN (SELECT value FROM json_each(?1)) AND day >= ?2 AND day <= ?3${where.sql}
       GROUP BY ${order}`
    )
    .bind(
      JSON.stringify(fields.map(field => `${source.metric}#${field}`)),
      query.range.from,
      query.range.to,
      ...where.values
    );
}

/**
 * Why no row of the query can be one stored row of `metric_players`, or `undefined` when each
 * can: a metric without players per cell, the detail table, a list of versions or platforms, or a
 * `by` that is neither both keys of the metric nor its first alone.
 *
 * @param shape - The metric's shape.
 * @param query - The query.
 * @param groups - The groups.
 * @param detail - Whether the cells come from `metrics_detail`.
 * @returns `"filter"`, or `undefined`.
 */
function fitOf(
  shape: MetricShape,
  query: MetricsQuery,
  groups: readonly Group[],
  detail: boolean
): PlayersWhy | undefined {
  if (!shape.players || detail) return "filter";
  const filters = query.filters;
  if (listOf(filters?.version).length > 1 || listOf(filters?.platform).length > 1) return "filter";
  const grouped = shape.keys.filter(key => groups.some(group => group.name === key));
  const firstAlone = grouped.length === 1 && grouped[0] === shape.keys[0];
  return grouped.length === shape.keys.length || firstAlone ? undefined : "filter";
}

/**
 * The value of a group in a grouped cell.
 *
 * @param cell - The cell.
 * @param groups - The groups.
 * @param name - The group name.
 * @returns Its value, or `undefined` when not grouped by it.
 */
function groupValue(cell: Grouped, groups: readonly Group[], name: string): string | undefined {
  const index = groups.findIndex(group => group.name === name);
  return index === -1 ? undefined : cell[`g${index}`];
}

/**
 * The keys of the stored `metric_players` rows one row may be, best first: the level of the
 * version and the platform, `k1`, and `k2` (`'*'` for a metric grouped by its first key alone,
 * then `''` for a metric that has no second key).
 *
 * @param shape - The metric's shape.
 * @param query - The query.
 * @param groups - The groups.
 * @param cell - The row's cell.
 * @returns The keys.
 */
function playerKeysOf(
  shape: MetricShape,
  query: MetricsQuery,
  groups: readonly Group[],
  cell: Grouped
): string[] {
  const level = (name: "version" | "platform") =>
    groupValue(cell, groups, name) ?? listOf<string>(query.filters?.[name])[0] ?? "*";
  const [first, ...rest] = shape.keys.map(key => groupValue(cell, groups, key));
  const whole = rest.every(value => value !== undefined);
  const seconds = shape.keys.length < 2 ? [""] : ["*", ""];
  const k2 = whole && rest.length > 0 ? [rest.join(":")] : seconds;
  const base = [cell.day, level("version"), level("platform"), first ?? ""];
  return k2.map(second => [...base, second].join(unitSeparator));
}

/**
 * The key of the debug versions' stored rows that a stored row at the version level `'*'` holds:
 * its day, platform level and keys.
 *
 * @param cell - A stored `metric_players` row.
 * @returns The key.
 */
function levelKey(cell: PlayerCell): string {
  return [cell.day, cell.platform, cell.k1, cell.k2].join(unitSeparator);
}

/**
 * The plain number of real players behind a row's stored row: its `behind`, or for a mixed row
 * its `behind` less the `behind` of the debug versions' stored rows of the same day, keys and
 * platform level. That is a lower bound (a player seen in two versions is taken off twice, which
 * only hides more). A mixed row is never at one version level, so its stored row is the `'*'` one.
 *
 * @param context - What the rows share.
 * @param cell - The row's cell.
 * @param stored - The row's stored row.
 * @returns The number, or `undefined` for a mixed row whose debug versions have no stored row.
 */
function realPlayersOf(context: RowContext, cell: Grouped, stored: PlayerCell): number | undefined {
  if (context.windowed || cell.mixed !== 1) return stored.behind;
  const debugBehind = context.debugBehind.get(levelKey(stored));
  return debugBehind === undefined ? undefined : stored.behind - debugBehind;
}

/**
 * The player value of one row; a debug row's value is a number also under 5, any other row's is
 * judged by its real players.
 *
 * @param context - What the rows share.
 * @param cell - The row's cell.
 * @param debug - Whether the row is a debug row.
 * @returns The value, and whether a `part` day's scale multiplied it.
 */
function playersOfRow(
  context: RowContext,
  cell: Grouped,
  debug: boolean
): PlayersValue & { scaled: boolean } {
  // A day or a query that cannot be one stored row gives no value, with the reason.
  const state = context.days.get(cell.day);
  const why = context.fit ?? dayWhy(state, cell.day, context.today);
  if (why) return { ...missing(why), scaled: false };
  const keys = playerKeysOf(context.shape, context.query, context.groups, cell);
  const stored = keys.map(key => context.players.get(key)).find(found => found !== undefined);
  if (!stored) return { ...missing("filter"), scaled: false };

  // The real players behind it: a mixed row whose debug part cannot be taken off is hidden.
  const real = realPlayersOf(context, cell, stored);
  if (real === undefined) return { ...missing("few"), scaled: false };
  const scale = scaleOf(state);
  const players = Math.round(stored.players * scale);
  return { ...playersShown(players, { debug, real }), scaled: scale !== 1 };
}

/** What every row of one answer shares. */
type RowContext = {
  /** The number fields of a `game.<name>` event, in the schema's order. */
  fields: readonly string[];
  /** Day, groups and field -> the sum of the field's cell. */
  sums: Map<string, Record<string, number>>;
  shape: MetricShape;
  query: MetricsQuery;
  groups: Group[];
  fit: PlayersWhy | undefined;
  today: string;
  days: Map<string, DayState>;
  players: Map<string, PlayerCell>;
  /** Day, platform level and keys -> the `behind` of the debug versions' stored rows, summed. */
  debugBehind: Map<string, number>;
  active: Map<string, Active>;
  /** The query reads a window of `players.active`, whose rows keep the rule. */
  windowed: boolean;
};

/**
 * What the rule reads of a row: a debug row has every cell of a debug version and is not a window
 * of `players.active` (those cells span versions by their nature); any other row is judged by the
 * sessions of its cells of real versions, a window by its total.
 *
 * @param context - What the rows share.
 * @param cell - The row's cell.
 * @returns The verdict and the real sessions.
 */
function partOf(context: RowContext, cell: Grouped): RowPart {
  if (context.windowed) return { debug: false, real: cell.sessions };
  return { debug: cell.debug === 1, real: cell.real };
}

/**
 * The key of a grouped cell: its day and group values.
 *
 * @param cell - The cell.
 * @param groups - The groups.
 * @returns The key.
 */
function cellKey(cell: Grouped, groups: readonly Group[]): string {
  return [cell.day, ...groups.map((_group, index) => cell[`g${index}`])].join(unitSeparator);
}

/**
 * The values of one row, each hidden when the row's real part is small and the row is not a
 * debug row.
 *
 * @param context - What the rows share.
 * @param cell - The row's cell.
 * @param part - The row's verdict and real sessions.
 * @returns The value keys of the metric.
 */
function valuesOf(context: RowContext, cell: Grouped, part: RowPart): MetricRow {
  const values: MetricRow = {};
  const given = (value: number) => shown(value, part);
  for (const key of context.shape.values) {
    if (key === "count") values.count = given(cell.count);
    if (key === "sum") values.sum = given(cell.sum);
    if (key === "sums") values.sums = sumsOf(context, cell, part);
    if (key === "seconds") values.seconds = cell.count > 0 ? given(cell.sum / cell.count) : none;
    if (key === "perPlayer") values.perPlayer = perPlayerOf(context, cell, part);
  }
  return values;
}

/**
 * The sums of a `game.<name>` row, one per number field of the event; each `null` when the row's
 * real part is small and it is not a debug row, 0 for a field no packet of the row carried.
 *
 * @param context - What the rows share.
 * @param cell - The row's cell.
 * @param part - The row's verdict and real sessions.
 * @returns The field -> sum object.
 */
function sumsOf(
  context: RowContext,
  cell: Grouped,
  part: RowPart
): Readonly<Record<string, number | null>> {
  const found = context.sums.get(cellKey(cell, context.groups));
  const small = isHidden(part);
  return Object.fromEntries(
    context.fields.map(field => [field, small ? none : (found?.[field] ?? 0)])
  );
}

/**
 * Starts per active player of the same group; never added up from unique counts. Shown as a
 * number with no test only when the row and its `players.active` cells are all of debug versions;
 * otherwise hidden when the real sessions of the row or the real active players of the group, by
 * their plain number, are fewer than 5 (delta R2).
 *
 * @param context - What the rows share.
 * @param cell - The row's cell.
 * @param part - The row's verdict and real sessions.
 * @returns The value, hidden as above; `null` with no active player.
 */
function perPlayerOf(context: RowContext, cell: Grouped, part: RowPart): MetricRow[string] {
  const active = context.active.get(cellKey(cell, context.groups));
  if (!active || active.count <= 0) return none;
  const both = { debug: part.debug && active.debug, real: Math.min(part.real, active.real) };
  return shown(cell.count / active.count, both);
}

/**
 * Builds one row: `day`, the groups, the values, `sessions` (the total, also in a mixed row),
 * `players`, `playersWhy` and, on a debug row, `debug: true`.
 *
 * @param context - What the rows share.
 * @param cell - The row's cell.
 * @returns The row, and whether its player value was scaled.
 */
function rowOf(context: RowContext, cell: Grouped): { row: MetricRow; scaled: boolean } {
  const part = partOf(context, cell);
  const row: MetricRow = { day: cell.day };
  for (const [index, group] of context.groups.entries()) row[group.name] = cell[`g${index}`] ?? "";
  const { scaled, ...players } = playersOfRow(context, cell, part.debug);
  const values = valuesOf(context, cell, part);
  const sessions = shown(cell.sessions, part);
  return { row: { ...row, ...values, sessions, ...players, ...debugKey(part.debug) }, scaled };
}

/** Where a query reads its cells: the table, the stored metric and the filters to apply. */
type Source = {
  table: string;
  metric: string;
  applied: readonly string[];
  /** Whether the cells come from `metrics_detail`. */
  detail: boolean;
  /** Whether the metric is a window of `players.active` (its cell is not the query's metric). */
  windowed: boolean;
};

/**
 * The table, the stored metric and the filters a query reads: a window of `players.active` has
 * its own cell and no version filter; a place filter or group on a metric with a detail table
 * reads `metrics_detail`.
 *
 * @param shape - The metric's shape.
 * @param query - The query.
 * @param groups - The groups.
 * @returns The source.
 */
function sourceOf(shape: MetricShape, query: MetricsQuery, groups: readonly Group[]): Source {
  const windowed =
    query.metric === "players.active" ? (windowMetrics[query.window ?? "day"] ?? "") : "";
  const byPlace = groups.some(group => group.name === "country" || group.name === "installWeek");
  const detail = shape.detail && (ignoredOf(query.filters, detailFilters).length > 0 || byPlace);
  return {
    table: detail ? "metrics_detail" : "metrics",
    metric: windowed || query.metric,
    applied: [windowed ? "" : "version", "platform", ...(detail ? detailFilters : [])],
    detail,
    windowed: windowed !== ""
  };
}

/**
 * The statements of one answer, in the order `queryCells` reads the batch: the cells, the days of
 * the range and `through`, the stored players of the metric, the `players.active` cells and, for
 * a `game.<name>` event with number fields, their sums.
 *
 * @param database - The game database.
 * @param plan - What to read.
 * @param plan.source - Where the cells are.
 * @param plan.query - The query.
 * @param plan.groups - The groups.
 * @param plan.fields - The number fields of the event.
 * @returns The statements.
 */
function batchOf(
  database: D1Database,
  plan: {
    source: Source;
    query: MetricsQuery;
    groups: readonly Group[];
    fields: readonly string[];
  }
): D1PreparedStatement[] {
  const { source, query, groups, fields } = plan;
  const { table, metric, applied } = source;
  return [
    cellsStatement(database, { table, metric, applied }, query, groups),
    ...dayStatements(database, query.range),
    database
      .prepare(
        "SELECT day, version, platform, k1, k2, players, behind FROM metric_players WHERE metric = ?1 AND day >= ?2 AND day <= ?3"
      )
      .bind(metric, query.range.from, query.range.to),
    cellsStatement(database, { table, metric: "players.active", applied }, query, groups),
    ...(fields.length > 0
      ? [sumsStatement(database, { table, metric, applied }, query, groups, fields)]
      : [])
  ];
}

/**
 * The sums of the number fields, by the cell they belong to: day and groups -> field -> sum.
 *
 * @param summed - The result of the sums statement; `undefined` without number fields.
 * @param metric - The event, `game.<name>`, whose `#<field>` suffix names the field.
 * @param groups - The groups.
 * @returns The sums.
 */
function sumsByCell(
  summed: D1Result | undefined,
  metric: string,
  groups: readonly Group[]
): Map<string, Record<string, number>> {
  const sums = new Map<string, Record<string, number>>();
  for (const cell of rowsOf<Grouped & { metric: string }>(summed)) {
    const key = cellKey(cell, groups);
    sums.set(key, { ...sums.get(key), [cell.metric.slice(metric.length + 1)]: cell.sum });
  }
  return sums;
}

/**
 * The `behind` of the stored rows of debug versions, summed by day, platform level and keys. They
 * come from the statement that already reads every stored row of the metric and range.
 *
 * @param cells - The stored `metric_players` rows.
 * @returns The sums.
 */
function debugBehindOf(cells: readonly PlayerCell[]): Map<string, number> {
  const sums = new Map<string, number>();
  for (const cell of cells) {
    if (!cell.version.endsWith(debugSuffix)) continue;
    const key = levelKey(cell);
    sums.set(key, (sums.get(key) ?? 0) + cell.behind);
  }
  return sums;
}

/**
 * Answers `metrics.query` from the cells, in one `batch()`: the cells, the days of the range,
 * `through`, the stored players of the metric and, for `perPlayer`, the `players.active` cells
 * grouped the same way.
 *
 * @param database - The game database.
 * @param query - A checked query.
 * @param shape - The metric's shape.
 * @param scope - Today (UTC) and the project's schemas, for the number fields of a `game.<name>`
 * event.
 * @param scope.today - Today, UTC.
 * @param scope.schemas - The project's schemas.
 * @returns The answer.
 * @example
 * await queryCells(database, query, shapeOf(query.metric), { today: dayOf(Date.now()), schemas });
 */
export async function queryCells(
  database: D1Database,
  query: MetricsQuery,
  shape: MetricShape,
  scope: { today: string; schemas: readonly Schema[] }
): Promise<MetricsAnswer> {
  // Derive what the query reads: the number fields, the groups, the table and the stored metric.
  const fields = shape.values.includes("sums") ? fieldsOf(scope.schemas, query.metric) : [];
  const groups = groupsOf(shape, query.by);
  const source = sourceOf(shape, query, groups);

  // Run the one batch: cells, days, `through`, stored players, active players, field sums.
  const statements = batchOf(database, { source, query, groups, fields });
  const [cells, days, through, stored, active, summed] = await database.batch(statements);
  const known = daysOf(days, through);

  // Share the results with every row of the answer.
  const playerCells = rowsOf<PlayerCell>(stored);
  const context: RowContext = {
    fields,
    sums: sumsByCell(summed, source.metric, groups),
    shape,
    query,
    groups,
    fit: fitOf(shape, query, groups, source.detail),
    today: scope.today,
    days: new Map(known.days.map(day => [day.day, day])),
    players: new Map(
      playerCells.map(cell => [
        [cell.day, cell.version, cell.platform, cell.k1, cell.k2].join(unitSeparator),
        cell
      ])
    ),
    debugBehind: debugBehindOf(playerCells),
    active: new Map(
      rowsOf<Grouped>(active).map(cell => [
        cellKey(cell, groups),
        { count: cell.count, real: cell.real, debug: cell.debug === 1 }
      ])
    ),
    windowed: source.windowed
  };

  // Build one row per cell and assemble the answer.
  const built = rowsOf<Grouped>(cells).map(cell => rowOf(context, cell));
  return {
    metric: query.metric,
    estimated: sampled(known.days) || built.some(entry => entry.scaled),
    detail: detailOf(known.days, known.through),
    ignored: source.windowed ? ignoredOf(query.filters, ["version"]) : [],
    rows: built.map(entry => entry.row)
  };
}
