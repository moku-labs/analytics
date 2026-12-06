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
import { countFunnel } from "./funnel";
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
  /** D's packets; 0 for a day without packets. */
  packets: number;
  /** Metric rows the night wrote. */
  rows: number;
};

/**
 * Runs the nightly count of one game. A failed batch rejects; what it would have written is not
 * written, and the parts before it stay (each part is safe to run again).
 *
 * @param database - The game database.
 * @param limits - The project's limits.
 * @param now - Server time, ms; D is the UTC day before.
 * @param chunkPackets - Packets of one chunk of every part; in tests only. Without it the
 * distributions and the funnel take `runPackets`, the players per cell `playersPackets`.
 * @returns What the night did.
 * @example
 * await dailyRun(database, row.limits, Date.now()); // { day: "2026-12-04", packets: 5, rows: 140 }
 */
export async function dailyRun(
  database: D1Database,
  limits: ProjectLimits,
  now: number,
  chunkPackets?: number
): Promise<NightRun> {
  // Read the day that ended and plan its parts within the metric rows left.
  const night = await readNight(database, addDays(dayOf(now), -1));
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
    playersRead: limits.playersRead
  });
  await countFunnel(database, night, { ...parts, on: plan.funnel, funnelRead: limits.funnelRead });

  // Report the day's packets and the rows the night wrote.
  const range = rangeOf(night, night.day);
  const packets = range ? range.next - range.first : 0;
  return { day: night.day, packets, rows: allowance.rows };
}
