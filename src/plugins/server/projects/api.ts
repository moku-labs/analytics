/**
 * @file The projects module (build stage 2; set-methods stage 6): the project row and its schemas,
 * cached per isolate for 60 s, and the d1 instance of each game.
 */
import type { D1, WorkerEnv } from "@moku-labs/worker";
import type { CachedProject, ServerContext } from "../types";

/**
 * How long a project row stays cached in the isolate, in ms: the rate-limit binding's own period
 * (design context §6).
 *
 * @example
 * if (now - cached.at > projectCacheMs) cached = undefined; // older than 60 s
 */
export const projectCacheMs = 60_000;

/**
 * What the projects module gives the other modules.
 *
 * @example
 * const game = await projects.find(env, "mm7k2");
 */
export type ProjectsModule = {
  /**
   * The cached row of a configured project and its schemas; one `batch()` on the shared database
   * on a miss. An id that is not a key of `config.projects` is unknown at once, with no database
   * and no cache entry.
   */
  find(env: WorkerEnv, project: string): Promise<CachedProject | undefined>;
  /** The game's d1 instance, by `config.projects[project].database`. */
  db(env: WorkerEnv, project: string): D1.D1DatabaseApi;
  /** The shared database, by `config.shared`. */
  shared(env: WorkerEnv): D1.D1DatabaseApi;
  /** Drops the cache entry of one project in this isolate, after a set-method wrote its row. */
  forget(project: string): void;
};

/**
 * Builds the projects module over the plugin's config and state.
 *
 * @param _ctx - The plugin context.
 * @throws {Error} Always, until build stage 2.
 */
export function createProjectsApi(_ctx: ServerContext): ProjectsModule {
  throw new Error("not implemented");
}
