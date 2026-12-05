/**
 * @file The hourly run of one game (spec 02 "rollup", spec 04 "Scheduled runs"): one read of the
 * watermark, the highest id and the day's metric rows, then one `batch()` with today's player
 * cells, the fact cells of at most `runPackets` packets past the watermark and the new watermark.
 * Nothing is written when the day's metric rows are used up.
 */
import { allowance } from "../budget/api";
import { dayOf } from "../calendar";
import type { PacketWindow } from "../issues/sql";
import type { ProjectLimits } from "../types";
import { runPackets } from "./bounds";
import { hourlyStatements, rowsWritten } from "./sql";

/**
 * What one scheduled run did for one game.
 *
 * @example
 * const run: GameRun = { packets: 1200, rows: 340, note: "" };
 */
export type GameRun = {
  /** Packets counted. */
  packets: number;
  /** Rows the run wrote. */
  rows: number;
  /** `""`, or why the run stopped. */
  note: string;
};

/** The one read before the batch. */
type Mark = { mark: number | null; top: number | null; used: number | null };

/**
 * Runs the hourly count of one game. Stops before the batch when the day's metric rows are used
 * up (the watermark stays, the packets wait). A failed batch changes nothing and rejects.
 *
 * @param database - The game database.
 * @param limits - The project's limits.
 * @param now - Server time, ms.
 * @param chunkPackets - Packets a run takes at most; `runPackets` but in tests.
 * @returns What the run did, and the packet ids of its batch when the batch ran.
 * @example
 * await hourlyRun(database, row.limits, Date.now()); // { packets: 1200, rows: 340, note: "", window: { after: 0, through: 1200 } }
 */
export async function hourlyRun(
  database: D1Database,
  limits: ProjectLimits,
  now: number,
  chunkPackets = runPackets
): Promise<GameRun & { window?: PacketWindow }> {
  const read = await database
    .prepare(
      "SELECT (SELECT value FROM cursors WHERE name = 'hourly') AS mark, (SELECT MAX(id) FROM packets) AS top, (SELECT metrics_rows FROM days ORDER BY day DESC LIMIT 1) AS used"
    )
    .all<Mark>();
  const [row] = read.results;
  if (allowance({ metricsRows: row?.used ?? 0 }, limits) === 0) {
    return { packets: 0, rows: 0, note: "allowance" };
  }
  const after = row?.mark ?? 0;
  const through = Math.max(after, Math.min(row?.top ?? 0, after + chunkPackets));
  const results = await database.batch(
    hourlyStatements(database, { after, through, day: dayOf(now) })
  );
  return {
    packets: through - after,
    rows: rowsWritten(results),
    note: "",
    window: { after, through }
  };
}
