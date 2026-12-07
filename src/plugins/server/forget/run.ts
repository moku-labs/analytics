/**
 * @file `forgetRun` (delta spec A3): steps of one game, or of every game from a rotating start,
 * until nothing is left, an allowance is used up, 20 s of wall time have passed since the
 * invocation began, or the invocation has made `subrequests` D1 calls, counted on its bindings. A
 * game that deleted something gets one `runs` row of kind `forget`. Never throws: a failed step ends
 * that game's work for the invocation and leaves its state for the next. A run by hand passes the
 * day's allowances.
 */
import type { WorkerEnv } from "@moku-labs/worker";
import {
  addDeleteRows,
  counted,
  left,
  overdueDays,
  rotated,
  type Spent,
  stopNote
} from "../bounds";
import { addDays, dayOf } from "../calendar";
import type { OneRun, ProjectsModule, RunOptions, RunReport, ServerContext } from "../types";
import { forgetStep, stepCallsAtMost } from "./step";

/**
 * The interval of the forget run, in ms (N41): the start of the rotation moves by one game a run.
 *
 * @example
 * const games = rotated(all, Date.now(), forgetEveryMs);
 */
export const forgetEveryMs = 300_000;

/** D1 calls a step may need: its own and the `runs` batch of the game after it. */
const callsPerStep = stepCallsAtMost + 1;

/** D1 calls a game may need: the project lookup, then one step. */
const callsPerGame = 1 + callsPerStep;

/** One game's entry of a run report. */
type GameReport = RunReport["games"][number];

/** A game's entry of the report while it runs, with the rows it deleted. */
type Working = GameReport & { deleted: number };

/**
 * The `runs` row of a game that deleted something (`rows`: rows deleted; the note: requests left
 * and those 7 or more days old) and the row it adds to `deletes.rows`, in one batch.
 *
 * @param database - The game database.
 * @param input - The times and the rows deleted.
 * @param input.started - When the invocation began, ms.
 * @param input.deleted - Rows deleted.
 * @returns The statements.
 */
function runStatements(
  database: D1Database,
  input: { started: number; deleted: number }
): D1PreparedStatement[] {
  const now = Date.now();
  const today = dayOf(now);
  return [
    database
      .prepare(
        "INSERT INTO runs (day, kind, started_at, finished_at, rows, note) VALUES (?1, 'forget', ?2, ?3, ?4, json_object('requestsLeft', (SELECT COUNT(*) FROM forget), 'overdue', (SELECT COUNT(*) FROM forget WHERE day <= ?5)))"
      )
      .bind(today, input.started, now, input.deleted, addDays(today, -overdueDays)),
    addDeleteRows(database, today, 1)
  ];
}

/**
 * Steps one game until a step does no work or the invocation has no room for one more step. The
 * note says why it stopped: "" (nothing left), "allowance", "lost", "time" or "calls".
 *
 * @param database - The game database, on the counted bindings.
 * @param row - The project row.
 * @param spent - What the invocation has spent.
 * @param report - The game's entry; its counts grow.
 * @param byHand - An admin's run: past the day's allowances.
 * @returns Nothing; the entry holds the result.
 */
async function steps(
  database: D1Database,
  row: Parameters<typeof forgetStep>[1],
  spent: Spent,
  report: Working,
  byHand: boolean
): Promise<void> {
  while (left(spent, callsPerStep)) {
    const outcome = await forgetStep(database, row, Date.now(), byHand);
    report.rows += outcome.written;
    report.packets += outcome.packets;
    report.deleted += outcome.deleted;
    if (outcome.kind !== "work") {
      report.note = outcome.kind === "idle" ? "" : outcome.kind;
      return;
    }
  }
  report.note = stopNote(spent);
}

/**
 * Builds `forgetRun` over the plugin's games.
 *
 * @param ctx - The plugin context.
 * @param projects - The projects module.
 * @returns `run`: one game (from a request's `waitUntil`, with the D1 calls the request made) or
 * every game; `one`: one game under a budget the caller holds, on bindings it counted.
 */
export function createForgetRun(ctx: ServerContext, projects: ProjectsModule) {
  const warn = (project: string, error: unknown) => {
    const note = error instanceof Error ? error.message : "failed";
    ctx.log.warn("analytics:forget-failed", { project, note });
    return note;
  };
  const record = async (env: WorkerEnv, spent: Spent, report: Working) => {
    try {
      const database = projects.db(report.project).prepare(env);
      const batch = runStatements(database, { started: spent.started, deleted: report.deleted });
      const results = await database.batch(batch);
      report.rows += results.reduce((sum, result) => sum + result.meta.rows_written, 0);
    } catch (error) {
      warn(report.project, error);
    }
  };
  const game = async (
    env: WorkerEnv,
    spent: Spent,
    project: string,
    byHand = false
  ): Promise<GameReport> => {
    // Look the project up and step it; a failure ends its work for the invocation.
    const report: Working = { project, packets: 0, rows: 0, note: "", deleted: 0 };
    try {
      const found = await projects.lookup(env, project);
      if (!found) return { project, packets: 0, rows: 0, note: "unknown" };
      await steps(projects.db(project).prepare(env), found.row, spent, report, byHand);
    } catch (error) {
      report.note = warn(project, error);
    }

    // Record the `runs` row when something was deleted.
    if (report.deleted > 0) await record(env, spent, report);
    return { project, packets: report.packets, rows: report.rows, note: report.note };
  };
  const run = async (env: WorkerEnv, only?: string, made = 0): Promise<RunReport> => {
    const spent: Spent = { started: Date.now(), calls: made, limit: ctx.config.subrequests };
    const bindings = counted(spent, env);
    const all = Object.keys(ctx.config.projects);
    const games = only === undefined ? rotated(all, spent.started, forgetEveryMs) : [only];
    const reports: GameReport[] = [];
    for (const project of games) {
      if (!left(spent, callsPerGame)) break;
      reports.push(await game(bindings, spent, project));
    }
    return { kind: "forget", games: reports, left: games.length - reports.length };
  };
  const one = async (
    env: WorkerEnv,
    project: string,
    spent: Spent,
    options?: RunOptions
  ): Promise<OneRun> => {
    const report = await game(env, spent, project, options?.byHand === true);
    return { done: report.note === "", rows: report.rows, note: report.note };
  };
  return { run, one };
}
