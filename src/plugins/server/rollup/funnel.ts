/**
 * @file Funnel players by install week (spec 04 "Four more stored metrics" §4): for the install
 * weeks that began in the last 28 days and whose first day is still held, the distinct players
 * on each step, from `packets.steps` (never `facts`). Cut by player hash into
 * `B = ceil(window packets / runPackets)` chunks, of which a read brake on `meta.rows_read` lets
 * `T` run: the measure of the last night scaled to tonight's window, at most 4 chunks, the first
 * night one. One chunk that is the only one upserts straight from its `SELECT`; more chunks add
 * into `funnel_work` and a last batch upserts from it, multiplied by `B / done` and `estimated`
 * when fewer than `B` were done. A value that does not change writes no row.
 */
import { addDays, isoWeek } from "../calendar";
import { funnelDays, maxFunnelChunks, runPackets } from "./bounds";
import { type Allowance, type Night, spend } from "./night";
import { counting, inChunk, rowsRead, setCursor, setStatus } from "./sql";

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

/** The read measure kept in the cursor `funnel:read`. */
type Measure = { rows: number; packets: number };

/** The cursor of the read measure. */
const measureCursor = "funnel:read";

/**
 * Days a day is past its Monday: 0 on a Monday, 6 on a Sunday.
 *
 * @param day - The UTC day.
 * @returns The days since its Monday.
 */
const mondayOffset = (day: string) => (new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7;

/**
 * The window of the night: the weeks whose Monday is within the last 28 days and whose first
 * packets are all held, and the packet ids from the first of those weeks to the end of D.
 *
 * @param night - The night.
 * @returns The window; `lo` equals `hi` when no packet falls in it.
 */
function windowOf(night: Night): Window {
  const from = addDays(night.day, -funnelDays);
  const hi = night.entries.find(entry => entry.day > night.day)?.firstId ?? night.high + 1;
  const weeks: string[] = [];
  let lo = hi;
  for (let monday = addDays(from, (7 - mondayOffset(from)) % 7); monday <= night.day; ) {
    const first = night.entries.find(entry => entry.day >= monday)?.firstId ?? hi;
    if (first >= night.low) {
      weeks.push(isoWeek(monday));
      lo = Math.min(lo, first);
    }
    monday = addDays(monday, 7);
  }
  return { lo, hi: Math.max(lo, hi), weeks };
}

/** Each player once a week and step, with its largest sample, as rows of `seen`. */
const seen = `seen AS (SELECT p.install_week AS week, j.value AS step, p.player, MAX(p.sample) AS sample
  FROM packets p, json_each(NULLIF(p.steps, '')) j
  WHERE p.id >= ?1 AND p.id < ?2 AND p.steps <> '' AND p.install_week IN (SELECT value FROM json_each(?3))
    AND ${inChunk}
  GROUP BY 1, 2, 3)`;

/** Track and step of a stored step `track + U+001F + step:event`. */
const trackStep =
  "substr(step, 1, instr(step, char(31)) - 1), substr(step, instr(step, char(31)) + 1)";

/** Replaces a funnel value unless it is the same. */
const replaceFunnel = `ON CONFLICT DO UPDATE SET players = excluded.players, behind = excluded.behind,
  estimated = excluded.estimated WHERE funnel_players.players IS NOT excluded.players
  OR funnel_players.behind IS NOT excluded.behind OR funnel_players.estimated IS NOT excluded.estimated`;

/**
 * One chunk counted straight into `funnel_players`, for a window that is one chunk.
 *
 * @param database - The game database.
 * @param window - The window.
 * @returns The statement.
 */
function wholeCount(database: D1Database, window: Window): D1PreparedStatement {
  return database
    .prepare(
      `WITH ${seen}
       INSERT INTO funnel_players (week, track, step, players, behind, estimated)
       SELECT week, ${trackStep}, SUM(sample), COUNT(*), SUM(sample) <> COUNT(*) FROM seen
       WHERE true GROUP BY week, step ${replaceFunnel}`
    )
    .bind(window.lo, window.hi, JSON.stringify(window.weeks), 1, 0);
}

/**
 * One chunk added into `funnel_work`.
 *
 * @param database - The game database.
 * @param window - The window.
 * @param chunk - The chunk and the number of chunks.
 * @param chunk.index - The chunk, from 0.
 * @param chunk.of - The number of chunks.
 * @returns The statement.
 */
function chunkCount(
  database: D1Database,
  window: Window,
  chunk: { index: number; of: number }
): D1PreparedStatement {
  return database
    .prepare(
      `WITH ${seen}
       INSERT INTO funnel_work (week, track, step, players, behind)
       SELECT week, ${trackStep}, SUM(sample), COUNT(*) FROM seen WHERE true GROUP BY week, step
       ON CONFLICT DO UPDATE SET players = funnel_work.players + excluded.players,
         behind = funnel_work.behind + excluded.behind`
    )
    .bind(window.lo, window.hi, JSON.stringify(window.weeks), chunk.of, chunk.index);
}

/**
 * The last batch after the chunks: the values from `funnel_work`, times `B / done`, `estimated`
 * when fewer than `B` were done or a player was sampled; then the scratch rows go.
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
  return [
    ...counting(database, [
      database
        .prepare(
          `INSERT INTO funnel_players (week, track, step, players, behind, estimated)
           SELECT week, track, step, players * ?1 / ?2, behind, ?2 < ?1 OR players <> behind
           FROM funnel_work WHERE true ${replaceFunnel}`
        )
        .bind(run.chunks, run.done)
    ]),
    database.prepare("DELETE FROM funnel_work"),
    setStatus(database, night.day, "funnel", run.done < run.chunks ? "part" : "full")
  ];
}

/**
 * The chunks tonight may run (`T`): one without a measure; else as many as the guess, the
 * measure scaled to tonight's window, keeps within `funnelRead`, at most `B` and 4.
 *
 * @param measure - The measure of an earlier night, or `undefined`.
 * @param packets - Tonight's window packets.
 * @param chunks - `B`.
 * @param funnelRead - `limits.funnelRead`.
 * @returns `T` and the guess of one chunk's reads.
 */
function plannedOf(
  measure: Measure | undefined,
  packets: number,
  chunks: number,
  funnelRead: number
): { planned: number; guess: number } {
  if (!measure || measure.packets <= 0) return { planned: Math.min(1, chunks), guess: 0 };
  const guess = (measure.rows * packets) / measure.packets;
  const fitting = guess > 0 ? Math.floor(funnelRead / guess) : chunks;
  return { planned: Math.min(fitting, chunks, maxFunnelChunks), guess };
}

/**
 * The measure stored in the cursor, or `undefined`.
 *
 * @param night - The night.
 * @returns The measure.
 */
function measureOf(night: Night): Measure | undefined {
  const stored = night.cursors.get(measureCursor);
  if (typeof stored !== "string") return;
  const parsed: Partial<Measure> = JSON.parse(stored);
  if (typeof parsed.rows !== "number" || typeof parsed.packets !== "number") return;
  return { rows: parsed.rows, packets: parsed.packets };
}

/**
 * Runs the chunks into `funnel_work` while the brake and the allowance allow, then the last batch.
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
  while (
    done < planned &&
    input.allowance.left > 0 &&
    (done === 0 || read + next <= input.funnelRead)
  ) {
    const clear = done === 0 ? [database.prepare("DELETE FROM funnel_work")] : [];
    const count = counting(database, [chunkCount(database, window, { index: done, of: chunks })]);
    const results = await database.batch([...clear, ...count]);
    spend(input.allowance, results);
    const chunkRead = rowsRead(results);
    read += chunkRead;
    next = Math.max(next, chunkRead);
    done += 1;
  }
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
 * await countFunnel(database, night, { on: plan.funnel, funnelRead: row.limits.funnelRead, allowance });
 */
export async function countFunnel(
  database: D1Database,
  night: Night,
  input: FunnelInput
): Promise<FunnelRun> {
  const window = windowOf(night);
  const packets = window.hi - window.lo;
  const chunks = Math.ceil(packets / (input.chunkPackets ?? runPackets));
  const { planned, guess } = plannedOf(measureOf(night), packets, chunks, input.funnelRead);
  if (!input.on || (chunks > 0 && planned === 0) || input.allowance.left <= 0) {
    await database.batch([setStatus(database, night.day, "funnel", "allowance")]);
    return { chunks, done: 0 };
  }
  const result =
    chunks <= 1
      ? await runWhole(database, night, window, input)
      : await runChunks(database, night, window, { chunks, planned, guess, input });
  if (result.done > 0) {
    const measure: Measure = { rows: Math.ceil(result.read / result.done), packets };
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
