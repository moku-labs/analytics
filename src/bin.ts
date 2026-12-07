#!/usr/bin/env node
/**
 * @file The `moku-analytics` bin: `sourcemaps upload` and `fields` (contract 05, "Commands the
 * game's build runs"), and the admin's `project create | list | delete | apps` and `schema register`.
 * Argument parsing only: the work is done by the helpers of `./cli`. Output goes through the
 * branded console of `@moku-labs/common/cli` (MC1).
 */
import { readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { type BrandConsole, createBrandConsole } from "@moku-labs/common/cli";
import {
  projectApps,
  projectCreate,
  projectDelete,
  projectList,
  schemaRegister,
  usage
} from "./cli/commands";
import { printFields } from "./cli/fields";
import { runCommand } from "./cli/shell";
import { uploadMaps } from "./cli/sourcemaps";
import type { UploadIo } from "./cli/types";
import { type Platform, schemaFrom } from "./protocol";

/**
 * The seam of the bin: files, the `PUT` and the environment, so tests need no disk and no
 * network.
 *
 * @example
 * const io: BinIo = {
 *   read: async () => "{}", list: async () => [], put: async () => ({ status: 200 }),
 *   env: () => undefined, run: async () => ({ code: 0, stdout: "" }),
 *   write: async () => {}, load: async () => ({ default: schema })
 * };
 */
export type BinIo = {
  /** Reads a text file. */
  read(path: string): Promise<string>;
  /** The paths of the `*.map` files under a directory, sub-directories included. */
  list(dir: string): Promise<string[]>;
  /** Sends one `PUT` and resolves the status code. */
  put(
    url: string,
    body: Uint8Array,
    headers: Readonly<Record<string, string>>
  ): Promise<{ status: number }>;
  /** One environment variable. */
  env(name: string): string | undefined;
  /** Runs a command (Wrangler, through `bunx`) and resolves its exit code and standard output. */
  run(
    command: string,
    args: readonly string[],
    input?: string
  ): Promise<{ code: number; stdout: string }>;
  /** Writes a text file. */
  write(path: string, text: string): Promise<void>;
  /** Imports a module by path and resolves its namespace: the game's schema file. */
  load(path: string): Promise<unknown>;
};

/**
 * The host the upload goes to when `--endpoint` is not given: the one `project:create` prints
 * (contract 05).
 *
 * @example
 * const endpoint = flags.get("endpoint") ?? defaultEndpoint;
 */
export const defaultEndpoint = "https://analytics.kitto.studio";

/**
 * The environment variable that holds the secret build key (contract 05).
 *
 * @example
 * const key = process.env[buildKeyVariable];
 */
export const buildKeyVariable = "MOKU_ANALYTICS_BUILD_KEY";

/**
 * Whether a text names a platform the server takes maps for.
 *
 * @param value - The `--platform` flag.
 * @returns True for `android`, `ios` and `web`.
 */
function isPlatform(value: string): value is Platform {
  return value === "android" || value === "ios" || value === "web";
}

/**
 * The `--name value` pairs of an argument list, and the switches (`--local`) as `"true"`.
 *
 * @param argv - The arguments.
 * @returns Name to value.
 */
function flagsOf(argv: readonly string[]): Map<string, string> {
  const flags = new Map<string, string>();
  for (let index = 0; index < argv.length; index += 1) {
    const name = argv[index] ?? "";
    const value = argv[index + 1];
    if (name === "--local") flags.set("local", "true");
    else if (value !== undefined && name.startsWith("--") && !value.startsWith("--")) {
      flags.set(name.slice(2), value);
    }
  }
  return flags;
}

/**
 * Whether the command line asks for help: `help` as the first word, or `--help` or `-h` anywhere
 * (`moku-analytics project --help` prints the general usage too).
 *
 * @param argv - The arguments.
 * @returns True for a help request.
 */
function isHelp(argv: readonly string[]): boolean {
  return argv[0] === "help" || argv.includes("--help") || argv.includes("-h");
}

/**
 * The bin's file, network, command and environment access on Node or Bun.
 *
 * @param launcher - The program every command runs through; `bunx`, so the console repository's
 * own Wrangler is the one used. A test names another program.
 * @returns The seam.
 * @example
 * const io = nodeIo();
 * await io.write("analytics.projects.json", "{}");
 */
export function nodeIo(launcher = "bunx"): BinIo {
  return {
    run: (command, args, input) => runCommand(launcher, [command, ...args], input),
    write: (file, text) => writeFile(file, text, "utf8"),
    load: file => import(pathToFileURL(path.resolve(file)).href),
    read: file => readFile(file, "utf8"),
    list: async dir => {
      const names = await readdir(dir, { recursive: true });
      return names.filter(name => name.endsWith(".map")).map(name => path.join(dir, name));
    },
    put: async (url, body, headers) => {
      // A copy over its own ArrayBuffer: `fetch` does not take a view of a shared one.
      const answer = await fetch(url, { method: "PUT", body: new Uint8Array(body), headers });
      return { status: answer.status };
    },
    // The bin runs outside a plugin, so there is no `ctx.env`: the seam reads the process directly.
    env: name => process.env[name] // @env-allow
  };
}

/**
 * `fields --schema <file>`: the stored schema data of the file, one line per field.
 *
 * @param flags - The flags.
 * @param ui - The branded console.
 * @param io - The seam.
 * @returns The exit code.
 */
async function fields(flags: Map<string, string>, ui: BrandConsole, io: BinIo): Promise<number> {
  const file = flags.get("schema");
  if (!file) {
    ui.error(usage);
    return 1;
  }
  const schema = schemaFrom(JSON.parse(await io.read(file)));
  printFields({ schema }, { print: line => ui.line(line) });
  return 0;
}

/**
 * `sourcemaps upload`: compiles and puts every map of `--dir`, with the key from the environment.
 *
 * @param flags - The flags.
 * @param ui - The branded console.
 * @param io - The seam.
 * @returns The exit code.
 */
async function upload(flags: Map<string, string>, ui: BrandConsole, io: BinIo): Promise<number> {
  // Read the flags and the key.
  const project = flags.get("project");
  const build = Number(flags.get("build"));
  const platform = flags.get("platform") ?? "";
  const dir = flags.get("dir");
  const buildKey = io.env(buildKeyVariable);

  // Refuse a missing or malformed flag, and a missing key.
  const isCompleteUpload =
    project && dir && Number.isInteger(build) && build >= 0 && isPlatform(platform);
  if (!isCompleteUpload) {
    ui.error(usage);
    return 1;
  }
  if (!buildKey) {
    ui.error(`moku-analytics: set ${buildKeyVariable} to the project's build key`);
    return 1;
  }

  // Compile and put the maps, the seam doing only what an upload needs.
  const uploadIo: UploadIo = {
    run: async () => ({ code: 1, stdout: "" }),
    read: io.read,
    write: async () => {},
    print: line => ui.line(line),
    list: io.list,
    put: io.put
  };
  const endpoint = flags.get("endpoint") ?? defaultEndpoint;
  const input = { endpoint, project, build, platform, dir, buildKey };
  const result = await uploadMaps(input, uploadIo);
  if (!result.ok) {
    ui.error(`moku-analytics: ${result.error}`);
    return 1;
  }
  ui.info(`${result.value.files} maps stored, ${result.value.bytes} bytes`);
  return 0;
}

/** One command of the bin: its flags, the console and the seam in, its exit code out. */
type Handler = (flags: Map<string, string>, ui: BrandConsole, io: BinIo) => Promise<number>;

/** The commands of the bin, by the words that name them: `command sub`, or `command` alone. */
const handlers = new Map<string, Handler>([
  ["fields", fields],
  ["sourcemaps upload", upload],
  ["project create", projectCreate],
  ["project list", projectList],
  ["project delete", projectDelete],
  ["project apps", projectApps],
  ["schema register", schemaRegister]
]);

/**
 * Runs one command line of the bin and resolves its exit code. A failure is printed through the
 * branded console; nothing throws out of it.
 *
 * @param argv - The arguments after the bin name.
 * @param ui - The branded console the bin prints through.
 * @param io - The files, the network and the environment.
 * @returns The exit code: `0` done, `1` refused or failed.
 * @example
 * await main(["fields", "--schema", "schema.json"]); // 0, one line per collected field
 */
export async function main(
  argv: readonly string[],
  ui: BrandConsole = createBrandConsole(),
  io: BinIo = nodeIo()
): Promise<number> {
  // A help request prints the usage on standard output and runs nothing.
  if (isHelp(argv)) {
    ui.line(usage);
    return 0;
  }

  // Find the command by its two words, or by its first when it has no subcommand (`fields`).
  const [command = "", sub = ""] = argv;
  const handler = handlers.get(`${command} ${sub}`) ?? handlers.get(command);
  if (!handler) {
    ui.error(`moku-analytics: unknown command. ${usage}`);
    return 1;
  }

  // Run it; a throw is printed, never rethrown.
  try {
    return await handler(flagsOf(argv), ui, io);
  } catch (error) {
    ui.error(`moku-analytics: ${error instanceof Error ? error.message : "failed"}`);
    return 1;
  }
}

if (import.meta.main) process.exitCode = await main(process.argv.slice(2));
