// The test bench of the server plugin: a real local D1 through miniflare, a worker app with the
// plugin, a counter of `meta.rows_written` over every statement the plugin runs, and packet helpers.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createApp, d1Plugin, endpoint, storagePlugin } from "@moku-labs/worker";
import { Miniflare } from "miniflare";
import { afterAll, afterEach, expect, vi } from "vitest";
import type { Packet, PacketRecord } from "../../../../protocol";
import {
  base64url,
  defaultSwitches,
  defineSchema,
  schemaData,
  sha256,
  sign
} from "../../../../protocol";
import { gameEndpoints, readEndpoints, scheduledEndpoints } from "../../endpoints";
import { analyticsPlugin } from "../../index";
import type { Actor, ProjectLimits, ProjectRetention } from "../../types";

export const project = "mm7k2";
export const projectKey = "k3y-of-the-test-project";
export const playerA = "Qm3x0c1bq7yJfT2aV9dKzA";
export const playerB = "Zz9y8x7w6v5u4t3s2r1q0A";
export const playerC = "Aa1Bb2Cc3Dd4Ee5Ff6Gg7H";

export const schema = defineSchema({
  version: "1-0-0",
  game: "memory-missing",
  progress: { main: { steps: ["intro", "board"] } },
  products: ["pack.small"]
});

const migrationsDir = new URL("../../../../../migrations/", import.meta.url);

/**
 * The fake guard of the read routes: the actor from the `x-actor` and `x-role` headers, `401`
 * without a role. The console's real guard (Cloudflare Access) is not part of this package.
 */
export const readFactory = endpoint.new(({ request }): Response | { actor: Actor } => {
  const role = request.headers.get("x-role");
  if (role !== "admin" && role !== "dev" && role !== "read") {
    return new Response(undefined, { status: 401 });
  }
  return { actor: { id: request.headers.get("x-actor") ?? "tester@example.com", role } };
});

/**
 * The statements of one migration file, comments removed.
 */
function statementsOf(file: string): string[] {
  const text: string = readFileSync(fileURLToPath(new URL(file, migrationsDir).href), "utf8");
  return text
    .replaceAll(/--.*$/gm, "")
    .split(";")
    .map((statement: string) => statement.trim())
    .filter((statement: string) => statement.length > 0);
}

/**
 * Applies one migration file to a database. Every `prepare` on a miniflare binding is a call into
 * the worker (about 2.5 ms), so the statements go through one `exec` call, one statement per line.
 */
export async function migrate(database: D1Database, file: string): Promise<void> {
  const lines = statementsOf(file).map(statement => statement.replaceAll(/\s+/g, " "));
  await database.exec(lines.join(";\n"));
}

/**
 * The generation of the running test. All tests of a file share one pair of databases and each
 * `bench()` empties them, so a bench belongs to the test that built it: a test that timed out keeps
 * running and must not write into the databases the next test has just reset. The generation
 * changes when the running test changes, so benches built by the same test (some tests build two
 * and use both) share one and a bench of an earlier test is stale.
 */
let generation = 0;
let generationTest: string | undefined;

/** The generation of the test that is running now. */
function currentGeneration(): number {
  const name = expect.getState().currentTestName;
  if (name !== generationTest) {
    generationTest = name;
    generation += 1;
  }
  return generation;
}

/**
 * A check that throws "stale bench" once the test that built a bench is no longer the running one.
 * `bench()` returns it as `alive`: a builder calls it before it moves the faked clock with `at`, so
 * a timed-out builder that resumes cannot change the clock of the test now running.
 */
type Alive = () => void;

/** The check of a bench built now. */
function aliveNow(): Alive {
  const mine = currentGeneration();
  return () => {
    if (currentGeneration() !== mine) throw new Error("stale bench");
  };
}

/** What the counting wrapper saw. */
export type Tally = { written: number; read: number; fail: boolean };

/**
 * A D1 binding that adds up `meta.rows_written` of every statement run through it and can be told
 * to fail like a database that refuses writes. It throws "stale bench" once its bench is stale.
 */
function counting(database: D1Database, tally: Tally, alive: Alive): D1Database {
  const inner = new WeakMap<object, D1PreparedStatement>();
  const note = <T extends D1Result>(result: T): T => {
    tally.written += result.meta.rows_written;
    tally.read += result.meta.rows_read;
    return result;
  };
  const failIfAsked = () => {
    alive();
    if (tally.fail) throw new Error("D1_ERROR: the daily limit of written rows is used up");
  };
  const wrap = (statement: D1PreparedStatement): D1PreparedStatement => {
    const outer = {
      bind: (...values: unknown[]) => {
        alive();
        return wrap(statement.bind(...values));
      },
      run: async () => {
        failIfAsked();
        return note(await statement.run());
      },
      all: async () => {
        failIfAsked();
        return note(await statement.all());
      },
      first: async (column?: string) => {
        failIfAsked();
        return column === undefined ? statement.first() : statement.first(column);
      },
      raw: async () => {
        alive();
        return statement.raw();
      }
    };
    inner.set(outer, statement);
    return outer as unknown as D1PreparedStatement;
  };
  const outer = {
    prepare: (sql: string) => {
      alive();
      return wrap(database.prepare(sql));
    },
    batch: async (statements: D1PreparedStatement[]) => {
      failIfAsked();
      const results = await database.batch(
        statements.map(statement => inner.get(statement) ?? statement)
      );
      for (const result of results) note(result);
      return results;
    },
    exec: async (sql: string) => {
      alive();
      return database.exec(sql);
    }
  };
  return outer as unknown as D1Database;
}

/**
 * A raw local database whose `prepare`, `batch` and `exec` throw "stale bench" once its bench is
 * stale. Everything else, and the statements it hands out, are the real ones: no tally moves.
 */
function guardedDatabase(database: D1Database, alive: Alive): D1Database {
  const guarded = new Set<string | symbol>(["prepare", "batch", "exec"]);
  return new Proxy(database, {
    get: (target, property) => {
      const value: unknown = Reflect.get(target, property);
      if (typeof value !== "function") return value;
      return (...args: unknown[]) => {
        if (guarded.has(property)) alive();
        return Reflect.apply(value, target, args);
      };
    }
  });
}

/** The test's ECDSA P-256 pair: the private half as the plugin's secret reads it. */
export type TimeKeys = { pkcs8: string; publicKey: CryptoKey };

/** Makes a time key pair. */
export async function timeKeys(): Promise<TimeKeys> {
  const pair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
    "sign",
    "verify"
  ])) as CryptoKeyPair;
  const pkcs8 = (await crypto.subtle.exportKey("pkcs8", pair.privateKey)) as ArrayBuffer;
  const exported = new Uint8Array(pkcs8);
  return { pkcs8: btoa(String.fromCodePoint(...exported)), publicKey: pair.publicKey };
}

const miniflare = new Miniflare({
  modules: true,
  script: "export default { fetch() { return new Response('ok'); } }",
  d1Databases: { SHARED: "shared-test", GAME: "game-test" },
  r2Buckets: { MAPS: "maps-test" }
});

/** One `get` the plugin made on the bucket, with its range. */
export type BucketRead = { key: string; range: R2Range | undefined };

/** An R2 binding that records every `get` with its options and throws once its bench is stale. */
function recordingBucket(bucket: R2Bucket, reads: BucketRead[], alive: Alive): R2Bucket {
  const outer = {
    get: (key: string, options?: R2GetOptions) => {
      alive();
      reads.push({ key, range: options?.range as R2Range | undefined });
      return bucket.get(key, options);
    },
    put: (key: string, value: ArrayBuffer | Uint8Array | string | null) => {
      alive();
      return bucket.put(key, value);
    },
    head: (key: string) => {
      alive();
      return bucket.head(key);
    },
    delete: (keys: string | string[]) => {
      alive();
      return bucket.delete(keys);
    },
    list: (options?: R2ListOptions) => {
      alive();
      return bucket.list(options);
    }
  };
  return outer as unknown as R2Bucket;
}

/** Deletes every object of the test bucket. */
async function emptiedBucket(bucket: R2Bucket): Promise<void> {
  const listed = await bucket.list();
  if (listed.objects.length > 0) await bucket.delete(listed.objects.map(object => object.key));
}

afterAll(async () => {
  await miniflare.dispose();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** Drops every table of a database. */
async function emptied(database: D1Database): Promise<void> {
  const tables = await database
    .prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'"
    )
    .all<{ name: string }>();
  if (tables.results.length === 0) return;
  await database.exec(
    tables.results.map(({ name }) => `DROP TABLE IF EXISTS "${name}"`).join(";\n")
  );
}

/** The raw local databases, for tests that read tables directly. */
export async function databases(): Promise<{ shared: D1Database; game: D1Database }> {
  return {
    shared: await miniflare.getD1Database("SHARED"),
    game: await miniflare.getD1Database("GAME")
  };
}

/** Options of one bench. */
export type BenchOptions = {
  budget?: number;
  limits?: Partial<ProjectLimits>;
  retention?: Partial<ProjectRetention>;
  /** A rate-limit binding that allows while this returns true. */
  allow?: () => boolean;
  /** The time key; `undefined` leaves the secret out. */
  keys?: TimeKeys;
  status?: "active" | "paused";
  /** Sets `config.bucket` to the test bucket; without it the plugin has no storage. */
  bucket?: boolean;
  /** The build key whose hash the project row holds. */
  buildKey?: string;
  /** More secrets of the app's environment, such as `ANALYTICS_GOOGLE_SERVICE_ACCOUNT`. */
  secrets?: Record<string, string>;
  /** More configured projects with the same row, over the same game database. */
  extraProjects?: string[];
  /** `config.subrequests`; the plugin's default (50) without it. */
  subrequests?: number;
  /**
   * `config.crashesMeasured` is `true` in a bench, so the tests that check crash numbers get them;
   * `false` leaves the field out, so the plugin's own default holds.
   */
  crashesMeasured?: false;
  /** The `apps` of the project row; `apps` (the release and the debug id) without it. */
  apps?: readonly string[];
  /**
   * The network of the Google check: the plugin's receipts module calls the global `fetch` through
   * its default seam, so the bench puts this in its place for the Google hosts (other URLs keep
   * the real one) until the test ends. No config field carries it.
   */
  fetch?: (url: string, init: RequestInit) => Promise<Response>;
};

/** The app identifiers of the test project: the release id first, then the debug id. */
export const apps = ["studio.kitto.memorymissing", "studio.kitto.memorymissing.debug"];

/** The hosts of the Google check: the token endpoint and the Android Publisher API. */
const googleHosts = new Set(["oauth2.googleapis.com", "androidpublisher.googleapis.com"]);

/**
 * Puts a fake network in place of the global `fetch` for the Google hosts.
 *
 * @param fake - The fake.
 * @param alive - The check of the bench that puts it in place: the fake throws once it is stale.
 */
function fakeGoogle(fake: NonNullable<BenchOptions["fetch"]>, alive: Alive): void {
  const real = globalThis.fetch;
  vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
    alive();
    const url = input instanceof Request ? input.url : String(input);
    if (googleHosts.has(new URL(url).hostname)) return fake(url, init ?? {});
    return real(input, init);
  });
}

/** The hash of a build key as `project:create` stores it: base64url of its SHA-256. */
export function buildKeyHash(key: string): string {
  return base64url(sha256(new TextEncoder().encode(key)));
}

/** One fresh bench: empty databases with the migrations, a project row, an app. */
export async function bench(options: BenchOptions = {}) {
  const alive = aliveNow();
  const { shared: rawShared, game: rawGame } = await databases();
  const shared = guardedDatabase(rawShared, alive);
  const game = guardedDatabase(rawGame, alive);
  // Miniflare types its bucket with Node's fetch types; the plugin sees the workers' R2Bucket.
  const maps = (await miniflare.getR2Bucket("MAPS")) as unknown as R2Bucket;
  await emptied(shared);
  await emptied(game);
  await emptiedBucket(maps);
  await migrate(shared, "shared/0001_init.sql");
  await migrate(game, "game/0001_init.sql");
  await migrate(game, "game/0002_honest_ends.sql");
  const budget = options.budget ?? 20_000;
  const limits: ProjectLimits = {
    quarantineRows: 200,
    metricsRows: budget,
    receipts: 200,
    uniqueRows: 1_000_000,
    funnelRead: 1_000_000,
    playersRead: 1_000_000,
    forgetRead: 1_000_000,
    ...options.limits
  };
  const retention: ProjectRetention = {
    hotDays: 30,
    months: 13,
    archive: false,
    maxBytes: 400_000_000,
    auditDays: 90,
    ...options.retention
  };
  const projectIds = [project, ...(options.extraProjects ?? [])];
  for (const id of projectIds) {
    await shared
      .prepare(
        "INSERT INTO projects (project, name, status, database, keys, build_key_hash, budget, control, switches, retention, limits, created_at, apps) VALUES (?, 'memory-missing', ?, 'game', ?, ?, ?, ?, ?, ?, ?, '2026-11-01', ?)"
      )
      .bind(
        id,
        options.status ?? "active",
        JSON.stringify([{ key: projectKey, createdAt: "2026-11-01" }]),
        options.buildKey === undefined ? "h" : buildKeyHash(options.buildKey),
        budget,
        JSON.stringify({ collect: true, sample: 1, off: [] }),
        JSON.stringify(defaultSwitches),
        JSON.stringify(retention),
        JSON.stringify(limits),
        JSON.stringify(options.apps ?? apps)
      )
      .run();
  }
  if (options.fetch) fakeGoogle(options.fetch, alive);
  await shared
    .prepare("INSERT INTO schemas (project, schema, data, registered_at) VALUES (?, ?, ?, 0)")
    .bind(project, schema.version, JSON.stringify(schemaData(schema)))
    .run();
  const tally: Tally = { written: 0, read: 0, fail: false };
  const allow = options.allow;
  const reads: BucketRead[] = [];
  const env: Record<string, unknown> = {
    DB_SHARED: counting(rawShared, tally, alive),
    DB_GAME: counting(rawGame, tally, alive),
    MAPS: recordingBucket(maps, reads, alive),
    ...(allow ? { LIMITER: { limit: async () => ({ success: allow() }) } } : {})
  };
  const secret = options.keys?.pkcs8;
  const secrets = { ...(secret ? { ANALYTICS_TIME_KEY: secret } : {}), ...options.secrets };
  const newApp = (sharedKey = "shared", subrequests = options.subrequests) =>
    createApp({
      config: { name: "console", compatibilityDate: "2026-12-05" },
      plugins: [d1Plugin, storagePlugin, analyticsPlugin],
      pluginConfigs: {
        log: { mode: "test" },
        env: {
          providers: [{ name: "test", load: () => secrets }]
        },
        d1: {
          shared: { name: "shared", binding: "DB_SHARED" },
          game: { name: "game", binding: "DB_GAME" }
        },
        storage: { maps: { name: "maps", binding: "MAPS" } },
        server: {
          endpoints: [...gameEndpoints(), ...scheduledEndpoints(), ...readEndpoints(readFactory)]
        },
        analytics: {
          shared: sharedKey,
          projects: Object.fromEntries(projectIds.map(id => [id, { database: "game" }])),
          ...(allow ? { rateLimit: "LIMITER" } : {}),
          ...(options.bucket ? { bucket: "maps" } : {}),
          ...(subrequests === undefined ? {} : { subrequests }),
          ...(options.crashesMeasured === false ? {} : { crashesMeasured: true })
        }
      }
    });
  const exec = {
    waitUntil: () => {},
    passThroughOnException: () => {},
    props: {}
  } as unknown as ExecutionContext;
  return { app: newApp(), newApp, env, exec, tally, shared, game, maps, reads, alive };
}

export type Bench = Awaited<ReturnType<typeof bench>>;

/**
 * Marks the night of a day as done (both markers), so an hourly run from 04:00 UTC keeps no calls
 * for it and finishes no night (delta S1.2.4 and 6).
 */
export async function nightsDone(game: D1Database, day: string): Promise<void> {
  await game
    .prepare("INSERT INTO cursors (name, value) VALUES ('night', ?1), ('retention', ?1)")
    .bind(day)
    .run();
}

/** Sets the server clock (only `Date` is faked; miniflare's timers stay real). */
export function at(iso: string): void {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(iso));
}

/** A record with the usual envelope fields. */
export function record(name: string, a: PacketRecord["a"] = {}, t = 10): PacketRecord {
  return { name, t, sev: "info", by: "app", a };
}

/** A valid packet of the test schema. */
export function packet(id: string, player = playerA, patch: Partial<Packet> = {}): Packet {
  return {
    packet: id,
    schema: "1-0-0",
    sentAfter: 12.5,
    from: {
      game: "memory-missing",
      version: "1.0.3",
      build: 31,
      platform: "android",
      os: "14",
      device: "SM-A266B",
      ramGb: 4,
      locale: "ru",
      region: "UA"
    },
    player: { id: player },
    session: { id: "s-91c2", sample: 1 },
    records: [record("session.start", { firstScreenMs: 2100, clock: "server" }, 0)],
    dropped: 0,
    ...patch
  };
}

/** Options of one ingest request. */
export type SendOptions = {
  /** Another app (isolate) over the same databases. */
  app?: Bench["app"];
  sig?: string;
  path?: string;
  headers?: Record<string, string>;
  /** The `request.cf` Cloudflare sets; `country` is where ingest takes the country from. */
  cf?: Record<string, unknown>;
};

/** An ingest request for a packet or a raw body. */
export function ingestRequest(body: Packet | string, options: SendOptions = {}): Request {
  const text = typeof body === "string" ? body : JSON.stringify(body);
  const sig = options.sig ?? sign(projectKey, text);
  const path = options.path ?? `/v1/ingest/${project}`;
  const request = new Request(`https://analytics.test${path}?sig=${sig}`, {
    method: "POST",
    headers: { "content-type": "text/plain;charset=UTF-8", ...options.headers },
    body: text
  });
  if (options.cf) Object.defineProperty(request, "cf", { value: options.cf });
  return request;
}

/** The answer of one ingest call, its body parsed. */
export type Answer = { status: number; headers: Headers; body: Record<string, unknown> };

/** Sends one packet through `ingest.accept`. */
export async function send(
  bench: Bench,
  body: Packet | string,
  options: SendOptions = {}
): Promise<Answer> {
  const app = options.app ?? bench.app;
  const response = await app.analytics.ingest.accept(
    bench.env,
    bench.exec,
    ingestRequest(body, options)
  );
  const parsed: Record<string, unknown> = await response.json();
  return { status: response.status, headers: response.headers, body: parsed };
}

/** The rows written while `work` runs. */
export async function rowsOf(bench: Bench, work: () => Promise<unknown>): Promise<number> {
  const before = bench.tally.written;
  await work();
  return bench.tally.written - before;
}

/** All rows of a query on a raw database. */
export async function rows<T>(database: D1Database, sql: string, ...values: unknown[]) {
  const result = await database
    .prepare(sql)
    .bind(...values)
    .all<T>();
  return result.results;
}
