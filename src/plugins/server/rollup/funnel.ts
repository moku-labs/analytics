/**
 * @file Funnel players by install week (spec 04 "Four more stored metrics" §4): for the install
 * weeks that began in the last 28 days and whose first day is still held, the distinct players
 * on each step, from `packets.steps` (never `facts`). Cut by player hash into
 * `B = ceil(window packets / runPackets)` chunks, of which a read brake on `meta.rows_read` lets
 * `T` run: the measure of the last night scaled to tonight's window, at most 4 chunks, the first
 * night one. One chunk that is the only one upserts straight from its `SELECT`; more chunks add
 * into `funnel_steps_work` and a last batch upserts from it, multiplied by `B / done` and `estimated`
 * when fewer than `B` were done. Beside the total each value keeps `real`, the players none of whose
 * packets counted on the step came from a debug version, for the under-5 rule of the read: a plain
 * count like `behind`, never multiplied. A value that does not change writes no row. Every statement of a
 * chunked count is gated on the cursor `funnel:work` the run read, so two runs over one night add
 * each chunk once. A night resumed after D's funnel was counted does not count it again.
 */
import { funnelDays } from "../bounds";
import { addDays, isoWeek } from "../calendar";
import { counting, type Gate, gateOf, rowsRead } from "../sql";
import { devSql } from "../suppress";
import { maxFunnelChunks, runPackets } from "./bounds";
import { measureOf, plannedOf, type ReadMeasure } from "./brake";
import { type Allowance, entryOf, type Night, spend } from "./night";
import { dropCursor, inChunk, moveCursor, setCursor, setStatus } from "./sql";

/** The cursor of a night whose chunks have not started: SQL `NULL`. */
// oxlint-disable-next-line unicorn/no-null -- SQL NULL of a cursor row that does not exist
const unset = null;

/**
 * How the nightly funnel runs.
 *
 * @example
 * const input: FunnelInput = { on: true, funnelRead: 1_000_000, allowance: { left: 18_000, rows: 0 } };
 */
export type FunnelInput = {
  /** `stepDown` keeps the funnel tonight. */
  on: boolean;
  /** `limits.funnelRead`: rows the night's funnel may read. */
  funnelRead: number;
  /** The night's allowance. */
  allowance: Allowance;
  /** Packets of one chunk; `runPackets` but in tests. */
  chunkPackets?: number;
};

/**
 * What the funnel did tonight.
 *
 * @example
 * const run: FunnelRun = { chunks: 2, done: 1 };
 */
export type FunnelRun = {
  /** `B`: the chunks of the window. */
  chunks: number;
  /** The chunks counted. */
  done: number;
};

/** The packets the funnel reads and the weeks it counts. */
type Window = { lo: number; hi: number; weeks: string[] };

/** The cursor of the read measure. */
const measureCursor = "funnel:read";

/** The cursor of the chunks added into `funnel_steps_work`: the last chunk done, absent when none. */
const workCursor = "funnel:work";

/**
 * The gate of chunk `index`: the cursor holds the chunk before it; the first chunk expects the
 * value the night read (a night that stopped leaves its last chunk there).
 *
 * @param night - The night.
 * @param index - The chunk, from 0.
 * @returns The gate.
 */
function gateAt(night: Night, index: number): Gate {
  if (index > 0) return { name: workCursor, was: index - 1 };
  return { name: workCursor, was: night.cursors.get(workCursor) ?? unset };
}

/** Days of a week: an install week runs Monday to Sunday. */
const daysInWeek = 7;

/**
 * Days a day is past its Monday: 0 on a Monday, 6 on a Sunday (`getUTCDay` counts from Sunday).
 *
 * @param day - The UTC day.
 * @returns The days since its Monday.
 */
const mondayOffset = (day: string) =>
  (new Date(`${day}T00:00:00Z`).getUTCDay() + daysInWeek - 1) % daysInWeek;

/**
 * The window of the night: the weeks whose Monday is within the last 28 days and whose first
 * packets are all held, and the packet ids from the first of those weeks to the end of D.
 *
 * @param night - The night.
 * @returns The window; `lo` equals `hi` when no packet falls in it.
 */
function windowOf(night: Night): Window {
  // The window ends with D: at the first id of a later day, else after the highest id.
  const from = addDays(night.day, -funnelDays);
  const hi = night.entries.find(entry => entry.day > night.day)?.firstId ?? night.high + 1;

  // Each Monday from the first one in the window: a week whose first packets were cut is left out.
  const firstMonday = addDays(from, (daysInWeek - mondayOffset(from)) % daysInWeek);
  const weeks: string[] = [];
  let lo = hi;
  for (let monday = firstMonday; monday <= night.day; monday = addDays(monday, daysInWeek)) {
    const first = night.entries.find(entry => entry.day >= monday)?.firstId ?? hi;
    if (first < night.low) continue;
    weeks.push(isoWeek(monday));
    lo = Math.min(lo, first);
  }
  return { lo, hi: Math.max(lo, hi), weeks };
}

/**
 * Whether D's funnel is still to count tonight: D has no `days` row or no funnel status yet, or a
 * chunked count left `funnel:work` open. A night resumed after its funnel was counted skips it, as
 * the distributions and the players per cell skip a day they counted, so it neither reads the
 * window again nor turns a `full` funnel into `allowance`.
 *
 * @param night - The night.
 * @returns `true` when the funnel runs tonight.
 * @example
 * isFunnelOpen(await readNight(database, "2026-12-13")); // false: days.funnel "full", no funnel:work
 */
export function isFunnelOpen(night: Night): boolean {
  const entry = entryOf(night, night.day);
  return !entry || entry.funnel === null || night.cursors.has(workCursor);
}

/**
 * Each player once a week and step, with its largest sample, as rows of `seen`; `dev` is 1 when one
 * of the packets counted for the player on the step came from a debug version.
 */
const seen = `seen AS (SELECT p.install_week AS week, j.value AS step, p.player, MAX(p.sample) AS sample,
    MAX(${devSql()}) AS dev
  FROM packets p, json_each(NULLIF(p.steps, '')) j
  WHERE p.id >= ?1 AND p.id < ?2 AND p.steps <> '' AND p.install_week IN (SELECT value FROM json_each(?3))
    AND ${inChunk}
  GROUP BY 1, 2, 3)`;

/** Track and step of a stored step `track + U+001F + step:event`. */
const trackStep =
  "substr(step, 1, instr(step, char(31)) - 1), substr(step, instr(step, char(31)) + 1)";

/** Replaces a funnel value unless it is the same. */
const replaceFunnel = `ON CONFLICT DO UPDATE SET players = excluded.players, behind = excluded.behind,
  real = excluded.real, estimated = excluded.estimated WHERE funnel_steps.players IS NOT excluded.players
  OR funnel_steps.behind IS NOT excluded.behind OR funnel_steps.real IS NOT excluded.real
  OR funnel_steps.estimated IS NOT excluded.estimated`;

/**
 * One chunk counted straight into `funnel_steps`, for a window that is one chunk.
 *
 * @param database - The game database.
 * @param window - The window.
 * @returns The statement.
 */
function wholeCount(database: D1Database, window: Window): D1PreparedStatement {
  return database
    .prepare(
      `WITH ${seen}
       INSERT INTO funnel_steps (week, track, step, players, behind, real, estimated)
       SELECT week, ${trackStep}, SUM(sample), COUNT(*), SUM(1 - dev), SUM(sample) <> COUNT(*) FROM seen
       WHERE true GROUP BY week, step ${replaceFunnel}`
    )
    .bind(window.lo, window.hi, JSON.stringify(window.weeks), 1, 0);
}

/**
 * One chunk added into `funnel_steps_work`, only while the cursor holds what the run read.
 *
 * @param database - The game database.
 * @param window - The window.
 * @param chunk - The chunk and the number of chunks.
 * @param chunk.index - The chunk, from 0.
 * @param chunk.of - The number of chunks.
 * @param gate - The cursor the run read.
 * @returns The statement.
 */
function chunkCount(
  database: D1Database,
  window: Window,
  chunk: { index: number; of: number },
  gate: Gate
): D1PreparedStatement {
  const gated = gateOf(gate, 6);
  return database
    .prepare(
      `WITH ${seen}
       INSERT INTO funnel_steps_work (week, track, step, players, behind, real)
       SELECT week, ${trackStep}, SUM(sample), COUNT(*), SUM(1 - dev) FROM seen WHERE ${gated.sql} GROUP BY week, step
       ON CONFLICT DO UPDATE SET players = funnel_steps_work.players + excluded.players,
         behind = funnel_steps_work.behind + excluded.behind, real = funnel_steps_work.real + excluded.real`
    )
    .bind(
      window.lo,
      window.hi,
      JSON.stringify(window.weeks),
      chunk.of,
      chunk.index,
      ...gated.values
    );
}

/**
 * The empty scratch table before the first chunk, only while the cursor holds what the run read.
 *
 * @param database - The game database.
 * @param gate - The cursor the run read.
 * @returns The statement.
 */
function clearWork(database: D1Database, gate: Gate): D1PreparedStatement {
  const gated = gateOf(gate, 1);
  return database.prepare(`DELETE FROM funnel_steps_work WHERE ${gated.sql}`).bind(...gated.values);
}

/**
 * The last batch after the chunks: the values from `funnel_steps_work`, times `B / done` (`behind`
 * and `real` as counted), `estimated` when fewer than `B` were done or a player was sampled; then the scratch rows and the cursor go.
 * Each statement runs only while the cursor holds the last chunk this run did.
 *
 * @param database - The game database.
 * @param night - The night.
 * @param run - The chunks and those done.
 * @returns The statements.
 */
function finalStatements(
  database: D1Database,
  night: Night,
  run: FunnelRun
): D1PreparedStatement[] {
  const gate: Gate = { name: workCursor, was: run.done - 1 };
  const gated = gateOf(gate, 3);
  return [
    ...counting(database, [
      database
        .prepare(
          `INSERT INTO funnel_steps (week, track, step, players, behind, real, estimated)
           SELECT week, track, step, players * ?1 / ?2, behind, real, ?2 < ?1 OR players <> behind
           FROM funnel_steps_work WHERE ${gated.sql} ${replaceFunnel}`
        )
        .bind(run.chunks, run.done, ...gated.values)
    ]),
    clearWork(database, gate),
    setStatus(database, night.day, "funnel", run.done < run.chunks ? "part" : "full", gate),
    dropCursor(database, workCursor, gate)
  ];
}

/**
 * Whether the next chunk may run: one is still planned, the night has rows left, and the first
 * chunk runs unbraked while a later one needs the reads so far and its guess within `funnelRead`.
 *
 * @param input - How the funnel runs.
 * @param run - The chunks planned and done, the rows read so far and the guess of the next chunk.
 * @param run.planned - `T`.
 * @param run.done - The chunks done.
 * @param run.read - The rows read so far.
 * @param run.next - The larger of the guess and the last chunk's reads.
 * @returns Whether to run the next chunk.
 */
function mayRunChunk(
  input: FunnelInput,
  run: { planned: number; done: number; read: number; next: number }
): boolean {
  const isPlanned = run.done < run.planned;
  const hasAllowance = input.allowance.left > 0;
  const fitsBrake = run.done === 0 || run.read + run.next <= input.funnelRead;
  return isPlanned && hasAllowance && fitsBrake;
}

/**
 * The batch of one chunk added into `funnel_steps_work`, gated on the cursor the run read: the first
 * chunk empties the scratch table before it, and every chunk moves the cursor to itself.
 *
 * @param database - The game database.
 * @param window - The window.
 * @param chunk - The chunk and the number of chunks.
 * @param chunk.index - The chunk, from 0.
 * @param chunk.of - The number of chunks.
 * @param gate - The cursor the run read.
 * @returns The statements.
 */
function chunkStatements(
  database: D1Database,
  window: Window,
  chunk: { index: number; of: number },
  gate: Gate
): D1PreparedStatement[] {
  const clear = chunk.index === 0 ? [clearWork(database, gate)] : [];
  const count = counting(database, [chunkCount(database, window, chunk, gate)]);
  return [...clear, ...count, moveCursor(database, gate, chunk.index)];
}

/**
 * Runs the chunks into `funnel_steps_work` while the brake and the allowance allow, then the last batch.
 *
 * @param database - The game database.
 * @param night - The night.
 * @param window - The window.
 * @param plan - `B`, `T`, the guess and the input.
 * @param plan.chunks - `B`.
 * @param plan.planned - `T`.
 * @param plan.guess - The guess of one chunk's reads.
 * @param plan.input - How the funnel runs.
 * @returns The chunks done and the rows read.
 */
async function runChunks(
  database: D1Database,
  night: Night,
  window: Window,
  plan: { chunks: number; planned: number; guess: number; input: FunnelInput }
): Promise<{ done: number; read: number }> {
  const { chunks, planned, input } = plan;
  let read = 0;
  let next = plan.guess;
  let done = 0;
  while (mayRunChunk(input, { planned, done, read, next })) {
    // Gate the chunk on the cursor the chunk before it moved, and run its batch.
    const chunk = { index: done, of: chunks };
    const statements = chunkStatements(database, window, chunk, gateAt(night, done));
    const results = await database.batch(statements);

    // Spend the allowance, and add the chunk's reads to the brake.
    spend(input.allowance, results);
    const chunkRead = rowsRead(results);
    read += chunkRead;
    next = Math.max(next, chunkRead);
    done += 1;
  }

  // Upsert the values the chunks added, scaled by `B / done`, and close D's funnel.
  if (done === 0) return { done, read };
  const final = await database.batch(finalStatements(database, night, { chunks, done }));
  spend(input.allowance, final);
  return { done, read: read + rowsRead(final) };
}

/**
 * The nightly funnel count. `days.funnel` of D: `full` when all `B` chunks were done, `part` when
 * fewer, `allowance` when none. The rows read per chunk are kept in `funnel:read` for the next
 * night, written only when they changed.
 *
 * @param database - The game database.
 * @param night - The night.
 * @param input - How the funnel runs.
 * @returns The chunks of the window and those done.
 * @example
 * const night = await readNight(database, "2026-12-13");
 * const input = { on: true, funnelRead: 1_000_000, allowance: { left: 20_000, rows: 0 } };
 * await countFunnel(database, night, input); // { chunks: 1, done: 1 }: 7 packets, funnel "full"
 */
export async function countFunnel(
  database: D1Database,
  night: Night,
  input: FunnelInput
): Promise<FunnelRun> {
  // Size the window and plan its chunks under the read brake.
  const window = windowOf(night);
  const packets = window.hi - window.lo;
  const chunks = Math.ceil(packets / (input.chunkPackets ?? runPackets));
  const { planned, guess } = plannedOf(
    measureOf(night, measureCursor),
    packets,
    chunks,
    input.funnelRead,
    maxFunnelChunks
  );

  // Skip tonight when stepDown, the brake or the allowance says so.
  const isSkipped = !input.on || (chunks > 0 && planned === 0) || input.allowance.left <= 0;
  if (isSkipped) {
    await database.batch([setStatus(database, night.day, "funnel", "allowance")]);
    return { chunks, done: 0 };
  }

  // Count in one chunk or in several, and keep the measure for the next night.
  const result =
    chunks <= 1
      ? await runWhole(database, night, window, input)
      : await runChunks(database, night, window, { chunks, planned, guess, input });
  if (result.done > 0) {
    const measure: ReadMeasure = { rows: Math.ceil(result.read / result.done), packets };
    await database.batch([setCursor(database, measureCursor, JSON.stringify(measure))]);
  }
  return { chunks, done: result.done };
}

/**
 * The window in one chunk, straight from its `SELECT`, with `days.funnel` in the same batch.
 *
 * @param database - The game database.
 * @param night - The night.
 * @param window - The window.
 * @param input - How the funnel runs.
 * @returns One chunk done (none for an empty window) and the rows read.
 */
async function runWhole(
  database: D1Database,
  night: Night,
  window: Window,
  input: FunnelInput
): Promise<{ done: number; read: number }> {
  const statements = [
    ...counting(database, [wholeCount(database, window)]),
    setStatus(database, night.day, "funnel", "full")
  ];
  const results = await database.batch(statements);
  spend(input.allowance, results);
  return { done: window.hi > window.lo ? 1 : 0, read: rowsRead(results) };
}
