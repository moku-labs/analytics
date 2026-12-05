/**
 * @file The read module (build stage 4: metrics, sessions, quality summary; stage 6: the rest):
 * composes the read groups, and `guarded`, the four steps every read method runs: the role table,
 * the input check, the query on the game database, the audit row. Every call leaves exactly one
 * audit row, a refused one too; a read the database refuses answers `503` `stale`. Never throws.
 */
import type { WorkerEnv } from "@moku-labs/worker";
import type { ProjectsModule } from "../projects/api";
import { warnOnce } from "../state";
import type {
  Actor,
  AuditApi,
  ProjectInput,
  ReadApi,
  ReadQualityApi,
  ReadResult,
  ServerContext
} from "../types";
import { isHealthQuery, isMetricsQuery, isSummaryInput } from "./input";
import { queryMetric } from "./metrics";
import { querySummary } from "./quality";
import { mayCall, type ReadMethod } from "./roles";
import { queryHealth } from "./sessions";

/**
 * A read method as the API exposes it.
 *
 * @example
 * const query: ReadCall<MetricsQuery, MetricsAnswer> = app.analytics.read.metrics.query;
 */
export type ReadCall<I, T> = (env: WorkerEnv, actor: Actor, input: I) => Promise<ReadResult<T>>;

/**
 * The modules a read method uses: the project rows and databases, and the audit log.
 *
 * @example
 * const modules: ReadModules = { projects, audit: createAuditApi(ctx, projects) };
 */
export type ReadModules = { projects: ProjectsModule; audit: AuditApi };

/** A refusal of a read method. */
type Refusal = { ok: false; status: 400 | 403 | 404 | 503; error: string };

/** What a guarded query runs: the checked input over the game database. */
type Query<I, T> = (database: D1Database, input: I) => Promise<T>;

/**
 * A refusal with its status and code.
 *
 * @param status - The status.
 * @param error - The code.
 * @returns The refusal.
 */
function refused(status: Refusal["status"], error: string): Refusal {
  return { ok: false, status, error };
}

/**
 * The project an input names, for the audit row; `""` when it names none.
 *
 * @param input - The input as given.
 * @returns The project id.
 */
function projectOf(input: unknown): string {
  if (typeof input !== "object" || !input || !("project" in input)) return "";
  return typeof input.project === "string" ? input.project : "";
}

/**
 * The audit detail of a checked input: its fields but the project (the row has its own column).
 *
 * @param input - The checked input.
 * @returns The detail.
 */
function detailOf(input: ProjectInput): Partial<Record<string, unknown>> {
  return Object.fromEntries(Object.entries(input).filter(([key]) => key !== "project"));
}

/**
 * Steps 3 of `guarded`: the project, then the query; a D1 error is `503` `stale`.
 *
 * @param ctx - The plugin context.
 * @param projects - The projects module.
 * @param env - The request's bindings.
 * @param input - The checked input.
 * @param run - The query.
 * @returns The answer.
 */
async function answer<I extends ProjectInput, T>(
  ctx: ServerContext,
  projects: ProjectsModule,
  env: WorkerEnv,
  input: I,
  run: Query<I, T>
): Promise<ReadResult<T>> {
  try {
    const found = await projects.lookup(env, input.project);
    if (!found) return refused(404, "not-found");
    return { ok: true, value: await run(projects.db(input.project).prepare(env), input) };
  } catch {
    ctx.log.warn("analytics:read-stale", { project: input.project });
    return refused(503, "stale");
  }
}

/**
 * Wraps the query of one read method: refuses a role the table does not allow with `403` (and
 * audits the refusal), refuses input the check rejects with `400`, an unknown project with `404`,
 * runs the query, answers a D1 error with `503` `stale`, and writes the audit row. Never throws.
 *
 * @param ctx - The plugin context.
 * @param modules - The projects and audit modules.
 * @param method - The method, for the role table and the audit row.
 * @param check - The hand-written input guard.
 * @param run - The query.
 * @returns The read method.
 * @example
 * const query = guarded(ctx, modules, "metrics.query", isMetricsQuery, (database, input) => queryMetric(database, input, Date.now()));
 */
export function guarded<I extends ProjectInput, T>(
  ctx: ServerContext,
  modules: ReadModules,
  method: ReadMethod,
  check: (input: unknown) => input is I,
  run: Query<I, T>
): ReadCall<I, T> {
  return async (env, actor, input) => {
    if (!ctx.config.shared) {
      warnOnce(ctx, "analytics:not-configured");
      return refused(503, "not-configured");
    }
    const audit = (detail: unknown) =>
      modules.audit.record(env, actor, method, projectOf(input), detail);
    if (!mayCall(actor.role, method)) {
      await audit({ error: "forbidden" });
      return refused(403, "forbidden");
    }
    if (!check(input)) {
      await audit({ error: "bad-input" });
      return refused(400, "bad-input");
    }
    const result = await answer(ctx, modules.projects, env, input, run);
    await audit(result.ok ? detailOf(input) : { ...detailOf(input), error: result.error });
    return result;
  };
}

/**
 * Builds the read methods of build stage 4.
 *
 * @param ctx - The plugin context.
 * @param modules - The projects and audit modules.
 * @returns `metrics.query`, `sessions.health` and `quality.summary`.
 * @example
 * const read = createReadApi(ctx, { projects, audit });
 */
export function createReadApi(
  ctx: ServerContext,
  modules: ReadModules
): Pick<ReadApi, "metrics" | "sessions"> & { quality: Pick<ReadQualityApi, "summary"> } {
  return {
    metrics: {
      query: guarded(ctx, modules, "metrics.query", isMetricsQuery, (database, input) =>
        queryMetric(database, input, Date.now())
      )
    },
    sessions: {
      health: guarded(ctx, modules, "sessions.health", isHealthQuery, (database, input) =>
        queryHealth(database, input, Date.now())
      )
    },
    quality: { summary: guarded(ctx, modules, "quality.summary", isSummaryInput, querySummary) }
  };
}
