/**
 * @file The time module (build stage 2): the signed server time. ECDSA P-256 with SHA-256 over the
 * UTF-8 text `{project}.{nonce}.{now}`, base64url of the raw `r || s`. The key is imported once per
 * isolate from `ANALYTICS_TIME_KEY`. Stores nothing.
 */
import type { WorkerEnv } from "@moku-labs/worker";
import { base64url, type SignedTime, utf8 } from "../../../protocol";
import { answerJson, projectOf } from "../ingest/answer";
import { overRateLimit, rateLimitSeconds } from "../ingest/layers";
import type { ProjectsModule } from "../projects/api";
import { warnOnce } from "../state";
import type { ServerContext, TimeApi } from "../types";

/**
 * A valid nonce: 1 to 64 characters of the base64url alphabet.
 *
 * @example
 * noncePattern.test("p-7f3a"); // true
 */
export const noncePattern = /^[\w-]{1,64}$/;

/**
 * The name of the secret that holds the private time key: PKCS#8, base64.
 *
 * @example
 * ctx.env.get(timeKeySecret); // "MIGHAgEAMBMGByqGSM49…"
 */
export const timeKeySecret = "ANALYTICS_TIME_KEY";

/**
 * What the time module gives: the public `answer`, and `signed` for the ingest answer.
 *
 * @example
 * const time = await timeModule.signed("mm7k2", "p-7f3a");
 */
export type TimeModule = TimeApi & {
  /** The signed time for a nonce, or `undefined` without a usable secret (logged once). */
  signed(project: string, nonce: string): Promise<SignedTime | undefined>;
};

/**
 * Imports the private time key from its base64 PKCS#8 text.
 *
 * @param secret - The secret's value.
 * @returns The signing key.
 */
async function importTimeKey(secret: string): Promise<CryptoKey> {
  const bytes = Uint8Array.from(atob(secret), character => character.codePointAt(0) ?? 0);
  return crypto.subtle.importKey("pkcs8", bytes, { name: "ECDSA", namedCurve: "P-256" }, false, [
    "sign"
  ]);
}

/**
 * The key of this isolate: imported once from the secret, or `undefined` without a usable one.
 *
 * @param ctx - The plugin context.
 * @returns The signing key.
 */
async function timeKeyOf(ctx: ServerContext): Promise<CryptoKey | undefined> {
  if (ctx.state.timeKey) return ctx.state.timeKey;
  const secret = ctx.env.get(timeKeySecret);
  if (secret === undefined) return undefined;
  ctx.state.timeKey = await importTimeKey(secret);
  return ctx.state.timeKey;
}

/**
 * Signs the server time for a project and a nonce.
 *
 * @param ctx - The plugin context.
 * @param project - The project id.
 * @param nonce - The caller's nonce, or the packet id.
 * @returns The signed time, or `undefined` without a usable key.
 */
async function signTime(
  ctx: ServerContext,
  project: string,
  nonce: string
): Promise<SignedTime | undefined> {
  const key = await timeKeyOf(ctx).catch(() => {});
  if (!key) {
    warnOnce(ctx, "analytics:no-time-key");
    return undefined;
  }
  const now = Date.now();
  const text = utf8(`${project}.${nonce}.${now}`);
  const signature = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, text);
  return { now, nonce, sig: base64url(new Uint8Array(signature)) };
}

/**
 * The answer of the time endpoint, in the order of the spec: project, nonce, rate limit, signature.
 *
 * @param ctx - The plugin context.
 * @param projects - The projects module.
 * @param env - The request's bindings.
 * @param request - The request.
 * @returns The answer.
 */
async function timeAnswer(
  ctx: ServerContext,
  projects: ProjectsModule,
  env: WorkerEnv,
  request: Request
): Promise<Response> {
  const url = new URL(request.url);
  const project = projectOf(url, "time");
  const found = await projects.lookup(env, project);
  if (!found || found.row.status === "paused") return answerJson(404, { error: "unknown-project" });
  const nonce = url.searchParams.get("nonce") ?? "";
  if (!noncePattern.test(nonce)) return answerJson(400, { error: "bad-nonce" });
  if (await overRateLimit(env, ctx.config.rateLimit, project, request)) {
    return answerJson(429, { error: "rate-limit" }, { "retry-after": String(rateLimitSeconds) });
  }
  const time = await signTime(ctx, project, nonce);
  return time ? answerJson(200, time) : answerJson(503, { error: "no-time-key" });
}

/**
 * Builds the time module over the isolate's imported key.
 *
 * @param ctx - The plugin context.
 * @param projects - The projects module.
 * @returns The module.
 */
export function createTimeApi(ctx: ServerContext, projects: ProjectsModule): TimeModule {
  return {
    signed: (project, nonce) => signTime(ctx, project, nonce),
    answer: async (env, request) => {
      if (ctx.config.shared === "") return notConfigured(ctx);
      try {
        return await timeAnswer(ctx, projects, env, request);
      } catch {
        warnOnce(ctx, "analytics:time-failed");
        return answerJson(503, { error: "unavailable" });
      }
    }
  };
}

/**
 * The answer of an app whose plugin has no shared database, logged once.
 *
 * @param ctx - The plugin context.
 * @returns `503` `{ "error": "not-configured" }`.
 */
export function notConfigured(ctx: ServerContext): Response {
  warnOnce(ctx, "analytics:not-configured");
  return answerJson(503, { error: "not-configured" });
}
