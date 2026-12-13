/**
 * @file The players module (spec 04; build stages 2, 4, 5 and 6): the rows of one player reached by
 * the exact id (four reads: get, export, history, delete), and the unique players of a range. No
 * function lists players. The packets of a player are read and deleted through the `store` seam,
 * inside the id ranges of the days the player has a `player_days` row for, `playerCallIds` ids a
 * call: oldest first for the export and the delete, newest first for the history.
 */
import { addDeleteRows, playerDaysKept } from "../bounds";
import { keptDays } from "../forget/sql";
import { calendarDrops } from "../player-calendar";
import { rowsOf, whereOf } from "../sql";
import {
  dropPlayer,
  heldPackets,
  type IdRange,
  newestRows,
  packetBodies,
  packetsOf,
  playerCallIds,
  playerPackets,
  rowIdPattern,
  searchPagePackets
} from "../store";
import { debugKey, devSql, isHidden, none } from "../suppress";
import type {
  IssuePair,
  PlayerDay,
  PlayerDeletion,
  PlayerExport,
  PlayerRow,
  PlayersModule,
  PlayerTrail,
  PlayerView,
  UniqueAnswer,
  UniqueQuery
} from "../types";

/**
 * Days a `players.unique` range may span at most.
 *
 * @example
 * if (daysBetween(query.from, query.to) > uniqueRangeDays) return { ok: false, status: 400, error: "range" };
 */
export const uniqueRangeDays = 31;

const dayMs = 86_400_000;

/** The number of the first bound parameter after `?1` (from) and `?2` (to) in the unique query. */
const firstFilterParameter = 3;

/**
 * One group of `players.unique` as the query returns it; `debug` is 1 when every `player_days` row
 * counted has a debug version, `real` the players none of whose counted rows has one.
 */
type UniqueGroup = {
  g: string;
  players: number;
  behind: number;
  real: number;
  top: number;
  debug: number;
};

/** The place filters of `players.unique`, columns of `player_days`. */
const uniquePlaces = ["version", "platform", "country"] as const;

/**
 * Whether a range of days is longer than `uniqueRangeDays`, both days counted.
 *
 * @param from - The first day.
 * @param to - The last day.
 * @returns Whether it is too long.
 * @example
 * isTooLong("2026-11-01", "2026-12-01"); // false: 31 days
 */
export function isTooLong(from: string, to: string): boolean {
  return (Date.parse(to) - Date.parse(from)) / dayMs + 1 > uniqueRangeDays;
}

/**
 * The `player_days` rows a `players.unique` of the range will read: the players behind the
 * `players.active` cells of its days (their `sessions` column), from `metrics`.
 *
 * @param database - The game database.
 * @param query - The query.
 * @returns The rows.
 * @example
 * await uniqueRowsOf(database, { project: "mm7k2", from: "2026-12-03", to: "2026-12-05" }); // 12
 */
export async function uniqueRowsOf(database: D1Database, query: UniqueQuery): Promise<number> {
  const row = await database
    .prepare(
      "SELECT COALESCE(SUM(sessions), 0) AS rows FROM metrics WHERE metric = 'players.active' AND day >= ? AND day <= ?"
    )
    .bind(query.from, query.to)
    .first<{ rows: number }>();
  return row?.rows ?? 0;
}

/**
 * Whether a grouped `platform` column holds one of the platforms of contract 01.
 *
 * @param value - The column as the query returns it.
 * @returns `true` for `"android"`, `"ios"` and `"web"`.
 * @example
 * isPlatform("ios"); // true
 */
function isPlatform(value: string): value is PlayerRow["platform"] {
  return value === "android" || value === "ios" || value === "web";
}

/**
 * One row of the `players.unique` answer: the players of a group, or `null` with `"few"` for a
 * group of fewer than 5 real players that is not a debug group (delta P1), with the group's
 * `platform` or `country` when the query groups by one, and `debug: true` on a debug group.
 *
 * @param found - The group as the query returns it.
 * @param by - What the query groups by, if anything.
 * @returns The row.
 */
function uniqueRowOf(found: UniqueGroup, by: UniqueQuery["by"]): UniqueAnswer["rows"][number] {
  const debug = found.debug === 1;
  const few = isHidden({ debug, real: found.real });
  const value = {
    players: few ? none : found.players,
    playersWhy: few ? ("few" as const) : none,
    ...debugKey(debug)
  };
  if (by === "platform" && isPlatform(found.g)) return { platform: found.g, ...value };
  if (by === "country") return { country: found.g, ...value };
  return value;
}

/**
 * `players.unique` from `player_days` at query time: each player once over the range (the largest
 * `sample` of the player, so a sampled player counts as the players it stands for), by `platform`,
 * by `country` or as one row; a group of fewer than 5 real players (none of whose rows counted is
 * of a debug build) is `null` with `"few"` unless every row counted is of a debug build (then it
 * carries `debug: true`). Counting a player seen in a debug build too as not real keeps the
 * players a debug group shows from being taken off a mixed one to give fewer than 5.
 *
 * @param database - The game database.
 * @param query - The checked query.
 * @returns The answer.
 * @example
 * await uniquePlayers(database, { project: "mm7k2", from: "2026-12-03", to: "2026-12-05" }); // { estimated: false, rows: [{ players: 8, playersWhy: null }] }
 */
export async function uniquePlayers(
  database: D1Database,
  query: UniqueQuery
): Promise<UniqueAnswer> {
  const { filters, by } = query;

  // Group the range's players: each once, with the largest `sample` it had.
  const where = whereOf(filters, uniquePlaces, firstFilterParameter);
  const flags = `${filters?.paid ? " AND paid = 1" : ""}${filters?.crashed ? " AND crashed = 1" : ""}`;
  const group = by ?? "''";
  const result = await database
    .prepare(
      `SELECT g, SUM(s) AS players, COUNT(*) AS behind, SUM(1 - e) AS real, MAX(s) AS top,
         MIN(d) AS debug FROM (
         SELECT ${group} AS g, player, MAX(sample) AS s, MIN(${devSql()}) AS d, MAX(${devSql()}) AS e
         FROM player_days WHERE day >= ?1 AND day <= ?2${where.sql}${flags} GROUP BY g, player)
       GROUP BY g ORDER BY g`
    )
    .bind(query.from, query.to, ...where.values)
    .all<UniqueGroup>();

  // An ungrouped range with no player still answers one row of zero.
  const groups = result.results;
  if (!by && groups.length === 0) {
    groups.push({ g: "", players: 0, behind: 0, real: 0, top: 0, debug: 0 });
  }

  // Answer each group, hiding a small one.
  return {
    estimated: groups.some(found => found.top > 1),
    rows: groups.map(found => uniqueRowOf(found, by))
  };
}

/** A `players` row as stored. */
type StoredPlayer = {
  first_day: string;
  last_month: string;
  version: string;
  platform: PlayerRow["platform"];
  country: string;
};

/** A range of one day as the query returns it. */
type StoredRange = IdRange & { day: string; open: number };

/** A `player_days` or `player_calendar` row as stored. */
type StoredDay = { day: string; version: string; crashed: number; paid: number };

/**
 * The two statements that read a player's calendar: the id's `player_calendar` rows on the 33 days
 * a statement reads (`keptDays`, one key seek each), and the `calendar` cursor, the day of the
 * first retention run of a server that writes the calendar.
 *
 * @param database - The game database.
 * @param id - The exact player id.
 * @param today - Server UTC day.
 * @returns The two statements.
 */
function calendarReads(database: D1Database, id: string, today: string): D1PreparedStatement[] {
  const kept = keptDays(today);
  return [
    database
      .prepare(
        `SELECT day, version, crashed, paid FROM player_calendar WHERE day IN (${kept.map(() => "?").join(", ")}) AND player = ?`
      )
      .bind(...kept, id),
    database.prepare("SELECT value FROM cursors WHERE name = 'calendar'")
  ];
}

/**
 * The statements that read a player: the row, the held days, the id ranges of those days, whether
 * a deletion asked by the game is running for the id (a `forget` row), and the open day (the
 * newest of `days`) with its first id; with `today`, the two statements of its calendar at the end
 * (`calendarReads`).
 *
 * @param database - The game database.
 * @param id - The exact player id.
 * @param today - Server UTC day, when the calendar is read.
 * @returns The five statements, or seven with `today`.
 */
function readStatements(database: D1Database, id: string, today?: string): D1PreparedStatement[] {
  return [
    database.prepare("SELECT 1 AS pending FROM forget WHERE player = ?").bind(id),
    database.prepare("SELECT day, first_id AS first FROM days ORDER BY day DESC LIMIT 1"),
    database
      .prepare(
        "SELECT first_day, last_month, version, platform, country FROM players WHERE player = ?"
      )
      .bind(id),
    // One point lookup by the key (day, player) per held day: `player_days` has no index on player.
    database
      .prepare(
        `SELECT p.day, p.version, p.crashed, p.paid FROM days d
         JOIN player_days p ON p.day = d.day AND p.player = ?1 ORDER BY p.day`
      )
      .bind(id),
    database
      .prepare(
        `SELECT d.day, d.first_id AS "from", COALESCE((SELECT MIN(n.first_id) FROM days n WHERE n.day > d.day),
           (SELECT MAX(id) + 1 FROM packets)) AS "to",
           NOT EXISTS (SELECT 1 FROM days n WHERE n.day > d.day) AS open
         FROM days d WHERE EXISTS (SELECT 1 FROM player_days p WHERE p.day = d.day AND p.player = ?1)
         ORDER BY d.first_id`
      )
      .bind(id),
    ...(today === undefined ? [] : calendarReads(database, id, today))
  ];
}

/** The packet ids of one held day of a player, and whether the day is the newest of `days`. */
type DayRange = IdRange & { day: string; open: boolean };

/** What the read of a player gives. */
type Found = {
  /** The `players` row, absent once a deletion asked by the game took it. */
  player: PlayerRow | undefined;
  /** Whether a `forget` row exists for the id. */
  forgotten: boolean;
  /** The newest day of `days` and its first id, absent without a day. */
  open: { day: string; first: number } | undefined;
  days: PlayerDay[];
  /** The played days (`calendarCells`); empty when the read was not given `today`. */
  calendar: PlayerDay[];
  ranges: DayRange[];
};

/**
 * A stored row as a cell.
 *
 * @param stored - The `player_days` or `player_calendar` row.
 * @returns The cell.
 */
function dayOfRow(stored: StoredDay): PlayerDay {
  return {
    day: stored.day,
    version: stored.version,
    crashed: stored.crashed === 1,
    paid: stored.paid === 1
  };
}

/**
 * The calendar of a player: every `player_calendar` row read, and the held days stored before the
 * calendar was kept (those up to the `calendar` cursor, or every one while the cursor row is
 * absent), one cell a day with the flags OR-ed and the version of the calendar row when there is
 * one, sorted by day.
 *
 * @param days - The held days.
 * @param rows - The `player_calendar` rows read.
 * @param since - The value of the `calendar` cursor, if the row exists.
 * @returns The cells.
 */
function calendarCells(
  days: readonly PlayerDay[],
  rows: readonly StoredDay[],
  since: string | undefined
): PlayerDay[] {
  // The held days stored before the calendar was kept.
  const cells = new Map<string, PlayerDay>();
  for (const held of days) {
    if (since === undefined || held.day <= since) cells.set(held.day, held);
  }

  // The played days, OR-ed onto the held day of the same date, sorted by day.
  for (const played of rows.map(row => dayOfRow(row))) {
    const held = cells.get(played.day);
    cells.set(played.day, {
      ...played,
      crashed: played.crashed || (held?.crashed ?? false),
      paid: played.paid || (held?.paid ?? false)
    });
  }
  return [...cells.values()].toSorted((left, right) => left.day.localeCompare(right.day));
}

/**
 * The id ranges of the held days, each with a boolean `open`, and those with no id dropped. The
 * newest day stays even with no packet read in it (its range is at least one id wide): its
 * `player_days` row is deleted in the last batch, and a packet that lands before then goes with it.
 *
 * @param stored - The ranges as the query returns them.
 * @returns The ranges with at least one id.
 */
function heldRanges(stored: readonly StoredRange[]): DayRange[] {
  return stored
    .map(({ open, ...range }) => ({
      ...range,
      to: open === 1 ? Math.max(range.to ?? 0, range.from + 1) : range.to,
      open: open === 1
    }))
    .filter(range => range.to > range.from);
}

/**
 * The player row, the held days and the id ranges of those days, with `today` also the calendar,
 * or `undefined` for an id with neither a `players` row nor a `forget` row.
 *
 * @param database - The game database.
 * @param id - The exact player id.
 * @param today - Server UTC day, when the calendar is read.
 * @returns What is held.
 */
async function foundOf(
  database: D1Database,
  id: string,
  today?: string
): Promise<Found | undefined> {
  // Read the row, the held days, their ranges and the calendar in one batch.
  const [pending, newest, players, days, ranges, calendar, since] = await database.batch(
    readStatements(database, id, today)
  );
  const [row] = rowsOf<StoredPlayer>(players);
  const forgotten = rowsOf(pending).length > 0;

  // An id with neither a row nor a deletion running is unknown.
  if (!row && !forgotten) return;

  // Shape what is held.
  const held = rowsOf<StoredDay>(days).map(stored => dayOfRow(stored));
  const cursor = rowsOf<{ value: string }>(since)[0]?.value;
  return {
    player: row && {
      firstDay: row.first_day,
      lastMonth: row.last_month,
      version: row.version,
      platform: row.platform,
      country: row.country
    },
    forgotten,
    open: rowsOf<{ day: string; first: number }>(newest)[0],
    days: held,
    calendar: calendar ? calendarCells(held, rowsOf<StoredDay>(calendar), cursor) : [],
    ranges: heldRanges(rowsOf<StoredRange>(ranges))
  };
}

/**
 * What `players.get`, `players.export` and `players.history` may show: the row and its read, or
 * `undefined` for an id with no `players` row or with a deletion asked by the game running (also
 * when a late packet has made its `players` row again, delta spec A3).
 *
 * @param found - What is held.
 * @returns The row and what is held.
 */
function shown(found: Found | undefined): (Found & { player: PlayerRow }) | undefined {
  if (!found?.player || found.forgotten) return;
  return { ...found, player: found.player };
}

/**
 * `players.get`: the row, the held days and the calendar of the played days, or `undefined` for an
 * id with no `players` row or a `forget` row. The calendar is read in the same batch as the rest.
 *
 * @param database - The game database.
 * @param id - The exact player id.
 * @param today - Server UTC day: the calendar is read on the 33 days of `keptDays(today)`.
 * @returns The player.
 * @example
 * await getPlayer(database, "Qm3x0c1bq7yJfT2aV9dKzA", "2026-12-13"); // { firstDay: "2026-11-02", lastMonth: "2026-12", …, days: [ … ], calendar: [ … ] }
 */
export async function getPlayer(
  database: D1Database,
  id: string,
  today: string
): Promise<PlayerView | undefined> {
  const found = shown(await foundOf(database, id, today));
  return found ? { ...found.player, days: found.days, calendar: found.calendar } : undefined;
}

/**
 * The newest part of the id ranges one call walks: below the cursor (or from the top of the last
 * range) down, at most `playerCallIds` ids, newest first, and the cursor of the next call, the
 * first id it does not read.
 *
 * @param ranges - The id ranges of the held days, by ascending `from`.
 * @param cursor - The first id not to read, a checked id, if any.
 * @returns The ranges of this call and the next cursor, if any.
 */
function walkDown<Range extends IdRange>(
  ranges: readonly Range[],
  cursor: number | undefined
): { ranges: Range[]; next?: number } {
  // Cut the ranges at the cursor: this call reads the ids below it.
  const below = cursor ?? Number.POSITIVE_INFINITY;
  const behind = ranges
    .map(range => ({ ...range, to: Math.min(range.to, below) }))
    .filter(range => range.to > range.from);
  const last = behind.at(-1);
  if (!last) return { ranges: [] };

  // Walk down at most `playerCallIds` ids from the top, the newest range first.
  const start = last.to - playerCallIds;
  const walked = behind
    .filter(range => range.to > start)
    .map(range => ({ ...range, from: Math.max(range.from, start) }))
    .toReversed();

  // The next call starts where this one stopped, when a range reaches below the window.
  const rest = behind.findLast(range => range.from < start);
  if (!rest) return { ranges: walked };
  return { ranges: walked, next: Math.min(rest.to, start) };
}

/**
 * The part of the id ranges one call walks, and where the next call starts. Oldest first (the
 * export and the delete): from the cursor (or the first range) on, at most `playerCallIds` ids;
 * the cursor is the first id to read. Newest first (the history): from below the cursor (or the
 * top) down, at most `playerCallIds` ids, the ranges newest first; the cursor is the first id not
 * to read. `undefined` for a cursor that is not an id.
 *
 * @param ranges - The id ranges of the held days, in order.
 * @param cursor - The cursor as given.
 * @param order - Which end the walk starts from; `"oldest"` when left out.
 * @returns The ranges of this call and the next start, if any.
 * @example
 * walkOf([{ from: 1, to: 10 }, { from: 60_000, to: 60_010 }]); // { ranges: [{ from: 1, to: 10 }], next: 60_000 }
 * walkOf([{ from: 1, to: 10 }, { from: 60_000, to: 60_010 }], undefined, "newest"); // { ranges: [{ from: 60_000, to: 60_010 }], next: 10 }
 */
export function walkOf<Range extends IdRange>(
  ranges: readonly Range[],
  cursor?: string,
  order: "oldest" | "newest" = "oldest"
): { ranges: Range[]; next?: number } | undefined {
  // A cursor that is not a row id is refused; the newest-first walk has its own function.
  if (cursor !== undefined && !rowIdPattern.test(cursor)) return;
  if (order === "newest")
    return walkDown(ranges, cursor === undefined ? undefined : Number(cursor));

  // Cut the ranges at the cursor: this call reads the ids from it on.
  const after = cursor === undefined ? 0 : Number(cursor);
  const ahead = ranges
    .map(range => ({ ...range, from: Math.max(range.from, after) }))
    .filter(range => range.to > range.from);
  const first = ahead[0];
  if (!first) return { ranges: [] };

  // Walk up at most `playerCallIds` ids from the first id left, the oldest range first.
  const end = first.from + playerCallIds;
  const walked = ahead
    .filter(range => range.from < end)
    .map(range => ({ ...range, to: Math.min(range.to, end) }));

  // The next call starts where this one stopped, when a range reaches past the window.
  const next = ahead.find(range => range.to > end);
  if (!next) return { ranges: walked };
  return { ranges: walked, next: Math.max(next.from, end) };
}

/**
 * The issue pairs of a player: one scan of `issue_players` (no index on `player`; its size is
 * bounded by 1 000 pairs a raw fingerprint, spec 04).
 *
 * @param database - The game database.
 * @param id - The exact player id.
 * @returns The statement.
 */
function pairsStatement(database: D1Database, id: string): D1PreparedStatement {
  return database
    .prepare("SELECT raw, month FROM issue_players WHERE player = ? ORDER BY raw")
    .bind(id);
}

/**
 * `players.export`: one call of what is held of a player: the row, the held days, the calendar
 * of the played days (on every call), the packets of this call's id ranges with the `player` block
 * kept, and on the last call the issue pairs (delta spec F). `undefined` without a `players` row;
 * `"bad-cursor"` for a cursor that is not an id.
 *
 * @param database - The game database.
 * @param id - The exact player id.
 * @param today - Server UTC day: the calendar is read on the 33 days of `keptDays(today)`.
 * @param cursor - Where this call starts.
 * @returns The part.
 * @example
 * await exportPlayer(database, "Qm3x0c1bq7yJfT2aV9dKzA", "2026-12-13"); // { player, days, calendar, packets: [ … ], issues: [], more: true, cursor: "50005" }
 */
export async function exportPlayer(
  database: D1Database,
  id: string,
  today: string,
  cursor?: string
): Promise<PlayerExport | "bad-cursor" | undefined> {
  // What is held, and the id ranges of this call.
  const found = shown(await foundOf(database, id, today));
  if (!found) return;
  const walk = walkOf(found.ranges, cursor);
  if (!walk) return "bad-cursor";

  // Read the packets of the ranges and, on the last call, the issue pairs.
  const last = walk.next === undefined;
  const statements = walk.ranges.map(range => playerPackets(database, id, range));
  const results = await database.batch([
    ...statements,
    ...(last ? [pairsStatement(database, id)] : [])
  ]);
  const packets = results.slice(0, statements.length).flatMap(result => packetsOf(result, id));
  const issues = last ? rowsOf<IssuePair>(results.at(-1)) : [];

  // Answer with the part, and the cursor while ranges are left.
  const part = {
    player: found.player,
    days: found.days,
    calendar: found.calendar,
    packets,
    issues
  };
  return last ? { ...part, more: false } : { ...part, more: true, cursor: String(walk.next) };
}

/**
 * `players.history`: one call of the held packets of a player, newest first, without the `player`
 * block: the id ranges of this call walked down from the cursor, at most `searchPagePackets`
 * packets over all of them. Two batches after the read of what is held: the columns of the packets
 * of the ranges (no body), then the bodies of the newest `searchPagePackets` of them by id, so no
 * more than `searchPagePackets` bodies leave D1. A call that reaches the bound stops at its last
 * packet, and the next call goes on below it. `undefined` for an id with no `players` row or a
 * `forget` row (as `getPlayer`); `"bad-cursor"` for a cursor that is not an id. A `forget` row
 * written after the read of what is held gives no packet.
 *
 * @param database - The game database.
 * @param id - The exact player id.
 * @param cursor - The first id this call does not read.
 * @returns The part.
 * @example
 * await historyPlayer(database, "Qm3x0c1bq7yJfT2aV9dKzA"); // { range: { from: "2026-11-11", to: "2026-12-12" }, packets: [ … ], more: true, cursor: "50001" }
 */
export async function historyPlayer(
  database: D1Database,
  id: string,
  cursor?: string
): Promise<PlayerTrail | "bad-cursor" | undefined> {
  // What `players.get` would show, and the ranges of this call.
  const found = shown(await foundOf(database, id));
  if (!found) return;
  const walk = walkOf(found.ranges, cursor, "newest");
  if (!walk) return "bad-cursor";
  const first = found.days[0];
  const last = found.days.at(-1);
  const span = first && last ? { from: first.day, to: last.day } : none;
  if (walk.ranges.length === 0) return { range: span, packets: [], more: false };

  // One batch of columns over the ranges, newest first; the packet bound counts over all of them.
  const statements = walk.ranges.map(range =>
    playerPackets(database, id, range, { limit: searchPagePackets })
  );
  const rows = newestRows(await database.batch(statements), searchPagePackets);

  // One batch of the bodies of exactly those packets.
  const bodies = packetBodies(
    database,
    id,
    rows.map(row => row.id)
  );
  const packets = heldPackets(rows, bodies.length === 0 ? [] : await database.batch(bodies));

  // Stop at the last packet when the bound was reached, else where the walk stopped.
  const stop = rows.length === searchPagePackets ? rows.at(-1)?.id : walk.next;
  const more = stop !== undefined && found.ranges.some(range => range.from < stop);
  return more
    ? { range: span, packets, more, cursor: String(stop) }
    : { range: span, packets, more };
}

/** What one statement of a delete call removes, for the counts of the answer. */
type Kind = "packets" | "quarantine" | "days" | "player" | "pairs" | "forget" | "calendar";

/**
 * The statements of a delete call, each with what it removes: for each walked range the packets
 * (the newest row of the table emptied, the rest deleted; the open day without an upper bound on the
 * last call) and, when the range reaches the end of its day, that day's `player_days` row; on the
 * last call also the quarantine rows that hold the id, the `player_days` rows of the days with no
 * packet range, the `players` row and the issue pairs.
 *
 * @param database - The game database.
 * @param id - The exact player id.
 * @param found - What is held.
 * @param walk - The ranges of this call and whether it is the last.
 * @param walk.ranges - The ranges this call walks.
 * @param walk.last - Whether no range is left after this call.
 * @returns The statements.
 */
function deleteSteps(
  database: D1Database,
  id: string,
  found: Found,
  walk: { ranges: readonly DayRange[]; last: boolean }
): { kind: Kind; statement: D1PreparedStatement }[] {
  const dropDay = (day: string) =>
    database.prepare("DELETE FROM player_days WHERE day = ? AND player = ?").bind(day, id);
  const steps: { kind: Kind; statement: D1PreparedStatement }[] = [];
  let openWalked = false;
  for (const range of walk.ranges) {
    const whole = found.ranges.find(held => held.day === range.day);
    const reaches = whole !== undefined && range.to === whole.to;
    const open = walk.last && range.open && reaches;
    openWalked ||= open;
    const { empty, drop } = dropPlayer(database, id, open ? { from: range.from } : range);
    steps.push(
      { kind: "packets", statement: empty },
      { kind: "packets", statement: drop },
      ...(reaches && !open ? [{ kind: "days" as const, statement: dropDay(range.day) }] : [])
    );
  }
  if (!walk.last) return steps;
  return [...steps, ...lastSteps(database, id, found, openWalked)];
}

/**
 * The statements only the last delete call runs. The open day (the newest of `days`) keeps the
 * rule of delta spec A3 whether or not the player had a row on it: its packets of the id with no
 * upper bound, in the batch that deletes the `player_days` rows of that day and of any later day
 * (a newer day may open between the reads and the batch). Then the quarantine rows that hold the
 * id, the `player_days` rows of the older days with no packet range, the `players` row and the
 * issue pairs.
 *
 * @param database - The game database.
 * @param id - The exact player id.
 * @param found - What is held.
 * @param openWalked - Whether the walk already deleted the open day without an upper bound.
 * @returns The statements.
 */
function lastSteps(
  database: D1Database,
  id: string,
  found: Found,
  openWalked: boolean
): { kind: Kind; statement: D1PreparedStatement }[] {
  const steps: { kind: Kind; statement: D1PreparedStatement }[] = [];
  const open = found.open;

  // The open day: its packets of the id with no upper bound, then its `player_days` rows and later.
  if (open && !openWalked) {
    const { empty, drop } = dropPlayer(database, id, { from: open.first });
    steps.push({ kind: "packets", statement: empty }, { kind: "packets", statement: drop });
  }
  if (open) {
    steps.push({
      kind: "days",
      statement: database
        .prepare("DELETE FROM player_days WHERE day >= ? AND player = ?")
        .bind(open.day, id)
    });
  }

  // The older days the player has a row for but no packet range.
  const ranged = new Set(found.ranges.map(range => range.day));
  const older = found.days.filter(held => !ranged.has(held.day) && held.day < (open?.day ?? ""));

  // Then the quarantine rows, the older days, and the rest: the `players` row and the issue pairs.
  return [
    ...steps,
    {
      kind: "quarantine",
      statement: database.prepare("DELETE FROM quarantine WHERE instr(body, ?) > 0").bind(id)
    },
    ...older.map(held => ({
      kind: "days" as const,
      statement: database
        .prepare("DELETE FROM player_days WHERE day = ? AND player = ?")
        .bind(held.day, id)
    })),
    {
      kind: "player",
      statement: database.prepare("DELETE FROM players WHERE player = ?").bind(id)
    },
    {
      kind: "pairs",
      statement: database.prepare("DELETE FROM issue_players WHERE player = ?").bind(id)
    }
  ];
}

/**
 * Whether the rows a step removes are counted in the answer: not the issue pairs, the calendar rows
 * or the `forget` row.
 *
 * @param kind - What the step removes.
 * @returns True for a kind with a count.
 */
function isCounted(kind: Kind): kind is Exclude<Kind, "pairs" | "forget" | "calendar"> {
  return kind !== "pairs" && kind !== "forget" && kind !== "calendar";
}

/**
 * The rows a delete call removed, by kind; the issue pairs, the calendar rows and the `forget` row
 * are not counted.
 *
 * @param steps - The statements, each with what it removes.
 * @param results - Their results, in order.
 * @returns The counts of the answer.
 */
function deletedBy(
  steps: readonly { kind: Kind; statement: D1PreparedStatement }[],
  results: readonly D1Result[]
): PlayerDeletion["deleted"] {
  const deleted = { packets: 0, quarantine: 0, days: 0, player: 0 };
  for (const [index, step] of steps.entries()) {
    if (isCounted(step.kind)) deleted[step.kind] += results[index]?.meta.changes ?? 0;
  }
  return deleted;
}

/**
 * `players.delete`: one batch a call over the same id ranges as `exportPlayer`. A day's
 * `player_days` row goes in the batch that deletes the last of its packets (the open day, the
 * newest of `days`, on the last call without an upper bound: a packet that commits after the call's
 * reads goes with the row). The last call also deletes the quarantine rows that hold the id, the
 * `players` row, the issue pairs and the id's `player_calendar` rows (`calendarDrops`, not counted
 * in `deleted`). The newest packet row of the table is emptied, not deleted
 * (delta spec A3). Aggregated metrics stay. The rows the batch wrote are added to `deletes.rows` of
 * the day; the allowance of the sweep does not hold an admin act back. An id exists when it has a
 * `players` row or a `forget` row; a `forget` row is never deleted here, and for a game that keeps
 * packets longer than `player_days` (`hotDays` above 32) the last call inserts one (not counted in
 * `deletes.requests`), so the sweep removes what this walk cannot prove gone. `undefined` for an
 * unknown id; `"bad-cursor"` for a cursor that is not an id.
 *
 * @param database - The game database.
 * @param id - The exact player id.
 * @param today - Server UTC day, for `deletes.rows`.
 * @param cursor - Where this call starts.
 * @param hotDays - The project's `hotDays`.
 * @returns What this call deleted.
 * @example
 * await deletePlayer(database, "Qm3x0c1bq7yJfT2aV9dKzA", "2026-12-05"); // { deleted: { packets: 41, quarantine: 0, days: 3, player: 1 }, more: false }
 */
export async function deletePlayer(
  database: D1Database,
  id: string,
  today: string,
  cursor?: string,
  hotDays = 0
): Promise<PlayerDeletion | "bad-cursor" | undefined> {
  // Find what is held and the ranges of this call.
  const found = await foundOf(database, id);
  if (!found) return;
  const walk = walkOf(found.ranges, cursor);
  if (!walk) return "bad-cursor";

  // Plan the statements: the last call also deletes the id's calendar rows, and a game that keeps
  // packets longer than `player_days` leaves a `forget` row.
  const last = walk.next === undefined;
  const steps = deleteSteps(database, id, found, { ranges: walk.ranges, last });
  if (last) {
    for (const drop of calendarDrops([id], today)) {
      steps.push({ kind: "calendar", statement: database.prepare(drop.sql).bind(...drop.values) });
    }
  }
  if (last && hotDays > playerDaysKept) {
    steps.push({
      kind: "forget",
      statement: database
        .prepare("INSERT OR IGNORE INTO forget (player, day, pass) VALUES (?, ?, 0)")
        .bind(id, today)
    });
  }

  // Run them in one batch and add the rows written to the day's `deletes.rows`.
  const results = await database.batch(steps.map(step => step.statement));
  const written = results.reduce((sum, result) => sum + result.meta.rows_written, 0);
  if (written > 0) await addDeleteRows(database, today, written).run();

  // Tell what was deleted, and where the next call starts.
  const deleted = deletedBy(steps, results);
  if (walk.next === undefined) return { deleted, more: false };
  return { deleted, more: true, cursor: String(walk.next) };
}

/**
 * Builds the players module that `api-root.ts` gives the read API.
 *
 * @returns The module.
 */
export function createPlayersApi(): PlayersModule {
  return {
    isTooLong,
    uniqueRows: uniqueRowsOf,
    unique: uniquePlayers,
    get: getPlayer,
    export: exportPlayer,
    history: historyPlayer,
    delete: deletePlayer
  };
}
