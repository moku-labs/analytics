/**
 * @file The nightly count of one game for the day D that ended (spec 02 "rollup", spec 04): one
 * read, the plan of `stepDown` within the day's metric rows, then the day's own cells and detail,
 * the distributions, the players per cell and the funnel, each in its own batches and each
 * checking the rows left before it starts. Retention and `budget_days` follow in `api.ts`.
 */
import { stepDown } from "../budget";
import { addDays, dayOf } from "../calendar";
import type { ProjectLimits } from "../types";
import { playersPackets, runPackets } from "./bounds";
import { writeDayCells } from "./cells";
import { countDistribution } from "./dist";
import { countFunnel, isFunnelOpen } from "./funnel";
import type { NightMarks } from "./hourly";
import { type Allowance, needsOf, rangeOf, readNight, usedOf } from "./night";
import { countPlayers } from "./players";

/**
 * What one night did for one game.
 *
 * @example
 * const run: NightRun = { day: "2026-12-04", packets: 5, rows: 140 };
 */
export type NightRun = {
  /** The day D that ended. */
  day: string;
  /** D's packets; 0 for a day without packets or a day not counted again. */
  packets: number;
  /** Metric rows the night wrote. */
  rows: number;
  /** The night markers as the night read them. */
  marks: NightMarks;
};

/**
 * How one night runs besides its time: whether a day already counted is left alone, and the
 * batches the run's budget still allows.
 *
 * @example
 * const options: NightOptions = { once: true, calls: () => 4 };
 */
export type NightOptions = {
  /** Count nothing when the `night` marker is at D (a hand run, the hourly run). */
  once?: boolean;
  /** The batches the run may still make, read when the players per cell start; no bound without it. */
  calls?: () => number;
};

/**
 * Whether a marker is at the day or later.
 *
 * @param mark - The marker, `null` before its first write.
 * @param day - The day.
 * @returns `true` when the marker holds the day or a later one.
 * @example
 * isMarked("2026-12-04", "2026-12-04"); // true
 */
export function isMarked(mark: string | null, day: string): boolean {
  return mark !== null && mark >= day;
}

/**
 * Runs the nightly count of one game. A failed batch rejects; what it would have written is not
 * written, and the parts before it stay (each part is safe to run again, and a part D already
 * counted is skipped). With `once`, a day whose `night` marker is set already is read and not
 * counted again; with `calls`, the players per cell plan no more chunks than the run may make.
 *
 * @param database - The game database.
 * @param limits - The project's limits.
 * @param now - Server time, ms; D is the UTC day before.
 * @param chunkPackets - Packets of one chunk of every part; in tests only. Without it the
 * distributions and the funnel take `runPackets`, the players per cell `playersPackets`.
 * @param options - `once` and `calls`; none for a run that counts whatever the markers say.
 * @returns What the night did.
 * @example
 * await dailyRun(database, row.limits, Date.now()); // { day: "2026-12-04", packets: 5, rows: 140, marks }
 */
export async function dailyRun(
  database: D1Database,
  limits: ProjectLimits,
  now: number,
  chunkPackets?: number,
  options: NightOptions = {}
): Promise<NightRun> {
  // Read the day that ended; a day already counted is left alone when asked.
  const night = await readNight(database, addDays(dayOf(now), -1));
  if (options.once === true && isMarked(night.marks.night, night.day)) {
    return { day: night.day, packets: 0, rows: 0, marks: night.marks };
  }

  // Plan its parts within the metric rows left.
  const allowance: Allowance = { left: limits.metricsRows - usedOf(night), rows: 0 };
  const playerChunk = chunkPackets ?? playersPackets;
  const plan = stepDown(allowance.left, needsOf(night, playerChunk));

  // Write the day's own cells and detail while rows are left.
  if (allowance.left > 0) await writeDayCells(database, night, plan, allowance);

  // Count the distributions, the players per cell and the funnel, each in its own batches.
  const parts = { allowance, chunkPackets: chunkPackets ?? runPackets };
  await countDistribution(database, night, { ...parts, on: plan.dist });
  await countPlayers(database, night, {
    allowance,
    chunkPackets: playerChunk,
    on: plan.players,
    playersRead: limits.playersRead,
    ...(options.calls ? { calls: options.calls } : {})
  });
  if (isFunnelOpen(night)) {
    await countFunnel(database, night, {
      ...parts,
      on: plan.funnel,
      funnelRead: limits.funnelRead
    });
  }

  // Report the day's packets and the rows the night wrote.
  const range = rangeOf(night, night.day);
  const packets = range ? range.next - range.first : 0;
  return { day: night.day, packets, rows: allowance.rows, marks: night.marks };
}
