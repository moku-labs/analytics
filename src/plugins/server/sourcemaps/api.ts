/**
 * @file The sourcemaps module (build stage 5): the upload of compiled lookup files and the
 * resolution of a raw frame to its source line, cached in `frames`. Without `config.bucket` the
 * upload answers `503` `no-storage` and every issue stays `mapped: false`.
 */

import type { WorkerEnv } from "@moku-labs/worker";
import type { Platform } from "../../../protocol";
import type { ServerContext, SourcemapsApi } from "../types";

/**
 * A frame after the map.
 *
 * @example
 * const frame: SourceFrame = { file: "src/board.ts", line: 88, name: "flip" };
 */
export type SourceFrame = {
  /** Source file. */
  file: string;
  /** Source line. */
  line: number;
  /** Function name, or `""`. */
  name: string;
};

/**
 * What the sourcemaps module gives: the public `put`, and `resolve` for the issues module.
 *
 * @example
 * const frame = await sourcemaps.resolve(env, "mm7k2", 31, "android", "at f (main.js:1:200)");
 */
export type SourcemapsModule = SourcemapsApi & {
  /** The source position of one raw frame, or `undefined` when no map covers it. */
  resolve(
    env: WorkerEnv,
    project: string,
    build: number,
    platform: Platform,
    rawFrame: string
  ): Promise<SourceFrame | undefined>;
};

/**
 * Builds the sourcemaps module over the storage plugin, reached with `ctx.has` and `ctx.require`.
 *
 * @param _ctx - The plugin context.
 * @throws {Error} Always, until build stage 5.
 */
export function createSourcemapsApi(_ctx: ServerContext): SourcemapsModule {
  throw new Error("not implemented");
}
