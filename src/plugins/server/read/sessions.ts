/**
 * @file The `sessions` group of the read API (build stage 4): session health from the metric
 * tables only. By `day` or `version` (or both): how sessions ended (`sessions.status`), the means
 * of `sessions.count` and `sessions.fps` (one cell for each `perf.summary`, so a mean over the
 * foreground stretches, killed sessions included), players with a crash (`players.crashed` over
 * `players.active`) and the percentiles of `dist.load`, `dist.length` (a killed session has no
 * length, so it is in the counts of `sessions.status` and in no `dist.length` bucket). By `device`, `ramGb`
 * or `screen` (contract 10 §11 X7a): `sessions.byDevice`, `sessions.byRam`, `sessions.byScreen`,
 * the load time of `sessions.loadDevice`, the `perf.*` cells and the players of the
 * `sessions.crash*` cells. `crashFree` counts what `isCrash` of the protocol counts (owner
 * decision O7 sits there).
 */
import { isCrash } from "../../../protocol";
import { dayOf } from "../calendar";
import { listOf, rowsOf, whereOf } from "../sql";
import { isSmall, missing, none, type PlayersValue, playersOf, suppress } from "../suppress";
import { ignoredOf } from "./cells";
import { type DayState, dayStatements, daysOf, dayWhy, detailOf, sampled, scaleOf } from "./days";
import { addBucket, emptyBuckets, percentile } from "./dist";
import type { HealthAnswer, HealthQuery, HealthRow, StatusCounts } from "./types";

/** One summed cell: its day and version (by time), its metric and keys. */
type Cell = {
  day: string;
  version: string;
  metric: string;
  k1: string;
  k2: string;
  count: number;
  sum: number;
  sessions: number;
};

/** One stored players-per-cell row. */
type PlayerCell = {
  day: string;
  k1: string;
  version: string;
  platform: string;
  players: number;
  behind: number;
};

/** A count and a sum, for a mean. */
type Mean = { count: number; sum: number };

/** One health row being summed. */
type Health = {
  key: string;
  status: StatusCounts;
  ended: number;
  means: Map<string, Mean>;
  load: number[];
  length: number[];
  crashed: number;
  active: number | undefined;
  rams: Map<string, number>;
};

/** What one health answer shares. */
type Context = {
  query: HealthQuery;
  today: string;
  days: Map<string, DayState>;
  /** The stored players cells, by `playerKey`; empty when the query reads none. */
  players: Map<string, PlayerCell>;
};

/** The cells a row by time reads. */
const timeMetrics = [
  "sessions.status",
  "sessions.count",
  "sessions.fps",
  "players.crashed",
  "players.active",
  "dist.load",
  "dist.length"
];

/** The cells of each group of phones and screens, and which key of a cell holds the group. */
const kinds = Object.freeze({
  device: { status: "sessions.byDevice", crash: "sessions.crashDevice", key: "k1" },
  ramGb: { status: "sessions.byRam", crash: "sessions.crashRam", key: "k2" },
  screen: { status: "sessions.byScreen", crash: "sessions.crashScreen", key: "" }
});

/** The cells read by phone: load time and the frame cells, keyed by model and memory. */
const phoneMetrics = ["sessions.loadDevice", "perf.fps", "perf.slowShare", "perf.textureMb"];

/**
 * A row being summed, empty.
 *
 * @param key - Its group value.
 * @returns The row.
 */
function emptyHealth(key: string): Health {
  return {
    key,
    status: { ok: 0, exited: 0, unhandled: 0, crashed: 0, abnormal: 0 },
    ended: 0,
    means: new Map(),
    load: emptyBuckets(),
    length: emptyBuckets(),
    crashed: 0,
    active: undefined,
    rams: new Map()
  };
}

/**
 * Adds a cell to a mean.
 *
 * @param health - The row.
 * @param name - The mean.
 * @param cell - The cell.
 */
function addMean(health: Health, name: string, cell: Cell): void {
  const mean = health.means.get(name) ?? { count: 0, sum: 0 };
  health.means.set(name, { count: mean.count + cell.count, sum: mean.sum + cell.sum });
}

/**
 * Adds a status cell: the five counts and the sessions behind them.
 *
 * @param health - The row.
 * @param status - The status.
 * @param cell - The cell.
 */
function addStatus(health: Health, status: string, cell: Cell): void {
  if (Object.hasOwn(health.status, status)) {
    const key = status as keyof StatusCounts;
    health.status[key] += cell.count;
  }
  health.ended += cell.sessions;
}

/**
 * A mean, or nothing when no cell had a count.
 *
 * @param health - The row.
 * @param name - The mean.
 * @returns The mean, or `undefined`.
 */
function meanOf(health: Health, name: string): number | undefined {
  const mean = health.means.get(name);
  return mean && mean.count > 0 ? mean.sum / mean.count : undefined;
}

/**
 * The sessions behind a row: the sum of its five counts.
 *
 * @param status - The counts.
 * @returns The sum.
 */
function totalOf(status: StatusCounts): number {
  return status.ok + status.exited + status.unhandled + status.crashed + status.abnormal;
}

/**
 * The share of sessions that did not end in a crash.
 *
 * @param status - The counts.
 * @returns The share, 0 to 1.
 */
function crashFreeOf(status: StatusCounts): number {
  let crashes = 0;
  for (const [name, count] of Object.entries(status)) if (isCrash(name)) crashes += count;
  return (totalOf(status) - crashes) / totalOf(status);
}

/**
 * Whether any bucket holds a count.
 *
 * @param counts - Count per bucket.
 * @returns Whether one does.
 */
function counted(counts: readonly number[]): boolean {
  return counts.some(count => count > 0);
}

/**
 * A row by time: the means, the crash shares and the percentiles of the counted days.
 *
 * @param health - The summed row.
 * @returns The values.
 */
function timeValues(health: Health): Partial<HealthRow> {
  const values: Partial<HealthRow> = {
    status: health.status,
    crashFree: crashFreeOf(health.status)
  };
  const means = { firstScreenMs: "sessions.count", fps: "sessions.fps" };
  for (const [name, metric] of Object.entries(means)) {
    const mean = meanOf(health, metric);
    if (mean !== undefined) values[name as keyof typeof means] = mean;
  }
  const active = health.active;
  values.crashedPlayers = active === undefined ? none : health.crashed;
  values.crashFreePlayers = active ? 1 - health.crashed / active : none;
  values.firstScreenP50 = counted(health.load) ? percentile(health.load, 50, 2) : none;
  values.firstScreenP90 = counted(health.load) ? percentile(health.load, 90, 2) : none;
  values.lengthP50 = counted(health.length) ? percentile(health.length, 50, 2) : none;
  return values;
}

/**
 * The single version and platform a query filters on, or `"*"`; `undefined` for a list.
 *
 * @param query - The query.
 * @returns The levels of a stored players row.
 */
function levelsOf(query: HealthQuery): { version: string; platform: string } | undefined {
  const versions = listOf(query.filters?.version);
  const platforms = listOf<string>(query.filters?.platform);
  if (versions.length > 1 || platforms.length > 1) return;
  return { version: versions[0] ?? "*", platform: platforms[0] ?? "*" };
}

/**
 * The key of a stored players cell in the index of an answer.
 *
 * @param day - The cell's day.
 * @param k1 - The cell's first key.
 * @param version - The cell's version level.
 * @param platform - The cell's platform level.
 * @returns The key.
 */
function playerKey(day: string, k1: string, version: string, platform: string): string {
  return JSON.stringify([day, k1, version, platform]);
}

/**
 * The player value of a row by time: the `sessions.count` players of exactly one day, version
 * level and platform level.
 *
 * @param context - The answer's context.
 * @param day - The row's day, or `undefined` when it covers the range.
 * @param version - The row's version, or `undefined` when it covers every version.
 * @returns The value, and whether a part day's scale multiplied it.
 */
function timePlayers(
  context: Context,
  day: string | undefined,
  version: string | undefined
): PlayersValue & { scaled: boolean } {
  const { query } = context;
  const levels = levelsOf(query);
  const only = day ?? (query.range.from === query.range.to ? query.range.from : undefined);
  if (!levels || only === undefined) return { ...missing("filter"), scaled: false };
  const state = context.days.get(only);
  const why = dayWhy(state, only, context.today);
  if (why) return { ...missing(why), scaled: false };
  const wanted = version ?? levels.version;
  const stored = context.players.get(playerKey(only, "sessions.count", wanted, levels.platform));
  if (!stored) return { ...missing("filter"), scaled: false };
  const scale = scaleOf(state);
  return { ...playersOf(Math.round(stored.players * scale), stored.behind), scaled: scale !== 1 };
}

/**
 * Adds one cell by time to its row; the buckets of a day whose dist is not full are left out.
 *
 * @param health - The row.
 * @param cell - The cell.
 * @param full - Whether the cell's day has its dist counted in full.
 */
function addTimeCell(health: Health, cell: Cell, full: boolean): void {
  if (cell.metric === "sessions.status") addStatus(health, cell.k1, cell);
  if (cell.metric === "players.crashed") health.crashed += cell.count;
  if (cell.metric === "players.active") health.active = (health.active ?? 0) + cell.count;
  if (cell.metric === "dist.load" && full) addBucket(health.load, Number(cell.k1), cell.count);
  if (cell.metric === "dist.length" && full) addBucket(health.length, Number(cell.k1), cell.count);
  if (cell.metric.startsWith("sessions.") && cell.metric !== "sessions.status") {
    addMean(health, cell.metric, cell);
  }
}

/**
 * Sums the cells of a query by time into rows keyed by day, version, or both.
 *
 * @param context - The answer's context.
 * @param cells - The cells.
 * @returns The rows, in the order of their key.
 */
function sumByTime(context: Context, cells: readonly Cell[]): Health[] {
  const by = context.query.by;
  const rows = new Map<string, Health>();
  for (const cell of cells) {
    const key = [
      by.includes("day") ? cell.day : "",
      by.includes("version") ? cell.version : ""
    ].join("\u001F");
    const health = rows.get(key) ?? emptyHealth(key);
    addTimeCell(health, cell, context.days.get(cell.day)?.dist === "full");
    rows.set(key, health);
  }
  return [...rows.values()].toSorted((a, b) => (a.key < b.key ? -1 : 1));
}

/**
 * One row by time from its summed cells: the group values, the sessions, the values of a row that
 * is not small and the player value.
 *
 * @param context - The answer's context.
 * @param health - The summed row.
 * @returns The row, and whether a part day's scale multiplied its player value.
 */
function timeRowOf(context: Context, health: Health): { row: HealthRow; scaled: boolean } {
  // Take the group values back out of the row's key.
  const [day = "", version = ""] = health.key.split("\u001F");
  const groups: Partial<HealthRow> = {};
  if (context.query.by.includes("day")) groups.day = day;
  if (context.query.by.includes("version")) groups.version = version;

  // Read the row's player value and, unless it is small, its means, shares and percentiles.
  const players = timePlayers(context, groups.day, groups.version);
  const total = totalOf(health.status);
  const values = isSmall(health.ended) ? {} : timeValues(health);

  return {
    row: {
      ...groups,
      sessions: suppress(total, health.ended),
      ...values,
      players: players.players,
      playersWhy: players.playersWhy
    },
    scaled: players.scaled
  };
}

/**
 * The rows by time.
 *
 * @param context - The answer's context.
 * @param cells - The cells.
 * @returns The rows, and whether a part day's scale multiplied a player value.
 */
function timeRows(
  context: Context,
  cells: readonly Cell[]
): { rows: HealthRow[]; scaled: boolean } {
  let scaled = false;
  const rows = sumByTime(context, cells).map(health => {
    const built = timeRowOf(context, health);
    scaled ||= built.scaled;
    return built.row;
  });
  return { rows, scaled };
}

/**
 * Sums the cells of a query by phone or screen into rows keyed by the group's value.
 *
 * @param by - The group.
 * @param cells - The cells.
 * @returns The rows, in the order of their key.
 */
function sumByKind(by: keyof typeof kinds, cells: readonly Cell[]): Health[] {
  const kind = kinds[by];
  const rows = new Map<string, Health>();
  const at = (key: string) => rows.get(key) ?? emptyHealth(key);
  for (const cell of cells) {
    if (cell.metric === kind.status) {
      const health = at(cell.k2);
      addStatus(health, cell.k1, cell);
      rows.set(cell.k2, health);
      continue;
    }
    if (!kind.key) continue;
    const key = kind.key === "k1" ? cell.k1 : cell.k2;
    const health = at(key);
    addMean(health, cell.metric, cell);
    if (cell.metric === "sessions.loadDevice") {
      health.rams.set(cell.k2, (health.rams.get(cell.k2) ?? 0) + cell.count);
    }
    rows.set(key, health);
  }
  return [...rows.values()]
    .filter(health => health.ended > 0)
    .toSorted((a, b) => (a.key < b.key ? -1 : 1));
}

/**
 * The memory size most sessions of a model reported, `""` when none did.
 *
 * @param rams - Sessions per memory size.
 * @returns The size as text.
 */
function commonRam(rams: ReadonlyMap<string, number>): string {
  let best = "";
  let most = 0;
  for (const [ram, count] of [...rams].toSorted(([a], [b]) => (a < b ? -1 : 1))) {
    if (count > most) [best, most] = [ram, count];
  }
  return best;
}

/**
 * The players with a crash in a group: the stored players of its `sessions.crash*` cell, for a
 * range of one completed day at one version and platform level; `null` otherwise.
 *
 * @param context - The answer's context.
 * @param metric - The crash cell.
 * @param key - The group's value.
 * @returns The value, and whether a part day's scale multiplied it.
 */
function crashedOf(
  context: Context,
  metric: string,
  key: string
): { crashedPlayers: number | null; scaled: boolean } {
  const { from, to } = context.query.range;
  const levels = levelsOf(context.query);
  const state = context.days.get(from);
  if (from !== to || !levels || dayWhy(state, from, context.today)) {
    return { crashedPlayers: none, scaled: false };
  }
  const stored = context.players.get(
    playerKey(from, `${metric}\u001F${key}`, levels.version, levels.platform)
  );
  const scale = scaleOf(state);
  return { crashedPlayers: Math.round((stored?.players ?? 0) * scale), scaled: scale !== 1 };
}

/** The means of a phone row: the cell each reads, by the name of the value it fills. */
const phoneMeans = {
  firstScreenMs: "sessions.loadDevice",
  fps: "perf.fps",
  slowShare: "perf.slowShare",
  textureMb: "perf.textureMb"
};

/**
 * The means of a phone or memory row, those that have a count; none for a screen.
 *
 * @param health - The summed row.
 * @param by - The group of the row.
 * @returns The means by value name.
 */
function phoneValues(health: Health, by: keyof typeof kinds): Partial<HealthRow> {
  const phone: Partial<HealthRow> = {};
  for (const [name, metric] of Object.entries(phoneMeans)) {
    const mean = by === "screen" ? undefined : meanOf(health, metric);
    if (mean !== undefined) phone[name as keyof typeof phoneMeans] = mean;
  }
  return phone;
}

/**
 * One row by phone model, memory or screen from its summed cells; a small row shows its sessions
 * and nothing else.
 *
 * @param context - The answer's context.
 * @param by - The group of the rows.
 * @param health - The summed row.
 * @returns The row, and whether a part day's scale multiplied its player value.
 */
function kindRowOf(
  context: Context,
  by: keyof typeof kinds,
  health: Health
): { row: HealthRow; scaled: boolean } {
  // The group value, the phone's usual memory size and the sessions behind the row.
  const group: Partial<HealthRow> = { [by]: health.key };
  if (by === "device") group.ramGb = commonRam(health.rams);
  const sessions = suppress(totalOf(health.status), health.ended);
  if (isSmall(health.ended))
    return { row: { ...group, sessions, ...missing("filter") }, scaled: false };

  // The players with a crash and the means of a row that is not small.
  const crashed = crashedOf(context, kinds[by].crash, health.key);
  return {
    row: {
      ...group,
      sessions,
      status: health.status,
      ...phoneValues(health, by),
      crashedPlayers: crashed.crashedPlayers,
      ...missing("filter")
    },
    scaled: crashed.scaled
  };
}

/**
 * The rows by phone model, memory or screen.
 *
 * @param context - The answer's context.
 * @param cells - The cells.
 * @returns The rows, and whether a part day's scale multiplied a player value.
 */
function kindRows(
  context: Context,
  cells: readonly Cell[]
): { rows: HealthRow[]; scaled: boolean } {
  const by = context.query.by[0] as keyof typeof kinds;
  let scaled = false;
  const rows = sumByKind(by, cells).map(health => {
    const built = kindRowOf(context, by, health);
    scaled ||= built.scaled;
    return built.row;
  });
  return { rows, scaled };
}

/**
 * The statement of the summed cells of the range.
 *
 * @param database - The game database.
 * @param query - The query.
 * @returns The statement.
 */
function cellsStatement(database: D1Database, query: HealthQuery): D1PreparedStatement {
  const [by] = query.by;
  const byTime = by === "day" || by === "version";
  const metrics = byTime ? timeMetrics : [kinds[by].status, ...phoneMetrics];
  const where = whereOf(query.filters, ["version", "platform"], 4);
  const group = byTime ? "day, version, metric, k1" : "metric, k1, k2";
  return database
    .prepare(
      `SELECT ${byTime ? "day, version" : "'' AS day, '' AS version"}, metric, k1, ${byTime ? "''" : "k2"} AS k2,
           SUM(count) AS count, SUM(sum) AS sum, SUM(sessions) AS sessions
         FROM metrics WHERE day >= ?1 AND day <= ?2 AND metric IN (SELECT value FROM json_each(?3))${where.sql}
         GROUP BY ${group}`
    )
    .bind(query.range.from, query.range.to, JSON.stringify(metrics), ...where.values);
}

/**
 * The statement of the stored players the rows may read, or `undefined` when no row can: a row
 * reads one day, one version level and one platform level, so a list of versions or platforms,
 * several days with no day in the group (by version), and several days by phone, memory or screen
 * read none.
 *
 * @param database - The game database.
 * @param query - The query.
 * @returns The statement, or `undefined`.
 */
function playersStatement(
  database: D1Database,
  query: HealthQuery
): D1PreparedStatement | undefined {
  const [by] = query.by;
  const byTime = by === "day" || by === "version";
  const oneDay = query.range.from === query.range.to;
  if (!levelsOf(query) || !(oneDay || (byTime && query.by.includes("day")))) return;
  const crash = byTime ? "sessions.count" : kinds[by].crash;
  return database
    .prepare(
      `SELECT day, metric || IIF(?3 = 'sessions.count', '', char(31) || k1) AS k1, version, platform, players, behind
         FROM metric_players WHERE day >= ?1 AND day <= ?2 AND metric = ?3 AND k2 = ''`
    )
    .bind(query.range.from, query.range.to, crash);
}

/**
 * Answers one checked `sessions.health` from the game database, in one `batch()`.
 *
 * @param database - The game database.
 * @param query - The query, checked by `isHealthQuery`.
 * @param now - Server time, ms; its day is "today".
 * @returns The answer.
 * @example
 * await queryHealth(database, { project: "mm7k2", range, by: ["day", "version"] }, Date.now());
 */
export async function queryHealth(
  database: D1Database,
  query: HealthQuery,
  now: number
): Promise<HealthAnswer> {
  // One batch: the cells, the days, and the stored players when a row can read them.
  const wanted = playersStatement(database, query);
  const [cells, days, through, players] = await database.batch([
    cellsStatement(database, query),
    ...dayStatements(database, query.range),
    ...(wanted ? [wanted] : [])
  ]);
  const known = daysOf(days, through);
  const context: Context = {
    query,
    today: dayOf(now),
    days: new Map(known.days.map(day => [day.day, day])),
    players: new Map(
      rowsOf<PlayerCell>(players).map(cell => [
        playerKey(cell.day, cell.k1, cell.version, cell.platform),
        cell
      ])
    )
  };
  const [by] = query.by;
  const summed = rowsOf<Cell>(cells);
  const built =
    by === "day" || by === "version" ? timeRows(context, summed) : kindRows(context, summed);
  return {
    estimated: sampled(known.days) || built.scaled,
    detail: detailOf(known.days, known.through),
    ignored: ignoredOf(query.filters, ["country", "installWeek"]),
    rows: built.rows
  };
}
