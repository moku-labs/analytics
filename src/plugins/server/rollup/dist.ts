/**
 * @file The distributions of a day (spec 04 "Four more stored metrics" §1): the `dist.*` facts of
 * the day D that ended, counted once into `metrics` in id ranges of `runPackets` packets, one
 * `batch()` a chunk with the upsert, its row count and the cursor `dist:D` (the last id done). The
 * last chunk sets `days.dist` to `full`. A stopped day resumes from its cursor the next night while
 * its packets are held; else its `dist.*` rows go and the day reads `raw-cut`.
 */
import { counting } from "../sql";
import { runPackets } from "./bounds";
import { type Allowance, entryOf, type Night, rangeOf, spend, untried } from "./night";
import { dropCursor, factCells, setCursor, setStatus } from "./sql";

/**
 * How the nightly distributions run.
 *
 * @example
 * const input: DistributionInput = { on: true, allowance: { left: 18_000, rows: 0 }, chunkPackets: 50_000 };
 */
export type DistributionInput = {
  /** `stepDown` keeps the distributions tonight. */
  on: boolean;
  /** The night's allowance. */
  allowance: Allowance;
  /** Packets of one chunk; `runPackets` but in tests. */
  chunkPackets?: number;
};

/**
 * The cursor of a day's distributions.
 *
 * @param day - The day.
 * @returns The cursor name.
 */
const cursorOf = (day: string) => `dist:${day}`;

/**
 * Removes a day's `dist.*` rows and closes it with a status.
 *
 * @param database - The game database.
 * @param day - The day.
 * @param status - `raw-cut` or `allowance`.
 * @returns Resolves when written.
 */
async function close(database: D1Database, day: string, status: string): Promise<void> {
  await database.batch([
    database.prepare("DELETE FROM metrics WHERE day = ?1 AND metric LIKE 'dist.%'").bind(day),
    dropCursor(database, cursorOf(day)),
    setStatus(database, day, "dist", status)
  ]);
}

/**
 * Counts a day's chunks from `from` on while the allowance lasts.
 *
 * @param database - The game database.
 * @param day - The day.
 * @param ids - The first id to count and the first id after the day.
 * @param ids.from - The first id to count.
 * @param ids.next - The first id after the day.
 * @param input - The allowance and the chunk size.
 * @returns Resolves when the day is done or the allowance is used up.
 */
async function countChunks(
  database: D1Database,
  day: string,
  ids: { from: number; next: number },
  input: DistributionInput
): Promise<void> {
  const size = input.chunkPackets ?? runPackets;
  for (let start = ids.from; start < ids.next; start += size) {
    if (input.allowance.left <= 0) return;
    const through = Math.min(ids.next - 1, start + size - 1);
    const last = through === ids.next - 1;
    const marks = last
      ? [dropCursor(database, cursorOf(day)), setStatus(database, day, "dist", "full")]
      : [setCursor(database, cursorOf(day), through)];
    const upsert = counting(database, [factCells(database, { after: start - 1, through }, true)]);
    spend(input.allowance, await database.batch([...upsert, ...marks]));
  }
}

/**
 * Resumes or starts one day: closed as `raw-cut` when its packets from `from` on are not all
 * held, as `allowance` when `stepDown` left the distributions out or a new day finds no rows left.
 *
 * @param database - The game database.
 * @param night - The night.
 * @param day - The day.
 * @param from - The first id to count, or `undefined` for the day's first id.
 * @param input - How the distributions run.
 * @returns Resolves when done or stopped.
 */
async function countDay(
  database: D1Database,
  night: Night,
  day: string,
  from: number | undefined,
  input: DistributionInput
): Promise<void> {
  const range = rangeOf(night, day);
  const start = from ?? range?.first ?? 0;
  if (!range || start < night.low) return close(database, day, "raw-cut");
  const nothingLeft = from === undefined && input.allowance.left <= 0;
  if (!input.on || nothingLeft) return close(database, day, "allowance");
  return countChunks(database, day, { from: start, next: range.next }, input);
}

/**
 * The nightly distributions: every day with an open cursor first, every earlier day a failed
 * night never reached closed as `allowance`, then D when it is not counted yet.
 *
 * @param database - The game database.
 * @param night - The night.
 * @param input - How the distributions run.
 * @returns Resolves when done or stopped; a failed batch rejects and leaves the cursor.
 * @example
 * await countDistribution(database, night, { on: plan.dist, allowance });
 */
export async function countDistribution(
  database: D1Database,
  night: Night,
  input: DistributionInput
): Promise<void> {
  const prefix = cursorOf("");
  for (const [name, value] of night.cursors) {
    if (!name.startsWith(prefix)) continue;
    await countDay(database, night, name.slice(prefix.length), Number(value) + 1, input);
  }
  const missed = untried(night, "dist", cursorOf);
  if (missed.length > 0) {
    await database.batch(missed.map(day => setStatus(database, day, "dist", "allowance")));
  }
  const entry = entryOf(night, night.day);
  if (!entry || entry.dist !== null || night.cursors.has(cursorOf(night.day))) return;
  await countDay(database, night, night.day, undefined, input);
}
