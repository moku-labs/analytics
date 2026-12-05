/**
 * @file The retention module (build stage 2), decision D12: called by `rollup.daily` per game in one
 * `batch()`. Cuts by term and by size, deletes at most 3 days of packets a night, writes a `runs`
 * row and `days.raw`. Retention always deletes: the archive is not built in v1.
 */
import type { WorkerEnv } from "@moku-labs/worker";
import type { ServerContext } from "../types";

/**
 * Days of packets one nightly run deletes at most; a backlog is worked off over several nights.
 *
 * @example
 * const cut = Math.min(cutByTerm, firstIdOfDay(oldest + retentionDaysPerRun));
 */
export const retentionDaysPerRun = 3;

/**
 * Days `player_days` rows are kept: the longest unique range, 31 days, plus the running day.
 *
 * @example
 * const oldest = addDays(today, -playerDaysKept);
 */
export const playerDaysKept = 32;

/**
 * What one retention run did for one game.
 *
 * @example
 * const report: RetentionReport = { cut: 12_000, deleted: 1300, left: 0 };
 */
export type RetentionReport = {
  /** Packets below this id are past the cut. */
  cut: number;
  /** Packets deleted this run. */
  deleted: number;
  /** Rows past the cut still to delete on the following nights. */
  left: number;
};

/**
 * What the retention module gives `rollup.daily`.
 *
 * @example
 * const report = await retention.run(env, "mm7k2");
 */
export type RetentionModule = {
  /** Runs retention for one game. */
  run(env: WorkerEnv, project: string): Promise<RetentionReport>;
};

/**
 * The id below which packets are past the cut by size: bytes per packet is the database size over
 * the packets held, and the database may hold `maxBytes` over that many packets.
 *
 * @param _sizeBytes - `meta.size_after` of the database.
 * @param _lowestId - The lowest packet id held.
 * @param _highestId - The highest packet id held.
 * @param _maxBytes - `retention.maxBytes`.
 * @throws {Error} Always, until build stage 2.
 * @example
 * cutBySize(1_000_000, 1, 1000, 500_000); // 501: the database may hold 500 packets
 */
export function cutBySize(
  _sizeBytes: number,
  _lowestId: number,
  _highestId: number,
  _maxBytes: number
): number {
  throw new Error("not implemented");
}

/**
 * Builds the retention module over the game databases and the store module.
 *
 * @param _ctx - The plugin context.
 * @throws {Error} Always, until build stage 2.
 */
export function createRetentionApi(_ctx: ServerContext): RetentionModule {
  throw new Error("not implemented");
}
