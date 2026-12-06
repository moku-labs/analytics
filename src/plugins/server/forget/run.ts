/**
 * @file `forgetRun` (delta spec A3): steps of one game, or of every game from a rotating start,
 * until nothing is left, an allowance is used up, 20 s of wall time have passed since the
 * invocation began, or the invocation has made 50 D1 calls. A game that deleted something gets one
 * `runs` row of kind `forget`. Never throws: a failed step ends that game's work for the invocation
 * and leaves its state for the next.
 */
import type { WorkerEnv } from "@moku-labs/worker";
import { addDays, dayOf } from "../calendar";
import { subrequests } from "../issues/fingerprint";
import type { ProjectsModule } from "../projects/api";
import { addDeleteRows } from "../retention/api";
import type { RunReport, ServerContext } from "../types";
import { overdueDays } from "./sql";
import { forgetStep, stepCallsAtMost } from "./step";

/**
 * Wall time one forget invocation may work, in ms (N40): under the 30 s of `waitUntil`.
 *
 * @example
 * if (Date.now() - started >= forgetRunMs) stop();
 */
export const forgetRunMs = 20_000;

/**
 * The interval of the forget run, in ms (N41): the start of the rotation moves by one game a run.
 *
 * @example
 * const start = Math.floor(now / forgetEveryMs) % games.length;
 */
export const forgetEveryMs = 300_000;

/** One game's entry of a run report. */
type GameReport = RunReport["games"][number];

/**
 * The games of a run, starting at `floor(now / 5 minutes) mod count`, so no game is always last.
 *
 * @param games - The configured games.
 * @param now - Server time, ms.
 * @returns The games in the order of this run.
 * @example
 * rotated(["a", "b", "c"], 300_000); // ["b", "c", "a"]
 */
export function rotated(games: readonly string[], now: number): string[] {
  if (games.length === 0) return [];
  const start = Math.floor(now / forgetEveryMs) % games.length;
  return [...games.slice(start), ...games.slice(0, start)];
}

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

/** What one invocation has spent: its start and its D1 calls. */
type Spent = { started: number; calls: number };

/**
 * Whether the invocation may make `need` more D1 calls: under 20 s of wall time and 50 calls.
 *
 * @param spent - What the invocation has spent.
 * @param need - The calls the next piece of work makes at most.
 * @returns `true` when the work may start.
 */
function left(spent: Spent, need: number): boolean {
  return Date.now() - spent.started < forgetRunMs && spent.calls + need <= subrequests;
}

/** A game's entry of the report while it runs, with the rows it deleted. */
type Working = GameReport & { deleted: number };

/**
 * Steps one game until a step does no work or the invocation has no room for one more step. The
 * note says why it stopped: "" (nothing left), "allowance", "lost", "time" or "calls".
 *
 * @param database - The game database.
 * @param row - The project row.
 * @param spent - What the invocation has spent; its calls grow.
 * @param report - The game's entry; its counts grow.
 * @returns Nothing; the entry holds the result.
 */
async function steps(
  database: D1Database,
  row: Parameters<typeof forgetStep>[1],
  spent: Spent,
  report: Working
): Promise<void> {
  while (left(spent, stepCallsAtMost + 1)) {
    const outcome = await forgetStep(database, row, Date.now());
    spent.calls += outcome.calls;
    report.rows += outcome.written;
    report.packets += outcome.packets;
    report.deleted += outcome.deleted;
    if (outcome.kind !== "work") {
      report.note = outcome.kind === "idle" ? "" : outcome.kind;
      return;
    }
  }
  report.note = spent.calls + stepCallsAtMost + 1 > subrequests ? "calls" : "time";
}

/**
 * Builds `forgetRun` over the plugin's games.
 *
 * @param ctx - The plugin context.
 * @param projects - The projects module.
 * @returns The run: one game (from a request's `waitUntil`, with the D1 calls the request made)
 * or every game.
 * @example
 * const run = createForgetRun(ctx, projects);
 * exec.waitUntil(run(env, "mm7k2", 4));
 */
export function createForgetRun(
  ctx: ServerContext,
  projects: ProjectsModule
): (env: WorkerEnv, only?: string, made?: number) => Promise<RunReport> {
  const warn = (project: string, error: unknown) => {
    const note = error instanceof Error ? error.message : "failed";
    ctx.log.warn("analytics:forget-failed", { project, note });
    return note;
  };
  const record = async (env: WorkerEnv, spent: Spent, report: Working) => {
    try {
      const database = projects.db(report.project).prepare(env);
      spent.calls += 1;
      const batch = runStatements(database, { started: spent.started, deleted: report.deleted });
      const results = await database.batch(batch);
      report.rows += results.reduce((sum, result) => sum + result.meta.rows_written, 0);
    } catch (error) {
      warn(report.project, error);
    }
  };
  const game = async (env: WorkerEnv, spent: Spent, project: string): Promise<GameReport> => {
    const report: Working = { project, packets: 0, rows: 0, note: "", deleted: 0 };
    try {
      if (!projects.cached(project)) spent.calls += 1;
      const found = await projects.lookup(env, project);
      if (!found) return { project, packets: 0, rows: 0, note: "unknown" };
      await steps(projects.db(project).prepare(env), found.row, spent, report);
    } catch (error) {
      report.note = warn(project, error);
    }
    if (report.deleted > 0) await record(env, spent, report);
    return { project, packets: report.packets, rows: report.rows, note: report.note };
  };
  return async (env, only, made = 0) => {
    const spent: Spent = { started: Date.now(), calls: made };
    const all = Object.keys(ctx.config.projects);
    const games = only === undefined ? rotated(all, spent.started) : [only];
    const reports: GameReport[] = [];
    for (const project of games) {
      if (!left(spent, 1 + stepCallsAtMost + 1)) break;
      reports.push(await game(env, spent, project));
    }
    return { kind: "forget", games: reports, left: games.length - reports.length };
  };
}
