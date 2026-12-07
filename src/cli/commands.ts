/**
 * @file The `project` and `schema` subcommands of the bin (contract 05): each reads its flags,
 * makes the input of one function of `./project` and calls it. A missing or malformed flag is a
 * usage error and runs nothing. Output goes through the branded console of
 * `@moku-labs/common/cli` (MC1).
 */
import type { BrandConsole } from "@moku-labs/common/cli";
import type { Schema } from "../protocol";
import {
  createProject,
  deleteProject,
  listProjects,
  registerSchema,
  setProjectApps
} from "./project";
import type { CliIo, CliResult, CreateProjectInput } from "./types";

/**
 * The flags of a command line: `--name value` pairs, and the switches as `"true"`.
 *
 * @example
 * const flags: Flags = new Map([["name", "memory-missing"], ["local", "true"]]);
 */
export type Flags = ReadonlyMap<string, string>;

/**
 * The seam of the project commands: the files, the commands and the schema module. The bin's own
 * `BinIo` carries all of it.
 *
 * @example
 * const io: CommandIo = { read: async () => "{}", write: async () => {}, run: async () => ({ code: 0, stdout: "" }), load: async () => ({ default: schema }) };
 */
export type CommandIo = Pick<CliIo, "read" | "run" | "write"> & {
  /** Imports a module by path and resolves its namespace. */
  load(path: string): Promise<unknown>;
};

/**
 * The registry file when `--registry` is not given: the one contract 05 names.
 *
 * @example
 * const registry = flags.get("registry") ?? defaultRegistry;
 */
export const defaultRegistry = "analytics.projects.json";

/**
 * The stage when `--stage` is not given.
 *
 * @example
 * const stage = flags.get("stage") ?? defaultStage;
 */
export const defaultStage = "production";

/**
 * The usage text of the bin: every command with its flags, one a line.
 *
 * @example
 * ui.error(usage);
 */
export const usage = [
  "usage:",
  "  moku-analytics --help | -h | help: print this text",
  "  moku-analytics fields --schema <file>",
  "  moku-analytics sourcemaps upload --project <id> --build <n> --platform <android|ios|web> --dir <maps> [--endpoint <url>]",
  "  moku-analytics project create --name <slug> --budget <packets a day> --plan <free|paid> --audit-days <n> --shared <database> --apps <id>[,<id>…] [--stage <stage>] [--registry <file>] [--worker <name>] [--migrations <folder>] [--local]",
  "    --apps: 1 to 4 bundle ids and package names the receipt checks accept; the release id goes first",
  "  moku-analytics project list [--registry <file>] [--local]",
  "  moku-analytics project delete --name <slug> --confirm <slug> --shared <database> [--stage <stage>] [--registry <file>] [--local]",
  "  moku-analytics project apps --name <slug> --apps <id>[,<id>…] --shared <database> [--stage <stage>] [--registry <file>] [--local]",
  "  moku-analytics schema register --project <id> --schema <module> --shared <database> [--stage <stage>] [--registry <file>] [--local]",
  "    --stage: 1 to 32 characters of a-z 0-9 and -; production when not given"
].join("\n");

/**
 * The seam of a function of `./project`: the commands and files of the bin, the lines of the console.
 *
 * @param ui - The branded console.
 * @param io - The files, commands and modules.
 * @returns The `io` the functions take.
 */
function cliIo(ui: BrandConsole, io: CommandIo): CliIo {
  return { run: io.run, read: io.read, write: io.write, print: line => ui.line(line) };
}

/**
 * The exit code of a result: `0`, or `1` with the problem printed.
 *
 * @param result - What the function returned.
 * @param ui - The branded console.
 * @returns The exit code.
 */
function exitOf(result: CliResult<unknown>, ui: BrandConsole): number {
  if (result.ok) return 0;
  ui.error(`moku-analytics: ${result.error}`);
  return 1;
}

/**
 * A whole number above zero from a flag.
 *
 * @param text - The flag's value.
 * @returns The number, or `undefined` for anything else.
 */
function whole(text: string | undefined): number | undefined {
  const value = Number(text);
  return Number.isInteger(value) && value > 0 ? value : undefined;
}

/**
 * The app ids of `--apps <id>[,<id>…]`, each trimmed, in the order given. Which ids are valid,
 * and how many, `createProject` and `setProjectApps` decide.
 *
 * @param text - The flag's value.
 * @returns The ids, or `undefined` when the flag is missing or blank.
 */
function appsOfFlag(text: string | undefined): string[] | undefined {
  if (text === undefined || text.trim() === "") return undefined;
  return text.split(",").map(app => app.trim());
}

/**
 * The input of `createProject` from the flags.
 *
 * @param flags - The flags.
 * @returns The input, or `undefined` when a required flag is missing or malformed.
 */
function createInput(flags: Flags): CreateProjectInput | undefined {
  const name = flags.get("name");
  const shared = flags.get("shared");
  const plan = flags.get("plan");
  const budget = whole(flags.get("budget"));
  const auditDays = whole(flags.get("audit-days"));
  const apps = appsOfFlag(flags.get("apps"));
  if (!(name && shared && budget && auditDays && apps)) return undefined;
  if (plan !== "free" && plan !== "paid") return undefined;
  const worker = flags.get("worker");
  const migrations = flags.get("migrations");
  return {
    name,
    shared,
    plan,
    budget,
    auditDays,
    apps,
    stage: flags.get("stage") ?? defaultStage,
    registry: flags.get("registry") ?? defaultRegistry,
    local: flags.has("local"),
    ...(worker === undefined ? {} : { worker }),
    ...(migrations === undefined ? {} : { migrations })
  };
}

/**
 * `project create`: makes a project (see `createProject`).
 *
 * @param flags - The flags.
 * @param ui - The branded console.
 * @param io - The seam.
 * @returns The exit code.
 * @example
 * await projectCreate(new Map([["name", "space-cat"], ["budget", "30000"], ["plan", "free"], ["audit-days", "90"], ["shared", "console"], ["apps", "studio.kitto.spacecat,studio.kitto.spacecat.debug"]]), ui, io);
 */
export async function projectCreate(
  flags: Flags,
  ui: BrandConsole,
  io: CommandIo
): Promise<number> {
  const input = createInput(flags);
  if (!input) {
    ui.error(usage);
    return 1;
  }
  return exitOf(await createProject(input, cliIo(ui, io)), ui);
}

/**
 * `project list`: prints a line of tab-separated name, project id, stage and database for each
 * stage of each project of the registry.
 *
 * @param flags - The flags.
 * @param ui - The branded console.
 * @param io - The seam.
 * @returns The exit code.
 * @example
 * await projectList(new Map([["registry", "analytics.projects.json"]]), ui, io);
 */
export async function projectList(flags: Flags, ui: BrandConsole, io: CommandIo): Promise<number> {
  const input = {
    registry: flags.get("registry") ?? defaultRegistry,
    local: flags.has("local")
  };
  const result = await listProjects(input, cliIo(ui, io));
  if (!result.ok) return exitOf(result, ui);
  if (result.value.length === 0) ui.info("no projects");
  for (const row of result.value) {
    ui.line(`${row.name}\t${row.project}\t${row.stage}\t${row.database}`);
  }
  return 0;
}

/**
 * `project delete`: deletes a project of one stage (see `deleteProject`). Without `--confirm`
 * equal to `--name` nothing is deleted.
 *
 * @param flags - The flags.
 * @param ui - The branded console.
 * @param io - The seam.
 * @returns The exit code.
 * @example
 * await projectDelete(new Map([["name", "space-cat"], ["confirm", "space-cat"], ["shared", "console"]]), ui, io);
 */
export async function projectDelete(
  flags: Flags,
  ui: BrandConsole,
  io: CommandIo
): Promise<number> {
  const name = flags.get("name");
  const confirm = flags.get("confirm");
  const shared = flags.get("shared");
  if (!(name && confirm && shared)) {
    ui.error(usage);
    return 1;
  }
  const input = {
    name,
    confirm,
    shared,
    stage: flags.get("stage") ?? defaultStage,
    registry: flags.get("registry") ?? defaultRegistry,
    local: flags.has("local")
  };
  return exitOf(await deleteProject(input, cliIo(ui, io)), ui);
}

/**
 * `project apps`: replaces the app identifiers of an existing project of one stage (see
 * `setProjectApps`). Which ids are valid, and how many, `setProjectApps` decides.
 *
 * @param flags - The flags.
 * @param ui - The branded console.
 * @param io - The seam.
 * @returns The exit code.
 * @example
 * await projectApps(new Map([["name", "space-cat"], ["apps", "studio.kitto.spacecat,studio.kitto.spacecat.debug"], ["shared", "console"]]), ui, io);
 */
export async function projectApps(flags: Flags, ui: BrandConsole, io: CommandIo): Promise<number> {
  // The name, the shared database and the apps are required: without one, print the usage.
  const name = flags.get("name");
  const shared = flags.get("shared");
  const apps = appsOfFlag(flags.get("apps"));
  if (!(name && shared && apps)) {
    ui.error(usage);
    return 1;
  }

  // The stage and the registry take their defaults; `--local` runs on the local database.
  const input = {
    name,
    shared,
    apps,
    stage: flags.get("stage") ?? defaultStage,
    registry: flags.get("registry") ?? defaultRegistry,
    local: flags.has("local")
  };

  // Set the apps and turn the result into an exit code.
  return exitOf(await setProjectApps(input, cliIo(ui, io)), ui);
}

/**
 * Whether a loaded module has a schema as its default export: an object with a text `version`.
 * What else is wrong with it, `registerSchema` lists.
 *
 * @param loaded - The module namespace.
 * @returns True when `default` is an object with a string `version`.
 */
function hasDefault(loaded: unknown): loaded is { default: Schema } {
  if (typeof loaded !== "object" || loaded === null || !("default" in loaded)) return false;
  const schema = loaded.default;
  if (typeof schema !== "object" || schema === null) return false;
  return "version" in schema && typeof schema.version === "string";
}

/**
 * `schema register`: imports the module of `--schema`, takes its default export as the schema and
 * stores it (see `registerSchema`).
 *
 * @param flags - The flags.
 * @param ui - The branded console.
 * @param io - The seam.
 * @returns The exit code.
 * @example
 * await schemaRegister(new Map([["project", "mm7k2"], ["schema", "game.schema.mjs"], ["shared", "console"]]), ui, io);
 */
export async function schemaRegister(
  flags: Flags,
  ui: BrandConsole,
  io: CommandIo
): Promise<number> {
  // Read the flags; a missing one is a usage error.
  const project = flags.get("project");
  const file = flags.get("schema");
  const shared = flags.get("shared");
  if (!(project && file && shared)) {
    ui.error(usage);
    return 1;
  }

  // Import the module and take its default export as the schema; a module that cannot be
  // imported is a failure to print, not a throw.
  let loaded: unknown;
  try {
    loaded = await io.load(file);
  } catch (error) {
    ui.error(`moku-analytics: ${error instanceof Error ? error.message : "failed"}`);
    return 1;
  }
  if (!hasDefault(loaded)) {
    ui.error(`moku-analytics: ${file} has no default export that is a schema`);
    return 1;
  }

  // Store it for the project on the stage's shared database.
  const input = {
    project,
    schema: loaded.default,
    shared,
    stage: flags.get("stage") ?? defaultStage,
    registry: flags.get("registry") ?? defaultRegistry,
    local: flags.has("local")
  };
  return exitOf(await registerSchema(input, cliIo(ui, io)), ui);
}
