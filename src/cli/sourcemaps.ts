/**
 * @file The source-map compiler and the upload (contract 02 "Source maps", contract 05; build
 * stage 5). The compiled lookup file is read by the server's `sourcemaps/lookup.ts`.
 */
import type { CliResult, UploadIo, UploadMapsInput } from "./types";

/**
 * Compiles a source map (version 3, VLQ mappings decoded here) into the lookup file: a header, a
 * sparse index of one entry per block of 256 mappings, the blocks of fixed-width records sorted by
 * generated position, then the string tables.
 *
 * @param _mapJson - The text of the `.map` file.
 * @throws {Error} Always, until build stage 5.
 * @example
 * const bytes = compileMap('{"version":3,"sources":["a.ts"],"names":[],"mappings":"AAAA"}');
 */
export function compileMap(_mapJson: string): Uint8Array {
  throw new Error("not implemented");
}

/**
 * Compiles every `*.map` under `dir` and `PUT`s each to the source-map endpoint with the build key
 * in the `authorization` header. Never prints the key.
 *
 * @param _input - The endpoint, the project, the build and the directory.
 * @param _io - The seam with the file list and the `PUT`.
 * @throws {Error} Always, until build stage 5.
 * @example
 * await uploadMaps({ endpoint: "https://analytics.kitto.studio", project: "mm7k2", build: 31, platform: "android", dir: "dist/maps", buildKey }, io);
 */
export function uploadMaps(
  _input: UploadMapsInput,
  _io: UploadIo
): Promise<CliResult<{ files: number; bytes: number }>> {
  throw new Error("not implemented");
}
