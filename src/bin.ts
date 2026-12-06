#!/usr/bin/env node
/**
 * @file The `moku-analytics` bin: `sourcemaps upload` and `fields` (contract 05, "Commands the
 * game's build runs"). Argument parsing only: the work is done by the helpers of `./cli`. Output
 * goes through the branded console of `@moku-labs/common/cli` (MC1).
 */
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { type BrandConsole, createBrandConsole } from "@moku-labs/common/cli";
import { printFields } from "./cli/fields";
import { uploadMaps } from "./cli/sourcemaps";
import type { UploadIo } from "./cli/types";
import { type Platform, schemaFrom } from "./protocol";

/**
 * The seam of the bin: files, the `PUT` and the environment, so tests need no disk and no
 * network.
 *
 * @example
 * const io: BinIo = { read: async () => "{}", list: async () => [], put: async () => ({ status: 200 }), env: () => undefined };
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

const usage =
  "usage: moku-analytics fields --schema <file> | moku-analytics sourcemaps upload --project <id> --build <n> --platform <android|ios|web> --dir <maps> [--endpoint <url>]";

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
 * The `--name value` pairs of an argument list.
 *
 * @param argv - The arguments.
 * @returns Name to value.
 */
function flagsOf(argv: readonly string[]): Map<string, string> {
  const flags = new Map<string, string>();
  for (let index = 0; index < argv.length - 1; index += 1) {
    const name = argv[index] ?? "";
    const value = argv[index + 1] ?? "";
    if (name.startsWith("--") && !value.startsWith("--")) flags.set(name.slice(2), value);
  }
  return flags;
}

/**
 * The bin's file, network and environment access on Node or Bun.
 *
 * @returns The seam.
 */
function nodeIo(): BinIo {
  return {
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
    env: name => process.env[name]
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
  const [command, sub] = argv;
  const flags = flagsOf(argv);
  try {
    if (command === "fields") return await fields(flags, ui, io);
    if (command === "sourcemaps" && sub === "upload") return await upload(flags, ui, io);
  } catch (error) {
    ui.error(`moku-analytics: ${error instanceof Error ? error.message : "failed"}`);
    return 1;
  }
  ui.error(`moku-analytics: unknown command. ${usage}`);
  return 1;
}

if (import.meta.main) process.exitCode = await main(process.argv.slice(2));
