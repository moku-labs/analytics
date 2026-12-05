/**
 * @file The rollup module (hourly and metrics: build stage 4; `daily` from stage 2 with retention
 * only): the scheduled runs. No counting happens in JavaScript: a cron invocation has 10 ms of CPU
 * on the Free plan, so every count is SQL in one `batch()`.
 */
import type { WorkerEnv } from "@moku-labs/worker";
import type { RetentionModule } from "../retention/api";
import type { RollupApi, RunReport, ServerContext } from "../types";

/**
 * Packets one hourly run takes at most, and the packets of one nightly chunk.
 *
 * @example
 * const top = Math.min(highest, watermark + runPackets); // 50 000 packets a run
 */
export const runPackets = 50_000;

/**
 * Chunks a nightly count of one day may take at most; a bigger day is not counted (spec 04).
 *
 * @example
 * if (Math.ceil(packetsOfDay / runPackets) > maxChunks) return "allowance";
 */
export const maxChunks = 20;

/**
 * Chunks the nightly funnel count may take at most (spec 04).
 *
 * @example
 * const chunks = Math.min(fitting, chunksOfWindow, maxFunnelChunks); // at most 4
 */
export const maxFunnelChunks = 4;

/**
 * The metric rows each part of a nightly run would write.
 *
 * @example
 * const needs: RunNeeds = { players: 800, funnel: 60, dist: 120, detail: 4000 };
 */
export type RunNeeds = {
  /** The `metric_players` rows. */
  players: number;
  /** The `funnel_players` rows, scratch rows included. */
  funnel: number;
  /** The `dist.*` cells. */
  dist: number;
  /** The `metrics_detail` cells. */
  detail: number;
};

/**
 * What a nightly run does within its allowance.
 *
 * @example
 * const plan: RunPlan = { players: false, funnel: false, dist: true, detail: "full" };
 */
export type RunPlan = {
  /** Count the player cells. */
  players: boolean;
  /** Count the funnel. */
  funnel: boolean;
  /** Count the distributions. */
  dist: boolean;
  /** Write the detail whole, or folded. */
  detail: "full" | "folded";
};

/**
 * The order of stepping down when the metric rows are short (owner decision O2, proposed): the
 * player cells and the funnel go first, then the distributions, then the detail folds. One
 * function, so a different answer changes one place.
 *
 * @param _rowsLeft - The metric rows the day still allows.
 * @param _needs - The rows each part would write.
 * @throws {Error} Always, until build stage 4.
 * @example
 * stepDown(100_000, { players: 800, funnel: 60, dist: 120, detail: 4000 }); // { players: true, funnel: true, dist: true, detail: "full" }
 */
export function stepDown(_rowsLeft: number, _needs: RunNeeds): RunPlan {
  throw new Error("not implemented");
}

/**
 * The daily run of one game: retention only until stage 4. A failing game is reported in its
 * note and does not stop the others.
 *
 * @param ctx - The plugin context.
 * @param retention - The retention module.
 * @param env - The cron's bindings.
 * @param project - The project id.
 * @returns The game's entry of the report.
 */
async function dailyOf(
  ctx: ServerContext,
  retention: RetentionModule,
  env: WorkerEnv,
  project: string
): Promise<RunReport["games"][number]> {
  try {
    const report = await retention.run(env, project, Date.now());
    return { project, packets: report.deleted, rows: report.rows, note: "" };
  } catch (error) {
    const note = error instanceof Error ? error.message : "failed";
    ctx.log.warn("analytics:daily-failed", { project, note });
    return { project, packets: 0, rows: 0, note };
  }
}

/**
 * Builds the rollup module: `daily` runs retention over every configured game, one after the
 * other; `hourly` comes with stage 4.
 *
 * @param ctx - The plugin context.
 * @param retention - The retention module.
 * @returns The rollup API.
 * @example
 * const rollup = createRollupApi(ctx, createRetentionApi(ctx, projects));
 */
export function createRollupApi(ctx: ServerContext, retention: RetentionModule): RollupApi {
  return {
    hourly: () => Promise.reject(new Error("not implemented")),
    daily: async env => {
      const games: RunReport["games"] = [];
      for (const project of Object.keys(ctx.config.projects)) {
        games.push(await dailyOf(ctx, retention, env, project));
      }
      return { kind: "daily", games };
    }
  };
}
