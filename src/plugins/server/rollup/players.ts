/**
 * @file Players per metric cell (spec 04 "Players per metric cell", as changed after the
 * measurement of build stage 4): for the day D that ended, `metric_players` gets the distinct
 * players of each cell at four levels (version and platform, the version alone, the platform
 * alone, all) and, for a metric with a second key, the same four with `k2` `'*'`. The day is cut
 * by player hash into `B = ceil(packets / playersPackets)` chunks, one `batch()` each; chunks add
 * up because their players are disjoint. A read brake on `meta.rows_read` (`limits.playersRead`)
 * lets the night run the chunks whose guessed reads fit, at most `B` and 20, one without a
 * measure. All `B` done: `days.players` is `full`; fewer: `part` with `days.players_scale`
 * `B / done`; none: `allowance`. The stored rows stay as counted. A run with a budget of calls
 * plans no more chunks than it may make, so a budget stop never falls between chunks: the last
 * planned chunk closes D in its own batch. A run that fails between chunks leaves the cursor
 * `players:D`; the next run removes D's partial rows and closes D as `allowance` or `raw-cut`.
 */
import { counting, type Gate, gateOf, rowsRead } from "../sql";
import { maxChunks, playersPackets } from "./bounds";
import { measureOf, plannedOf, type ReadMeasure } from "./brake";
import { type Allowance, entryOf, type Night, rangeOf, spend, untried } from "./night";
import { dropCursor, inChunk, moveCursor, notPerPlayer, setCursor, setStatus } from "./sql";

/** The cursor of a day whose first chunk has not run: SQL `NULL`. */
// oxlint-disable-next-line unicorn/no-null -- SQL NULL of a cursor row that does not exist
const unset = null;

/**
 * How the nightly players per cell run.
 *
 * @example
 * const input: PlayersInput = { on: true, playersRead: 1_000_000, allowance: { left: 18_000, rows: 0 } };
 */
export type PlayersInput = {
  /** `stepDown` keeps the player cells tonight. */
  on: boolean;
  /** `limits.playersRead`: rows the night's count may read. */
  playersRead: number;
  /** The night's allowance. */
  allowance: Allowance;
  /** Packets of one chunk; `playersPackets` but in tests. */
  chunkPackets?: number;
  /**
   * The batches the run's budget still allows, read when D's count starts: the chunks planned
   * never pass it, so the day closes inside the budget. No bound without it.
   */
  calls?: () => number;
};

/**
 * What the players count did tonight for D.
 *
 * @example
 * const run: PlayersRun = { chunks: 2, done: 1 };
 */
export type PlayersRun = {
  /** `B`: D's chunks; 0 when D was not counted tonight. */
  chunks: number;
  /** The chunks counted. */
  done: number;
};

/** The cursor of the read measure. */
const measureCursor = "players:read";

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
 * @param gate - The cursor the run read: a run that lost the race adds nothing.
 * @returns The statement.
 */
function chunkCells(
  database: D1Database,
  day: string,
  range: { first: number; next: number },
  chunk: { index: number; of: number },
  gate: Gate
): D1PreparedStatement {
  const gated = gateOf(gate, 6);
  return database
    .prepare(
      `WITH keyed AS MATERIALIZED (SELECT DISTINCT metric FROM metrics WHERE day = ?1 AND k2 <> ''),
       finest AS MATERIALIZED (SELECT f.value ->> 0 AS metric, p.version, p.platform,
           f.value ->> 1 AS k1, f.value ->> 2 AS k2, p.player, MAX(p.sample) AS sample
         FROM packets p, json_each(p.facts) f
         WHERE p.id >= ?2 AND p.id < ?3 AND ${inChunk} AND ${notPerPlayer("f.value ->> 0")}
         GROUP BY 1, 2, 3, 4, 5, 6),
       levels(v, pl, k) AS (VALUES (0, 0, 0), (0, 1, 0), (1, 0, 0), (1, 1, 0), (0, 0, 1), (0, 1, 1), (1, 0, 1), (1, 1, 1)),
       spread AS (SELECT c.metric, IIF(l.v, '*', c.version) AS version, IIF(l.pl, '*', c.platform) AS platform,
           c.k1, IIF(l.k, '*', c.k2) AS k2, c.player, MAX(c.sample) AS sample
         FROM finest c JOIN levels l ON l.k = 0 OR c.metric IN (SELECT metric FROM keyed)
         GROUP BY 1, 2, 3, 4, 5, 6)
       INSERT INTO metric_players (day, metric, version, platform, k1, k2, players, behind)
       SELECT ?1, metric, version, platform, k1, k2, SUM(sample), COUNT(*) FROM spread
       WHERE ${gated.sql} GROUP BY 2, 3, 4, 5, 6
       ON CONFLICT DO UPDATE SET players = metric_players.players + excluded.players,
         behind = metric_players.behind + excluded.behind`
    )
    .bind(day, range.first, range.next, chunk.of, chunk.index, ...gated.values);
}

/**
 * The gate of chunk `index` of D: the cursor `players:D` holds the chunk before it; the first
 * chunk needs no cursor and `days.players` still unset.
 *
 * @param day - The day D.
 * @param index - The chunk, from 0.
 * @returns The gate.
 */
function gateAt(day: string, index: number): Gate {
  const name = cursorOf(day);
  if (index > 0) return { name, was: index - 1 };
  return { name, was: unset, unset: { column: "players", day } };
}

/**
 * Closes D after its last chunk done: `full` with scale 1 when all `B` were done, else `part`
 * with scale `B / done`; the open cursor of D goes. Writes nothing that already holds, and
 * nothing when another run moved the cursor meanwhile.
 *
 * @param database - The game database.
 * @param day - The day D.
 * @param run - `B` and the chunks done.
 * @param gate - The cursor the run read before the closing.
 * @returns The statements.
 */
function closeDay(
  database: D1Database,
  day: string,
  run: PlayersRun,
  gate: Gate
): D1PreparedStatement[] {
  const gated = gateOf(gate, 4);
  return [
    database
      .prepare(
        `UPDATE days SET players = ?2, players_scale = ?3 WHERE day = ?1
         AND (players IS NOT ?2 OR players_scale IS NOT ?3) AND ${gated.sql}`
      )
      .bind(day, run.done < run.chunks ? "part" : "full", run.chunks / run.done, ...gated.values),
    dropCursor(database, cursorOf(day), gate)
  ];
}

/**
 * Removes the partial rows of a day a run failed in, and closes it.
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
 * @param planned - The chunks the brake allows tonight.
 * @returns `raw-cut`, `allowance` or `undefined`.
 */
function refusalOf(night: Night, input: PlayersInput, planned: number): string | undefined {
  const range = rangeOf(night, night.day);
  if (!range || range.first < night.low) return "raw-cut";
  const fits = input.on && planned > 0 && input.allowance.left > 0;
  return fits ? undefined : "allowance";
}

/**
 * Whether the next chunk may run: one is still planned, and the first chunk runs unbraked while a
 * later one needs rows left in the night and the reads so far plus its guess within `playersRead`.
 *
 * @param input - How the run goes.
 * @param run - The chunks planned and done, the rows read so far and the guess of the next chunk.
 * @param run.planned - The chunks planned.
 * @param run.done - The chunks done.
 * @param run.read - The rows read so far.
 * @param run.next - The larger of the guess and the last chunk's reads.
 * @returns Whether to run the next chunk.
 */
function mayRunChunk(
  input: PlayersInput,
  run: { planned: number; done: number; read: number; next: number }
): boolean {
  const isPlanned = run.done < run.planned;
  const fitsBrake =
    run.done === 0 || (input.allowance.left > 0 && run.read + run.next <= input.playersRead);
  return isPlanned && fitsBrake;
}

/**
 * The batch of chunk `done` of D, gated on the cursor the chunk before it moved: the upsert, then
 * D closed when it is the last chunk planned, else the cursor moved to it.
 *
 * @param database - The game database.
 * @param night - The night.
 * @param run - The chunk, the chunks planned and `B`.
 * @param run.done - The chunks done before this one: its index.
 * @param run.planned - The chunks planned.
 * @param run.chunks - `B`.
 * @param gate - The cursor the run read.
 * @returns The statements.
 */
function chunkStatements(
  database: D1Database,
  night: Night,
  run: { done: number; planned: number; chunks: number },
  gate: Gate
): D1PreparedStatement[] {
  const day = night.day;
  const range = rangeOf(night, day) ?? { first: 0, next: 0 };
  const isLastPlanned = run.done === run.planned - 1;
  const marks = isLastPlanned
    ? closeDay(database, day, { chunks: run.chunks, done: run.planned }, gate)
    : [moveCursor(database, gate, run.done)];
  const chunk = { index: run.done, of: run.chunks };
  return [...counting(database, [chunkCells(database, day, range, chunk, gate)]), ...marks];
}

/**
 * Runs the planned chunks while the brake and the allowance allow: after each chunk its real
 * `rows_read` is added, and the next chunk runs only when the sum and the larger of the guess
 * and the last chunk's reads stay within `playersRead`. The planned last chunk closes D in its
 * own batch; a chunk before it keeps the cursor `players:D`.
 *
 * @param database - The game database.
 * @param night - The night.
 * @param plan - `B`, the chunks planned, the guess and the input.
 * @param plan.chunks - `B`.
 * @param plan.planned - The chunks planned.
 * @param plan.guess - The guess of one chunk's reads.
 * @param plan.input - How the run goes.
 * @returns The chunks done and the rows they read.
 */
async function runChunks(
  database: D1Database,
  night: Night,
  plan: { chunks: number; planned: number; guess: number; input: PlayersInput }
): Promise<{ done: number; read: number }> {
  const { chunks, planned, input } = plan;
  let read = 0;
  let next = plan.guess;
  let done = 0;
  while (mayRunChunk(input, { planned, done, read, next })) {
    // Gate the chunk, closing the day when it is the last planned, and run its batch.
    const statements = chunkStatements(
      database,
      night,
      { done, planned, chunks },
      gateAt(night.day, done)
    );
    const results = await database.batch(statements);

    // Spend the allowance, and add the chunk's reads to the brake.
    spend(input.allowance, results);
    const chunkRead = rowsRead(results);
    read += chunkRead;
    next = Math.max(next, chunkRead);
    done += 1;
  }

  // The brake or the allowance stopped before the last planned chunk: close D with what was done.
  if (done < planned) {
    await database.batch(closeDay(database, night.day, { chunks, done }, gateAt(night.day, done)));
  }
  return { done, read };
}

/**
 * Counts D within the brake, the allowance and the calls the run has left, then keeps the rows
 * one chunk read for the next night (written only when it changed).
 *
 * @param database - The game database.
 * @param night - The night.
 * @param input - How the run goes.
 * @returns `B` and the chunks done.
 */
async function countDay(
  database: D1Database,
  night: Night,
  input: PlayersInput
): Promise<PlayersRun> {
  // Size D's chunks and plan them under the brake and the calls the run has left.
  const day = night.day;
  const range = rangeOf(night, day) ?? { first: 0, next: 0 };
  const packets = range.next - range.first;
  const chunks = Math.max(1, Math.ceil(packets / (input.chunkPackets ?? playersPackets)));
  const brake = plannedOf(
    measureOf(night, measureCursor),
    packets,
    chunks,
    input.playersRead,
    maxChunks
  );
  const planned = Math.min(brake.planned, input.calls?.() ?? brake.planned);

  // Refuse when D cannot be counted tonight.
  const refusal = refusalOf(night, input, planned);
  if (refusal) {
    await database.batch([setStatus(database, day, "players", refusal)]);
    return { chunks, done: 0 };
  }

  // Run the chunks and keep the measure for the next night.
  const plan = { chunks, planned, guess: brake.guess, input };
  const { done, read } = await runChunks(database, night, plan);
  const measure: ReadMeasure = { rows: Math.ceil(read / done), packets };
  await database.batch([setCursor(database, measureCursor, JSON.stringify(measure))]);
  return { chunks, done };
}

/**
 * The nightly players per cell: closes every day a run failed in, and as `allowance` every
 * earlier day a failed night never reached, then counts D when it has packets and was not tried
 * yet.
 *
 * @param database - The game database.
 * @param night - The night.
 * @param input - How the run goes.
 * @returns `B` of D and the chunks done; both 0 when D was not counted tonight. A failed batch
 * rejects and leaves the cursor.
 * @example
 * const night = await readNight(database, "2026-12-04");
 * const input = { on: true, playersRead: 1_000_000, allowance: { left: 20_000, rows: 0 } };
 * await countPlayers(database, night, input); // { chunks: 1, done: 1 }: 5 packets, players "full"
 */
export async function countPlayers(
  database: D1Database,
  night: Night,
  input: PlayersInput
): Promise<PlayersRun> {
  const prefix = cursorOf("");
  for (const name of night.cursors.keys()) {
    if (name.startsWith(prefix) && name !== measureCursor) {
      await dropPartial(database, night, name.slice(prefix.length));
    }
  }
  const missed = untried(night, "players", cursorOf);
  if (missed.length > 0) {
    await database.batch(missed.map(day => setStatus(database, day, "players", "allowance")));
  }
  const entry = entryOf(night, night.day);
  if (!entry || entry.players !== null || night.cursors.has(cursorOf(night.day))) {
    return { chunks: 0, done: 0 };
  }
  return countDay(database, night, input);
}
