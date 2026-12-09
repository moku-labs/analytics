/**
 * @file The `sessions` group of the read API (build stage 4): session health from the metric
 * tables only. By `day` or `version` (or both): how sessions ended (`sessions.status`), the mean
 * load time of the starts that carry one (`sessions.loadDevice`, delta R5), the mean of
 * `sessions.fps` (one cell for each `perf.summary`, so a mean over the foreground stretches,
 * killed sessions included), players with a crash (`players.crashed` over `players.active`) and
 * the percentiles of `dist.load`, `dist.length`. A session killed in the foreground has no length,
 * so it is in the counts of `sessions.status` and in no `dist.length` bucket; one killed in the
 * background has a length when its client is 0.0.6 or later. By `device`, `ramGb` or `screen`
 * (contract 10 §11 X7a): `sessions.byDevice`, `sessions.byRam`, `sessions.byScreen`, the load time
 * of `sessions.loadDevice`, the `perf.*` cells and the players of the `sessions.crash*` cells.
 * `crashFree` counts what `isCrash` of the protocol counts (owner decision O7 sits there).
 *
 * The under-5 rule holds for each value (delta R3, R4): a row of fewer than 5 ended sessions shows
 * its sessions hidden; inside a row a mean needs 5 values, a percentile 5 counts and the player
 * shares 5 active players, each by its plain number (the `sessions` of the cells, not their
 * `count`, which the sample multiplies). A debug row, every cell of it from a version ending in
 * `-dev` (delta P1), is exempt and carries `debug: true`. Any other row is judged by its real
 * part: the plain numbers of its cells of real versions, and for its player value the players of
 * the stored row less those of the debug versions' stored rows.
 */
import { isCrash } from "../../../protocol";
import { dayOf } from "../calendar";
import { listOf, rowsOf, whereOf } from "../sql";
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
import { ignoredOf } from "./cells";
import { type DayState, dayStatements, daysOf, dayWhy, detailOf, sampled, scaleOf } from "./days";
import { addBucket, emptyBuckets, percentile } from "./dist";
import type { HealthAnswer, HealthBy, HealthQuery, HealthRow, StatusCounts } from "./types";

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
  /** The `sessions` of the summed cells whose version is not a debug version. */
  real: number;
  /** 1 when every summed cell has a debug version; absent from a source that does not tell. */
  debug?: number;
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

/**
 * The separator inside a composed key: between a row's day and version, and between a crash cell's
 * metric and its group value. It equals `char(31)` in the players SQL of `playersStatement`, which
 * writes the same key.
 */
const keySeparator = "\u001F";

/** Anything ordered by a text key. */
type Keyed = { key: string };

/**
 * A count and a sum, for a mean, and the plain number of real values behind them (the `sessions`
 * of the cells of real versions).
 */
type Mean = { count: number; sum: number; real: number };

/** The counts of the buckets of a distribution, and the plain number of real counts behind them. */
type Buckets = { counts: number[]; real: number };

/** One health row being summed. */
type Health = {
  key: string;
  status: StatusCounts;
  ended: number;
  /** The ended sessions of real versions. */
  endedReal: number;
  means: Map<string, Mean>;
  load: Buckets;
  length: Buckets;
  crashed: number;
  /** Active players as counted (a part day's are scaled at night), when a cell was summed. */
  active: number | undefined;
  /** The plain number of active players of real versions: the `sessions` of those cells. */
  activeReal: number;
  rams: Map<string, number>;
  /** Every cell summed into the row has a debug version. */
  debug: boolean;
  /** Some cell summed into the row has a debug version. */
  anyDebug: boolean;
};

/** What one health answer shares. */
type Context = {
  query: HealthQuery;
  today: string;
  days: Map<string, DayState>;
  /** The stored players cells, by `playerKey`; empty when the query reads none. */
  players: Map<string, PlayerCell>;
  /** Day, cell and platform level -> the `behind` of the debug versions' stored rows, summed. */
  debugBehind: Map<string, number>;
};

/** The cells a row by time reads; the load time is that of the starts that carry one. */
const timeMetrics = [
  "sessions.status",
  "sessions.loadDevice",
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

/**
 * The cells read by phone: load time and the frame cells, keyed by model and memory, and the
 * active players of the range, which the crashed players of a phone or memory row need.
 */
const phoneMetrics = [
  "sessions.loadDevice",
  "perf.fps",
  "perf.slowShare",
  "perf.textureMb",
  "players.active"
];

/** The percentile of the median. */
const medianPercent = 50;

/** The percentile of the slow end of the load time. */
const slowPercent = 90;

/** Buckets per doubling of the `dist.load` and `dist.length` metrics. */
const bucketsPerDoubling = 2;

/**
 * Whether a group is a time group, `day` or `version`: its rows are read from the metric cells by
 * time, any other group is read by phone or screen.
 *
 * @param by - The group.
 * @returns True for `day` and `version`.
 */
function isByTime(by: HealthBy): by is "day" | "version" {
  return by === "day" || by === "version";
}

/**
 * Whether a metric is one of the means of a row by time: a `sessions.*` cell other than the
 * status counts.
 *
 * @param metric - The cell's metric.
 * @returns True for `sessions.loadDevice`, `sessions.fps` and the like.
 */
function isMeanMetric(metric: string): boolean {
  return metric.startsWith("sessions.") && metric !== "sessions.status";
}

/**
 * Orders two summed rows by their group value.
 *
 * @param a - The first row.
 * @param b - The second row.
 * @returns Negative when `a` comes first.
 */
function byKey(a: Keyed, b: Keyed): number {
  return a.key < b.key ? -1 : 1;
}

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
    endedReal: 0,
    means: new Map(),
    load: { counts: emptyBuckets(), real: 0 },
    length: { counts: emptyBuckets(), real: 0 },
    crashed: 0,
    active: undefined,
    activeReal: 0,
    rams: new Map(),
    debug: true,
    anyDebug: false
  };
}

/**
 * Notes one cell summed into a row: the row stays a debug row only while every cell is one, and
 * is mixed once one is and one is not.
 *
 * @param health - The row.
 * @param cell - The cell.
 */
function noteCell(health: Health, cell: Cell): void {
  health.debug &&= cell.debug === 1;
  health.anyDebug ||= cell.debug === 1 || cell.real < cell.sessions;
}

/**
 * What the rule reads of a value of a row: the row's verdict and the real number behind the value.
 *
 * @param health - The row.
 * @param real - The plain number of real sessions (or players) behind the value.
 * @returns The part.
 */
function partOf(health: Health, real: number): RowPart {
  return { debug: health.debug, real };
}

/**
 * Adds a cell to a mean.
 *
 * @param health - The row.
 * @param name - The mean.
 * @param cell - The cell.
 */
function addMean(health: Health, name: string, cell: Cell): void {
  const mean = health.means.get(name) ?? { count: 0, sum: 0, real: 0 };
  health.means.set(name, {
    count: mean.count + cell.count,
    sum: mean.sum + cell.sum,
    real: mean.real + cell.real
  });
}

/**
 * Adds a bucket cell to a distribution: its count, and its plain number of real counts.
 *
 * @param buckets - The distribution.
 * @param cell - The cell; `k1` is its bucket.
 */
function addBuckets(buckets: Buckets, cell: Cell): void {
  addBucket(buckets.counts, Number(cell.k1), cell.count);
  buckets.real += cell.real;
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
  health.endedReal += cell.real;
}

/**
 * A mean, or nothing when no cell had a count or, outside a debug row, fewer than 5 real values
 * are behind it by their plain number (delta R3; `count` is multiplied by the sample).
 *
 * @param health - The row.
 * @param name - The mean.
 * @returns The mean, or `undefined`.
 */
function meanOf(health: Health, name: string): number | undefined {
  const mean = health.means.get(name);
  if (!mean || mean.count <= 0 || isHidden(partOf(health, mean.real))) return;
  return mean.sum / mean.count;
}

/**
 * A percentile of a row's buckets, or `null` when they hold no count or, outside a debug row,
 * fewer than 5 real counts by their plain number (delta R3).
 *
 * @param health - The row.
 * @param buckets - The row's buckets.
 * @param percent - The percentile.
 * @returns The value, or `null`.
 */
function percentileOf(health: Health, buckets: Buckets, percent: number): number | null {
  const total = buckets.counts.reduce((sum, count) => sum + count, 0);
  if (total <= 0 || isHidden(partOf(health, buckets.real))) return none;
  return percentile(buckets.counts, percent, bucketsPerDoubling);
}

/**
 * Whether the player shares of a row are hidden: fewer than 5 active players of real versions, by
 * their plain number, outside a debug row (delta R4).
 *
 * @param health - The row.
 * @param activeReal - The plain number of active players of real versions.
 * @returns `true` when hidden.
 */
function fewActive(health: Health, activeReal: number): boolean {
  return isHidden(partOf(health, activeReal));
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
 * A row by time: the means, the crash shares and the percentiles of the counted days, each under
 * its own under-5 rule.
 *
 * @param health - The summed row.
 * @returns The values.
 */
function timeValues(health: Health): Partial<HealthRow> {
  // How the sessions ended, and the share that did not end in a crash.
  const values: Partial<HealthRow> = {
    status: health.status,
    crashFree: crashFreeOf(health.status)
  };

  // The means of the cells with 5 values or more: the load time of the starts that carry one.
  const means = { firstScreenMs: "sessions.loadDevice", fps: "sessions.fps" };
  for (const [name, metric] of Object.entries(means)) {
    const mean = meanOf(health, metric);
    if (mean !== undefined) values[name as keyof typeof means] = mean;
  }

  // The players with a crash, known only when a day counted 5 active players or more.
  const active = health.active;
  const few = fewActive(health, health.activeReal);
  values.crashedPlayers = active === undefined || few ? none : health.crashed;
  values.crashFreePlayers = active && !few ? 1 - health.crashed / active : none;

  // The percentiles of the load time and the session length, from 5 bucket counts or more.
  values.firstScreenP50 = percentileOf(health, health.load, medianPercent);
  values.firstScreenP90 = percentileOf(health, health.load, slowPercent);
  values.lengthP50 = percentileOf(health, health.length, medianPercent);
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
 * The key of the debug versions' stored rows that a stored row at the version level `'*'` holds:
 * its day, cell and platform level.
 *
 * @param cell - A stored players row.
 * @returns The key.
 */
function levelKey(cell: PlayerCell): string {
  return JSON.stringify([cell.day, cell.k1, cell.platform]);
}

/**
 * The plain number of real players behind a row's stored row: its `behind`, or for a mixed row
 * its `behind` less the `behind` of the debug versions' stored rows of the same day, cell and
 * platform level (a lower bound: a player seen in two versions is taken off twice, which only
 * hides more). A mixed row is never at one version level, so its stored row is the `'*'` one.
 *
 * @param context - The answer's context.
 * @param health - The summed row.
 * @param stored - The row's stored row.
 * @returns The number, or `undefined` for a mixed row whose debug versions have no stored row.
 */
function realPlayersOf(context: Context, health: Health, stored: PlayerCell): number | undefined {
  if (health.debug || !health.anyDebug) return stored.behind;
  const debugBehind = context.debugBehind.get(levelKey(stored));
  return debugBehind === undefined ? undefined : stored.behind - debugBehind;
}

/**
 * The player value of a row by time: the `sessions.count` players of exactly one day, version
 * level and platform level, judged by the row's verdict and its real players.
 *
 * @param context - The answer's context.
 * @param day - The row's day, or `undefined` when it covers the range.
 * @param version - The row's version, or `undefined` when it covers every version.
 * @param health - The summed row: whether it is a debug row or a mixed one.
 * @returns The value, and whether a part day's scale multiplied it.
 */
function timePlayers(
  context: Context,
  day: string | undefined,
  version: string | undefined,
  health: Health
): PlayersValue & { scaled: boolean } {
  const { query } = context;
  const levels = levelsOf(query);
  const unscaled = { scaled: false };

  // The one day the row covers: its own, or the range's when the range is one day. With no day or
  // no single version and platform level, the row has no cell to read.
  const only = day ?? (query.range.from === query.range.to ? query.range.from : undefined);
  if (!levels || only === undefined) return { ...missing("filter"), ...unscaled };

  // A day that cannot be counted gives no value, with the reason.
  const state = context.days.get(only);
  const why = dayWhy(state, only, context.today);
  if (why) return { ...missing(why), ...unscaled };

  // The stored cell of the day and levels, scaled up for a part day.
  const wanted = version ?? levels.version;
  const stored = context.players.get(playerKey(only, "sessions.count", wanted, levels.platform));
  if (!stored) return { ...missing("filter"), ...unscaled };

  // The real players behind it: a mixed row whose debug part cannot be taken off is hidden.
  const real = realPlayersOf(context, health, stored);
  if (real === undefined) return { ...missing("few"), ...unscaled };
  const scale = scaleOf(state);
  const players = Math.round(stored.players * scale);
  return { ...playersShown(players, { debug: health.debug, real }), scaled: scale !== 1 };
}

/**
 * Adds one cell by time to its row; the buckets of a day whose dist is not full are left out.
 *
 * @param health - The row.
 * @param cell - The cell.
 * @param full - Whether the cell's day has its dist counted in full.
 */
function addTimeCell(health: Health, cell: Cell, full: boolean): void {
  noteCell(health, cell);
  switch (cell.metric) {
    case "sessions.status": {
      addStatus(health, cell.k1, cell);
      break;
    }
    case "players.crashed": {
      health.crashed += cell.count;
      break;
    }
    case "players.active": {
      health.active = (health.active ?? 0) + cell.count;
      health.activeReal += cell.real;
      break;
    }
    case "dist.load": {
      if (full) addBuckets(health.load, cell);
      break;
    }
    case "dist.length": {
      if (full) addBuckets(health.length, cell);
      break;
    }
    default: {
      if (isMeanMetric(cell.metric)) addMean(health, cell.metric, cell);
    }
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
    ].join(keySeparator);
    const health = rows.get(key) ?? emptyHealth(key);
    addTimeCell(health, cell, context.days.get(cell.day)?.dist === "full");
    rows.set(key, health);
  }
  return [...rows.values()].toSorted(byKey);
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
  const [day = "", version = ""] = health.key.split(keySeparator);
  const groups: Partial<HealthRow> = {};
  if (context.query.by.includes("day")) groups.day = day;
  if (context.query.by.includes("version")) groups.version = version;

  // Read the row's player value and, unless its real part is small, its means, shares and
  // percentiles. A debug row is never small.
  const players = timePlayers(context, groups.day, groups.version, health);
  const total = totalOf(health.status);
  const ended = partOf(health, health.endedReal);
  const values = isHidden(ended) ? {} : timeValues(health);

  return {
    row: {
      ...groups,
      sessions: shown(total, ended),
      ...values,
      players: players.players,
      playersWhy: players.playersWhy,
      ...debugKey(health.debug)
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
 * Sums the cells of a query by phone or screen into rows keyed by the group's value, and the
 * plain number of active players of real versions of the range (the `sessions` of those
 * `players.active` cells).
 *
 * @param by - The group.
 * @param cells - The cells.
 * @returns The rows, in the order of their key, and the active players.
 */
function sumByKind(
  by: keyof typeof kinds,
  cells: readonly Cell[]
): { rows: Health[]; activeReal: number } {
  const kind = kinds[by];
  const rows = new Map<string, Health>();
  const at = (key: string) => rows.get(key) ?? emptyHealth(key);
  let activeReal = 0;
  for (const cell of cells) {
    // The active players of the range belong to no row.
    if (cell.metric === "players.active") {
      activeReal += cell.real;
      continue;
    }

    // A status cell of the group: the group value is in `k2`, the status in `k1`.
    if (cell.metric === kind.status) {
      const health = at(cell.k2);
      noteCell(health, cell);
      addStatus(health, cell.k1, cell);
      rows.set(cell.k2, health);
      continue;
    }

    // Any other cell is a mean, keyed by the key the group reads; a screen has no means.
    if (!kind.key) continue;
    const key = kind.key === "k1" ? cell.k1 : cell.k2;
    const health = at(key);
    noteCell(health, cell);
    addMean(health, cell.metric, cell);

    // A load time also tells the memory size of the phone, to find its usual one.
    if (cell.metric === "sessions.loadDevice") {
      health.rams.set(cell.k2, (health.rams.get(cell.k2) ?? 0) + cell.count);
    }
    rows.set(key, health);
  }

  // A row that no session ended in is no row.
  const ended = [...rows.values()].filter(health => health.ended > 0).toSorted(byKey);
  return { rows: ended, activeReal };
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
  const sizes = [...rams].map(([key, count]) => ({ key, count })).toSorted(byKey);
  for (const { key, count } of sizes) {
    if (count > most) [best, most] = [key, count];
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
  const isUncounted = from !== to || !levels || dayWhy(state, from, context.today);
  if (isUncounted) return { crashedPlayers: none, scaled: false };

  const stored = context.players.get(
    playerKey(from, `${metric}${keySeparator}${key}`, levels.version, levels.platform)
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
 * One row by phone model, memory or screen from its summed cells; a row whose real part is small
 * shows its sessions and nothing else. A debug row is never small.
 *
 * @param context - The answer's context.
 * @param by - The group of the rows.
 * @param health - The summed row.
 * @param activeReal - The plain number of active players of real versions of the range.
 * @returns The row, and whether a part day's scale multiplied its player value.
 */
function kindRowOf(
  context: Context,
  by: keyof typeof kinds,
  health: Health,
  activeReal: number
): { row: HealthRow; scaled: boolean } {
  // The group value, the phone's usual memory size and the sessions behind the row.
  const group: Partial<HealthRow> = { [by]: health.key };
  if (by === "device") group.ramGb = commonRam(health.rams);
  const ended = partOf(health, health.endedReal);
  const sessions = shown(totalOf(health.status), ended);
  const marked = debugKey(health.debug);
  if (isHidden(ended))
    return { row: { ...group, sessions, ...missing("filter"), ...marked }, scaled: false };

  // The players with a crash, hidden by phone, memory or screen with fewer than 5 active players
  // of real versions (delta R4), and the means of a row that is not small.
  const crashed = fewActive(health, activeReal)
    ? { crashedPlayers: none, scaled: false }
    : crashedOf(context, kinds[by].crash, health.key);
  return {
    row: {
      ...group,
      sessions,
      status: health.status,
      ...phoneValues(health, by),
      crashedPlayers: crashed.crashedPlayers,
      ...missing("filter"),
      ...marked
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
  const summed = sumByKind(by, cells);
  const rows = summed.rows.map(health => {
    const built = kindRowOf(context, by, health, summed.activeReal);
    scaled ||= built.scaled;
    return built.row;
  });
  return { rows, scaled };
}

/**
 * The statement of the summed cells of the range, each with `debug`: 1 when every cell summed
 * into it has a debug version, and `real`: the `sessions` of those of real versions. It reads the
 * cells of the range's metrics and no others: by time
 * the starts with a load time (`sessions.loadDevice`, one cell per model and memory size) take the
 * place of `sessions.count`; by phone the `players.active` cells (one per version and platform a
 * day) are added.
 *
 * @param database - The game database.
 * @param query - The query.
 * @returns The statement.
 */
function cellsStatement(database: D1Database, query: HealthQuery): D1PreparedStatement {
  const [by] = query.by;
  const byTime = isByTime(by);

  // By time the rows carry the day and the version; by phone or screen the group is in `k2`.
  const metrics = byTime ? timeMetrics : [kinds[by].status, ...phoneMetrics];
  const dayColumns = byTime ? "day, version" : "'' AS day, '' AS version";
  const groupKey = byTime ? "''" : "k2";

  // By time a load time cell has one row per model; a row by time folds them into one mean, so the
  // statement drops the model and returns one row per day, version and metric.
  const key = byTime ? "IIF(metric = 'sessions.loadDevice', '', k1)" : "k1";
  const group = byTime ? `day, version, metric, ${key}` : "metric, k1, k2";
  // ?1 to ?3 are the range and the metrics, so the filters start at ?4.
  const where = whereOf(query.filters, ["version", "platform"], 4);
  return database
    .prepare(
      `SELECT ${dayColumns}, metric, ${key} AS k1, ${groupKey} AS k2,
           SUM(count) AS count, SUM(sum) AS sum, SUM(sessions) AS sessions, ${realSql("SUM")} AS real,
           ${debugSql()} AS debug
         FROM metrics WHERE day >= ?1 AND day <= ?2 AND metric IN (SELECT value FROM json_each(?3))${where.sql}
         GROUP BY ${group}`
    )
    .bind(query.range.from, query.range.to, JSON.stringify(metrics), ...where.values);
}

/**
 * Whether any row of the query can read a stored players cell: the filters name at most one
 * version and one platform, and the rows hold one day, either because the range is one day or
 * because the group has the day.
 *
 * @param query - The query.
 * @returns True when the players cells are worth reading.
 */
function canReadPlayers(query: HealthQuery): boolean {
  const [by] = query.by;
  const oneDay = query.range.from === query.range.to;
  const rowsHoldOneDay = isByTime(by) && query.by.includes("day");
  return levelsOf(query) !== undefined && (oneDay || rowsHoldOneDay);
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
  if (!canReadPlayers(query)) return;
  const [by] = query.by;
  const crash = isByTime(by) ? "sessions.count" : kinds[by].crash;
  return database
    .prepare(
      `SELECT day, metric || IIF(?3 = 'sessions.count', '', char(31) || k1) AS k1, version, platform, players, behind
         FROM metric_players WHERE day >= ?1 AND day <= ?2 AND metric = ?3 AND k2 = ''`
    )
    .bind(query.range.from, query.range.to, crash);
}

/**
 * The `behind` of the stored rows of debug versions, summed by day, cell and platform level. They
 * come from the players statement, which already reads every version's rows.
 *
 * @param cells - The stored players rows.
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
 * Answers one checked `sessions.health` from the game database, in one `batch()`.
 *
 * @param database - The game database.
 * @param query - The query, checked by `isHealthQuery`.
 * @param now - Server time, ms; its day is "today".
 * @returns The answer.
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

  // Index the days and the players cells, with today's day from the server time.
  const known = daysOf(days, through);
  const playerCells = rowsOf<PlayerCell>(players);
  const context: Context = {
    query,
    today: dayOf(now),
    days: new Map(known.days.map(day => [day.day, day])),
    players: new Map(
      playerCells.map(cell => [playerKey(cell.day, cell.k1, cell.version, cell.platform), cell])
    ),
    debugBehind: debugBehindOf(playerCells)
  };

  // Sum the cells into rows by time, or by phone, memory or screen, and answer.
  const [by] = query.by;
  const summed = rowsOf<Cell>(cells);
  const built = isByTime(by) ? timeRows(context, summed) : kindRows(context, summed);
  return {
    estimated: sampled(known.days) || built.scaled,
    detail: detailOf(known.days, known.through),
    ignored: ignoredOf(query.filters, ["country", "installWeek"]),
    rows: built.rows
  };
}
