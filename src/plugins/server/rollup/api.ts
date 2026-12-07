/**
 * @file The rollup module: the scheduled runs over every configured game, from a rotating start,
 * under one budget of calls and wall time (delta S1.2). The hourly run counts the packets past the
 * watermark and, from 04:00 UTC, finishes the nights a daily run left; the daily run counts the day
 * that ended, writes `budget_days`, the `night` marker, then runs retention and writes the
 * `retention` marker. No counting happens in JavaScript: a cron invocation has 10 ms of CPU on the
 * Free plan, so every count is SQL in D1 batches. A failing game is reported in its note and does
 * not stop the others; a game the budget stopped says `"calls"` or `"time"`.
 */
import type { WorkerEnv } from "@moku-labs/worker";
import {
  counted,
  hourlyCalls,
  left,
  nightCalls,
  resolveLimit,
  retentionCalls,
  rotated,
  type Spent,
  stopNote,
  watched
} from "../bounds";
import { stepOf } from "../budget";
import { addDays, dayMs, dayOf } from "../calendar";
import type {
  IssuesModule,
  OneRun,
  ProjectsModule,
  RetentionModule,
  RollupApi,
  RunReport,
  ServerContext
} from "../types";
import { dailyRun, isMarked, type NightRun } from "./daily";
import { type HourlyRun, hourlyRun, type NightMarks } from "./hourly";
import { setCursor } from "./sql";

/** One game's entry of a run report. */
type GameReport = RunReport["games"][number];

/** The modules the scheduled runs use. */
type Modules = { projects: ProjectsModule; retention: RetentionModule; issues: IssuesModule };

/** One invocation: the context, the modules, the counted bindings, the budget and its time. */
type Run = {
  ctx: ServerContext;
  modules: Modules;
  env: WorkerEnv;
  spent: Spent;
  now: number;
};

/** What a game's night did: its entry of the report and the markers it left. */
type NightDone = { report: GameReport; marks: NightMarks };

/** The interval of the hourly run, ms: its start moves by one game an hour. */
const hourMs = 3_600_000;

/** The UTC hour from which the hourly run finishes nights. */
const nightsFromHour = 4;

/** Calls every further call of a count keeps: itself, the budget day, retention, two markers. */
const countReserve = 1 + 1 + retentionCalls + 2;

/** A marker that was never read: SQL `NULL`. */
// oxlint-disable-next-line unicorn/no-null -- a marker row that does not exist reads SQL NULL
const unmarked = null;

/** Thrown into a count when its next call would eat the reserve; its message is the note. */
class Stopped extends Error {}

/**
 * The notes of a game's parts as one note: each different one once, in order.
 *
 * @param notes - The parts' notes, `""` for none.
 * @returns The note.
 */
function joined(...notes: string[]): string {
  return [...new Set(notes.filter(note => note !== ""))].join("; ");
}

/**
 * The note of a failed part, logged once without any packet data.
 *
 * @param ctx - The plugin context.
 * @param event - The log event.
 * @param project - The project id.
 * @param error - What was thrown.
 * @returns The note.
 */
function failed(ctx: ServerContext, event: string, project: string, error: unknown): string {
  if (error instanceof Stopped) return error.message;
  const note = error instanceof Error ? error.message : "failed";
  ctx.log.warn(event, { project, note });
  return note;
}

/**
 * The game database of a count: after its first call, every call starts only while the reserve of
 * the count is left, else the count stops with the note `"calls"` or `"time"`.
 *
 * @param database - The game database, on the counted bindings.
 * @param spent - What the invocation has spent.
 * @returns The database that stops the count.
 */
function stopping(database: D1Database, spent: Spent): D1Database {
  let first = true;
  return watched(database, () => {
    if (first) {
      first = false;
      return;
    }
    if (!left(spent, countReserve)) throw new Stopped(stopNote(spent));
  });
}

/**
 * The calls a count on the `stopping` database may still make: each one keeps `countReserve`
 * behind it, as the gate does, and none is left once the wall time is up. The players per cell
 * plan no more chunks than this, so a budget stop never falls between their chunks.
 *
 * @param spent - What the invocation has spent.
 * @returns The calls left, read when asked.
 */
function callsLeftOf(spent: Spent): () => number {
  return () => (left(spent, countReserve) ? spent.limit - spent.calls - countReserve + 1 : 0);
}

/**
 * Writes the day's packets and its last budget step into the shared `budget_days`, for the "all
 * games" card; an unchanged row is not rewritten. It starts only while the count's reserve is left.
 *
 * @param run - The invocation.
 * @param project - The project id.
 * @param night - What the night did.
 * @param budget - Packets a day.
 * @returns Resolves when written.
 */
async function writeBudgetDay(
  run: Run,
  project: string,
  night: NightRun,
  budget: number
): Promise<void> {
  if (night.packets === 0) return;
  if (!left(run.spent, countReserve)) throw new Stopped(stopNote(run.spent));
  await run.modules.projects
    .shared()
    .run(
      run.env,
      "INSERT INTO budget_days (project, day, packets, step) VALUES (?1, ?2, ?3, ?4) ON CONFLICT (project, day) DO UPDATE SET packets = excluded.packets, step = excluded.step WHERE budget_days.packets <> excluded.packets OR budget_days.step <> excluded.step",
      project,
      night.day,
      night.packets,
      stepOf(night.packets, budget, 1)
    );
}

/**
 * Writes a night marker with one call of its own, while one call is left.
 *
 * @param run - The invocation.
 * @param project - The project id.
 * @param name - `night` or `retention`.
 * @param day - The day it marks.
 * @returns `""`, or why it was not written.
 */
async function writeMark(run: Run, project: string, name: string, day: string): Promise<string> {
  if (!left(run.spent, 1)) return stopNote(run.spent);
  const database = run.modules.projects.db(project).prepare(run.env);
  await setCursor(database, name, day).run();
  return "";
}

/**
 * The batch part of the hourly run of one game: the packets past the watermark counted. A game
 * that is unknown or whose count failed has its final report and no run.
 *
 * @param run - The invocation.
 * @param project - The project id.
 * @returns The game's report so far, and what the batch did, if it ran.
 */
async function hourlyBatch(
  run: Run,
  project: string
): Promise<{ report: GameReport; done?: HourlyRun }> {
  try {
    const found = await run.modules.projects.lookup(run.env, project);
    if (!found) return { report: { project, packets: 0, rows: 0, note: "unknown" } };
    const database = run.modules.projects.db(project).prepare(run.env);
    const done = await hourlyRun(database, found.row.limits, run.now);
    return { report: { project, packets: done.packets, rows: done.rows, note: done.note }, done };
  } catch (error) {
    const note = failed(run.ctx, "analytics:hourly-failed", project, error);
    return { report: { project, packets: 0, rows: 0, note } };
  }
}

/**
 * The hourly run of one game: the batch, then the raw fingerprints its share of the calls left may
 * resolve. A failed resolution keeps the batch's report and says so in the note; the raw
 * fingerprints wait, as they do when no call is left for them.
 *
 * @param run - The invocation.
 * @param project - The project id.
 * @param keep - The games still to start after this one, and the calls kept for a night.
 * @param keep.toStart - The games still to start.
 * @param keep.reserve - `nightReserve`: calls kept for a night the hourly run will finish.
 * @returns The game's entry of the report, and what its batch did.
 */
async function hourlyOf(
  run: Run,
  project: string,
  keep: { toStart: number; reserve: (marks: NightMarks) => number }
): Promise<{ report: GameReport; done?: HourlyRun }> {
  // Count the packets past the watermark.
  const batch = await hourlyBatch(run, project);
  const { report, done } = batch;

  // Resolve the raw fingerprints of the window; no window or no calls, nothing to resolve.
  if (!done?.window) return batch;
  const limit = resolveLimit(run.spent, keep.toStart, keep.reserve(done.marks));
  if (limit === 0) return batch;
  try {
    const resolved = await run.modules.issues.resolve(run.env, project, limit, done.window);
    return { report: { ...report, rows: report.rows + resolved.rows }, done };
  } catch (error) {
    const note = failed(run.ctx, "analytics:issues-failed", project, error);
    return { report: { ...report, note }, done };
  }
}

/**
 * The nightly count of one game, its `budget_days` and its `night` marker. Never throws: a failure
 * or a stop is the note, and a count that did not finish writes no marker.
 *
 * @param run - The invocation.
 * @param project - The project id.
 * @param once - Count nothing when the `night` marker is at D already.
 * @returns The rows written, the note, and the markers after the count.
 */
async function countOf(
  run: Run,
  project: string,
  once: boolean
): Promise<{ rows: number; note: string; marks?: NightMarks }> {
  try {
    // Count the night on the stopping database, then write its budget day.
    const found = await run.modules.projects.lookup(run.env, project);
    if (!found) return { rows: 0, note: "unknown" };
    const database = stopping(run.modules.projects.db(project).prepare(run.env), run.spent);
    const options = { once, calls: callsLeftOf(run.spent) };
    const night = await dailyRun(database, found.row.limits, run.now, undefined, options);
    await writeBudgetDay(run, project, night, found.row.budget);

    // Write the `night` marker unless it holds D already.
    if (isMarked(night.marks.night, night.day)) {
      return { rows: night.rows, note: "", marks: night.marks };
    }
    const note = await writeMark(run, project, "night", night.day);
    const marks = note === "" ? { ...night.marks, night: night.day } : night.marks;
    return { rows: night.rows, note, marks };
  } catch (error) {
    return { rows: 0, note: failed(run.ctx, "analytics:daily-failed", project, error) };
  }
}

/**
 * Retention of one game for the day D, then its `retention` marker. Never throws.
 *
 * @param run - The invocation.
 * @param project - The project id.
 * @param day - The day D that ended.
 * @returns The packets deleted, the rows written, the note, and whether the marker is at D.
 */
async function retentionOf(
  run: Run,
  project: string,
  day: string
): Promise<{ packets: number; rows: number; note: string; marked: boolean }> {
  if (!left(run.spent, retentionCalls)) {
    return { packets: 0, rows: 0, note: stopNote(run.spent), marked: false };
  }
  try {
    const report = await run.modules.retention.run(run.env, project, run.now);
    const note = await writeMark(run, project, "retention", day);
    return { packets: report.deleted, rows: report.rows, note, marked: note === "" };
  } catch (error) {
    const note = failed(run.ctx, "analytics:daily-failed", project, error);
    return { packets: 0, rows: 0, note, marked: false };
  }
}

/**
 * The night of one game: the count (skipped when `known` says it is marked), then retention, which
 * runs even when the count failed (a database must never fill up). The scheduled daily run counts
 * and retains whatever the markers say; the hourly run and a hand run (`once`) skip what is marked.
 *
 * @param run - The invocation.
 * @param project - The project id.
 * @param input - Whether to skip marked parts, and the markers already read, if any.
 * @param input.once - Skip a part whose marker is at D.
 * @param input.known - The markers the hourly batch read.
 * @returns The game's entry of the report (`packets`: packets retention deleted) and its markers.
 */
async function nightOf(
  run: Run,
  project: string,
  input: { once: boolean; known?: NightMarks }
): Promise<NightDone> {
  // Count, or skip when the markers already read hold D.
  const day = addDays(dayOf(run.now), -1);
  const skipCount = input.once && input.known !== undefined && isMarked(input.known.night, day);
  const count = skipCount
    ? { rows: 0, note: "", marks: input.known }
    : await countOf(run, project, input.once);
  const marks = count.marks ?? input.known ?? { night: unmarked, retention: unmarked };
  if (count.note === "unknown") {
    return { report: { project, packets: 0, rows: 0, note: "unknown" }, marks };
  }

  // Retain, unless asked to skip a retention already marked at D.
  const isRetentionDone = input.once && isMarked(marks.retention, day);
  if (isRetentionDone) {
    return { report: { project, packets: 0, rows: count.rows, note: count.note }, marks };
  }
  const kept = await retentionOf(run, project, day);

  // Assemble the entry: the count's rows and note with retention's.
  const note = joined(count.note, kept.note);
  const report = { project, packets: kept.packets, rows: count.rows + kept.rows, note };
  return { report, marks: kept.marked ? { ...marks, retention: day } : marks };
}

/**
 * Whether a game's night is not done: a marker older than yesterday.
 *
 * @param marks - The game's markers.
 * @param now - Server time, ms.
 * @returns `true` when its count or its retention of yesterday has not run.
 */
function isOpen(marks: NightMarks, now: number): boolean {
  const day = addDays(dayOf(now), -1);
  return !isMarked(marks.night, day) || !isMarked(marks.retention, day);
}

/** A game whose night is open, with its markers and its entry of the report. */
type OpenNight = { project: string; marks: NightMarks; report: GameReport };

/**
 * From 04:00 UTC, with calls left after every game's hourly work, the hourly run finishes the
 * nights of the games whose markers are older than yesterday, in the run's order. Each night's
 * rows and note go to the game's entry.
 *
 * @param run - The invocation.
 * @param open - The games with an open night, their markers and their entry.
 * @returns Resolves when done or out of calls.
 */
async function finishNights(run: Run, open: OpenNight[]): Promise<void> {
  const day = addDays(dayOf(run.now), -1);
  for (const game of open) {
    const need = isMarked(game.marks.night, day) ? retentionCalls + 1 : nightCalls;
    if (!left(run.spent, need)) return;
    const done = await nightOf(run, game.project, { once: true, known: game.marks });
    game.report.rows += done.report.rows;
    game.report.packets += done.report.packets;
    game.report.note = joined(game.report.note, done.report.note);
  }
}

/**
 * The calls an hourly run keeps from a game's resolve for a night it will finish (`nightReserve`):
 * `nightCalls` from 04:00 UTC while a night is open, one found so far or the game's own; else 0.
 *
 * @param open - The games found with an open night so far; it grows while the run goes.
 * @param late - The run is at or past 04:00 UTC.
 * @param run - The invocation.
 * @returns The reserve of a game, from the markers its batch read.
 */
function nightReserve(
  open: readonly OpenNight[],
  late: boolean,
  run: Run
): (marks: NightMarks) => number {
  return marks => {
    const anyOpen = open.length > 0 || isOpen(marks, run.now);
    return late && anyOpen ? nightCalls : 0;
  };
}

/**
 * The scheduled hourly run: every game from the hour's rotating start while `hourlyCalls` are
 * left, then the open nights from 04:00 UTC.
 *
 * @param run - The invocation.
 * @param games - The configured games.
 * @returns The report.
 */
async function hourlyAll(run: Run, games: string[]): Promise<RunReport> {
  // Order the games from the hour's start; from 04:00 UTC the run also finishes nights.
  const order = rotated(games, run.now, hourMs);
  const late = new Date(run.now).getUTCHours() >= nightsFromHour;
  const reports: GameReport[] = [];
  const open: OpenNight[] = [];
  const reserve = nightReserve(open, late, run);

  // Run each game's hourly work while calls last, and note the games whose night is open.
  for (const [index, project] of order.entries()) {
    if (!left(run.spent, hourlyCalls)) break;
    const toStart = order.length - index - 1;
    const { report, done } = await hourlyOf(run, project, { toStart, reserve });
    reports.push(report);
    if (done && isOpen(done.marks, run.now)) open.push({ project, marks: done.marks, report });
  }

  // Finish the open nights from 04:00 UTC.
  if (late) await finishNights(run, open);
  return { kind: "hourly", games: reports, left: order.length - reports.length };
}

/**
 * The scheduled daily run: every game from the day's rotating start while `nightCalls` are left.
 *
 * @param run - The invocation.
 * @param games - The configured games.
 * @returns The report.
 */
async function dailyAll(run: Run, games: string[]): Promise<RunReport> {
  // The start moves by one game a day.
  const order = rotated(games, run.now, dayMs);
  const reports: GameReport[] = [];
  for (const project of order) {
    if (!left(run.spent, nightCalls)) break;
    const done = await nightOf(run, project, { once: false });
    reports.push(done.report);
  }
  return { kind: "daily", games: reports, left: order.length - reports.length };
}

/**
 * Builds the rollup module: `hourly` and `daily` over every configured game, and the one-game runs
 * of `projects.run`.
 *
 * @param ctx - The plugin context.
 * @param modules - The projects, retention and issues modules.
 * @param modules.projects - The projects module.
 * @param modules.retention - The retention module.
 * @param modules.issues - The issues module.
 * @returns The rollup API; `hourlyOne` and `nightOne` take bindings the caller counted into `spent`.
 */
export function createRollupApi(ctx: ServerContext, modules: Modules) {
  // The invocations: a scheduled one counts its own calls, a one-game run uses the caller's.
  const games = () => Object.keys(ctx.config.projects);
  const invocation = (env: WorkerEnv): Run => {
    const spent: Spent = { started: Date.now(), calls: 0, limit: ctx.config.subrequests };
    return { ctx, modules, env: counted(spent, env), spent, now: spent.started };
  };
  const one = (env: WorkerEnv, spent: Spent): Run => ({
    ctx,
    modules,
    env,
    spent,
    now: Date.now()
  });

  // The scheduled runs over every configured game.
  const api: RollupApi = {
    hourly: async env => hourlyAll(invocation(env), games()),
    daily: async env => dailyAll(invocation(env), games())
  };

  // The one-game runs of `projects.run`.
  const hourlyOne = async (env: WorkerEnv, project: string, spent: Spent): Promise<OneRun> => {
    if (!left(spent, hourlyCalls)) return { done: false, rows: 0, note: stopNote(spent) };
    const run = one(env, spent);
    const { report, done } = await hourlyOf(run, project, { toStart: 0, reserve: () => 0 });
    return {
      done: done?.reached === true,
      rows: report.rows,
      note: report.note
    };
  };
  const nightOne = async (env: WorkerEnv, project: string, spent: Spent): Promise<OneRun> => {
    const run = one(env, spent);
    const done = await nightOf(run, project, { once: true });
    const finished = !isOpen(done.marks, run.now);
    return { done: finished, rows: done.report.rows, note: done.report.note };
  };
  return { ...api, hourlyOne, nightOne };
}
