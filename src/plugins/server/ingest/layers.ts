/**
 * @file The refusal layers of ingest that need no database (contract 02 "Layers"): the body under
 * a byte cap, the signature against the project's keys, and the rate-limit binding. The caller's
 * address is read only to key the rate limit.
 */
import type { WorkerEnv } from "@moku-labs/worker";
import { fromBase64url, utf8 } from "../../../protocol";
import type { ProjectKey } from "../types";

/**
 * The seconds a caller over the rate limit is told to wait: the period of the rate-limit binding
 * the console declares (N5, 100 requests in 60 s).
 *
 * @example
 * answerJson(429, { control }, { "retry-after": String(rateLimitSeconds) });
 */
export const rateLimitSeconds = 60;

/** The one method of a Workers rate-limit binding this plugin calls. */
type RateLimitBinding = { limit(options: { key: string }): Promise<{ success: boolean }> };

/**
 * Whether a binding value is a Workers rate-limit binding.
 *
 * @param value - The value of `env[name]`.
 * @returns Whether it has a `limit` method.
 */
function isRateLimit(value: unknown): value is RateLimitBinding {
  return typeof value === "object" && value !== null && "limit" in value;
}

/**
 * Joins the chunks of a body.
 *
 * @param chunks - The chunks as read.
 * @param size - Their total length.
 * @returns One byte array.
 */
function joined(chunks: readonly Uint8Array[], size: number): Uint8Array {
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return bytes;
}

/**
 * Reads the body as bytes with a byte cap, stopping as soon as the cap is passed. A declared
 * `content-length` over the cap is refused before any byte is read.
 *
 * @param request - The incoming request.
 * @param cap - The most bytes allowed.
 * @returns The bytes, or `undefined` over the cap.
 * @example
 * await readCapped(request, limits.packetBytes); // undefined over 48 000 bytes: answer 413
 */
export async function readCapped(request: Request, cap: number): Promise<Uint8Array | undefined> {
  if (Number(request.headers.get("content-length") ?? 0) > cap) return undefined;
  if (!request.body) return new Uint8Array(0);
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (let part = await reader.read(); !part.done; part = await reader.read()) {
    size += part.value.length;
    if (size > cap) {
      await reader.cancel();
      return undefined;
    }
    chunks.push(part.value);
  }
  return joined(chunks, size);
}

/**
 * Whether one key signed the body.
 *
 * @param body - The body bytes.
 * @param signature - The decoded signature.
 * @param key - The project key.
 * @returns Whether the HMAC matches.
 */
async function signedWith(body: Uint8Array, signature: Uint8Array, key: string): Promise<boolean> {
  const hmac = await crypto.subtle.importKey(
    "raw",
    utf8(key),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["verify"]
  );
  return crypto.subtle.verify("HMAC", hmac, signature, body);
}

/**
 * Checks the `sig` of the query against the body bytes with each key of the project that is not
 * retired, by `crypto.subtle` HMAC-SHA-256: the same signature the protocol's `sign` makes.
 *
 * @param body - The body as read.
 * @param sig - The `sig` of the query, base64url.
 * @param keys - The project keys.
 * @returns Whether an active key signed it.
 * @example
 * await signedByProject(body, url.searchParams.get("sig") ?? "", row.keys); // false: answer 401
 */
export async function signedByProject(
  body: Uint8Array,
  sig: string,
  keys: readonly ProjectKey[]
): Promise<boolean> {
  const signature = fromBase64url(sig);
  if (signature?.length !== 32) return false;
  for (const { key, retiredAt } of keys) {
    if (retiredAt === undefined && (await signedWith(body, signature, key))) return true;
  }
  return false;
}

/**
 * Asks the Workers rate-limit binding named in the config, keyed `project + ":" + address`. No
 * binding named, or none of that name: never limited. The address goes nowhere else.
 *
 * @param env - The request's bindings.
 * @param binding - The binding name from `config.rateLimit`, or `undefined`.
 * @param project - The project id.
 * @param request - The request, for `cf-connecting-ip`.
 * @returns Whether the caller is over the limit.
 * @example
 * await overRateLimit(env, undefined, "mm7k2", request); // false: no binding, no check
 */
export async function overRateLimit(
  env: WorkerEnv,
  binding: string | undefined,
  project: string,
  request: Request
): Promise<boolean> {
  const limiter = binding === undefined ? undefined : env[binding];
  if (!isRateLimit(limiter)) return false;
  const address = request.headers.get("cf-connecting-ip") ?? "";
  const { success } = await limiter.limit({ key: `${project}:${address}` });
  return !success;
}
