/**
 * @file The forget module (delta spec A, build stage 8): `accept`, the request of a game to delete
 * its player's data, and `run`, the sweep of the 5-minute cron. Never throws: a failure of the
 * request answers `200 { taken: false, quietHours: 1 }` (N10), and no answer or log line holds the
 * id.
 */
import { countedQuietHours, notConfigured, projectOf } from "../http";
import type { ForgetApi, ProjectsModule, RunsModule, ServerContext } from "../types";
import { forgetLayers, notTaken, takeRequest } from "./accept";
import { createForgetRun } from "./run";

/** D1 calls an accepted request makes past the project lookup: the layer's read, batch, counter. */
const acceptCalls = 3;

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
 * Builds the forget module: the public API, and the sweep of one game for `projects.run`.
 *
 * @param ctx - The plugin context.
 * @param projects - The projects module.
 * @returns The forget API, and `one` for the runs an admin starts.
 */
export function createForgetApi(
  ctx: ServerContext,
  projects: ProjectsModule
): ForgetApi & { one: RunsModule["forget"] } {
  const { run, one } = createForgetRun(ctx, projects);
  return {
    accept: async (env, exec, request) => {
      if (ctx.config.shared === "") return notConfigured(ctx);
      const project = projectOf(new URL(request.url), "forget");
      try {
        // Refuse a request that fails a layer.
        const knownBefore = projects.known(project);
        const passed = await forgetLayers(ctx, projects, env, request, project);
        if ("refused" in passed) return passed.refused;

        // Take it, and start a run when it began a deletion.
        const taken = await takeRequest(projects, env, passed);
        const lookupCalls = knownBefore ? 0 : 1;
        const made = lookupCalls + acceptCalls;
        if (taken.started) exec.waitUntil(run(env, project, made));
        return taken.answer;
      } catch (error) {
        return failed(ctx, projects, project, error);
      }
    },
    run: env => run(env),
    one
  };
}
