// Helpers of the rollup tests: the recorded fixtures of `../fixtures/rollup/`, the game database
// as the plugin sees it, a database whose nth matching batch fails like an invocation that ended,
// and tables read back as arrays for hand-counted comparisons.
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { ProjectLimits } from "../../types";
import type { Bench } from "./harness";

/** The rows of one recorded fixture, per table. */
type Fixture = Record<string, Record<string, string | number | null>[]>;

/**
 * Inserts one recorded fixture into the game database. Every `prepare` and `bind` on a miniflare
 * binding is a call into the worker (about 2.5 ms each), so the rows of a table with the same
 * columns travel as one JSON array of one statement, not as one statement per row.
 */
export async function load(game: D1Database, name: "day" | "players" | "funnel"): Promise<void> {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const file = path.join(here, "..", "fixtures", "rollup", `${name}.json`);
  const fixture: Fixture = JSON.parse(readFileSync(file, "utf8"));
  const groups = new Map<string, { sql: string; rows: Fixture[string] }>();
  for (const [table, list] of Object.entries(fixture)) {
    for (const row of list) {
      const keys = Object.keys(row);
      const id = `${table}(${keys.join(", ")})`;
      const group = groups.get(id);
      if (group) {
        group.rows.push(row);
        continue;
      }
      const values = keys.map(key => `json_extract(value, '$.${key}')`).join(", ");
      const sql = `INSERT INTO ${table} (${keys.join(", ")}) SELECT ${values} FROM json_each(?)`;
      groups.set(id, { sql, rows: [row] });
    }
  }
  const statements = [...groups.values()].map(({ sql, rows }) =>
    game.prepare(sql).bind(JSON.stringify(rows))
  );
  if (statements.length > 0) await game.batch(statements);
}

/** The game database through the bench's counting wrapper, as the plugin's statements use it. */
export function counted(test: Bench): D1Database {
  return test.env.DB_GAME as D1Database;
}

/** The limits of a project, with overrides. */
export function limitsOf(overrides: Partial<ProjectLimits> = {}): ProjectLimits {
  return {
    quarantineRows: 200,
    metricsRows: 20_000,
    receipts: 200,
    uniqueRows: 1_000_000,
    funnelRead: 1_000_000,
    playersRead: 1_000_000,
    forgetRead: 1_000_000,
    ...overrides
  };
}

/**
 * A database whose nth batch holding a statement that matches `pattern` throws before it runs,
 * like an invocation that ended there.
 */
export function breakOn(database: D1Database, pattern: RegExp, nth = 1): D1Database {
  const inner = new WeakMap<object, D1PreparedStatement>();
  const sqlOf = new WeakMap<object, string>();
  let seen = 0;
  const wrap = (statement: D1PreparedStatement, sql: string): D1PreparedStatement => {
    const outer = {
      bind: (...values: unknown[]) => wrap(statement.bind(...values), sql),
      run: () => statement.run(),
      all: () => statement.all(),
      first: (column?: string) =>
        column === undefined ? statement.first() : statement.first(column),
      raw: () => statement.raw()
    };
    inner.set(outer, statement);
    sqlOf.set(outer, sql);
    return outer as unknown as D1PreparedStatement;
  };
  const outer = {
    prepare: (sql: string) => wrap(database.prepare(sql), sql),
    batch: (statements: D1PreparedStatement[]) => {
      if (statements.some(statement => pattern.test(sqlOf.get(statement) ?? ""))) {
        seen += 1;
        if (seen === nth) return Promise.reject(new Error("the invocation ended"));
      }
      return database.batch(statements.map(statement => inner.get(statement) ?? statement));
    },
    exec: (sql: string) => database.exec(sql)
  };
  return outer as unknown as D1Database;
}

/** A query's rows as arrays, in column order. */
export function table(
  database: D1Database,
  sql: string,
  ...values: unknown[]
): Promise<unknown[][]> {
  return database
    .prepare(sql)
    .bind(...values)
    .raw();
}

/** One value of a query, or `undefined`. */
export async function single(
  database: D1Database,
  sql: string,
  ...values: unknown[]
): Promise<unknown> {
  const [row] = await table(database, sql, ...values);
  return row?.[0];
}
