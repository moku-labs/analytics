/**
 * @file The endpoint lists the console spreads into its server table, and the cron strings
 * (contract 06). A route exists only once its module is built: stage 2 adds ingest, time and the
 * daily cron; 4 the hourly cron and the first read routes; 5 source maps; 6 the rest of read; 7
 * receipts. In the skeleton every list is empty.
 */
import type { GuardedEndpointFactory, Server } from "@moku-labs/worker";
import type { Actor } from "./types";

/**
 * The cron strings of the two scheduled runs, UTC: hourly at minute 17, daily at 03:23. Both are
 * away from 00:00 UTC, when Cloudflare's daily allowances reset.
 *
 * @example
 * createApp({ pluginConfigs: { deploy: { wrangler: { triggers: { crons: [...crons] } } } } });
 */
export const crons: readonly ["17 * * * *", "23 3 * * *"] = ["17 * * * *", "23 3 * * *"];

/**
 * The public game routes: `POST /v1/ingest/{project}`, `GET /v1/time/{project}`,
 * `POST /v1/receipt/{project}`, `PUT /v1/sourcemaps/{project}/{build}/{platform}/{file}`. No
 * guard: each is protected by its own layers.
 *
 * @returns The routes built so far.
 * @example
 * createApp({ pluginConfigs: { server: { endpoints: [...gameEndpoints()] } } });
 */
export function gameEndpoints(): Server.Endpoint[] {
  return [];
}

/**
 * The routes of the read API under `/v1/read/…`, built with the console's guarded factory. The
 * guard must put `actor: { id, role }` on the context.
 *
 * @param _factory - The console's endpoint factory whose guard resolves the actor.
 * @returns The routes built so far.
 * @example
 * createApp({ pluginConfigs: { server: { endpoints: [...readEndpoints(endpoint.new(accessGuard))] } } });
 */
export function readEndpoints(
  _factory: GuardedEndpointFactory<{ actor: Actor }>
): Server.Endpoint[] {
  return [];
}

/**
 * One endpoint per cron string, reached only through `server.scheduled`.
 *
 * @returns The cron endpoints built so far.
 * @example
 * createApp({ pluginConfigs: { server: { endpoints: [...scheduledEndpoints()] } } });
 */
export function scheduledEndpoints(): Server.Endpoint[] {
  return [];
}
