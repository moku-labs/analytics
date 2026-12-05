/**
 * @file Players per metric cell (spec 04 "Players per metric cell"): for the day D that ended,
 * `metric_players` gets the distinct players of each cell at four levels (version and platform,
 * the version alone, the platform alone, all) and, for a metric with a second key, the same four
 * with `k2` `'*'`. The day is cut by player hash into `B = ceil(packets / runPackets)` chunks, one
 * `batch()` each; chunks add up because their players are disjoint. `days.players` becomes
 * `full` only in the last chunk's batch. A run that stops between chunks leaves the cursor
 * `players:D`; the next run removes D's partial rows and closes D as `allowance` or `raw-cut`.
 */
import { maxChunks, runPackets } from "./bounds";
import { type Allowance, entryOf, type Night, rangeOf, spend, untried } from "./night";
import { counting, dropCursor, inChunk, notPerPlayer, setCursor, setStatus } from "./sql";

/**
 * How the nightly players per cell run.
 *
 * @example
 * const input: PlayersInput = { on: true, allowance: { left: 18_000, rows: 0 }, chunkPackets: 50_000 };
 */
export type PlayersInput = {
  /** `stepDown` keeps the player cells tonight. */
  on: boolean;
  /** The night's allowance. */
  allowance: Allowance;
  /** Packets of one chunk; `runPackets` but in tests. */
  chunkPackets?: number;
};

/**
 * The cursor of a day whose chunks are not all done.
 *
 * @param day - The day.
 * @returns The cursor name.
 */
const cursorOf = (day: string) => `players:${day}`;

/**
 * The upsert of one chunk: the distinct players of each cell and level, `players` the sum of
 * their samples, `behind` their number, added to what earlier chunks wrote. A metric has a second
 * key when one of D's cells in `metrics` has a `k2`.
 *
 * @param database - The game database.
 * @param day - The day D.
 * @param range - D's first id and the first id after it.
 * @param range.first - D's first packet id.
 * @param range.next - The first id after D.
 * @param chunk - The chunk and the number of chunks.
 * @param chunk.index - The chunk, from 0.
 * @param chunk.of - The number of chunks.
 * @returns The statement.
 */
function chunkCells(
  database: D1Database,
  day: string,
  range: { first: number; next: number },
  chunk: { index: number; of: number }
): D1PreparedStatement {
  return database
    .prepare(
      `WITH keyed AS (SELECT DISTINCT metric FROM metrics WHERE day = ?1 AND k2 <> ''),
       cells AS (SELECT p.player, p.version, p.platform, p.sample,
           f.value ->> 0 AS metric, f.value ->> 1 AS k1, f.value ->> 2 AS k2
         FROM packets p, json_each(p.facts) f WHERE p.id >= ?2 AND p.id < ?3 AND ${inChunk}),
       levels(v, pl, k) AS (VALUES (0, 0, 0), (0, 1, 0), (1, 0, 0), (1, 1, 0), (0, 0, 1), (0, 1, 1), (1, 0, 1), (1, 1, 1)),
       spread AS (SELECT c.metric, IIF(l.v, '*', c.version) AS version, IIF(l.pl, '*', c.platform) AS platform,
           c.k1, IIF(l.k, '*', c.k2) AS k2, c.player, MAX(c.sample) AS sample
         FROM cells c JOIN levels l ON l.k = 0 OR c.metric IN (SELECT metric FROM keyed)
         WHERE ${notPerPlayer("c.metric")} GROUP BY 1, 2, 3, 4, 5, 6)
       INSERT INTO metric_players (day, metric, version, platform, k1, k2, players, behind)
       SELECT ?1, metric, version, platform, k1, k2, SUM(sample), COUNT(*) FROM spread
       WHERE true GROUP BY 2, 3, 4, 5, 6
       ON CONFLICT DO UPDATE SET players = metric_players.players + excluded.players,
         behind = metric_players.behind + excluded.behind`
    )
    .bind(day, range.first, range.next, chunk.of, chunk.index);
}

/**
 * Removes the partial rows of a day a run stopped in, and closes it.
 *
 * @param database - The game database.
 * @param night - The night.
 * @param day - The day.
 * @returns Resolves when written.
 */
async function dropPartial(database: D1Database, night: Night, day: string): Promise<void> {
  const held = (entryOf(night, day)?.firstId ?? 0) >= night.low;
  await database.batch([
    database.prepare("DELETE FROM metric_players WHERE day = ?1").bind(day),
    dropCursor(database, cursorOf(day)),
    setStatus(database, day, "players", held ? "allowance" : "raw-cut")
  ]);
}

/**
 * Why D is not counted tonight, or `undefined` when it is.
 *
 * @param night - The night.
 * @param input - How the run goes.
 * @param chunks - D's number of chunks.
 * @returns `raw-cut`, `allowance` or `undefined`.
 */
function refusalOf(night: Night, input: PlayersInput, chunks: number): string | undefined {
  const range = rangeOf(night, night.day);
  if (!range || range.first < night.low) return "raw-cut";
  const fits = input.on && chunks <= maxChunks && input.allowance.left > 0;
  return fits ? undefined : "allowance";
}

/**
 * Counts D's chunks while the allowance lasts; the last one closes D as `full`.
 *
 * @param database - The game database.
 * @param night - The night.
 * @param input - How the run goes.
 * @returns Resolves when done or stopped.
 */
async function countDay(database: D1Database, night: Night, input: PlayersInput): Promise<void> {
  const day = night.day;
  const range = rangeOf(night, day) ?? { first: 0, next: 0 };
  const chunks = Math.max(
    1,
    Math.ceil((range.next - range.first) / (input.chunkPackets ?? runPackets))
  );
  const refusal = refusalOf(night, input, chunks);
  if (refusal) {
    await database.batch([setStatus(database, day, "players", refusal)]);
    return;
  }
  for (let index = 0; index < chunks; index += 1) {
    if (input.allowance.left <= 0) return;
    const last = index === chunks - 1;
    const marks = last
      ? [dropCursor(database, cursorOf(day)), setStatus(database, day, "players", "full")]
      : [setCursor(database, cursorOf(day), index)];
    const upsert = counting(database, [chunkCells(database, day, range, { index, of: chunks })]);
    spend(input.allowance, await database.batch([...upsert, ...marks]));
  }
}

/**
 * The nightly players per cell: closes every day a run stopped in, and as `allowance` every
 * earlier day a failed night never reached, then counts D when it has packets and was not tried
 * yet.
 *
 * @param database - The game database.
 * @param night - The night.
 * @param input - How the run goes.
 * @returns Resolves when done or stopped; a failed batch rejects and leaves the cursor.
 * @example
 * await countPlayers(database, night, { on: plan.players, allowance });
 */
export async function countPlayers(
  database: D1Database,
  night: Night,
  input: PlayersInput
): Promise<void> {
  const prefix = cursorOf("");
  for (const name of night.cursors.keys()) {
    if (name.startsWith(prefix)) await dropPartial(database, night, name.slice(prefix.length));
  }
  const missed = untried(night, "players", cursorOf);
  if (missed.length > 0) {
    await database.batch(missed.map(day => setStatus(database, day, "players", "allowance")));
  }
  const entry = entryOf(night, night.day);
  if (!entry || entry.players !== null || night.cursors.has(cursorOf(night.day))) return;
  await countDay(database, night, input);
}
