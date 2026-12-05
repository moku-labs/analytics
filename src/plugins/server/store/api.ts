/**
 * @file The store module (build stage 2), decision D11: the one place that knows where a packet
 * body lives. v1 keeps it in the `body` column; nothing outside this module reads or deletes
 * `packets.body`, and ingest writes only what `storeColumn` gives. The growth path (a Durable
 * Object buffer writing to R2) replaces this module alone and is not built in v1. `search` and
 * `dropPlayer` come with the read API (stage 6).
 */
import type { Packet } from "../../../protocol";
import type { StoredPacket } from "../types";

/**
 * Packets one `store.search` page reads at most.
 *
 * @example
 * const pages = Math.ceil(packetsInRange / searchPagePackets); // 200 packets a page
 */
export const searchPagePackets = 200;

/**
 * Packet ids one `players.export` or `players.delete` call walks at most (spec 04).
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

/**
 * The stored packet by row id, or `undefined` when it is gone. The `player` block is removed
 * unless the call named that very id.
 *
 * @param database - The game database.
 * @param packetId - The packet's row id.
 * @param player - The exact player id the call named, if any.
 * @returns The packet as stored.
 * @example
 * await readStored(database, 41_230); // { packet: "p-7f3a", session: { … }, records: [ … ], … } without `player`
 */
export async function readStored(
  database: D1Database,
  packetId: number,
  player?: string
): Promise<StoredPacket | undefined> {
  const row = await database
    .prepare("SELECT body FROM packets WHERE id = ?")
    .bind(packetId)
    .first<{ body: string }>();
  if (!row) return undefined;
  const stored: Packet = JSON.parse(row.body);
  if (stored.player.id === player) return stored;
  const { player: _player, ...withoutPlayer } = stored;
  return withoutPlayer;
}

/**
 * The statement that deletes every packet below a row id, for retention's batch.
 *
 * @param database - The game database.
 * @param below - The first row id that stays.
 * @returns The statement; its `meta.changes` is how many went.
 * @example
 * await database.batch([dropBelow(database, cut), …]);
 */
export function dropBelow(database: D1Database, below: number): D1PreparedStatement {
  return database.prepare("DELETE FROM packets WHERE id < ?").bind(below);
}
