/**
 * @file The projects module (build stage 2; set-methods stage 6): the project row and its schemas,
 * cached per isolate for 60 s, and the d1 instance of each game.
 */
import { d1Plugin, type WorkerEnv } from "@moku-labs/worker";
import { type Schema, schemaFrom } from "../../../protocol";
import { rowsOf } from "../sql";
import type { CachedProject, ProjectRow, ProjectsModule, ServerContext } from "../types";

/**
 * How long a project row stays cached in the isolate, in ms: the rate-limit binding's own period
 * (design context §6).
 *
 * @example
 * if (now - cached.at > projectCacheMs) cached = undefined; // older than 60 s
 */
export const projectCacheMs = 60_000;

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
  // Which projects the config names.
  const configured = (project: string) => Object.hasOwn(ctx.config.projects, project);

  // The d1 surfaces: `use` only wraps the config key in a lazy binding getter and holds no state,
  // so one surface per database key serves every call.
  const d1 = ctx.require(d1Plugin);
  const surfaces = new Map<string, ReturnType<typeof d1.use>>();
  const surfaceOf = (key: string) => {
    const known = surfaces.get(key);
    if (known) return known;
    const made = d1.use(key);
    surfaces.set(key, made);
    return made;
  };
  const shared = () => surfaceOf(ctx.config.shared);
  const db = (project: string) => surfaceOf(ctx.config.projects[project]?.database ?? "");

  // The isolate's cache of project rows, valid for `projectCacheMs`.
  const cached = (project: string) => {
    const entry = ctx.state.projects.get(project);
    return entry && Date.now() - entry.at < projectCacheMs ? entry : undefined;
  };

  // One batch read of a project's row and schemas from the shared database, cached on success.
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
