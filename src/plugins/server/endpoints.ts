/**
 * @file The endpoint lists the console spreads into its server table, and the cron strings
 * (contract 06). A route exists only once its module is built: stage 2 adds ingest, time and the
 * daily cron; 4 the hourly cron and the first read routes; 5 source maps; 6 the rest of read; 7
 * receipts; 8 the forget route and the 5-minute cron. A list holds only the routes built so far.
 */
import {
  endpoint,
  type GuardedEndpointFactory,
  type Server,
  type WorkerEnv
} from "@moku-labs/worker";
import { analyticsPlugin } from "./index";
import type { Actor, Api, ReadResult } from "./types";

/**
 * The cron strings of the three scheduled runs, UTC: hourly at minute 17, daily at 03:23 (both
 * away from 00:00 UTC, when Cloudflare's daily allowances reset), and the forget sweep every 5
 * minutes (N41).
 *
 * @example
 * createApp({ pluginConfigs: { deploy: { wrangler: { triggers: { crons: [...crons] } } } } });
 */
export const crons: readonly ["17 * * * *", "23 3 * * *", "*/5 * * * *"] = [
  "17 * * * *",
  "23 3 * * *",
  "*/5 * * * *"
];

/**
 * The public game routes: `POST /v1/ingest/{project}`, `POST /v1/forget/{project}`,
 * `GET /v1/time/{project}`, `POST /v1/receipt/{project}`,
 * `PUT /v1/sourcemaps/{project}/{build}/{platform}/{file}`. No guard: each is protected by its own
 * layers.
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
    endpoint("/v1/forget/{project}").post(({ env, exec, request, require }) =>
      require(analyticsPlugin).forget.accept(env, exec, request)
    ),
    endpoint("/v1/time/{project}").get(({ env, request, require }) =>
      require(analyticsPlugin).time.answer(env, request)
    ),
    endpoint("/v1/receipt/{project}").post(({ env, request, require }) =>
      require(analyticsPlugin).receipts.check(env, request)
    ),
    endpoint("/v1/sourcemaps/{project}/{build}/{platform}/{file}").put(
      ({ env, request, require }) => require(analyticsPlugin).sourcemaps.put(env, request)
    )
  ];
}

/** A read method as the routes call it: the input is checked by the method itself. */
type Method<I, T> = (env: WorkerEnv, actor: Actor, input: I) => Promise<ReadResult<T>>;

/** What a read route hands its handler. */
type ReadContext = {
  request: Request;
  env: WorkerEnv;
  url: URL;
  params: Readonly<Record<string, string | undefined>>;
  actor: Actor;
};

/**
 * The input of a read route: the path parameters over the `POST` body (a field of the body with
 * the name of a path parameter is ignored), or the path parameters alone for a `GET`. A URL with a
 * query string, a body that is not JSON or not an object, is `undefined`: the method answers `400`
 * and audits it. So a player id is never taken from a URL (spec 04 "Read API").
 *
 * @param context - The request.
 * @returns The input, or `undefined`.
 */
async function inputOf(context: ReadContext): Promise<object | undefined> {
  if (context.url.search !== "") return;
  const params = Object.fromEntries(
    Object.entries(context.params).filter(([, value]) => value !== undefined)
  );
  if (context.request.method === "GET") return params;
  let body: unknown;
  try {
    body = await context.request.json();
  } catch {
    return;
  }
  if (typeof body !== "object" || !body || Array.isArray(body)) return;
  return { ...body, ...params };
}

/**
 * The answer of a read method as HTTP: a `200` body is the bare value; a refusal is its status with
 * `{ error }`, and `problems` when it has them (contract 10 §11).
 *
 * @param result - The method's result.
 * @returns The response.
 */
function responseOf<T>(result: ReadResult<T>): Response {
  if (result.ok) return Response.json(result.value);
  const { status, error, problems } = result;
  return Response.json(problems ? { error, problems } : { error }, { status });
}

/**
 * The input of the record route with its `index` as a number when the path text is the plain
 * decimal text of a whole number (`"2"`). Any other text (`"02"`, `"2.0"`, `"1e2"`, `"2abc"`) is
 * passed on as it is, and the method's guard answers `400` `bad-input` with an audit row.
 *
 * @param input - The input of `inputOf`.
 * @returns The input, `index` made a number when its text is one.
 */
function withIndex(input: object | undefined): object | undefined {
  if (!input || !("index" in input) || typeof input.index !== "string") return input;
  const text = input.index;
  const value = Number(text);
  const isTextIndex = Number.isInteger(value);
  const isPlainDecimal = String(value) === text;
  return isTextIndex && isPlainDecimal ? { ...input, index: value } : input;
}

/**
 * The handler of one read route.
 *
 * @param pick - Picks the method from the plugin's API.
 * @param shape - Shapes the input before the method checks it; the input as it is without one.
 * @returns The handler.
 */
function handle<I, T>(
  pick: (api: Api) => Method<I, T>,
  shape: (input: object | undefined) => object | undefined = input => input
) {
  return async (context: ReadContext & { require: Server.RequireFn }): Promise<Response> => {
    // Not yet of type `I`: the method's own guard (`check` in read/guard.ts) validates it first.
    const input = shape(await inputOf(context)) as I;
    const method = pick(context.require(analyticsPlugin));
    return responseOf(await method(context.env, context.actor, input));
  };
}

/**
 * The routes of the read API under `/v1/read/…` (contract 03, 07, 08 and 10), built with the
 * console's guarded factory. The guard must put `actor: { id, role }` on the context; each method
 * checks the role, the input, and writes the audit row. A player id is taken from a `POST` body
 * only; a URL with a query string is `400`.
 *
 * @param factory - The console's endpoint factory whose guard resolves the actor.
 * @returns The routes.
 * @example
 * createApp({ pluginConfigs: { server: { endpoints: [...readEndpoints(endpoint.new(accessGuard))] } } });
 */
export function readEndpoints(
  factory: GuardedEndpointFactory<{ actor: Actor }>
): Server.Endpoint[] {
  const game = "/v1/read/projects/{project}";
  return [
    factory("/v1/read/projects").get(handle(api => api.read.projects.list)),
    factory(game).get(handle(api => api.read.projects.get)),
    factory(`${game}/control`).post(handle(api => api.read.projects.setControl)),
    factory(`${game}/budget`).post(handle(api => api.read.projects.setBudget)),
    factory(`${game}/retention`).post(handle(api => api.read.projects.setRetention)),
    factory(`${game}/key`).post(handle(api => api.read.projects.rotateKey)),
    factory(`${game}/key/retire`).post(handle(api => api.read.projects.retireKey)),
    factory(`${game}/schema`).post(handle(api => api.read.projects.registerSchema)),
    factory(`${game}/run`).post(handle(api => api.read.projects.run)),
    factory(`${game}/metrics`).post(handle(api => api.read.metrics.query)),
    factory(`${game}/sessions`).post(handle(api => api.read.sessions.health)),
    factory(`${game}/quality`).post(handle(api => api.read.quality.summary)),
    factory(`${game}/quarantine`).post(handle(api => api.read.quality.quarantine)),
    factory(`${game}/issues`).post(handle(api => api.read.issues.list)),
    factory(`${game}/issues/{issue}`).get(handle(api => api.read.issues.get)),
    factory(`${game}/issues/{issue}/status`).post(handle(api => api.read.issues.setStatus)),
    factory(`${game}/records`).post(handle(api => api.read.records.search)),
    factory(`${game}/packets/{packet}`).get(handle(api => api.read.records.session)),
    factory(`${game}/packets/{packet}/records/{index}`).get(
      handle(api => api.read.records.get, withIndex)
    ),
    factory(`${game}/players/unique`).post(handle(api => api.read.players.unique)),
    factory(`${game}/players/get`).post(handle(api => api.read.players.get)),
    factory(`${game}/players/export`).post(handle(api => api.read.players.export)),
    factory(`${game}/players/history`).post(handle(api => api.read.players.history)),
    factory(`${game}/players/delete`).post(handle(api => api.read.players.delete)),
    factory("/v1/read/audit").post(handle(api => api.audit.list))
  ];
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
    ),
    endpoint(crons[2]).all(async ({ env, require }) =>
      Response.json(await require(analyticsPlugin).forget.run(env))
    )
  ];
}
