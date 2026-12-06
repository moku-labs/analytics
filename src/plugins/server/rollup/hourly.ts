/**
 * @file The hourly run of one game (spec 02 "rollup", spec 04 "Scheduled runs"): one read of the
 * watermark, the highest id, the day's metric rows and the two night markers, then one `batch()`
 * with today's player cells, the fact cells of at most `runPackets` packets past the watermark and
 * the new watermark, gated on the watermark read. Nothing is written when the day's metric rows
 * are used up.
 */
import { allowance } from "../budget";
import { dayOf } from "../calendar";
import { rowsWritten } from "../sql";
import type { PacketWindow, ProjectLimits } from "../types";
import { runPackets } from "./bounds";
import { hourlyStatements } from "./sql";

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

/**
 * The two markers of a game's nights (`cursors` rows): the last day whose count is complete, and
 * the last day whose retention ran; `null` before the first.
 *
 * @example
 * const marks: NightMarks = { night: "2026-12-04", retention: "2026-12-04" };
 */
export type NightMarks = {
  /** The last day whose count is complete. */
  night: string | null;
  /** The last day whose retention returned. */
  retention: string | null;
};

/**
 * What the hourly run of one game gives: what it did, the window of its batch when the batch ran,
 * the night markers, and whether the window reached the highest packet id.
 *
 * @example
 * const run: HourlyRun = { packets: 7, rows: 11, note: "", window: { after: 0, through: 7 }, marks, reached: true };
 */
export type HourlyRun = GameRun & {
  /** The packet ids the batch counted. */
  window?: PacketWindow;
  /** The night markers, read with the watermark. */
  marks: NightMarks;
  /** The watermark is at the highest packet id now. */
  reached: boolean;
};

/** The one read before the batch. */
type Mark = NightMarks & { mark: number | null; top: number | null; used: number | null };

/** A marker or watermark that was never written: SQL `NULL`. */
// oxlint-disable-next-line unicorn/no-null -- SQL NULL of a cursor row that does not exist
const unset = null;

/** The read of the watermark, the highest id, the day's metric rows and the night markers. */
const readSql = `SELECT (SELECT value FROM cursors WHERE name = 'hourly') AS mark, (SELECT MAX(id) FROM packets) AS top,
  (SELECT metrics_rows FROM days ORDER BY day DESC LIMIT 1) AS used,
  (SELECT value FROM cursors WHERE name = 'night') AS night, (SELECT value FROM cursors WHERE name = 'retention') AS retention`;

/**
 * Runs the hourly count of one game. Stops before the batch when the day's metric rows are used
 * up (the watermark stays, the packets wait). A failed batch changes nothing and rejects; a batch
 * whose watermark another run moved meanwhile adds nothing.
 *
 * @param database - The game database.
 * @param limits - The project's limits.
 * @param now - Server time, ms.
 * @param chunkPackets - Packets a run takes at most; `runPackets` but in tests.
 * @returns What the run did, the packet ids of its batch when the batch ran, and the markers.
 * @example
 * await hourlyRun(database, row.limits, Date.now()); // { packets: 1200, rows: 340, note: "", window: { after: 0, through: 1200 }, … }
 */
export async function hourlyRun(
  database: D1Database,
  limits: ProjectLimits,
  now: number,
  chunkPackets = runPackets
): Promise<HourlyRun> {
  // Read the watermark, the top id, the day's metric rows and the night markers.
  const read = await database.prepare(readSql).all<Mark>();
  const [row] = read.results;
  const marks: NightMarks = {
    night: row?.night ?? unset,
    retention: row?.retention ?? unset
  };
  const top = row?.top ?? 0;
  const after = row?.mark ?? 0;

  // Stop when the day's metric rows are used up: the watermark stays, the packets wait.
  if (allowance({ metricsRows: row?.used ?? 0 }, limits) === 0) {
    return { packets: 0, rows: 0, note: "allowance", marks, reached: after >= top };
  }

  // Cut the window and run the batch, gated on the watermark read.
  const through = Math.max(after, Math.min(top, after + chunkPackets));
  const window = { after, through, day: dayOf(now) };
  const results = await database.batch(hourlyStatements(database, window, row?.mark ?? unset));

  // Report what the window did.
  return {
    packets: through - after,
    rows: rowsWritten(results),
    note: "",
    window: { after, through },
    marks,
    reached: through >= top
  };
}
