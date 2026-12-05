/**
 * @file The project commands: create, list, delete and register a schema (contract 05; build
 * stage 2). Each takes its inputs as an object and an `io` seam; a failure is a returned
 * `{ ok: false, error }`.
 */
import type {
  CliIo,
  CliResult,
  CreatedProject,
  CreateProjectInput,
  DeleteProjectInput,
  ListedProject,
  ListProjectsInput,
  RegisterSchemaInput
} from "./types";

/**
 * Creates a game project: refuses a name the registry has for the stage and a database past the
 * account's limit, creates the D1 database in the EU, writes the registry entry and the `projects`
 * row, makes the time key pair when the deployment has none, and prints the project id, the
 * project key, the time key and, once, the build key. Deploys nothing. With `local: true` it makes
 * no Cloudflare call: it applies both migration folders and inserts the rows through
 * `wrangler d1 execute --local`, and prints the private time key as a line for `.dev.vars`.
 *
 * @param _input - The project to create.
 * @param _io - The command, file and print seam.
 * @throws {Error} Always, until build stage 2.
 * @example
 * await createProject({ name: "memory-missing", stage: "production", budget: 30000, plan: "free", auditDays: 90, registry: "analytics.projects.json" }, io);
 */
export function createProject(
  _input: CreateProjectInput,
  _io: CliIo
): Promise<CliResult<CreatedProject>> {
  throw new Error("not implemented");
}

/**
 * The projects of the registry with each one's stage and database.
 *
 * @param _input - The registry file and the local switch.
 * @param _io - The command, file and print seam.
 * @throws {Error} Always, until build stage 2.
 * @example
 * await listProjects({ registry: "analytics.projects.json" }, io);
 */
export function listProjects(
  _input: ListProjectsInput,
  _io: CliIo
): Promise<CliResult<ListedProject[]>> {
  throw new Error("not implemented");
}

/**
 * Deletes a game's database, its registry entry and its `projects` row. Refuses unless `confirm`
 * equals the name.
 *
 * @param _input - The project to delete and its confirmation.
 * @param _io - The command, file and print seam.
 * @throws {Error} Always, until build stage 2.
 * @example
 * await deleteProject({ name: "memory-missing", stage: "staging", confirm: "memory-missing" }, io);
 */
export function deleteProject(
  _input: DeleteProjectInput,
  _io: CliIo
): Promise<CliResult<{ name: string; stage: string }>> {
  throw new Error("not implemented");
}

/**
 * Stores a schema version for a project: inserts the `schemas` row from `schemaData`; refuses a
 * schema with problems.
 *
 * @param _input - The project and the schema.
 * @param _io - The command, file and print seam.
 * @throws {Error} Always, until build stage 2.
 * @example
 * await registerSchema({ project: "mm7k2", schema: defineSchema({ version: "1-0-0" }) }, io);
 */
export function registerSchema(
  _input: RegisterSchemaInput,
  _io: CliIo
): Promise<CliResult<{ version: string }>> {
  throw new Error("not implemented");
}
