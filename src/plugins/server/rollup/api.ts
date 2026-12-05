/**
 * @file The rollup module: the scheduled runs over every configured game, one after the other. The
 * hourly run counts the packets past the watermark; the daily run counts the day that ended, writes
 * `budget_days` and then runs retention. No counting happens in JavaScript: a cron invocation has
 * 10 ms of CPU on the Free plan, so every count is SQL in D1 batches. A failing game is reported
 * in its note and does not stop the others.
 */
import type { WorkerEnv } from "@moku-labs/worker";
import { stepOf } from "../budget/api";
import type { IssuesModule } from "../issues/api";
import { resolveLimit } from "../issues/fingerprint";
import type { PacketWindow } from "../issues/sql";
import type { ProjectsModule } from "../projects/api";
import type { RetentionModule } from "../retention/api";
import type { RollupApi, RunReport, ServerContext } from "../types";
import { dailyRun, type NightRun } from "./daily";
import { hourlyRun } from "./hourly";

/** One game's entry of a run report. */
type GameReport = RunReport["games"][number];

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
  const note = error instanceof Error ? error.message : "failed";
  ctx.log.warn(event, { project, note });
  return note;
}

/**
 * Writes the day's packets and its last budget step into the shared `budget_days`, for the "all
 * games" card; an unchanged row is not rewritten.
 *
 * @param projects - The projects module.
 * @param env - The cron's bindings.
 * @param project - The project id.
 * @param input - The night's day and packets, and the project's budget.
 * @param input.run - What the night did.
 * @param input.budget - Packets a day.
 * @returns Resolves when written.
 */
async function writeBudgetDay(
  projects: ProjectsModule,
  env: WorkerEnv,
  project: string,
  input: { run: NightRun; budget: number }
): Promise<void> {
  const { run, budget } = input;
  if (run.packets === 0) return;
  await projects
    .shared()
    .run(
      env,
      "INSERT INTO budget_days (project, day, packets, step) VALUES (?1, ?2, ?3, ?4) ON CONFLICT (project, day) DO UPDATE SET packets = excluded.packets, step = excluded.step WHERE budget_days.packets <> excluded.packets OR budget_days.step <> excluded.step",
      project,
      run.day,
      run.packets,
      stepOf(run.packets, budget, 1)
    );
}

/**
 * The hourly run of one game: the batch, then the raw fingerprints it may still resolve. A failed
 * resolution keeps the batch's report and says so in the note; the raw fingerprints wait.
 *
 * @param ctx - The plugin context.
 * @param modules - The projects and issues modules.
 * @param modules.projects - The projects module.
 * @param modules.issues - The issues module.
 * @param env - The cron's bindings.
 * @param input - The project id and the raw fingerprints the run may still resolve.
 * @param input.project - The project id.
 * @param input.left - Raw fingerprints left of the run's bound.
 * @returns The game's entry of the report, and the raw fingerprints resolved.
 */
async function hourlyOf(
  ctx: ServerContext,
  modules: { projects: ProjectsModule; issues: IssuesModule },
  env: WorkerEnv,
  input: { project: string; left: number }
): Promise<{ report: GameReport; resolved: number }> {
  const { project, left } = input;
  const { projects, issues } = modules;
  let report: GameReport;
  let window: PacketWindow | undefined;
  try {
    const found = await projects.lookup(env, project);
    if (!found) return { report: { project, packets: 0, rows: 0, note: "unknown" }, resolved: 0 };
    const run = await hourlyRun(projects.db(project).prepare(env), found.row.limits, Date.now());
    const { window: batch, ...game } = run;
    report = { project, ...game };
    window = batch;
  } catch (error) {
    const note = failed(ctx, "analytics:hourly-failed", project, error);
    return { report: { project, packets: 0, rows: 0, note }, resolved: 0 };
  }
  if (!window) return { report, resolved: 0 };
  try {
    const done = await issues.resolve(env, project, left, window);
    return { report: { ...report, rows: report.rows + done.rows }, resolved: done.resolved };
  } catch (error) {
    const note = failed(ctx, "analytics:issues-failed", project, error);
    return { report: { ...report, note }, resolved: 0 };
  }
}

/**
 * The nightly count and `budget_days` of one game.
 *
 * @param projects - The projects module.
 * @param env - The cron's bindings.
 * @param project - The project id.
 * @param now - Server time, ms.
 * @returns The metric rows written.
 */
async function countNight(
  projects: ProjectsModule,
  env: WorkerEnv,
  project: string,
  now: number
): Promise<number> {
  const found = await projects.lookup(env, project);
  if (!found) return 0;
  const run = await dailyRun(projects.db(project).prepare(env), found.row.limits, now);
  await writeBudgetDay(projects, env, project, { run, budget: found.row.budget });
  return run.rows;
}

/**
 * The daily run of one game: the nightly count, then retention, which runs even when the count
 * failed (a database must never fill up).
 *
 * @param ctx - The plugin context.
 * @param modules - The projects and retention modules.
 * @param modules.projects - The projects module.
 * @param modules.retention - The retention module.
 * @param env - The cron's bindings.
 * @param project - The project id.
 * @returns The game's entry of the report: `packets` are the packets retention deleted.
 */
async function dailyOf(
  ctx: ServerContext,
  modules: { projects: ProjectsModule; retention: RetentionModule },
  env: WorkerEnv,
  project: string
): Promise<GameReport> {
  const now = Date.now();
  const notes: string[] = [];
  let rows = 0;
  try {
    rows += await countNight(modules.projects, env, project, now);
  } catch (error) {
    notes.push(failed(ctx, "analytics:daily-failed", project, error));
  }
  try {
    const report = await modules.retention.run(env, project, now);
    return { project, packets: report.deleted, rows: rows + report.rows, note: notes.join("; ") };
  } catch (error) {
    notes.push(failed(ctx, "analytics:daily-failed", project, error));
    return { project, packets: 0, rows, note: notes.join("; ") };
  }
}

/**
 * Builds the rollup module: `hourly` and `daily` run over every configured game, one after the
 * other.
 *
 * @param ctx - The plugin context.
 * @param modules - The projects, retention and issues modules.
 * @param modules.projects - The projects module.
 * @param modules.retention - The retention module.
 * @param modules.issues - The issues module.
 * @returns The rollup API.
 * @example
 * const rollup = createRollupApi(ctx, { projects, retention, issues });
 */
export function createRollupApi(
  ctx: ServerContext,
  modules: { projects: ProjectsModule; retention: RetentionModule; issues: IssuesModule }
): RollupApi {
  const { projects, retention, issues } = modules;
  const games = () => Object.keys(ctx.config.projects);
  return {
    hourly: async env => {
      const reports: GameReport[] = [];
      let left = resolveLimit(games().length);
      for (const project of games()) {
        const run = await hourlyOf(ctx, { projects, issues }, env, { project, left });
        reports.push(run.report);
        left -= run.resolved;
      }
      return { kind: "hourly", games: reports };
    },
    daily: async env => {
      const reports: GameReport[] = [];
      for (const project of games()) {
        reports.push(await dailyOf(ctx, { projects, retention }, env, project));
      }
      return { kind: "daily", games: reports };
    }
  };
}
