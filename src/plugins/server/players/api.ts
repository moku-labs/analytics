/**
 * @file The players module (spec 04; build stages 2, 4, 5 and 6): the rows of one player reached by
 * the exact id, and the unique players of a range. No function lists players. The packets of a
 * player are read and deleted through the `store` seam, inside the id ranges of the days the player
 * has a `player_days` row for, `playerCallIds` ids a call.
 */

import { rowsOf } from "../projects/api";
import { whereOf } from "../read/cells";
import { isSmall, none } from "../read/suppress";
import { addDeleteRows } from "../retention/api";
import { dropPlayer, type IdRange, packetsOf, playerCallIds, playerPackets } from "../store/api";
import type {
  IssuePair,
  PlayerDay,
  PlayerDeletion,
  PlayerExport,
  PlayerRow,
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

/** One group of `players.unique` as the query returns it. */
type UniqueGroup = { g: string; players: number; behind: number; top: number };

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
 * `players.unique` from `player_days` at query time: each player once over the range (the largest
 * `sample` of the player, so a sampled player counts as the players it stands for), by `platform`,
 * by `country` or as one row; a group of fewer than 5 players is `null` with `"few"`.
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
  const where = whereOf(filters, uniquePlaces, 3);
  const flags = `${filters?.paid ? " AND paid = 1" : ""}${filters?.crashed ? " AND crashed = 1" : ""}`;
  const group = by ?? "''";
  const result = await database
    .prepare(
      `SELECT g, SUM(s) AS players, COUNT(*) AS behind, MAX(s) AS top FROM (
         SELECT ${group} AS g, player, MAX(sample) AS s FROM player_days
         WHERE day >= ?1 AND day <= ?2${where.sql}${flags} GROUP BY g, player)
       GROUP BY g ORDER BY g`
    )
    .bind(query.from, query.to, ...where.values)
    .all<UniqueGroup>();
  const groups = result.results;
  if (!by && groups.length === 0) groups.push({ g: "", players: 0, behind: 0, top: 0 });
  return {
    estimated: groups.some(found => found.top > 1),
    rows: groups.map(found => {
      const few = isSmall(found.behind);
      const value = {
        players: few ? none : found.players,
        playersWhy: few ? ("few" as const) : none
      };
      if (by === "platform") return { platform: found.g as PlayerRow["platform"], ...value };
      if (by === "country") return { country: found.g, ...value };
      return value;
    })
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

/** A `player_days` row as stored. */
type StoredDay = { day: string; version: string; crashed: number; paid: number };

/**
 * The statements that read a player: the row, the held days, the id ranges of those days.
 *
 * @param database - The game database.
 * @param id - The exact player id.
 * @returns The three statements.
 */
function readStatements(database: D1Database, id: string): D1PreparedStatement[] {
  return [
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
      .bind(id)
  ];
}

/** The packet ids of one held day of a player, and whether the day is the newest of `days`. */
type DayRange = IdRange & { day: string; open: boolean };

/** What the read of a player gives. */
type Found = { player: PlayerRow; days: PlayerDay[]; ranges: DayRange[] };

/**
 * The player row, the held days and the id ranges of those days, or `undefined` without a
 * `players` row.
 *
 * @param database - The game database.
 * @param id - The exact player id.
 * @returns What is held.
 */
async function foundOf(database: D1Database, id: string): Promise<Found | undefined> {
  const [players, days, ranges] = await database.batch(readStatements(database, id));
  const [row] = rowsOf<StoredPlayer>(players);
  if (!row) return;
  return {
    player: {
      firstDay: row.first_day,
      lastMonth: row.last_month,
      version: row.version,
      platform: row.platform,
      country: row.country
    },
    days: rowsOf<StoredDay>(days).map(day => ({
      day: day.day,
      version: day.version,
      crashed: day.crashed === 1,
      paid: day.paid === 1
    })),
    ranges: rowsOf<StoredRange>(ranges)
      // The newest day stays even with no packet read in it (its range is at least one id wide): its
      // `player_days` row is deleted in the last batch, and a packet that lands before then goes
      // with it.
      .map(({ open, ...range }) => ({
        ...range,
        to: open === 1 ? Math.max(range.to ?? 0, range.from + 1) : range.to,
        open: open === 1
      }))
      .filter(range => range.to > range.from)
  };
}

/**
 * `players.get`: the row and the held days, or `undefined` for an id with no `players` row.
 *
 * @param database - The game database.
 * @param id - The exact player id.
 * @returns The player.
 * @example
 * await getPlayer(database, "Qm3x0c1bq7yJfT2aV9dKzA"); // { firstDay: "2026-11-02", lastMonth: "2026-12", …, days: [ … ] }
 */
export async function getPlayer(database: D1Database, id: string): Promise<PlayerView | undefined> {
  const found = await foundOf(database, id);
  return found ? { ...found.player, days: found.days } : undefined;
}

/**
 * The part of the id ranges one call walks: from the cursor (or the first range) on, at most
 * `playerCallIds` ids, and where the next call starts. `undefined` for a cursor that is not an id.
 *
 * @param ranges - The id ranges of the held days, in order.
 * @param cursor - The cursor as given.
 * @returns The ranges of this call and the next start, if any.
 * @example
 * walkOf([{ from: 1, to: 10 }, { from: 60_000, to: 60_010 }]); // { ranges: [{ from: 1, to: 10 }], next: 60_000 }
 */
export function walkOf<Range extends IdRange>(
  ranges: readonly Range[],
  cursor?: string
): { ranges: Range[]; next?: number } | undefined {
  if (cursor !== undefined && !/^\d{1,16}$/.test(cursor)) return;
  const after = cursor === undefined ? 0 : Number(cursor);
  const ahead = ranges
    .map(range => ({ ...range, from: Math.max(range.from, after) }))
    .filter(range => range.to > range.from);
  const first = ahead[0];
  if (!first) return { ranges: [] };
  const end = first.from + playerCallIds;
  const walked = ahead
    .filter(range => range.from < end)
    .map(range => ({ ...range, to: Math.min(range.to, end) }));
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
 * `players.export`: one call of what is held of a player: the row, the held days, the packets of
 * this call's id ranges with the `player` block kept, and on the last call the issue pairs (delta
 * spec F). `undefined` without a `players` row; `"bad-cursor"` for a cursor that is not an id.
 *
 * @param database - The game database.
 * @param id - The exact player id.
 * @param cursor - Where this call starts.
 * @returns The part.
 * @example
 * await exportPlayer(database, "Qm3x0c1bq7yJfT2aV9dKzA"); // { player, days, packets: [ … ], issues: [], more: true, cursor: "50005" }
 */
export async function exportPlayer(
  database: D1Database,
  id: string,
  cursor?: string
): Promise<PlayerExport | "bad-cursor" | undefined> {
  const found = await foundOf(database, id);
  if (!found) return;
  const walk = walkOf(found.ranges, cursor);
  if (!walk) return "bad-cursor";
  const last = walk.next === undefined;
  const statements = walk.ranges.map(range => playerPackets(database, id, range));
  const results = await database.batch([
    ...statements,
    ...(last ? [pairsStatement(database, id)] : [])
  ]);
  const packets = results.slice(0, statements.length).flatMap(result => packetsOf(result, id));
  const issues = last ? rowsOf<IssuePair>(results.at(-1)) : [];
  const part = { player: found.player, days: found.days, packets, issues };
  return last ? { ...part, more: false } : { ...part, more: true, cursor: String(walk.next) };
}

/** What one statement of a delete call removes, for the counts of the answer. */
type Kind = "packets" | "quarantine" | "days" | "player" | "pairs";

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
  for (const range of walk.ranges) {
    const whole = found.ranges.find(held => held.day === range.day);
    const reaches = whole !== undefined && range.to === whole.to;
    const open = walk.last && range.open && reaches;
    const { empty, drop } = dropPlayer(database, id, open ? { from: range.from } : range);
    steps.push(
      { kind: "packets", statement: empty },
      { kind: "packets", statement: drop },
      ...(reaches ? [{ kind: "days" as const, statement: dropDay(range.day) }] : [])
    );
  }
  if (!walk.last) return steps;
  const ranged = new Set(found.ranges.map(range => range.day));
  return [
    ...steps,
    {
      kind: "quarantine",
      statement: database.prepare("DELETE FROM quarantine WHERE instr(body, ?) > 0").bind(id)
    },
    ...found.days
      .filter(held => !ranged.has(held.day))
      .map(held => ({ kind: "days" as const, statement: dropDay(held.day) })),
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
 * `players.delete`: one batch a call over the same id ranges as `exportPlayer`. A day's
 * `player_days` row goes in the batch that deletes the last of its packets (the open day, the
 * newest of `days`, on the last call without an upper bound: a packet that commits after the call's
 * reads goes with the row). The last call also deletes the quarantine rows that hold the id, the
 * `players` row and the issue pairs. The newest packet row of the table is emptied, not deleted
 * (delta spec A3). Aggregated metrics stay. The rows the batch wrote are added to `deletes.rows` of
 * the day. `undefined` without a `players` row; `"bad-cursor"` for a cursor that is not an id.
 *
 * @param database - The game database.
 * @param id - The exact player id.
 * @param today - Server UTC day, for `deletes.rows`.
 * @param cursor - Where this call starts.
 * @returns What this call deleted.
 * @example
 * await deletePlayer(database, "Qm3x0c1bq7yJfT2aV9dKzA", "2026-12-05"); // { deleted: { packets: 41, quarantine: 0, days: 3, player: 1 }, more: false }
 */
export async function deletePlayer(
  database: D1Database,
  id: string,
  today: string,
  cursor?: string
): Promise<PlayerDeletion | "bad-cursor" | undefined> {
  const found = await foundOf(database, id);
  if (!found) return;
  const walk = walkOf(found.ranges, cursor);
  if (!walk) return "bad-cursor";
  const steps = deleteSteps(database, id, found, {
    ranges: walk.ranges,
    last: walk.next === undefined
  });
  const results = await database.batch(steps.map(step => step.statement));
  const written = results.reduce((sum, result) => sum + result.meta.rows_written, 0);
  if (written > 0) await addDeleteRows(database, today, written).run();
  const deleted = { packets: 0, quarantine: 0, days: 0, player: 0 };
  for (const [index, step] of steps.entries()) {
    if (step.kind !== "pairs") deleted[step.kind] += results[index]?.meta.changes ?? 0;
  }
  if (walk.next === undefined) return { deleted, more: false };
  return { deleted, more: true, cursor: String(walk.next) };
}
