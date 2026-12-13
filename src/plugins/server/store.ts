/**
 * @file The store (build stage 2), decision D11: the one place that knows where a packet
 * body lives. v1 keeps it in the `body` column; nothing outside this module reads or deletes
 * `packets.body`, and ingest writes only what `storeColumn` gives. The growth path (a Durable
 * Object buffer writing to R2) replaces this module alone and is not built in v1. `search` and
 * `dropPlayer` come with the read API (stage 6), `packetBodies` with `players.history`.
 */
import { limits, type Packet } from "../../protocol";
import { rowsOf } from "./sql";
import type { HeldPacket, IssueLinks, StoredPacket } from "./types";

/**
 * Packets one `store.search` page reads at most, and packets one `players.history` call returns
 * and reads the body of at most.
 *
 * @example
 * const pages = Math.ceil(packetsInRange / searchPagePackets); // 200 packets a page
 */
export const searchPagePackets = 200;

/**
 * Packet ids one body statement of `players.history` names at most: half of `searchPagePackets`,
 * so the bodies of a full page are two statements. The ids are bound as one JSON array, so a
 * statement has two bound parameters whatever their number, under the 100 of D1.
 *
 * @example
 * const statements = Math.ceil(ids.length / bodyStatementIds); // 2 for a full page of 200
 */
export const bodyStatementIds = searchPagePackets / 2;

/**
 * A packet row id as a cursor gives it: 1 to 16 digits, so `Number` of it is exact.
 *
 * @example
 * if (cursor !== undefined && !rowIdPattern.test(cursor)) return "bad-cursor";
 */
export const rowIdPattern = /^\d{1,16}$/;

/**
 * Packet ids one `players.export`, `players.history` or `players.delete` call walks at most
 * (spec 04).
 *
 * @example
 * const toId = Math.min(fromId + playerCallIds, lastId + 1); // 50 000 ids a call
 */
export const playerCallIds = 50_000;

/**
 * The value of the `body` column for a packet at insert: in v1 the clean packet's JSON itself.
 *
 * @param body - The clean packet as JSON.
 * @returns What the `body` column holds.
 * @example
 * statement.bind(…, storeColumn(JSON.stringify(result.packet)));
 */
export function storeColumn(body: string): string {
  return body;
}

/** The columns a stored packet is built from: the body and the time it was received. */
type StoredRow = { body: string; received: number };

/** The `SELECT` list of a `StoredRow`. */
const storedColumns = "body, received_at AS received";

/**
 * The `SELECT` list of `IssueLinks`: the `errors` column, and one JSON object of raw fingerprint →
 * issue number (or `null`) for the first `limits.errors` entries of the packet, one primary-key
 * seek in `issue_raw` each. The cap is written into the text, so the bound values of a statement
 * stay what they are. A stored value that is not JSON gives `json_each` no rows; an element that
 * is not an object, or an entry without a `raw`, is left out, so the aggregate never gets a `NULL`
 * key. Every column is qualified: `issue_raw` and `json_each` both have a `type`.
 */
const linkColumns = `errors, (SELECT json_group_object(CASE WHEN e.type = 'object' THEN e.value ->> 'raw' END, (SELECT r.issue FROM issue_raw r WHERE r.raw = CASE WHEN e.type = 'object' THEN e.value ->> 'raw' END)) FROM json_each(CASE WHEN json_valid(packets.errors) THEN packets.errors END) e WHERE e.key < ${limits.errors} AND CASE WHEN e.type = 'object' THEN e.value ->> 'raw' END IS NOT NULL) AS issues`;

/**
 * The stored packet by row id, or `undefined` when it is gone. The `player` block is removed
 * unless the call named that very id.
 *
 * @param database - The game database.
 * @param packetId - The packet's row id.
 * @param player - The exact player id the call named, if any.
 * @returns The packet as stored, with `receivedAt`.
 * @example
 * await readStored(database, 41_230); // { packet: "p-7f3a", session: { … }, records: [ … ], receivedAt: 1_765_000_000_000, … } without `player`
 */
export async function readStored(
  database: D1Database,
  packetId: number,
  player?: string
): Promise<StoredPacket | undefined> {
  const row = await database
    .prepare(`SELECT ${storedColumns} FROM packets WHERE id = ?`)
    .bind(packetId)
    .first<StoredRow>();
  if (!row || row.body === "") return undefined;
  return storedOf(row, player);
}

/**
 * A stored packet with its received time, and with the `player` block removed unless the call
 * named that very id.
 *
 * @param row - The `body` and `received_at` columns.
 * @param player - The exact player id the call named, if any.
 * @returns The packet as the read API returns it.
 */
function storedOf(row: StoredRow, player?: string): StoredPacket {
  const stored: Packet = JSON.parse(row.body);
  if (stored.player.id === player) return { ...stored, receivedAt: row.received };
  const { player: _player, ...withoutPlayer } = stored;
  return { ...withoutPlayer, receivedAt: row.received };
}

/**
 * The stored packet by its own id, without the `player` block, or `undefined` when it is gone.
 * The read of `records.session`: a packet is referenced by its string id outside the server
 * (contract 10 §11, D17).
 *
 * @param database - The game database.
 * @param packet - The packet's own id.
 * @returns The packet as stored, without `player`, with `receivedAt`.
 * @example
 * await readPacket(database, "p-7f3a"); // { packet: "p-7f3a", session: { … }, records: [ … ], receivedAt: 1_765_000_000_000, … }
 */
export async function readPacket(
  database: D1Database,
  packet: string
): Promise<StoredPacket | undefined> {
  const row = await database
    .prepare(`SELECT ${storedColumns} FROM packets WHERE packet = ?`)
    .bind(packet)
    .first<StoredRow>();
  return row && row.body !== "" ? storedOf(row) : undefined;
}

/**
 * A packet `store.search` or `findPacket` found, with the columns a records row needs.
 *
 * @example
 * const found: Found = { day: "2026-12-05", version: "1.0.3", device: "SM-A266B", session: "s-91c2", packet: stored, links: { errors: null, issues: "{}" } };
 */
export type Found = {
  /** The server day. */
  day: string;
  /** The app version. */
  version: string;
  /** The phone model. */
  device: string | null;
  /** The session id. */
  session: string;
  /** The packet as stored, without `player` unless the call named that id. */
  packet: StoredPacket;
  /**
   * The texts its issue ids are worked out from; absent when the statement did not read them,
   * and every row of the packet then reads `issue: null`. Never part of a row.
   */
  links?: IssueLinks;
};

/** A row of a statement that reads a `Found`: its columns, a `StoredRow` and the `IssueLinks`. */
type FoundRow = Omit<Found, "packet" | "links"> & StoredRow & IssueLinks;

/** The `SELECT` list of a `FoundRow`. */
const foundColumns = `day, version, device, session, ${storedColumns}, ${linkColumns}`;

/**
 * The `Found` of a row: the packet built from its body, the two link texts put under `links`.
 *
 * @param row - The row.
 * @param player - The exact player id the call named, if any.
 * @returns The packet found.
 */
function foundOf(row: FoundRow, player?: string): Found {
  const { body, received, errors, issues, ...columns } = row;
  return { ...columns, packet: storedOf({ body, received }, player), links: { errors, issues } };
}

/**
 * The stored packet by its own id with the columns a records row needs and its `links`, without
 * the `player` block, or `undefined` when it is gone or emptied. The read of `records.get`: one
 * statement, the read of `records.session` (`readPacket`) with the columns of `searchPackets`.
 *
 * @param database - The game database.
 * @param packet - The packet's own id.
 * @returns The packet found, without `player`.
 * @example
 * await findPacket(database, "p-7f3a"); // { day: "2026-12-05", version: "1.0.3", device: "SM-A266B", session: "s-91c2", packet: { packet: "p-7f3a", … }, links: { errors: "[…]", issues: '{"9f2c41aa…":41}' } }
 */
export async function findPacket(database: D1Database, packet: string): Promise<Found | undefined> {
  const row = await database
    .prepare(`SELECT ${foundColumns} FROM packets WHERE packet = ?`)
    .bind(packet)
    .first<FoundRow>();
  return row && row.body !== "" ? foundOf(row) : undefined;
}

/**
 * `store.search` (spec 02): the packets of one window of at most `searchPagePackets` row ids,
 * `from <= id < to`, that pass the place filters, newest first. Only the ids of the window are
 * scanned, so a page reads at most `searchPagePackets` packets whatever the filters.
 *
 * @param database - The game database.
 * @param window - The ids; `to - from` is at most `searchPagePackets`.
 * @param where - The `AND …` text of the filters over `packets` columns, bound from `?3` on.
 * @param values - Its values.
 * @param player - The exact player id the call named (it is then a filter too), if any.
 * @returns The packets found.
 * @example
 * await searchPackets(database, { from: 41_031, to: 41_231 }, "", []); // [{ day: "2026-12-05", packet: { … } }, …]
 */
export async function searchPackets(
  database: D1Database,
  window: IdRange,
  where: string,
  values: readonly string[],
  player?: string
): Promise<Found[]> {
  const byPlayer = player === undefined ? "" : ` AND player = ?${3 + values.length}`;
  const result = await database
    .prepare(
      `SELECT ${foundColumns} FROM packets WHERE id >= ?1 AND id < ?2 AND body <> ''${where}${byPlayer} ORDER BY id DESC`
    )
    .bind(window.from, window.to, ...values, ...(player === undefined ? [] : [player]))
    .all<FoundRow>();
  return result.results.map(row => foundOf(row, player));
}

/**
 * A half-open range of packet row ids, `from <= id < to`.
 *
 * @example
 * const range: IdRange = { from: 41_201, to: 42_400 };
 */
export type IdRange = {
  /** The first id inside. */
  from: number;
  /** The first id past it. */
  to: number;
};

/** The `SELECT` list of a `HeldRow`: the columns of a history row, the body left out. */
const heldColumns = "id, day, version, platform, os, device, ram_gb AS ramGb, session";

/**
 * A row of the `newest` statement of `playerPackets`: a held packet without its body.
 *
 * @example
 * const row: HeldRow = { id: 41_230, day: "2026-12-05", version: "1.0.3", platform: "android", os: "14", device: "SM-A266B", ramGb: 4, session: "s-91c2" };
 */
export type HeldRow = Omit<HeldPacket, "packet" | "links">;

/** A row of a `packetBodies` statement: the row id, then a `StoredRow` and the `IssueLinks`. */
type BodyRow = StoredRow & IssueLinks & { id: number };

/**
 * The read of `packetBodies`: the bodies and the link texts of the ids of one JSON array (`?1`)
 * that are still of the player (`?2`), and none once a deletion asked by the game runs for the id
 * (a `forget` row).
 */
const bodiesSql = `SELECT id, ${storedColumns}, ${linkColumns} FROM packets WHERE id IN (SELECT value FROM json_each(?1)) AND player = ?2 AND NOT EXISTS (SELECT 1 FROM forget WHERE player = ?2)`;

/**
 * The statement that reads the packets of one player inside one id range. Without `newest`, oldest
 * first with the body only: the read of `players.export` (map its rows with `packetsOf`). With
 * `newest`, newest first with the columns of a history row and no body, at most `newest.limit`
 * rows: the first read of `players.history` (take its rows with `newestRows`, then the bodies of
 * those with `packetBodies`).
 *
 * @param database - The game database.
 * @param player - The exact player id.
 * @param range - The ids to walk.
 * @param newest - Read newest first, at most `limit` rows.
 * @param newest.limit - The rows the statement returns at most.
 * @returns The statement.
 * @example
 * const [rows] = await database.batch([playerPackets(database, id, { from: 1, to: 50_001 })]);
 */
export function playerPackets(
  database: D1Database,
  player: string,
  range: IdRange,
  newest?: { limit: number }
): D1PreparedStatement {
  if (!newest) {
    return database
      .prepare(
        `SELECT ${storedColumns} FROM packets WHERE id >= ? AND id < ? AND player = ? ORDER BY id`
      )
      .bind(range.from, range.to, player);
  }
  return database
    .prepare(
      `SELECT ${heldColumns} FROM packets WHERE id >= ? AND id < ? AND player = ? ORDER BY id DESC LIMIT ?`
    )
    .bind(range.from, range.to, player, newest.limit);
}

/**
 * The rows of the results of the `newest` statements of `playerPackets`, in the order of the
 * results, the first `limit` over all of them.
 *
 * @param results - The statements' results, in order.
 * @param limit - The rows to keep at most.
 * @returns The rows.
 * @example
 * const rows = newestRows(await database.batch(statements), searchPagePackets); // newest first, 200 at most
 */
export function newestRows(results: readonly (D1Result | undefined)[], limit: number): HeldRow[] {
  return results.flatMap(result => rowsOf<HeldRow>(result)).slice(0, limit);
}

/**
 * The statements that read the bodies of exactly the given packet ids of one player, at most
 * `bodyStatementIds` ids a statement. A row whose packet is no longer the player's, and every row
 * once a `forget` row exists for the id, is not returned.
 *
 * @param database - The game database.
 * @param player - The exact player id.
 * @param ids - The packet row ids.
 * @returns The statements, none for no id; map their results with `heldPackets`.
 * @example
 * const bodies = await database.batch(packetBodies(database, id, rows.map(row => row.id)));
 */
export function packetBodies(
  database: D1Database,
  player: string,
  ids: readonly number[]
): D1PreparedStatement[] {
  const statements: D1PreparedStatement[] = [];
  for (let start = 0; start < ids.length; start += bodyStatementIds) {
    const chunk = ids.slice(start, start + bodyStatementIds);
    statements.push(database.prepare(bodiesSql).bind(JSON.stringify(chunk), player));
  }
  return statements;
}

/**
 * The held packets of `rows`, in their order, each with its body and its `links` from the results
 * of `packetBodies` and without its `player` block. A row with no body in the results (gone since
 * the first read, or held back by a `forget` row) is left out.
 *
 * @param rows - The rows of `newestRows`.
 * @param results - The results of the `packetBodies` statements.
 * @returns The packets.
 * @example
 * const packets = heldPackets(rows, await database.batch(packetBodies(database, id, ids))); // newest first
 */
export function heldPackets(
  rows: readonly HeldRow[],
  results: readonly (D1Result | undefined)[]
): HeldPacket[] {
  const bodies = new Map(
    results.flatMap(result => rowsOf<BodyRow>(result)).map(row => [row.id, row])
  );
  return rows.flatMap(row => {
    const stored = bodies.get(row.id);
    if (!stored) return [];
    const links = { errors: stored.errors, issues: stored.issues };
    return [{ ...row, packet: storedOf(stored), links }];
  });
}

/**
 * The packets of a `playerPackets` result, with the `player` block of that id kept and the time
 * each was received.
 *
 * @param result - The statement's result.
 * @param player - The exact player id the call named.
 * @returns The packets.
 */
export function packetsOf(result: D1Result | undefined, player: string): StoredPacket[] {
  return rowsOf<StoredRow>(result).map(row => storedOf(row, player));
}

/**
 * What `emptyNewest` writes: every column that holds something of the packet gets the value the
 * readers of `packets` take without failing or counting (delta spec A3). `packet` gets a value no
 * packet id can have (an id has no `:`, `isIdentifier`); `id` and `day` stay.
 */
const emptied = `UPDATE packets SET packet = 'gone:' || id, received_at = 0, schema = '', version = '', build = 0,
  platform = '', os = '', device = NULL, ram_gb = NULL, locale = '', country = '', player = '',
  install_week = '', sample = 1, session = '', records = 0, dropped = 0, facts = '[]', errors = NULL,
  steps = '', body = ''`;

/**
 * The statement that empties the newest packet row when a delete of `where` would have taken it
 * (delta spec A3): `packets.id` is a plain `INTEGER PRIMARY KEY`, so deleting the newest row would
 * hand its id to the next packet. The row keeps its id and its day and holds nothing else; a row
 * already emptied is not written again. Its `meta.changes` is 0 or 1.
 *
 * @param database - The game database.
 * @param where - The condition of the delete over `packets` columns, with `?` placeholders.
 * @param values - Its values, in order.
 * @returns The statement; run it in the batch of the delete.
 * @example
 * await database.batch([emptyNewest(database, "id < ?", [50_001]), …]);
 */
export function emptyNewest(
  database: D1Database,
  where: string,
  values: readonly (string | number)[]
): D1PreparedStatement {
  return database
    .prepare(`${emptied} WHERE id = (SELECT MAX(id) FROM packets) AND player <> '' AND ${where}`)
    .bind(...values);
}

/**
 * The statements of one delete of packets: the delete leaves out the newest row, and `empty`
 * empties it when the delete would have taken it. Run `empty` first and `drop` last, so
 * `changes()` after the pair is the count of the delete.
 */
export type Drop = {
  /** Empties the newest row when the condition holds for it. */
  empty: D1PreparedStatement;
  /** Deletes the rows of the condition but the newest. */
  drop: D1PreparedStatement;
};

/**
 * The delete of the packets of `where` and the emptying of the newest row, as a pair.
 *
 * @param database - The game database.
 * @param where - The condition, with `?` placeholders.
 * @param values - Its values.
 * @returns The two statements.
 */
function dropWhere(
  database: D1Database,
  where: string,
  values: readonly (string | number)[]
): Drop {
  return {
    empty: emptyNewest(database, where, values),
    // `<>`, not `<`: a second upper bound on the id would let SQLite range-scan from the lower
    // bound to the end of the table instead of to the bound of `where` (measured: a walking step
    // read every packet after its range).
    drop: database
      .prepare(`DELETE FROM packets WHERE id <> (SELECT MAX(id) FROM packets) AND ${where}`)
      .bind(...values)
  };
}

/**
 * `store.dropPlayer` (spec 04): the statements that delete the packets of one player inside one id
 * range, `WHERE id >= :a AND id < :b AND player = :id`; without `to` the range has no upper bound
 * (the open day of the last delete call: a packet that commits after the call's reads goes with the
 * rest). The newest row of the table is emptied, not deleted. Run `empty` before `drop` in the
 * batch; the packets gone are the changes of both.
 *
 * @param database - The game database.
 * @param player - The exact player id.
 * @param range - The ids to walk; `to` absent means no upper bound.
 * @param range.from - The first id inside.
 * @param range.to - The first id past it, if bounded.
 * @returns The statements.
 * @example
 * await database.batch(Object.values(dropPlayer(database, id, { from: 1, to: 50_001 })));
 */
export function dropPlayer(
  database: D1Database,
  player: string,
  range: { from: number; to?: number }
): Drop {
  return range.to === undefined
    ? dropWhere(database, "id >= ? AND player = ?", [range.from, player])
    : dropWhere(database, "id >= ? AND id < ? AND player = ?", [range.from, range.to, player]);
}

/**
 * `store.dropForgotten` (delta spec A3): the statements that delete, inside one id range, the
 * packets of the ids being forgotten: those of the running pass (`forget.pass = 1`), or the ids of
 * one ending slice. Without `to` the range has no upper bound (the ending batch of an open day). Both
 * statements carry the cursor gate, so a walker whose view is stale deletes nothing; the newest row
 * of the table is emptied, not deleted.
 *
 * @param database - The game database.
 * @param range - The ids to walk; `to` absent means no upper bound.
 * @param range.from - The first id inside.
 * @param range.to - The first id past it, if bounded.
 * @param gate - The cursor gate's SQL and the cursor value the step read.
 * @param gate.sql - The gate, with one `?`.
 * @param gate.was - The value it compares.
 * @param slice - The ids of an ending slice; absent means every id of the running pass.
 * @returns The statements; run `empty` before `drop`.
 * @example
 * const { empty, drop } = dropForgotten(database, { from: 41_201, to: 91_201 }, { sql: cursorGate, was });
 */
export function dropForgotten(
  database: D1Database,
  range: { from: number; to?: number },
  gate: { sql: string; was: string },
  slice?: readonly string[]
): Drop {
  const ids = slice ? slice.map(() => "?").join(", ") : "SELECT player FROM forget WHERE pass = 1";
  const bounded = range.to === undefined ? "" : " AND id < ?";
  return dropWhere(database, `id >= ?${bounded} AND player IN (${ids}) AND ${gate.sql}`, [
    range.from,
    ...(range.to === undefined ? [] : [range.to]),
    ...(slice ?? []),
    gate.was
  ]);
}

/**
 * The statements that delete every packet below a row id, for retention's batch; the newest row of
 * the table is emptied, not deleted.
 *
 * @param database - The game database.
 * @param below - The first row id that stays.
 * @returns The statements; the packets gone are `empty` and `drop` changes.
 */
export function dropBelow(database: D1Database, below: number): Drop {
  return dropWhere(database, "id < ?", [below]);
}
