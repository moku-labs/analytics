// The helpers of the forget tests (delta spec A): the request of a game, a D1 binding that runs
// other work right before a chosen batch (a packet between a step's reads and its batch, a second
// walker), and the reads of the tables a deletion touches.
import type { Packet } from "../../../../protocol";
import { sign } from "../../../../protocol";
import { forgetStep, type StepOutcome } from "../../forget/step";
import type { ProjectRow } from "../../types";
import { errorRecord } from "./errors-kit";
import {
  at,
  type Bench,
  bench,
  packet,
  playerA,
  playerB,
  project,
  projectKey,
  record,
  rows,
  send
} from "./harness";

/** Options of one forget request. */
export type ForgetOptions = {
  /** Another app (isolate) over the same databases. */
  app?: Bench["app"];
  sig?: string;
  path?: string;
  headers?: Record<string, string>;
};

/** A forget request for a player id or a raw body. */
export function forgetRequest(body: string, options: ForgetOptions = {}): Request {
  const sig = options.sig ?? sign(projectKey, body);
  const path = options.path ?? `/v1/forget/${project}`;
  return new Request(`https://analytics.test${path}?sig=${sig}`, {
    method: "POST",
    headers: { "content-type": "text/plain;charset=UTF-8", ...options.headers },
    body
  });
}

/** The body of a well-formed request for an id. */
export function forgetBody(player: string): string {
  return JSON.stringify({ v: 1, player });
}

/** The answer of one forget call: status, the text and the body parsed. */
export type ForgetAnswer = { status: number; text: string; body: Record<string, unknown> };

/**
 * Sends one forget request through `forget.accept`. The run it hands `waitUntil` gets bindings whose
 * first step never reaches the database, so a test sees the request alone; with `sweep` the run
 * works on the bench's own bindings (await it through `keepingExec`).
 */
export async function forget(
  test: Bench,
  player: string,
  options: ForgetOptions & { raw?: string; exec?: ExecutionContext; sweep?: boolean } = {}
): Promise<ForgetAnswer> {
  const app = options.app ?? test.app;
  const body = options.raw ?? forgetBody(player);
  const env = options.sweep ? test.env : heldEnv(test);
  const response = await app.analytics.forget.accept(
    env,
    options.exec ?? test.exec,
    forgetRequest(body, options)
  );
  const text = await response.text();
  return { status: response.status, text, body: text ? JSON.parse(text) : {} };
}

/** One member of what a promise resolves to: `await pick(forget(test, id), "body")`. */
export async function pick<T, K extends keyof T>(promise: Promise<T>, key: K): Promise<T[K]> {
  const value = await promise;
  return value[key];
}

/** The bench's bindings with a game binding that never runs a batch touching `cursors`. */
export function heldEnv(test: Bench): Record<string, unknown> {
  const game = wrapGame(test.env.DB_GAME as D1Database, call =>
    holds(call, "cursors") ? new Promise<void>(() => {}) : undefined
  );
  return { ...test.env, DB_GAME: game };
}

/** An execution context that keeps every promise handed to `waitUntil`. */
export function keepingExec(): { exec: ExecutionContext; kept: Promise<unknown>[] } {
  const kept: Promise<unknown>[] = [];
  const exec = {
    waitUntil: (promise: Promise<unknown>) => {
      kept.push(promise);
    },
    passThroughOnException: () => {},
    props: {}
  } as unknown as ExecutionContext;
  return { exec, kept };
}

/** What a racing binding hands its chooser: the call's number, the SQL and values of its statements. */
export type Call = { batch: number; sql: string[]; values: unknown[][] };

/**
 * Replaces the game binding of the bench with one that runs `work` once, right before the first
 * batch `pick` chooses (and before it reaches the database). Work done inside goes through the
 * plain binding. Returns the number of batches seen so far, read at any time.
 */
export function raceBefore(
  test: Bench,
  pick: (call: Call) => boolean,
  work: () => Promise<unknown>
): { batches: () => number; restore: () => void } {
  const inner = test.env.DB_GAME as D1Database;
  let busy = false;
  let done = false;
  let count = 0;
  test.env.DB_GAME = wrapGame(inner, async call => {
    if (busy) return;
    count += 1;
    if (done || !pick({ ...call, batch: count })) return;
    done = true;
    busy = true;
    try {
      await work();
    } finally {
      busy = false;
    }
  });
  return {
    batches: () => count,
    restore: () => {
      test.env.DB_GAME = inner;
    }
  };
}

/**
 * A game binding that calls `before` with the SQL of each batch and waits for what it returns
 * before the batch reaches `inner`.
 */
export function wrapGame(
  inner: D1Database,
  before: (call: Call) => Promise<void> | undefined
): D1Database {
  const sqlOf = new WeakMap<object, string>();
  const valuesOf = new WeakMap<object, unknown[]>();
  const real = new WeakMap<object, D1PreparedStatement>();
  const label = (
    statement: D1PreparedStatement,
    sql: string,
    bound: unknown[] = []
  ): D1PreparedStatement => {
    const outer = {
      bind: (...values: unknown[]) => label(statement.bind(...values), sql, values),
      run: () => statement.run(),
      all: () => statement.all(),
      first: (column?: string) =>
        column === undefined ? statement.first() : statement.first(column),
      raw: () => statement.raw()
    };
    sqlOf.set(outer, sql);
    valuesOf.set(outer, bound);
    real.set(outer, statement);
    return outer as unknown as D1PreparedStatement;
  };
  const wrapped = {
    prepare: (sql: string) => label(inner.prepare(sql), sql),
    batch: async (statements: D1PreparedStatement[]) => {
      await before({
        batch: 0,
        sql: statements.map(statement => sqlOf.get(statement) ?? ""),
        values: statements.map(statement => valuesOf.get(statement) ?? [])
      });
      return inner.batch(statements.map(statement => real.get(statement) ?? statement));
    },
    exec: (sql: string) => inner.exec(sql)
  };
  return wrapped as unknown as D1Database;
}

/** Whether a batch holds a statement whose SQL contains the text. */
export function holds(call: Call, text: string): boolean {
  return call.sql.some(sql => sql.includes(text));
}

/** What a game database holds of one id, table by table. */
export async function heldOf(game: D1Database, player: string) {
  const count = async (sql: string, ...values: unknown[]) => {
    const [found] = await rows<{ n: number }>(game, sql, ...values);
    return found?.n ?? 0;
  };
  return {
    packets: await count("SELECT COUNT(*) AS n FROM packets WHERE player = ?", player),
    quarantine: await count(
      "SELECT COUNT(*) AS n FROM quarantine WHERE instr(body, ?) > 0",
      player
    ),
    days: await count("SELECT COUNT(*) AS n FROM player_days WHERE player = ?", player),
    pairs: await count("SELECT COUNT(*) AS n FROM issue_players WHERE player = ?", player),
    players: await count("SELECT COUNT(*) AS n FROM players WHERE player = ?", player),
    forget: await count("SELECT COUNT(*) AS n FROM forget WHERE player = ?", player)
  };
}

/** Nothing of an id, as `heldOf` reads it. */
export const nothing = { packets: 0, quarantine: 0, days: 0, pairs: 0, players: 0, forget: 0 };

/** The cursor of the sweep as stored, parsed, or `undefined` without the row. */
export async function cursorOf(game: D1Database) {
  const [row] = await rows<{ value: string }>(
    game,
    "SELECT value FROM cursors WHERE name = 'forget'"
  );
  if (!row) return;
  const value: {
    n: number;
    state: string;
    days: string[];
    day: string;
    reached: number;
    slice: number;
    ended: number;
  } = JSON.parse(row.value);
  return value;
}

/** A counter of the game database's `counters` table on a day. */
export async function counterOf(game: D1Database, day: string, name: string): Promise<number> {
  const [row] = await rows<{ value: number }>(
    game,
    "SELECT value FROM counters WHERE day = ? AND name = ?",
    day,
    name
  );
  return row?.value ?? 0;
}

/** Sets a counter of the game database on a day. */
export async function setCounter(
  game: D1Database,
  day: string,
  name: string,
  value: number
): Promise<void> {
  await game
    .prepare(
      "INSERT INTO counters (day, name, value) VALUES (?, ?, ?) ON CONFLICT (day, name) DO UPDATE SET value = excluded.value"
    )
    .bind(day, name, value)
    .run();
}

/** A project row as stored, its JSON columns as text. */
type StoredProject = Record<
  "project" | "name" | "status" | "database" | "keys" | "build_key_hash" | "control",
  string
> &
  Record<"switches" | "retention" | "limits" | "created_at" | "apps", string> & { budget: number };

/** The bench's project row, as the plugin reads it. */
export async function projectRowOf(test: Bench, id = project): Promise<ProjectRow> {
  const [stored] = await rows<StoredProject>(
    test.shared,
    "SELECT * FROM projects WHERE project = ?",
    id
  );
  if (!stored) throw new Error("no project row");
  return {
    project: stored.project,
    name: stored.name,
    status: stored.status === "paused" ? "paused" : "active",
    database: stored.database,
    keys: JSON.parse(stored.keys),
    buildKeyHash: stored.build_key_hash,
    budget: stored.budget,
    control: JSON.parse(stored.control),
    switches: JSON.parse(stored.switches),
    retention: JSON.parse(stored.retention),
    limits: JSON.parse(stored.limits),
    createdAt: stored.created_at,
    apps: JSON.parse(stored.apps)
  };
}

/** One step of the sweep on the bench's game binding, at the faked clock. */
export async function step(test: Bench): Promise<StepOutcome> {
  return forgetStep(test.env.DB_GAME as D1Database, await projectRowOf(test), Date.now());
}

/**
 * Steps until a step does no work (at most `limit`), calling `after` after each step that worked.
 * Returns every outcome, the last one included.
 */
export async function stepUntilIdle(
  test: Bench,
  after: (outcome: StepOutcome) => Promise<void> = async () => {},
  limit = 100
): Promise<StepOutcome[]> {
  const outcomes: StepOutcome[] = [];
  for (let index = 0; index < limit; index += 1) {
    const outcome = await step(test);
    outcomes.push(outcome);
    if (outcome.kind !== "work") return outcomes;
    await after(outcome);
  }
  throw new Error("the sweep did not end");
}

const packetColumns =
  "received_at, schema, version, build, platform, os, device, ram_gb, locale, country, install_week, sample, session, records, dropped, facts, errors, steps, body";

/**
 * Inserts a copy of a stored packet under a chosen row id, packet id, player and day, the way a
 * packet the tests cannot send through ingest would sit in the table (a gap of ids, an old day).
 */
export async function copyPacket(
  game: D1Database,
  from: number,
  copy: { id: number; packet: string; player: string; day: string }
): Promise<void> {
  await game
    .prepare(
      `INSERT INTO packets (id, packet, player, day, ${packetColumns}) SELECT ?, ?, ?, ?, ${packetColumns} FROM packets WHERE id = ?`
    )
    .bind(copy.id, copy.packet, copy.player, copy.day, from)
    .run();
}

/** The first record of every test packet. */
const start = record("session.start", { firstScreenMs: 2100, clock: "server" }, 0);

/** A packet with one error record, so its batch writes an issue pair. */
export function withError(id: string, player: string): Packet {
  return {
    ...packet(id, player),
    records: [start, errorRecord("TypeError", "x is undefined", ["f (https://g.test/a.js:1:1)"])]
  };
}

/**
 * A bench with players A and B on 12-03, 12-04 and 12-05 (A's first packet with an error, so an
 * issue pair) and one quarantined body of A on 12-04; the clock is then 12-05 10:05.
 */
export async function sweepBench(options: Parameters<typeof bench>[0] = {}): Promise<Bench> {
  const test = await bench(options);
  for (const [index, day] of ["2026-12-03", "2026-12-04", "2026-12-05"].entries()) {
    at(`${day}T10:00:00Z`);
    await send(test, index === 0 ? withError("p-a-1", playerA) : packet(`p-a-${index + 1}`));
    await send(test, packet(`p-b-${index + 1}`, playerB));
  }
  at("2026-12-04T11:00:00Z");
  await send(test, packet("p-a-q", playerA, { records: [record("shop.opened")] }));
  at("2026-12-05T10:05:00Z");
  return test;
}
