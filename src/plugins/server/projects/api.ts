/**
 * @file The projects module (build stage 2; set-methods stage 6): the project row and its schemas,
 * cached per isolate for 60 s, and the d1 instance of each game.
 */
import { type D1, d1Plugin, type WorkerEnv } from "@moku-labs/worker";
import { type Schema, schemaFrom } from "../../../protocol";
import type { CachedProject, ProjectRow, ServerContext } from "../types";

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
 * const game = await projects.lookup(env, "mm7k2");
 */
export type ProjectsModule = {
  /**
   * The cached row of a configured project and its schemas; one `batch()` on the shared database
   * on a miss. An id that is not a key of `config.projects` is unknown at once, with no database
   * and no cache entry.
   */
  lookup(env: WorkerEnv, project: string): Promise<CachedProject | undefined>;
  /** The cached row of a project, or `undefined`; never reads a database. */
  cached(project: string): CachedProject | undefined;
  /** Whether a project id is a key of `config.projects`. */
  configured(project: string): boolean;
  /** The game's d1 instance, by `config.projects[project].database`. */
  db(project: string): D1.D1DatabaseApi;
  /** The shared database, by `config.shared`. */
  shared(): D1.D1DatabaseApi;
};

/**
 * The read ceiling of the forget steps, in rows a day, for a project row made before
 * `limits.forgetRead` existed (N45).
 *
 * @example
 * const forgetRead = stored.forgetRead ?? defaultForgetRead; // 1 000 000
 */
export const defaultForgetRead = 1_000_000;

/** One row of the shared `projects` table as D1 returns it: the JSON columns as text. */
type ProjectRecord = {
  project: string;
  name: string;
  status: "active" | "paused";
  database: string;
  keys: string;
  build_key_hash: string;
  budget: number;
  control: string;
  switches: string;
  retention: string;
  limits: string;
  created_at: string;
};

/** One row of the shared `schemas` table. */
type SchemaRecord = { schema: string; data: string };

/**
 * The rows of one statement of a batch, typed by the table they come from.
 *
 * @param result - The statement's result.
 * @returns Its rows.
 */
export function rowsOf<T>(result: D1Result | undefined): T[] {
  return (result?.results ?? []) as T[];
}

/**
 * A project row with its JSON columns parsed.
 *
 * @param record - The row as stored.
 * @returns The project row.
 */
function projectRow(record: ProjectRecord): ProjectRow {
  return {
    project: record.project,
    name: record.name,
    status: record.status,
    database: record.database,
    keys: JSON.parse(record.keys),
    buildKeyHash: record.build_key_hash,
    budget: record.budget,
    control: JSON.parse(record.control),
    switches: JSON.parse(record.switches),
    retention: JSON.parse(record.retention),
    limits: { forgetRead: defaultForgetRead, ...JSON.parse(record.limits) },
    createdAt: record.created_at
  };
}

/**
 * Builds the projects module over the plugin's config and state.
 *
 * @param ctx - The plugin context.
 * @returns The module.
 */
export function createProjectsApi(ctx: ServerContext): ProjectsModule {
  const configured = (project: string) => Object.hasOwn(ctx.config.projects, project);
  const shared = () => ctx.require(d1Plugin).use(ctx.config.shared);
  const db = (project: string) =>
    ctx.require(d1Plugin).use(ctx.config.projects[project]?.database ?? "");
  const cached = (project: string) => {
    const entry = ctx.state.projects.get(project);
    return entry && Date.now() - entry.at < projectCacheMs ? entry : undefined;
  };
  const read = async (env: WorkerEnv, project: string) => {
    const database = shared().prepare(env);
    const [projects, schemas] = await database.batch([
      database.prepare("SELECT * FROM projects WHERE project = ?").bind(project),
      database.prepare("SELECT schema, data FROM schemas WHERE project = ?").bind(project)
    ]);
    const [record] = rowsOf<ProjectRecord>(projects);
    if (!record) return;
    const known = new Map<string, Schema>();
    for (const { schema, data } of rowsOf<SchemaRecord>(schemas)) {
      known.set(schema, schemaFrom(JSON.parse(data)));
    }
    const entry: CachedProject = { row: projectRow(record), schemas: known, at: Date.now() };
    ctx.state.projects.set(project, entry);
    return entry;
  };
  return {
    lookup: async (env, project) => {
      if (!configured(project)) return;
      return cached(project) ?? read(env, project);
    },
    cached,
    configured,
    db,
    shared
  };
}
