/**
 * @file The players module (spec 04; build stages 2, 4, 5 and 6): the rows of a player and the
 * methods that reach one player by the exact id. No method lists players.
 */
import type { WorkerEnv } from "@moku-labs/worker";
import type {
  PlayerDeletion,
  PlayerExport,
  PlayerView,
  ReadResult,
  ServerContext,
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

/**
 * What the players module gives `read/players.ts` and the scheduled runs.
 *
 * @example
 * const player = await players.get(env, "mm7k2", "Qm3x0c1bq7yJfT2aV9dKzA");
 */
export type PlayersModule = {
  /** Unique players of a range from `player_days`, behind the isolate's `uniqueRows` brake. */
  unique(env: WorkerEnv, query: UniqueQuery): Promise<ReadResult<UniqueAnswer>>;
  /** One player's row and held days, or `undefined`. */
  get(env: WorkerEnv, project: string, id: string): Promise<PlayerView | undefined>;
  /** One part of a player's held data, 50 000 packet ids a call. */
  export(
    env: WorkerEnv,
    project: string,
    id: string,
    cursor?: string
  ): Promise<PlayerExport | undefined>;
  /** Deletes one part of a player's rows, one batch a call. */
  delete(
    env: WorkerEnv,
    project: string,
    id: string,
    cursor?: string
  ): Promise<PlayerDeletion | undefined>;
};

/**
 * Builds the players module: the rows of a player and the methods that reach one player by id.
 *
 * @param _ctx - The plugin context.
 * @throws {Error} Always, until build stage 2.
 */
export function createPlayersApi(_ctx: ServerContext): PlayersModule {
  throw new Error("not implemented");
}
