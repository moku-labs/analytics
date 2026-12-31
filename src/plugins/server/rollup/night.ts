/**
 * @file What the nightly run knows before it writes (spec 02 "rollup", spec 04): one `batch()` of
 * reads for the day D that ended (the `days` rows of the last month, the ids held, the open
 * cursors, a count of D's cells, packets and players), the metric rows the run may still write,
 * and the upper bounds of what each part would write, for `stepDown`.
 */
import { addDays } from "../calendar";
import { rowsOf, rowsWritten } from "../sql";
import type { RunNeeds } from "../types";
import { maxFunnelChunks } from "./bounds";
import type { NightMarks } from "./hourly";
import { playerDay, retained } from "./sql";

/** A marker that was never written. */
// oxlint-disable-next-line unicorn/no-null -- a marker row that does not exist reads SQL NULL
const unset = null;

/**
 * One `days` row as the nightly run reads it.
 *
 * @example
 * const entry: DayEntry = { day: "2026-12-04", firstId: 1, metricsRows: 11, detail: "none", players: null, dist: null, funnel: null };
 */
export type DayEntry = {
  /** The UTC day. */
  day: string;
  /** Its first packet id. */
  firstId: number;
  /** Metric rows written on that day. */
  metricsRows: number;
  /** Whether its detail was written. */
  detail: string;
  /** Its players-per-cell count, `null` until tried. */
  players: string | null;
  /** Its distributions, `null` until counted. */
  dist: string | null;
  /** The funnel count of its night, `null` until counted. */
  funnel: string | null;
};

/**
 * Counts of the day D that the estimates read.
 *
 * @example
 * // A day whose packets reported two reasons, from 3 reason facts.
 * const stats: NightStats = { cells: 9, counted: 6, reasonCells: 2, reasonFacts: 3, currencies: 1, steps: 0, packets: 5, elements: 16, groups: 3, players: 3, returns: 1 };
 */
export type NightStats = {
  /** D's cells in `metrics`, `dist.*` left out. */
  cells: number;
  /** Of those, the cells that get players per cell. */
  counted: number;
  /** Of those, the `dropped.reason` cells: written by the hourly runs only, never folded or detailed. */
  reasonCells: number;
  /** The reason facts behind them, as the hourly runs counted them (the `sessions` of the cells). */
  reasonFacts: number;
  /** Currencies among D's `economy.*` cells. */
  currencies: number;
  /** D's `progress.steps` cells. */
  steps: number;
  /** D's packets. */
  packets: number;
  /** Facts of D's packets. */
  elements: number;
  /** Version and platform pairs among D's packets. */
  groups: number;
  /** D's `player_days` rows. */
  players: number;
  /**
   * D's `players.retention` cells of `metrics`: they are filed by the version and platform the
   * players started with, so there can be more of them than versions seen on D.
   */
  returns: number;
};

/**
 * The read of one night.
 *
 * @example
 * const night = await readNight(database, "2026-12-04");
 */
export type Night = {
  /** The day D that ended. */
  day: string;
  /** The `days` rows from a month before D on, oldest first. */
  entries: DayEntry[];
  /** The lowest packet id held; `high + 1` without packets. */
  low: number;
  /** The highest packet id; 0 without packets. */
  high: number;
  /** The cursors of the nightly counts: `funnel:read`, `funnel:work`, `players:read`, `dist:<day>`, `players:<day>`, and the two markers. */
  cursors: Map<string, number | string>;
  /** The night markers, read with the cursors (no extra call). */
  marks: NightMarks;
  /** Counts of D. */
  stats: NightStats;
};

/**
 * The metric rows one night may still write; `rows` adds up what it wrote.
 *
 * @example
 * const allowance: Allowance = { left: 18_400, rows: 0 };
 */
export type Allowance = {
  /** Rows left; at or below 0 nothing more starts. */
  left: number;
  /** Rows written so far. */
  rows: number;
};

/** Days of `days` rows read before D: the funnel's window and a resumed day fall inside. */
const entryDays = 31;

/** One row of counts, each column a number or absent. */
type Counts = Partial<Record<keyof NightStats, number>>;

/**
 * The counts of D from the four count statements.
 *
 * @param results - The results of the cells, packets, players and returns counts.
 * @returns The counts, 0 where a statement gave nothing.
 */
function statsOf(results: (D1Result | undefined)[]): NightStats {
  const merged: Counts = {};
  for (const result of results) Object.assign(merged, rowsOf<Counts>(result)[0]);
  return {
    cells: merged.cells ?? 0,
    counted: merged.counted ?? 0,
    reasonCells: merged.reasonCells ?? 0,
    reasonFacts: merged.reasonFacts ?? 0,
    currencies: merged.currencies ?? 0,
    steps: merged.steps ?? 0,
    packets: merged.packets ?? 0,
    elements: merged.elements ?? 0,
    groups: merged.groups ?? 0,
    players: merged.players ?? 0,
    returns: merged.returns ?? 0
  };
}

/**
 * The count statements of D: its cells in `metrics` (with the `dropped.reason` cells and the
 * reason facts behind them, read in the same statement), its packets, its players and its retention
 * cells: the groups of the statement that writes them, over the same rows (`retained`).
 *
 * @param database - The game database.
 * @param day - The day D.
 * @returns The statements.
 */
function countStatements(database: D1Database, day: string): D1PreparedStatement[] {
  const dayRange =
    "id >= (SELECT first_id FROM days WHERE day = ?1) AND id < COALESCE((SELECT MIN(first_id) FROM days WHERE day > ?1), (SELECT MAX(id) + 1 FROM packets))";
  return [
    database
      .prepare(
        "SELECT COUNT(*) AS cells, COALESCE(SUM(metric NOT LIKE 'players.%' AND metric NOT LIKE 'packets.%' AND metric NOT LIKE 'dropped.%'), 0) AS counted, COALESCE(SUM(metric = 'dropped.reason'), 0) AS reasonCells, COALESCE(SUM(IIF(metric = 'dropped.reason', sessions, 0)), 0) AS reasonFacts, COUNT(DISTINCT CASE WHEN metric LIKE 'economy.%' THEN k1 END) AS currencies, COALESCE(SUM(metric = 'progress.steps'), 0) AS steps FROM metrics WHERE day = ?1 AND metric NOT LIKE 'dist.%'"
      )
      .bind(day),
    database
      .prepare(
        `SELECT COUNT(*) AS packets, COALESCE(SUM(json_array_length(facts)), 0) AS elements, COUNT(DISTINCT version || char(31) || platform) AS groups FROM packets WHERE player <> '' AND ${dayRange}`
      )
      .bind(day),
    database.prepare("SELECT COUNT(*) AS players FROM player_days WHERE day = ?1").bind(day),
    database
      .prepare(
        `WITH ${playerDay}, ${retained}
         SELECT COUNT(*) AS returns FROM (SELECT DISTINCT version, platform, k1 FROM ret)`
      )
      .bind(day)
  ];
}

/**
 * Reads what one night needs, in one `batch()`.
 *
 * @param database - The game database.
 * @param day - The day D that ended.
 * @returns The night.
 * @example
 * const night = await readNight(database, "2026-12-04");
 */
export async function readNight(database: D1Database, day: string): Promise<Night> {
  // Read the days, the ids held, the open cursors and D's counts in one batch.
  const [entries, ids, cursors, ...counts] = await database.batch([
    database
      .prepare(
        "SELECT day, first_id AS firstId, metrics_rows AS metricsRows, detail, players, dist, funnel FROM days WHERE day >= ?1 ORDER BY day"
      )
      .bind(addDays(day, -entryDays)),
    database.prepare("SELECT MIN(id) AS low, MAX(id) AS high FROM packets"),
    database.prepare(
      "SELECT name, value FROM cursors WHERE name IN ('funnel:read', 'funnel:work', 'night', 'retention') OR name LIKE 'dist:%' OR name LIKE 'players:%'"
    ),
    ...countStatements(database, day)
  ]);

  // Shape the night: without packets `low` is past `high`, and the markers come from the cursors.
  const [held] = rowsOf<{ low: number | null; high: number | null }>(ids);
  const high = held?.high ?? 0;
  const open = rowsOf<{ name: string; value: number | string }>(cursors);
  const map = new Map(open.map(cursor => [cursor.name, cursor.value]));
  return {
    day,
    entries: rowsOf<DayEntry>(entries),
    low: held?.low ?? high + 1,
    high,
    cursors: map,
    marks: { night: markOf(map, "night"), retention: markOf(map, "retention") },
    stats: statsOf(counts)
  };
}

/**
 * A night marker from the cursors read, `null` before its first write.
 *
 * @param cursors - The cursors read.
 * @param name - `night` or `retention`.
 * @returns The day it holds.
 */
function markOf(cursors: Map<string, number | string>, name: string): string | null {
  const value = cursors.get(name);
  return typeof value === "string" ? value : unset;
}

/**
 * The `days` row of a day, if the day had a packet.
 *
 * @param night - The night.
 * @param day - The day.
 * @returns Its row, or `undefined`.
 * @example
 * entryOf(night, "2026-12-04")?.firstId; // 1
 */
export function entryOf(night: Night, day: string): DayEntry | undefined {
  return night.entries.find(entry => entry.day === day);
}

/**
 * The packet ids of a day: from its first id up to, not including, the next day's first id.
 *
 * @param night - The night.
 * @param day - The day.
 * @returns `first` and `next`, or `undefined` for a day with no packet.
 * @example
 * rangeOf(night, "2026-12-04"); // { first: 1, next: 6 }
 */
export function rangeOf(night: Night, day: string): { first: number; next: number } | undefined {
  const entry = entryOf(night, day);
  if (!entry) return;
  const after = night.entries.find(other => other.day > day);
  return { first: entry.firstId, next: after?.firstId ?? night.high + 1 };
}

/**
 * The days before D whose count never started: a status still `null` and no open cursor. A
 * night that failed before a part began leaves them; the next night closes them.
 *
 * @param night - The night.
 * @param column - The status column of the part.
 * @param cursor - The cursor name of a day.
 * @returns The days.
 * @example
 * untried(night, "players", day => `players:${day}`); // ["2026-12-03"]
 */
export function untried(
  night: Night,
  column: "players" | "dist",
  cursor: (day: string) => string
): string[] {
  return night.entries
    .filter(entry => entry.day < night.day && entry[column] === null)
    .filter(entry => !night.cursors.has(cursor(entry.day)))
    .map(entry => entry.day);
}

/**
 * The metric rows written on the newest day with a packet: the day the night's rows count on.
 *
 * @param night - The night.
 * @returns The rows.
 * @example
 * usedOf(night); // 11
 */
export function usedOf(night: Night): number {
  return night.entries.at(-1)?.metricsRows ?? 0;
}

/**
 * Takes a batch's written rows from the allowance.
 *
 * @param allowance - The night's allowance.
 * @param results - The batch's results.
 * @returns The rows the batch wrote.
 * @example
 * spend(allowance, await database.batch(statements)); // 14
 */
export function spend(allowance: Allowance, results: readonly D1Result[]): number {
  const rows = rowsWritten(results);
  allowance.left -= rows;
  allowance.rows += rows;
  return rows;
}

/** Bounds of the estimates: rows a group, a player, a cell or a step can make at most. */
const bound = Object.freeze({
  /** Four player cells a version and platform; the retention cells are counted (`returns`). */
  playerCellsPerGroup: 4,
  /** Four player cells and one retention cell a player. */
  playerCellsPerPlayer: 5,
  /** Two rolling windows on three platforms. */
  rolling: 6,
  /** Buckets of a distribution. */
  buckets: 64,
  /** `dist.load` and `dist.length`, besides one `dist.balance` a currency. */
  distMetrics: 2,
  /** Level rows of one cell in `metric_players`. */
  levels: 8,
  /** Install weeks of the funnel's window. */
  weeks: 5,
  /** Scratch rows of the funnel besides its chunks: the final upsert and the empty table. */
  funnelExtra: 2
});

/**
 * Upper bounds of the rows each part of the night would write, from the counts of D (spec 02
 * "stepDown"). They are bounds, not counts: a part may write fewer. The `dropped.reason` cells are
 * in `hourly` only: the hourly runs write them, the night folds, details and distributes none of
 * them, so `folded`, `detail` and `dist` leave out the reason cells and the reason facts. A forget
 * deletes packets while the cells keep their facts, so either difference is kept from below 0.
 *
 * @param night - The night.
 * @param chunkPackets - Packets of one chunk of the players per cell.
 * @returns The needs.
 * @example
 * needsOf(night, 10_000); // { hourly: 26, folded: 20, detail: 28, dist: 13, players: 48, funnel: 0 }
 * // The same day with 2 reason cells from 3 reason facts: only `hourly` grows.
 * needsOf(withSplit, 10_000); // { hourly: 28, folded: 20, detail: 28, dist: 13, players: 48, funnel: 0 }
 */
export function needsOf(night: Night, chunkPackets: number): RunNeeds {
  const stats = night.stats;
  const playerCells = Math.min(
    bound.playerCellsPerGroup * stats.groups + stats.returns,
    bound.playerCellsPerPlayer * stats.players
  );

  // The night writes nothing for a reason: its cells and facts are left out of what it reserves.
  const cells = Math.max(0, stats.cells - stats.reasonCells);
  const elements = Math.max(0, stats.elements - stats.reasonFacts);
  const distCells = bound.buckets * stats.groups * (bound.distMetrics + stats.currencies);
  const chunks = Math.ceil(stats.packets / chunkPackets);
  return {
    hourly: stats.cells + playerCells + bound.rolling,
    folded: cells + playerCells,
    detail: elements + bound.playerCellsPerPlayer * stats.players,
    dist: Math.min(elements, distCells),
    players: bound.levels * stats.counted * chunks,
    funnel: bound.weeks * stats.steps * (maxFunnelChunks + bound.funnelExtra)
  };
}
