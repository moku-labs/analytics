/**
 * @file The types of the node-only helpers of `@moku-labs/analytics/cli` (spec 02 "`src/cli/`",
 * contract 05): the `io` seam, the result form and the inputs of each command.
 */
import type { Platform, Schema } from "../protocol";

/**
 * The seam every helper runs through, so tests need no Wrangler and no network. The caller's
 * script builds the real one (Wrangler through `bunx`, the branded console for `print`).
 *
 * @example
 * const io: CliIo = {
 *   run: async () => ({ code: 0, stdout: "" }), read: async () => "{}",
 *   write: async () => {}, print: line => lines.push(line)
 * };
 */
export type CliIo = {
  /**
   * Runs a command with its arguments, writes `input` to its standard input when given, and
   * resolves its exit code and standard output.
   */
  run(
    command: string,
    args: readonly string[],
    input?: string
  ): Promise<{ code: number; stdout: string }>;
  /** Reads a text file. */
  read(path: string): Promise<string>;
  /** Writes a text file. */
  write(path: string, text: string): Promise<void>;
  /** Prints one line. */
  print(line: string): void;
};

/**
 * The seam of `uploadMaps`: the `io` of every helper plus listing the map files and one `PUT`.
 *
 * @example
 * const uploadIo: UploadIo = { ...io, list: async () => ["main.js.map"], put: async () => ({ status: 200 }) };
 */
export type UploadIo = CliIo & {
  /** The paths of the `*.map` files under a directory. */
  list(dir: string): Promise<string[]>;
  /** Sends one `PUT` with a body and headers and resolves the status code. */
  put(
    url: string,
    body: Uint8Array,
    headers: Readonly<Record<string, string>>
  ): Promise<{ status: number }>;
};

/**
 * What a helper returns: its value, or a failure the caller prints.
 *
 * @example
 * const result: CliResult<{ version: string }> = { ok: false, error: "schema has 2 problems" };
 */
export type CliResult<T> = { ok: true; value: T } | { ok: false; error: string };

/**
 * The input of `createProject` (contract 05, "Create a project"; `local` from 0.5.1).
 *
 * @example
 * const input: CreateProjectInput = {
 *   name: "memory-missing", stage: "production", budget: 30000, plan: "free",
 *   auditDays: 90, registry: "analytics.projects.json", shared: "console",
 *   apps: ["studio.kitto.memorymissing", "studio.kitto.memorymissing.debug"]
 * };
 */
export type CreateProjectInput = {
  /** The project's slug. */
  name: string;
  /** The deploy stage. */
  stage: string;
  /** Packets a day. No default: the admin's decision. */
  budget: number;
  /** The Cloudflare plan: sets `retention.maxBytes`. */
  plan: "free" | "paid";
  /** Audit rows kept, in days. Required, no default (O6). */
  auditDays: number;
  /** Path of the registry file `analytics.projects.json`. */
  registry: string;
  /** The base name of the console's shared D1 database; a stage other than `production` adds `-<stage>`. */
  shared: string;
  /**
   * The app identifiers (bundle ids and package names) a receipt check accepts: 1 to 4 distinct
   * ids by `isAppId`, the release id first. Stored as JSON in `projects.apps`, in this order.
   */
  apps: string[];
  /** The base name of the console worker, for `wrangler secret put --name`; absent: Wrangler's config decides. */
  worker?: string;
  /** The folder of the package's migrations; default `node_modules/@moku-labs/analytics/migrations`. */
  migrations?: string;
  /** `true`: no Cloudflare call, the local D1 of `wrangler dev` only. */
  local?: boolean;
};

/**
 * One project of the registry file `analytics.projects.json` (contract 05, path and shape open
 * point C2). Holds no secret.
 *
 * @example
 * const entry: RegistryEntry = { project: "Xk2f9QaL", name: "memory-missing", database: "memoryMissing", d1: { name: "memory-missing", binding: "DB_MEMORY_MISSING" }, stages: ["production"] };
 */
export type RegistryEntry = {
  /** The project id, the same in every stage. */
  project: string;
  /** The project's slug. */
  name: string;
  /** The key of the game's d1 instance in `pluginConfigs.d1`. */
  database: string;
  /** The base D1 database name and its binding. */
  d1: { name: string; binding: string };
  /** The stages the project was created in; `local` for `--local`. */
  stages: string[];
};

/**
 * The registry file: the projects, and the public time key of each stage (the pair belongs to
 * the deployment).
 *
 * @example
 * const registry: Registry = { projects: [entry], timeKeys: { production: "MFkwEwYH…" } };
 */
export type Registry = {
  /** The projects. */
  projects: RegistryEntry[];
  /** The public time key per stage, SPKI base64. */
  timeKeys: Record<string, string>;
};

/**
 * What `createProject` returns besides what it prints. The build key is printed once and never
 * returned.
 *
 * @example
 * const created: CreatedProject = { project: "mm7k2", key: "Zm9v", timeKey: "MFkwEwYH" };
 */
export type CreatedProject = {
  /** The project id. */
  project: string;
  /** The project key (not a secret). */
  key: string;
  /** The public time key (not a secret). */
  timeKey: string;
};

/**
 * One project of `listProjects`.
 *
 * @example
 * const row: ListedProject = { name: "memory-missing", project: "mm7k2", stage: "production", database: "memoryMissing" };
 */
export type ListedProject = {
  /** The project's slug. */
  name: string;
  /** The project id. */
  project: string;
  /** The deploy stage. */
  stage: string;
  /** The key of the game's d1 instance. */
  database: string;
};

/**
 * The input of `listProjects`.
 *
 * @example
 * const input: ListProjectsInput = { registry: "analytics.projects.json", local: true };
 */
export type ListProjectsInput = {
  /** Path of the registry file. */
  registry: string;
  /** `true`: the local D1 of `wrangler dev` only. */
  local?: boolean;
};

/**
 * The input of `deleteProject`. `registry` and `shared` are the same fields `CreateProjectInput`
 * has: the delete must find the entry and the shared database the project was made in.
 *
 * @example
 * const input: DeleteProjectInput = {
 *   name: "memory-missing", stage: "staging", confirm: "memory-missing",
 *   registry: "analytics.projects.json", shared: "console"
 * };
 */
export type DeleteProjectInput = {
  /** The project's slug. */
  name: string;
  /** The deploy stage. */
  stage: string;
  /** Must equal `name`, or nothing is deleted. */
  confirm: string;
  /** Path of the registry file `analytics.projects.json`. */
  registry: string;
  /** The base name of the console's shared D1 database; a stage other than `production` adds `-<stage>`. */
  shared: string;
  /** `true`: the local D1 of `wrangler dev` only; no Cloudflare call. */
  local?: boolean;
};

/**
 * The input of `setProjectApps`. `registry`, `shared` and `stage` say which entry of the registry
 * and which shared database the app identifiers go to; they mean what they mean in `deleteProject`.
 *
 * @example
 * const input: SetProjectAppsInput = {
 *   name: "memory-missing", stage: "production", registry: "analytics.projects.json",
 *   shared: "console", apps: ["studio.kitto.memorymissing", "studio.kitto.memorymissing.debug"]
 * };
 */
export type SetProjectAppsInput = {
  /** The project's slug. */
  name: string;
  /** The deploy stage. */
  stage: string;
  /**
   * The new app identifiers, replacing the stored list: 1 to 4 distinct ids by `isAppId`, the
   * release id first.
   */
  apps: string[];
  /** Path of the registry file `analytics.projects.json`. */
  registry: string;
  /** The base name of the console's shared D1 database; a stage other than `production` adds `-<stage>`. */
  shared: string;
  /** `true`: the local D1 of `wrangler dev` only; no Cloudflare call. */
  local?: boolean;
};

/**
 * The input of `registerSchema`. `registry`, `shared` and `stage` say which entry of the registry
 * and which shared database the schema goes to.
 *
 * @example
 * const input: RegisterSchemaInput = {
 *   project: "mm7k2", schema, stage: "production",
 *   registry: "analytics.projects.json", shared: "console"
 * };
 */
export type RegisterSchemaInput = {
  /** The project id. */
  project: string;
  /** The schema to store. */
  schema: Schema;
  /** The deploy stage. */
  stage: string;
  /** Path of the registry file `analytics.projects.json`. */
  registry: string;
  /** The base name of the console's shared D1 database; a stage other than `production` adds `-<stage>`. */
  shared: string;
  /** `true`: the local D1 of `wrangler dev` only. */
  local?: boolean;
};

/**
 * The input of `uploadMaps` (contract 05, "Commands the game's build runs").
 *
 * @example
 * const input: UploadMapsInput = {
 *   endpoint: "https://analytics.kitto.studio", project: "mm7k2", build: 31,
 *   platform: "android", dir: "dist/maps", buildKey: "s3cr3t"
 * };
 */
export type UploadMapsInput = {
  /** The analytics host. */
  endpoint: string;
  /** The project id. */
  project: string;
  /** The build number, `from.build`. */
  build: number;
  /** The platform of the build. */
  platform: Platform;
  /** The directory holding the `*.map` files. */
  dir: string;
  /** The secret build key. Never printed. */
  buildKey: string;
};
