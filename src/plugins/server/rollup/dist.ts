/**
 * @file The distributions of a day (spec 04 "Four more stored metrics" §1): the `dist.*` facts of
 * the day D that ended, counted once into `metrics` in id ranges of `runPackets` packets, one
 * `batch()` a chunk with the upsert, its row count and the cursor `dist:D` (the last id done). The
 * last chunk sets `days.dist` to `full`. A stopped day resumes from its cursor the next night while
 * its packets are held; else its `dist.*` rows go and the day reads `raw-cut`. Every chunk is gated
 * on the cursor the run read, so two runs over one day add each chunk once.
 */
import { counting, type Gate } from "../sql";
import { runPackets } from "./bounds";
import { type Allowance, entryOf, type Night, rangeOf, spend, untried } from "./night";
import { dropCursor, factCells, moveCursor, setStatus } from "./sql";

/** The cursor of a day that has none yet: SQL `NULL`. */
// oxlint-disable-next-line unicorn/no-null -- SQL NULL of a cursor row that does not exist
const unset = null;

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
 * The batch of one chunk, gated on the cursor the run read (on a day's first chunk also on
 * `days.dist` still unset): the upsert, then the cursor moved to the chunk's last id, or for the
 * day's last chunk the cursor removed and the status `full`.
 *
 * @param database - The game database.
 * @param day - The day.
 * @param ids - The ids after which the chunk starts, its last id, and whether it ends the day.
 * @param ids.after - The id before the chunk.
 * @param ids.through - The chunk's last id.
 * @param ids.last - The chunk ends the day.
 * @param gate - The cursor the run read.
 * @returns The statements.
 */
function chunkStatements(
  database: D1Database,
  day: string,
  ids: { after: number; through: number; last: boolean },
  gate: Gate
): D1PreparedStatement[] {
  const marks = ids.last
    ? [setStatus(database, day, "dist", "full", gate), dropCursor(database, gate.name, gate)]
    : [moveCursor(database, gate, ids.through)];
  const window = { after: ids.after, through: ids.through };
  return [...counting(database, [factCells(database, window, true, gate)]), ...marks];
}

/**
 * Counts a day's chunks from `from` on while the allowance lasts. Each chunk's batch is gated on
 * the cursor the one before it set, so a second run over the same day adds nothing twice.
 *
 * @param database - The game database.
 * @param day - The day.
 * @param ids - The first id to count, the first id after the day, and whether the day is new.
 * @param ids.from - The first id to count.
 * @param ids.next - The first id after the day.
 * @param ids.fresh - The day had no cursor: its first chunk also needs `days.dist` unset.
 * @param input - The allowance and the chunk size.
 * @returns Resolves when the day is done or the allowance is used up.
 */
async function countChunks(
  database: D1Database,
  day: string,
  ids: { from: number; next: number; fresh: boolean },
  input: DistributionInput
): Promise<void> {
  const size = input.chunkPackets ?? runPackets;
  const name = cursorOf(day);
  let gate: Gate = ids.fresh
    ? { name, was: unset, unset: { column: "dist", day } }
    : { name, was: ids.from - 1 };

  for (let start = ids.from; start < ids.next; start += size) {
    if (input.allowance.left <= 0) return;
    const through = Math.min(ids.next - 1, start + size - 1);
    const last = through === ids.next - 1;
    const statements = chunkStatements(database, day, { after: start - 1, through, last }, gate);
    spend(input.allowance, await database.batch(statements));
    gate = { name, was: through };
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
  const ids = { from: start, next: range.next, fresh: from === undefined };
  return countChunks(database, day, ids, input);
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
 * const night = await readNight(database, "2026-12-04");
 * await countDistribution(database, night, { on: true, allowance: { left: 20_000, rows: 0 } });
 * // the dist.* cells of 2026-12-04's 5 packets in `metrics`, days.dist "full"
 */
export async function countDistribution(
  database: D1Database,
  night: Night,
  input: DistributionInput
): Promise<void> {
  // Resume the days with an open cursor.
  const prefix = cursorOf("");
  for (const [name, value] of night.cursors) {
    if (!name.startsWith(prefix)) continue;
    await countDay(database, night, name.slice(prefix.length), Number(value) + 1, input);
  }

  // Close the days a failed night never reached.
  const missed = untried(night, "dist", cursorOf);
  if (missed.length > 0) {
    await database.batch(missed.map(day => setStatus(database, day, "dist", "allowance")));
  }

  // Count D when it is not counted yet.
  const entry = entryOf(night, night.day);
  if (!entry || entry.dist !== null || night.cursors.has(cursorOf(night.day))) return;
  await countDay(database, night, night.day, undefined, input);
}
