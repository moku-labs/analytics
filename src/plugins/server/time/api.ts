/**
 * @file The time module (build stage 2): the signed server time. ECDSA P-256 with SHA-256 over the
 * UTF-8 text `{project}.{nonce}.{now}`, base64url of the raw `r || s`. The key is imported once per
 * isolate from `ANALYTICS_TIME_KEY`. Stores nothing.
 */

import type { WorkerEnv } from "@moku-labs/worker";
import type { SignedTime } from "../../../protocol";
import type { ServerContext, TimeApi } from "../types";

/**
 * A valid nonce: 1 to 64 characters of the base64url alphabet.
 *
 * @example
 * noncePattern.test("p-7f3a"); // true
 */
export const noncePattern = /^[\w-]{1,64}$/;

/**
 * What the time module gives: the public `answer`, and `signed` for the ingest answer.
 *
 * @example
 * const time = await timeModule.signed(env, "mm7k2", "p-7f3a");
 */
export type TimeModule = TimeApi & {
  /** The signed time for a nonce, or `undefined` without the secret (logged once). */
  signed(env: WorkerEnv, project: string, nonce: string): Promise<SignedTime | undefined>;
};

/**
 * Builds the time module over the isolate's imported key.
 *
 * @param _ctx - The plugin context.
 * @throws {Error} Always, until build stage 2.
 */
export function createTimeApi(_ctx: ServerContext): TimeModule {
  throw new Error("not implemented");
}
