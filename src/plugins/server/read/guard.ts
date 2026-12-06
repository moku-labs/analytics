/**
 * @file `guarded`, the four steps every read method runs (spec 02 "read"): the role table, the
 * input check, the query, the audit row. Every call leaves exactly one audit row, a refused one
 * too; a read the database refuses answers `503` `stale`. A call that names a player records the
 * first 16 hex characters of the SHA-256 of the id, never the id (spec 04 "Read API"). Never
 * throws.
 */
import type { WorkerEnv } from "@moku-labs/worker";
import { playerHash } from "../hash";
import { warnOnce } from "../state";
import type {
  Actor,
  AuditApi,
  AuditDetail,
  CachedProject,
  JsonValue,
  PlayersModule,
  ProjectInput,
  ProjectsModule,
  ReadResult,
  ServerContext
} from "../types";
import { mayCall, type ReadMethod } from "./roles";

/**
 * Rows a page of `issues.list` or `audit.list` holds (N47, proposed to the owner): a page reads
 * one more row than it returns, to know whether another follows.
 *
 * @example
 * "SELECT … ORDER BY issue DESC LIMIT " + (listPageRows + 1);
 */
export const listPageRows = 100;

/**
 * A read method as the API exposes it.
 *
 * @example
 * const query: ReadCall<MetricsQuery, MetricsAnswer> = app.analytics.read.metrics.query;
 */
export type ReadCall<I, T> = (env: WorkerEnv, actor: Actor, input: I) => Promise<ReadResult<T>>;

/**
 * The modules a read method uses: the project rows and databases, the audit log, and the players
 * module for the `players` group.
 *
 * @example
 * const modules: ReadModules = { projects, audit: createAuditApi(ctx, projects), players: createPlayersApi() };
 */
export type ReadModules = {
  projects: ProjectsModule;
  audit: Pick<AuditApi, "record">;
  players: PlayersModule;
};

/**
 * What the query of a method that names a project gets besides its input: the request's
 * bindings, the actor, the game database and the cached project row with its schemas.
 *
 * @example
 * const run: Query<ProjectInput, string[]> = async (_input, scope) => ok([...scope.found.schemas.keys()]);
 */
export type ReadScope = {
  /** The request's bindings. */
  env: WorkerEnv;
  /** The signed-in person. */
  actor: Actor;
  /** The game database of the project. */
  database: D1Database;
  /** The project row and its schemas. */
  found: CachedProject;
};

/**
 * The query of a method that names a project: the checked input in its scope.
 *
 * @example
 * const run: Query<SummaryInput, QualitySummary> = async (input, scope) => ok(await querySummary(scope.database, input));
 */
export type Query<I, T> = (input: I, scope: ReadScope) => Promise<ReadResult<T>>;

/**
 * More of the audit detail, taken from the answer: the packet ids `records.*` returned.
 *
 * @example
 * const extra: AuditExtra<Page<RecordRow>> = page => ({ packets: page.rows.map(row => row.packet) });
 */
export type AuditExtra<T> = (value: T) => AuditDetail;

/**
 * A value answered.
 *
 * @param value - The value.
 * @returns The result.
 * @example
 * return ok({ done: true });
 */
export function ok<T>(value: T): ReadResult<T> {
  return { ok: true, value };
}

/**
 * A refusal with its status and code.
 *
 * @param status - The status.
 * @param error - The code (contract 10 §11, D26).
 * @returns The refusal.
 * @example
 * return refused(404, "not-found");
 */
export function refused<T>(status: 400 | 403 | 404 | 503, error: string): ReadResult<T> {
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
 * The audit detail of a checked input: its fields but the project (the row has its own column),
 * with a player id (`id` of the player methods, `player` of `records.search`) replaced by its
 * hash, and the schema data of `registerSchema` by its version (a detail is short).
 *
 * @param input - The checked input.
 * @returns The detail.
 * @example
 * auditDetail({ project: "mm7k2", id: "Qm3x0c1bq7yJfT2aV9dKzA" }); // { player: "<16 hex characters>" }
 */
export function auditDetail(input: object): AuditDetail {
  const detail: AuditDetail = {};
  for (const [key, value] of Object.entries(input)) {
    if (key === "project") continue;
    if ((key === "id" || key === "player") && typeof value === "string") {
      detail.player = playerHash(value);
    } else if (key === "data" && typeof value === "object" && value && "version" in value) {
      // The checked input came from a JSON body, so its fields are JSON.
      detail.schema = value.version as JsonValue;
    } else {
      detail[key] = value as JsonValue;
    }
  }
  return detail;
}

/**
 * Wraps one read method: `503` `not-configured` without a shared database, `403` for a role the
 * table refuses, `400` for input the check rejects, then the query, with a D1 error answered
 * `503` `stale`; one audit row in every case. Never throws.
 *
 * @param ctx - The plugin context.
 * @param modules - The projects and audit modules.
 * @param method - The method, for the role table and the audit row.
 * @param check - The hand-written input guard.
 * @param run - The query over the checked input.
 * @param extra - More audit detail taken from the answer.
 * @returns The read method.
 * @example
 * const list = guardedCall(ctx, modules, "projects.list", isNothing, (env, actor, input) => listProjects(env, input));
 */
export function guardedCall<I extends object, T>(
  ctx: ServerContext,
  modules: ReadModules,
  method: ReadMethod,
  check: (input: unknown) => input is I,
  run: ReadCall<I, T>,
  extra?: AuditExtra<T>
): ReadCall<I, T> {
  return async (env, actor, input) => {
    if (!ctx.config.shared) {
      warnOnce(ctx, "analytics:not-configured");
      return refused(503, "not-configured");
    }
    const audit = (detail: AuditDetail) =>
      modules.audit.record(env, actor, method, projectOf(input), detail);
    if (!mayCall(actor.role, method)) {
      await audit({ error: "forbidden" });
      return refused(403, "forbidden");
    }
    if (!check(input)) {
      await audit({ error: "bad-input" });
      return refused(400, "bad-input");
    }
    let result: ReadResult<T>;
    try {
      result = await run(env, actor, input);
    } catch {
      ctx.log.warn("analytics:read-stale", { method });
      result = refused(503, "stale");
    }
    const detail = auditDetail(input);
    await audit(
      result.ok ? { ...detail, ...extra?.(result.value) } : { ...detail, error: result.error }
    );
    return result;
  };
}

/**
 * `guardedCall` for a method that names a project: an unknown project is `404` `not-found`; the
 * query runs over the game database of a known one.
 *
 * @param ctx - The plugin context.
 * @param modules - The projects and audit modules.
 * @param method - The method, for the role table and the audit row.
 * @param check - The hand-written input guard.
 * @param run - The query.
 * @param extra - More audit detail taken from the answer.
 * @returns The read method.
 * @example
 * const query = guarded(ctx, modules, "metrics.query", isMetricsQuery, async (input, scope) => ok(await queryMetric(scope.database, input, Date.now())));
 */
export function guarded<I extends ProjectInput, T>(
  ctx: ServerContext,
  modules: ReadModules,
  method: ReadMethod,
  check: (input: unknown) => input is I,
  run: Query<I, T>,
  extra?: AuditExtra<T>
): ReadCall<I, T> {
  const { projects } = modules;
  const scoped: ReadCall<I, T> = async (env, actor, input) => {
    const found = await projects.lookup(env, input.project);
    if (!found) return refused(404, "not-found");
    return run(input, { env, actor, database: projects.db(input.project).prepare(env), found });
  };
  return guardedCall(ctx, modules, method, check, scoped, extra);
}
