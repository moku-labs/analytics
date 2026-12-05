/**
 * @file The endpoint lists the console spreads into its server table, and the cron strings
 * (contract 06). A route exists only once its module is built: stage 2 adds ingest, time and the
 * daily cron; 4 the hourly cron and the first read routes; 5 source maps; 6 the rest of read; 7
 * receipts. A list holds only the routes built so far.
 */
import { endpoint, type GuardedEndpointFactory, type Server } from "@moku-labs/worker";
import { analyticsPlugin } from "./index";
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
  return [
    endpoint("/v1/ingest/{project}").post(({ env, exec, request, require }) =>
      require(analyticsPlugin).ingest.accept(env, exec, request)
    ),
    endpoint("/v1/time/{project}").get(({ env, request, require }) =>
      require(analyticsPlugin).time.answer(env, request)
    ),
    endpoint("/v1/sourcemaps/{project}/{build}/{platform}/{file}").put(
      ({ env, request, require }) => require(analyticsPlugin).sourcemaps.put(env, request)
    )
  ];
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
  return [
    endpoint(crons[0]).all(async ({ env, require }) =>
      Response.json(await require(analyticsPlugin).rollup.hourly(env))
    ),
    endpoint(crons[1]).all(async ({ env, require }) =>
      Response.json(await require(analyticsPlugin).rollup.daily(env))
    )
  ];
}
