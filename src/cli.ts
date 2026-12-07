/**
 * @file Entry `@moku-labs/analytics/cli`: node-only helpers run from the console's scripts and the
 * game's build. Nothing here runs inside a game or a Worker. Each name is documented at its
 * declaration in `src/cli/`.
 */
export { printFields } from "./cli/fields";
export type { MigrationFolders } from "./cli/migrations";
export { migrationsFolders } from "./cli/migrations";
export {
  createProject,
  deleteProject,
  listProjects,
  registerSchema,
  setProjectApps
} from "./cli/project";
export { compileMap, uploadMaps } from "./cli/sourcemaps";
export type {
  CliIo,
  CliResult,
  CreatedProject,
  CreateProjectInput,
  DeleteProjectInput,
  ListedProject,
  ListProjectsInput,
  RegisterSchemaInput,
  Registry,
  RegistryEntry,
  SetProjectAppsInput,
  UploadIo,
  UploadMapsInput
} from "./cli/types";
