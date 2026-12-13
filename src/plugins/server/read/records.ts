/**
 * @file The `records` group of the read API (build stage 6): records of level warn and above from
 * the held packets, through the `store` seam, and one whole packet by its own id. A packet comes
 * without its `player` block unless the call named that very id (`player` filter, body only), and
 * with `receivedAt`; a records row also carries the build and the commit of its packet (read from
 * the stored body), the time of its record (delta T4), the place of its record in the packet and
 * the id of the issue its record was counted in. `records.get` answers one row by that address.
 */
import {
  type ErrorEntry,
  isCommit,
  limits,
  type PacketRecord,
  type Severity
} from "../../../protocol";
import { entryKeyOf, errorKeyOf } from "../../../protocol/facts";
import { isRecord, ownValue } from "../../../protocol/read";
import { recordAt } from "../player-calendar";
import { rowsOf, whereOf } from "../sql";
import {
  type Found,
  findPacket,
  type IdRange,
  readPacket,
  searchPackets,
  searchPagePackets
} from "../store";
import { none } from "../suppress";
import type { IssueLinks, Page, ReadResult, StoredPacket } from "../types";
import { ok, type ReadScope, refused } from "./guard";
import type { PacketInput, RecordInput, RecordRow, RecordsQuery, RecordView } from "./types";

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
 * Whether a record matches the query: warn and above (or the `sev` asked), the name and the
 * writer.
 *
 * @param record - The record.
 * @param query - The query.
 * @returns Whether it matches.
 */
function isMatch(record: PacketRecord, query: RecordsQuery): boolean {
  return (
    severities.indexOf(record.sev) >= severities.indexOf(query.sev ?? "warn") &&
    (query.name === undefined || record.name === query.name) &&
    (query.by === undefined || record.by === query.by)
  );
}

/** The columns of a packet a records row carries as they are: `Found` without the packet and its `links`. */
type PacketColumns = Omit<Found, "packet" | "links">;

/**
 * The row of one record: the packet's columns, its id, its build and commit, the time of the
 * record, its place in the packet and its issue. The one builder of the rows of `records.search`
 * and `records.get`.
 *
 * @param columns - The packet's columns.
 * @param packet - The packet.
 * @param index - The place of the record in `packet.records`.
 * @param issue - The issue id of the record, or `null`.
 * @returns The row, or `undefined` when the packet has no record there.
 */
function rowOf(
  columns: PacketColumns,
  packet: StoredPacket,
  index: number,
  issue: string | null
): RecordRow | undefined {
  const record = packet.records[index];
  if (record === undefined) return;
  return {
    ...columns,
    packet: packet.packet,
    ...buildOf(packet),
    ...timeOf(packet, record),
    index,
    issue,
    record
  };
}

/**
 * The rows of one packet: one per matching record, in the order of the records, each keeping the
 * place of its record in the stored packet. The `links` of the packet give the issues and never
 * reach a row.
 *
 * @param found - The packet with its columns and links.
 * @param query - The query.
 * @returns The rows.
 */
function rowsOfPacket(found: Found, query: RecordsQuery): RecordRow[] {
  const { packet, links, ...columns } = found;
  const issues = issuesOf(packet, links);
  return packet.records.flatMap((record, index) => {
    if (!isMatch(record, query)) return [];
    const row = rowOf(columns, packet, index, issues[index] ?? none);
    return row ? [row] : [];
  });
}

/**
 * A stored text read back as JSON, or `undefined` when it is not JSON.
 *
 * @param text - The text.
 * @returns The value.
 */
function parsed(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return;
  }
}

/**
 * Whether a value read back from the `errors` column is an error entry the key can be worked out
 * from: a string `raw`, `type` and `message` and a list of string `frames`.
 *
 * @param value - The value.
 * @returns Whether it is.
 */
function isLinkedEntry(
  value: unknown
): value is Pick<ErrorEntry, "raw" | "type" | "message" | "frames"> {
  if (!isRecord(value)) return false;
  const { raw, type, message, frames } = value;
  return (
    typeof raw === "string" &&
    typeof type === "string" &&
    typeof message === "string" &&
    Array.isArray(frames) &&
    frames.every(frame => typeof frame === "string")
  );
}

/**
 * Whether a value read back from the stored `issues` object is an issue number: a safe whole
 * number above 0.
 *
 * @param id - The value.
 * @returns Whether it is.
 */
function isIssueNumber(id: unknown): id is number {
  return typeof id === "number" && Number.isSafeInteger(id) && id > 0;
}

/**
 * The issue id of each record of a stored packet, in the order of `packet.records`: the id of the
 * issue the record's error entry was linked to, as text, or `null`. A record is matched to its
 * entry by the key `errorsOf` counted it under (`errorKeyOf` against `entryKeyOf`), not by a
 * fingerprint worked out again: a later record of an entry can have other deeper frames. Only the
 * first `limits.errors` entries are read, the cap of the statement too. Pure, never throws: an
 * absent text, text that is not JSON, an `errors` that is not a list, an `issues` that is not an
 * object, an entry without a `raw` or an id that is not a whole number above 0 give `null`.
 *
 * @param packet - The stored packet.
 * @param links - The two texts its statement read, if it read them.
 * @returns One id or `null` per record.
 * @example
 * issuesOf(stored, { errors: JSON.stringify(entries), issues: JSON.stringify({ [rawA]: 7, [rawB]: 9 }) }); // [null, "7", null, "9", "7"] for session.start, A, a warn, B, A again
 */
export function issuesOf(packet: StoredPacket, links: IssueLinks | undefined): (string | null)[] {
  const nothing = packet.records.map(() => none);
  if (!links || links.errors === none || links.issues === none) return nothing;
  const entries = parsed(links.errors);
  const issues = parsed(links.issues);
  if (!Array.isArray(entries) || !isRecord(issues)) return nothing;

  // The raw fingerprint of each key, from the first entries; the first entry of a key wins.
  const raws = new Map<string, string>();
  for (const entry of entries.slice(0, limits.errors)) {
    if (!isLinkedEntry(entry)) continue;
    const key = entryKeyOf(entry);
    if (!raws.has(key)) raws.set(key, entry.raw);
  }

  // Each record: its key, the raw of that key, the issue of that raw.
  return packet.records.map(record => {
    const key = errorKeyOf(record);
    const raw = key === undefined ? undefined : raws.get(key);
    const id = raw === undefined ? undefined : ownValue(issues, raw);
    return isIssueNumber(id) ? String(id) : none;
  });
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
 * The build and the commit of a row, read from the packet's stored body: `from.build` and
 * `from.commit`. The type says what a packet that passed ingest holds, but the body is stored JSON,
 * so both are checked at run time: a `build` that is not a whole number reads `0` (what a game with
 * no build number sends) and a `commit` that is not a commit, or is absent (a packet of a client
 * before contract 0.12.0), reads `null`. No column and no SQL statement is behind it. A
 * `players.history` row and an `issues.get` sample carry the same two keys.
 *
 * @param packet - The stored packet.
 * @returns The two keys of the row.
 * @example
 * buildOf({ ...stored, from: { ...from, build: 31, commit: "a1b2c3d-dirty" } }); // { build: 31, commit: "a1b2c3d-dirty" }
 */
export function buildOf(packet: StoredPacket): Pick<RecordRow, "build" | "commit"> {
  const { build, commit }: { build: unknown; commit?: unknown } = packet.from;
  return {
    build: typeof build === "number" && Number.isInteger(build) ? build : 0,
    commit: isCommit(commit) ? commit : none
  };
}

/**
 * The time fields of a `records.search` row (delta T4): the packet's received time, `sentAfter`
 * and `held`, and the record's server time worked out from them by `recordAt` (the formula the
 * player's calendar is written with), so a late `session.end` is placed `ago` seconds before. Without
 * `held` the wait on the phone is not known, so `at` leaves it out and is approximate. A
 * `players.history` row carries the same fields.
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
  return {
    receivedAt: packet.receivedAt,
    sentAfter: packet.sentAfter,
    held,
    at: recordAt({ sentAfter: packet.sentAfter, held: held ?? 0 }, record, packet.receivedAt),
    atExact: held !== none
  };
}

/**
 * `records.search`: one page of the records of a range, newest packet first. A page scans one
 * window of at most `searchPagePackets` packet ids; `more` and `cursor` (the first id past the next
 * window) while ids of the range are left. `400` `bad-input` for a cursor of another range. Each
 * row carries the build and the commit of its packet (`buildOf`), the time of its record
 * (`timeOf`), the place of its record in the stored packet and its issue id (`issuesOf`), read in
 * the same statement as the packets.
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
  const rows = found.flatMap(each => rowsOfPacket(each, query));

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

/**
 * `records.get`: one stored record by its address, with its row (built as the row of
 * `records.search` is) and the records of its packet before it; `404` when the packet is gone or
 * emptied and when it has no record at `index`. One statement, `findPacket`; no player block.
 *
 * @param input - The project, the packet id and the record's index.
 * @param scope - The game database.
 * @returns The record with its trail.
 */
export async function readRecord(
  input: RecordInput,
  scope: ReadScope
): Promise<ReadResult<RecordView>> {
  const found = await findPacket(scope.database, input.packet);
  if (!found) return refused(404, "not-found");
  const { packet, links, ...columns } = found;
  const issue = issuesOf(packet, links)[input.index] ?? none;

  const row = rowOf(columns, packet, input.index, issue);
  if (!row) return refused(404, "not-found");

  return ok({ ...row, trail: packet.records.slice(0, input.index) });
}
