/**
 * @file The store module (build stage 2), decision D11: the one place that knows where a packet
 * body lives. v1 keeps it in the `body` column; nothing outside this module reads or writes
 * `packets.body`. The growth path (a Durable Object buffer writing to R2) replaces this module
 * alone and is not built in v1.
 */
import type { WorkerEnv } from "@moku-labs/worker";
import type { Page, RecordRow, RecordsQuery, ServerContext, StoredPacket } from "../types";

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
 * What the store module gives the other modules. A returned packet has no `player` block unless the
 * call named that id.
 *
 * @example
 * const packet = await store.read(env, "mm7k2", 41_230);
 */
export type StoreModule = {
  /** The value of the `body` column for a packet at insert. */
  column(body: string): string;
  /** The stored packet by row id, or `undefined` when it is gone. */
  read(
    env: WorkerEnv,
    project: string,
    packetId: number,
    player?: string
  ): Promise<StoredPacket | undefined>;
  /** Records of level warn and above that match, at most 200 packets a page, walking ids downward. */
  search(env: WorkerEnv, project: string, query: RecordsQuery): Promise<Page<RecordRow>>;
  /** Deletes the packets below a row id, for retention; resolves to how many went. */
  drop(env: WorkerEnv, project: string, throughId: number): Promise<number>;
  /** Deletes one player's packets with ids in `[fromId, toId)`; resolves to how many went. */
  dropPlayer(
    env: WorkerEnv,
    project: string,
    id: string,
    fromId: number,
    toId: number
  ): Promise<number>;
};

/**
 * Builds the store module over the game databases.
 *
 * @param _ctx - The plugin context.
 * @throws {Error} Always, until build stage 2.
 */
export function createStoreApi(_ctx: ServerContext): StoreModule {
  throw new Error("not implemented");
}
