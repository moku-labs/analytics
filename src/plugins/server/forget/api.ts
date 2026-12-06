/**
 * @file The forget module (delta spec A, build stage 8): `accept`, the request of a game to delete
 * its player's data, and `run`, the sweep of the 5-minute cron. Never throws: a failure of the
 * request answers `200 { taken: false, quietHours: 1 }` (N10), and no answer or log line holds the
 * id.
 */
import { projectOf } from "../ingest/answer";
import { countedQuietHours } from "../ingest/api";
import type { ProjectsModule } from "../projects/api";
import { notConfigured } from "../time/api";
import type { ForgetApi, ServerContext } from "../types";
import { forgetLayers, notTaken, takeRequest } from "./accept";
import { createForgetRun } from "./run";

/**
 * The answer to a request that failed: one warning without the id, and "not taken".
 *
 * @param ctx - The plugin context.
 * @param projects - The projects module.
 * @param project - The project of the path.
 * @param error - What was thrown.
 * @returns `200 { taken: false, quietHours: 1 }`.
 */
function failed(
  ctx: ServerContext,
  projects: ProjectsModule,
  project: string,
  error: unknown
): Response {
  const reason = error instanceof Error ? error.message : "unknown";
  ctx.log.warn("analytics:forget-failed", {
    project: projects.configured(project) ? project : "",
    reason
  });
  return notTaken(countedQuietHours);
}

/**
 * Builds the forget module.
 *
 * @param ctx - The plugin context.
 * @param projects - The projects module.
 * @returns The forget API.
 * @example
 * ```ts
 * const forget = createForgetApi(ctx, projects);
 * const response = await forget.accept(env, exec, request); // 200 { "taken": true }
 * ```
 */
export function createForgetApi(ctx: ServerContext, projects: ProjectsModule): ForgetApi {
  const run = createForgetRun(ctx, projects);
  return {
    accept: async (env, exec, request) => {
      if (ctx.config.shared === "") return notConfigured(ctx);
      const project = projectOf(new URL(request.url), "forget");
      try {
        const cachedBefore = projects.cached(project) !== undefined;
        const passed = await forgetLayers(ctx, projects, env, request, project);
        if ("refused" in passed) return passed.refused;
        const taken = await takeRequest(projects, env, passed);
        // The calls this invocation made: the project lookup on a miss, the layer's read, the
        // batch and the counter.
        const made = (cachedBefore ? 0 : 1) + 3;
        if (taken.started) exec.waitUntil(run(env, project, made));
        return taken.answer;
      } catch (error) {
        return failed(ctx, projects, project, error);
      }
    },
    run: env => run(env)
  };
}
