/**
 * @file The limits and counter names more than one module of the server plugin reads: the
 * subrequests of an invocation and the budget of a run (its calls, counted on the bindings, and
 * its 20 s), the players an issue counts, the days `player_days` keeps, the share of the budget
 * delete work takes, the counters of delete work (delta spec A4), the funnel's window, the days N of
 * retention, the 30-day life of a receipt, and the counted statements that go with them. Each in one named constant so
 * the owner's different answer changes one place.
 */
import type { WorkerEnv } from "@moku-labs/worker";
import { addDays } from "./calendar";

/**
 * Subrequests one invocation may make on the Cloudflare Free plan: the default of
 * `config.subrequests` (the Paid plan gives 10 000).
 *
 * @example
 * const defaultConfig: Config = { shared: "", bucket: "", rateLimit: "", projects: {}, subrequests };
 */
export const subrequests = 50;

/**
 * Wall time one run may work, in ms (N40): under the 30 s of `waitUntil` and of a cron
 * invocation's wall time.
 *
 * @example
 * const late = Date.now() - spent.started >= runMs;
 */
export const runMs = 20_000;

/**
 * D1 calls the hourly work of one game takes besides its resolve: the project lookup, the read of
 * the watermark and the batch.
 *
 * @example
 * if (!left(spent, hourlyCalls)) break; // the games not reached go to `left`
 */
export const hourlyCalls = 3;

/**
 * D1 calls one `retention.run` makes at most (measured, `bounds-calls.test.ts`): the project
 * lookup, the read of what is held, the read of the tenth, the batch of the packet cut, the batch
 * of the terms, the receipts past 30 days, the `deletes.rows` counter and the audit rows.
 *
 * @example
 * const reserve = 1 + 1 + retentionCalls + 2; // a call, the budget day, retention, two markers
 */
export const retentionCalls = 8;

/**
 * D1 calls a quiet night of one game makes, retention and the two markers included (measured on
 * the recorded day of `bounds-calls.test.ts`): the lookup, the read of the night, the day's cells,
 * one chunk of the distributions, one of the players per cell and its measure, the funnel,
 * `budget_days`, the `night` marker, `retention.run` and the `retention` marker.
 *
 * @example
 * if (!left(spent, nightCalls)) break; // the daily run reaches no more games
 */
export const nightCalls = 17;

/**
 * Frames of the stack a grouping key takes (N7).
 *
 * @example
 * const top = topPositions(frames); // at most topFrames lines
 */
export const topFrames = 3;

/**
 * Players an issue counts at most (N28); at the cap `playersCapped` is `true`.
 *
 * @example
 * const capped = players >= issuePlayersCap;
 */
export const issuePlayersCap = 1000;

/**
 * What one invocation has spent: when it began, the D1 and R2 calls it made, and the calls it
 * may make (`config.subrequests`).
 *
 * @example
 * const spent: Spent = { started: Date.now(), calls: 0, limit: ctx.config.subrequests };
 */
export type Spent = {
  /** When the invocation began, ms. */
  started: number;
  /** D1 and R2 calls made so far. */
  calls: number;
  /** The calls the invocation may make. */
  limit: number;
};

/**
 * Whether an invocation may start work that makes `need` more calls: under `runMs` of wall time
 * and within its calls.
 *
 * @param spent - What the invocation has spent.
 * @param need - The calls the work makes at most.
 * @returns `true` when the work may start.
 * @example
 * left({ started: Date.now(), calls: 47, limit: 50 }, 3); // true: 50 calls
 */
export function left(spent: Spent, need: number): boolean {
  return Date.now() - spent.started < runMs && spent.calls + need <= spent.limit;
}

/**
 * Why `left` refused: the wall time when it is used up, else the calls.
 *
 * @param spent - What the invocation has spent.
 * @returns `"time"` or `"calls"`.
 * @example
 * stopNote({ started: Date.now(), calls: 49, limit: 50 }); // "calls"
 */
export function stopNote(spent: Spent): "calls" | "time" {
  return Date.now() - spent.started >= runMs ? "time" : "calls";
}

/**
 * The games of a run, starting at `floor(now / everyMs) mod count`, so no game is always last.
 *
 * @param games - The configured games.
 * @param now - Server time, ms.
 * @param everyMs - The interval of the run: its start moves by one game each interval.
 * @returns The games in the order of this run.
 * @example
 * rotated(["a", "b", "c"], 3_600_000, 3_600_000); // ["b", "c", "a"]
 */
export function rotated(games: readonly string[], now: number, everyMs: number): string[] {
  if (games.length === 0) return [];
  const start = Math.floor(now / everyMs) % games.length;
  return [...games.slice(start), ...games.slice(0, start)];
}

/** D1 calls of a resolve whatever it takes: the pending read, the frames batch, the write batch. */
const resolveFixedCalls = 3;

/** Ranged reads of a source map that one frame of a stack takes. */
const rangedReadsPerFrame = 2;

/**
 * Raw fingerprints one game's hourly resolve may take: `floor((calls left - 3 - hourlyCalls *
 * games still to start - nightReserve) / 6)`, at least 0. Three are the resolve's pending read,
 * frames batch and write batch; six are two ranged reads for each of the top 3 frames.
 *
 * @param spent - What the invocation has spent.
 * @param toStart - The games the run has still to start after this one.
 * @param nightReserve - Calls kept for a night the hourly run will finish (`nightCalls`), or 0.
 * @returns The bound of this game's resolve.
 * @example
 * resolveLimit({ started: Date.now(), calls: 2, limit: 50 }, 2, 0); // 6: floor((50 - 2 - 3 - 6) / 6)
 */
export function resolveLimit(spent: Spent, toStart: number, nightReserve: number): number {
  const kept = resolveFixedCalls + hourlyCalls * toStart + nightReserve;
  const free = spent.limit - spent.calls - kept;
  return Math.max(0, Math.floor(free / (rangedReadsPerFrame * topFrames)));
}

/** D1 statement methods that reach the database. */
const statementCalls: ReadonlySet<PropertyKey> = new Set(["run", "all", "first", "raw"]);

/**
 * A prepared statement that calls `before` ahead of every call that reaches the database, and
 * whose `bind` gives a watched statement again. Each one is remembered in `real` with the
 * statement behind it, so a watched `batch` hands D1 the real ones.
 *
 * @param inner - The real statement.
 * @param real - Each watched statement with the real one behind it.
 * @param before - What to do before each call.
 * @returns The watched statement.
 */
function watchedStatement(
  inner: D1PreparedStatement,
  real: WeakMap<object, D1PreparedStatement>,
  before: () => void
): D1PreparedStatement {
  const outer = new Proxy(inner, {
    /**
     * A member of the statement: `bind` gives a watched statement, a call that reaches the
     * database calls `before` first.
     *
     * @param target - The real statement.
     * @param name - The member.
     * @returns The member.
     */
    get(target, name) {
      // `bind` keeps the watch on the statement it gives.
      if (name === "bind") {
        return (...values: unknown[]) => watchedStatement(target.bind(...values), real, before);
      }

      // A call that reaches the database calls `before` first; any other member is the real one.
      const value: unknown = Reflect.get(target, name);
      if (typeof value !== "function") return value;
      if (!statementCalls.has(name)) return value.bind(target);
      return async (...args: unknown[]) => {
        before();
        return Reflect.apply(value, target, args);
      };
    }
  });
  real.set(outer, inner);
  return outer;
}

/**
 * A D1 binding that calls `before` ahead of every call that reaches the database: a `batch`, an
 * `exec`, and `run`, `all`, `first` or `raw` of a statement it prepared. `before` may throw to
 * refuse the call. Statements it prepared go into its own `batch` as the real ones.
 *
 * @param database - The binding.
 * @param before - What to do before each call.
 * @returns The watched binding.
 * @example
 * const database = watched(raw, () => { calls += 1; });
 */
export function watched(database: D1Database, before: () => void): D1Database {
  // Remember the real statement behind each watched one, so a batch gets the real ones.
  const real = new WeakMap<object, D1PreparedStatement>();

  // Watch the binding: `prepare` gives watched statements, `batch` and `exec` call `before` first.
  return new Proxy(database, {
    /**
     * A member of the binding: `prepare` gives watched statements, `batch` and `exec` call
     * `before` first.
     *
     * @param target - The real binding.
     * @param name - The member.
     * @returns The member.
     */
    get(target, name) {
      if (name === "prepare") {
        return (sql: string) => watchedStatement(target.prepare(sql), real, before);
      }
      if (name === "batch") {
        return async (statements: D1PreparedStatement[]) => {
          before();
          return target.batch(statements.map(each => real.get(each) ?? each));
        };
      }
      if (name === "exec") {
        return async (sql: string) => {
          before();
          return target.exec(sql);
        };
      }
      const value: unknown = Reflect.get(target, name);
      return typeof value === "function" ? value.bind(target) : value;
    }
  });
}

/**
 * An R2 binding that calls `before` ahead of every `get`.
 *
 * @param bucket - The binding.
 * @param before - What to do before each `get`.
 * @returns The watched binding.
 */
function watchedBucket(bucket: R2Bucket, before: () => void): R2Bucket {
  return new Proxy(bucket, {
    /**
     * A member of the bucket: `get` calls `before` first.
     *
     * @param target - The real bucket.
     * @param name - The member.
     * @returns The member.
     */
    get(target, name) {
      if (name === "get") {
        return async (...args: Parameters<R2Bucket["get"]>) => {
          before();
          return target.get(...args);
        };
      }
      const value: unknown = Reflect.get(target, name);
      return typeof value === "function" ? value.bind(target) : value;
    }
  });
}

/**
 * Whether a binding is a D1 database.
 *
 * @param value - The binding.
 * @returns Whether it has `prepare` and `batch`.
 */
function isDatabase(value: unknown): value is D1Database {
  if (typeof value !== "object" || value === null) return false;
  return "prepare" in value && "batch" in value;
}

/**
 * Whether a binding is an R2 bucket.
 *
 * @param value - The binding.
 * @returns Whether it has `get`, `put` and `head`.
 */
function isBucket(value: unknown): value is R2Bucket {
  if (typeof value !== "object" || value === null) return false;
  return "get" in value && "put" in value && "head" in value;
}

/**
 * The bindings of a run with every D1 call and every R2 `get` counted into `spent.calls`: the game
 * databases, the shared database and the bucket of the source maps alike, since every module
 * reaches them through the bindings it is handed. A project lookup counts only when it reads.
 *
 * @param spent - What the invocation has spent; its calls grow.
 * @param env - The bindings.
 * @returns The counted bindings.
 * @example
 * const run = counted(spent, env);
 * await projects.lookup(run, "mm7k2"); // spent.calls + 1 unless the row is cached
 */
export function counted(spent: Spent, env: WorkerEnv): WorkerEnv {
  const made = new Map<PropertyKey, unknown>();
  const count = () => {
    spent.calls += 1;
  };
  return new Proxy(env, {
    /**
     * A binding: a database or a bucket is the counted one, made once a name.
     *
     * @param target - The real bindings.
     * @param name - The binding's name.
     * @param receiver - The proxy.
     * @returns The binding.
     */
    get(target, name, receiver) {
      const value: unknown = Reflect.get(target, name, receiver);
      if (!isDatabase(value) && !isBucket(value)) return value;
      const known = made.get(name);
      if (known) return known;
      const wrapped = isDatabase(value) ? watched(value, count) : watchedBucket(value, count);
      made.set(name, wrapped);
      return wrapped;
    }
  });
}

/**
 * Days `player_days` rows are kept, today included (N22): the longest unique range, 31 days,
 * plus the running day.
 *
 * @example
 * const firstKept = addDays(today, 1 - playerDaysKept);
 */
export const playerDaysKept = 32;

/**
 * Days a cell of a player's calendar may lie before the handler's day (P1, equal to
 * `limits.queueDays`): a record that happened further back, or after the handler's day, counts on
 * the handler's day, so a phone can mark at most these past days of its own player.
 *
 * @example
 * calendarOf(packet, Date.parse("2026-12-13T09:00:00Z"), "2026-12-13"); // a record of 12-06 keeps 12-06, one of 12-05 counts on 12-13
 */
export const calendarBackDays = 7;

/**
 * Distinct calendar days one accepted packet may write (P2): the newest of its days; the flags of
 * an older day count on the oldest day kept.
 *
 * @example
 * calendarOf(packetOverFourDays, receivedAt, "2026-12-13").length; // 2
 */
export const calendarPacketDays = 2;

/**
 * The share of the day's packet budget that the nightly delete of `players` rows may take (N27).
 *
 * @example
 * const playersPerNight = Math.floor(row.budget / playersBudgetShare); // a tenth of the budget
 */
export const playersBudgetShare = 10;

/**
 * The `counters` name of the rows written by delete work of a day (delta spec A4): one number for
 * the nightly deletes by term and the admin deletes, read by the next one.
 *
 * @example
 * "SELECT value FROM counters WHERE day = ? AND name = '" + deleteRowsName + "'";
 */
export const deleteRowsName = "deletes.rows";

/**
 * The upsert that adds the rows written by one batch of delete work to `deletes.rows` of the day,
 * itself included (it writes one row). Run it only when the batch wrote rows, so a night that
 * deleted nothing writes nothing.
 *
 * @param database - The game database.
 * @param day - Server UTC day.
 * @param rows - `meta.rows_written` of the batch.
 * @returns The statement.
 * @example
 * if (written > 0) await addDeleteRows(database, today, written).run();
 */
export function addDeleteRows(
  database: D1Database,
  day: string,
  rows: number
): D1PreparedStatement {
  return database
    .prepare(
      "INSERT INTO counters (day, name, value) VALUES (?, ?, ?) ON CONFLICT (day, name) DO UPDATE SET value = value + excluded.value"
    )
    .bind(day, deleteRowsName, rows + 1);
}

/**
 * Days after which a request is not held by the row allowance (N43); the read allowance stays.
 *
 * @example
 * const old = addDays(today, -overdueDays); // a forget row of this day or older is overdue
 */
export const overdueDays = 7;

/**
 * The `counters` name of the requests taken today (delta spec A4): the only counter that gates
 * intake.
 *
 * @example
 * "SELECT value FROM counters WHERE day = ? AND name = '" + requestsName + "'";
 */
export const requestsName = "deletes.requests";

/**
 * The `counters` name of the rows read by forget steps today, held under `limits.forgetRead`.
 *
 * @example
 * "SELECT value FROM counters WHERE day = ? AND name = '" + readName + "'";
 */
export const readName = "deletes.read";

/**
 * Days back from the night's day where the funnel's install weeks may begin (N34): the weeks that
 * began in the last 28 days.
 *
 * @example
 * const from = addDays(day, -funnelDays); // 27 days before the day, so 28 days with it
 */
export const funnelDays = 27;

/**
 * The days N of the `players.retention` cells (spec 04), written by the nightly run and read by the
 * read API, which gives a counted day N nobody returned on a row of 0.
 *
 * @example
 * retentionDays.map(n => addDays(day, -n));
 */
export const retentionDays: readonly number[] = Object.freeze([1, 3, 7, 14, 30]);

/**
 * Days a receipt lives and a proof is accepted (N44): one number for two rules, so a row is kept
 * exactly as long as it can still catch a second presentation of its purchase. Google's Voided
 * Purchases API looks back 30 days at most.
 *
 * @example
 * const firstDayKept = addDays(today, -receiptDays); // "2026-11-05" on 2026-12-05
 */
export const receiptDays = 30;

/**
 * The nightly delete of receipts past their 30 days (delta spec H): rows whose purchase day is
 * more than 30 days back, at most `rows` of them.
 *
 * @param database - The game database.
 * @param today - Server UTC day of the run.
 * @param rows - The rows of the shared tenth that are left.
 * @returns The statement.
 * @example
 * const written = (await deleteOld(raw, "2026-12-05", 40).run()).meta.rows_written;
 */
export function deleteOld(database: D1Database, today: string, rows: number): D1PreparedStatement {
  return database
    .prepare(
      "DELETE FROM receipts WHERE purchase IN (SELECT purchase FROM receipts WHERE day < ? LIMIT ?)"
    )
    .bind(addDays(today, -receiptDays), rows);
}
