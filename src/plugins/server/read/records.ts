/**
 * @file The `records` group of the read API (build stage 6): records of level warn and above from
 * the held packets, through the `store` seam, and one whole packet by its own id. A packet comes
 * without its `player` block unless the call named that very id (`player` filter, body only), and
 * with `receivedAt`; a records row also carries the time of its record (delta T4).
 */
import type { PacketRecord, Severity } from "../../../protocol";
import { rowsOf, whereOf } from "../sql";
import { type IdRange, readPacket, searchPackets, searchPagePackets } from "../store";
import { none } from "../suppress";
import type { Page, ReadResult, StoredPacket } from "../types";
import { ok, type ReadScope, refused } from "./guard";
import type { PacketInput, RecordRow, RecordsQuery } from "./types";

/** The order of the severities, lowest first. */
const severities: readonly Severity[] = ["debug", "info", "warn", "error", "fatal"];

/** The place filters `records.search` applies to the `packets` columns. */
const placeNames = ["version", "platform", "country", "installWeek"] as const;

/** The number of the first parameter the filters bind: `?1` and `?2` are the packet id window. */
const firstParameter = 3;

/**
 * The packet ids of a range: from the first id of its first held day to the first id past its last
 * day (or past the newest packet). `undefined` when no day of the range is held.
 *
 * @param database - The game database.
 * @param query - The query.
 * @returns The ids.
 */
async function idsOf(database: D1Database, query: RecordsQuery): Promise<IdRange | undefined> {
  const [bounds] = rowsOf<{ low: number | null; high: number | null }>(
    await database
      .prepare(
        `SELECT (SELECT MIN(first_id) FROM days WHERE day >= ?1 AND day <= ?2) AS low,
           COALESCE((SELECT MIN(first_id) FROM days WHERE day > ?2), (SELECT MAX(id) + 1 FROM packets)) AS high`
      )
      .bind(query.range.from, query.range.to)
      .all<{ low: number | null; high: number | null }>()
  );
  if (!bounds || bounds.low === null || bounds.high === null) return;
  return { from: bounds.low, to: bounds.high };
}

/**
 * The top of the window a page reads, from the cursor: an id inside the range, or the range's end.
 * `undefined` for a cursor that is not one.
 *
 * @param cursor - The cursor as given.
 * @param ids - The ids of the range.
 * @returns The first id past the window.
 */
function topOf(cursor: string | undefined, ids: IdRange): number | undefined {
  if (cursor === undefined) return ids.to;
  if (!/^\d{1,16}$/.test(cursor)) return;
  const top = Number(cursor);
  return top > ids.from && top <= ids.to ? top : undefined;
}

/**
 * The records of one packet that match the query: warn and above (or the `sev` asked), the name
 * and the writer.
 *
 * @param packet - The packet.
 * @param query - The query.
 * @returns The records.
 */
function matchesOf(packet: StoredPacket, query: RecordsQuery): StoredPacket["records"] {
  const lowest = severities.indexOf(query.sev ?? "warn");
  return packet.records.filter(
    record =>
      severities.indexOf(record.sev) >= lowest &&
      (query.name === undefined || record.name === query.name) &&
      (query.by === undefined || record.by === query.by)
  );
}

/**
 * The packet's `held`: the seconds it waited on the phone before it was sent, when its stored body
 * has one (a client of 0.0.6 or later). The type says `number`, but the body is stored JSON, so the
 * value is checked at run time: a body that holds anything else, a negative number or one that is
 * not finite counts as having none.
 *
 * @param packet - The stored packet.
 * @returns The seconds, or `null`.
 */
function heldOf(packet: StoredPacket): number | null {
  const { held } = packet;
  return typeof held === "number" && Number.isFinite(held) && held >= 0 ? held : none;
}

/**
 * The time fields of a `records.search` row (delta T4): the packet's received time, `sentAfter`
 * and `held`, and the record's server time worked out from them. Without `held` the wait on the
 * phone is not known, so `at` leaves it out and is approximate. A `players.history` row carries the
 * same fields.
 *
 * @param packet - The stored packet.
 * @param record - One of its records.
 * @returns The fields.
 * @example
 * timeOf({ ...stored, receivedAt: 1_765_000_100_000, sentAfter: 100, held: 30 }, { ...record, t: 8 }); // { receivedAt: 1_765_000_100_000, sentAfter: 100, held: 30, at: 1_764_999_978_000, atExact: true }
 */
export function timeOf(
  packet: StoredPacket,
  record: PacketRecord
): Pick<RecordRow, "receivedAt" | "sentAfter" | "held" | "at" | "atExact"> {
  const held = heldOf(packet);
  const waited = Math.round((held ?? 0) * 1000);
  const before = Math.round((packet.sentAfter - record.t) * 1000);
  return {
    receivedAt: packet.receivedAt,
    sentAfter: packet.sentAfter,
    held,
    at: packet.receivedAt - waited - before,
    atExact: held !== none
  };
}

/**
 * `records.search`: one page of the records of a range, newest packet first. A page scans one
 * window of at most `searchPagePackets` packet ids; `more` and `cursor` (the first id past the next
 * window) while ids of the range are left. `400` `bad-input` for a cursor of another range. Each
 * row carries the time of its record (`timeOf`).
 *
 * @param query - The checked query.
 * @param scope - The game database.
 * @returns The page.
 * @example
 * await searchRecords({ project: "mm7k2", range, sev: "error" }, scope); // { ok: true, value: { rows: [ … ], more: false } }
 */
export async function searchRecords(
  query: RecordsQuery,
  scope: ReadScope
): Promise<ReadResult<Page<RecordRow>>> {
  // Find the window of packet ids to scan: the held days of the range, below the cursor.
  const { database } = scope;
  const ids = await idsOf(database, query);
  if (!ids)
    return query.cursor === undefined ? ok({ rows: [], more: false }) : refused(400, "bad-input");
  const top = topOf(query.cursor, ids);
  if (top === undefined) return refused(400, "bad-input");
  const from = Math.max(ids.from, top - searchPagePackets);

  // Build the packet filters: the place filters, then the device as the next parameter.
  const where = whereOf(query.filters, placeNames, firstParameter);
  const deviceParameter = firstParameter + where.values.length;
  const deviceSql = query.device === undefined ? "" : ` AND device = ?${deviceParameter}`;
  const values = query.device === undefined ? where.values : [...where.values, query.device];

  // Read the window and keep the records that match.
  const found = await searchPackets(
    database,
    { from, to: top },
    where.sql + deviceSql,
    values,
    query.player
  );
  const rows: RecordRow[] = [];
  for (const { packet, ...columns } of found) {
    for (const record of matchesOf(packet, query)) {
      rows.push({ ...columns, packet: packet.packet, ...timeOf(packet, record), record });
    }
  }

  // Answer with the cursor of the next window while ids of the range are left.
  return ok(from > ids.from ? { rows, more: true, cursor: String(from) } : { rows, more: false });
}

/**
 * `records.session`: the whole stored packet by its own id, without `player`; `404` when it is
 * gone.
 *
 * @param input - The project and the packet id.
 * @param scope - The game database.
 * @returns The packet.
 * @example
 * await readSession({ project: "mm7k2", packet: "p-7f3a" }, scope); // { ok: true, value: { packet: "p-7f3a", … } }
 */
export async function readSession(
  input: PacketInput,
  scope: ReadScope
): Promise<ReadResult<StoredPacket>> {
  const packet = await readPacket(scope.database, input.packet);
  return packet ? ok(packet) : refused(404, "not-found");
}
