/**
 * @file The refusal layers of ingest that need no database (contract 02 "Layers"): the body under
 * a byte cap, the signature against the project's keys, and the rate-limit binding. The caller's
 * address is read only to key the rate limit.
 */
import type { WorkerEnv } from "@moku-labs/worker";
import type { ProjectKey } from "../types";

/**
 * Reads the body as UTF-8 text with a byte cap, stopping as soon as the cap is passed.
 *
 * @param _request - The incoming request.
 * @param _cap - The most bytes allowed.
 * @throws {Error} Always, until build stage 2.
 * @example
 * await readCapped(request, limits.packetBytes); // undefined over 48 000 bytes: answer 413
 */
export function readCapped(_request: Request, _cap: number): Promise<string | undefined> {
  throw new Error("not implemented");
}

/**
 * Checks the `sig` of the query against the body with each key of the project that is not retired,
 * by `crypto.subtle` HMAC-SHA-256.
 *
 * @param _body - The body as read.
 * @param _sig - The `sig` of the query, base64url.
 * @param _keys - The project keys.
 * @throws {Error} Always, until build stage 2.
 * @example
 * await signedByProject(body, url.searchParams.get("sig") ?? "", row.keys); // false: answer 401
 */
export function signedByProject(
  _body: string,
  _sig: string,
  _keys: readonly ProjectKey[]
): Promise<boolean> {
  throw new Error("not implemented");
}

/**
 * Asks the Workers rate-limit binding named in the config, keyed `project + ":" + address`. No
 * binding named: never limited. The address goes nowhere else.
 *
 * @param _env - The request's bindings.
 * @param _binding - The binding name from `config.rateLimit`, or `undefined`.
 * @param _project - The project id.
 * @param _request - The request, for `cf-connecting-ip`.
 * @throws {Error} Always, until build stage 2.
 * @example
 * await overRateLimit(env, undefined, "mm7k2", request); // false: no binding, no check
 */
export function overRateLimit(
  _env: WorkerEnv,
  _binding: string | undefined,
  _project: string,
  _request: Request
): Promise<boolean> {
  throw new Error("not implemented");
}
