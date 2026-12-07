// A proxy over the bench's bindings that counts every D1 call (a `batch`, an `exec`, and `run`,
// `all`, `first` or `raw` of a statement) and every R2 `get`, independent of the plugin's own
// `counted`, so a test can check the plugin's call accounting against what really reached D1 and R2.

/** What the proxy saw. */
export type CallLog = { calls: number };

/** A D1 binding whose calls add to `log.calls`. */
function trackedDatabase(database: D1Database, log: CallLog): D1Database {
  const inner = new WeakMap<object, D1PreparedStatement>();
  const call = () => {
    log.calls += 1;
  };
  const wrap = (statement: D1PreparedStatement): D1PreparedStatement => {
    const outer = {
      bind: (...values: unknown[]) => wrap(statement.bind(...values)),
      run: () => {
        call();
        return statement.run();
      },
      all: () => {
        call();
        return statement.all();
      },
      first: (column?: string) => {
        call();
        return column === undefined ? statement.first() : statement.first(column);
      },
      raw: () => {
        call();
        return statement.raw();
      }
    };
    inner.set(outer, statement);
    return outer as unknown as D1PreparedStatement;
  };
  const outer = {
    prepare: (sql: string) => wrap(database.prepare(sql)),
    batch: (statements: D1PreparedStatement[]) => {
      call();
      return database.batch(statements.map(statement => inner.get(statement) ?? statement));
    },
    exec: (sql: string) => {
      call();
      return database.exec(sql);
    }
  };
  return outer as unknown as D1Database;
}

/** An R2 binding whose `get` adds to `log.calls`. */
function trackedBucket(bucket: R2Bucket, log: CallLog): R2Bucket {
  const outer = {
    get: (key: string, options?: R2GetOptions) => {
      log.calls += 1;
      return bucket.get(key, options);
    },
    put: (key: string, value: ArrayBuffer | Uint8Array | string | null) => bucket.put(key, value),
    head: (key: string) => bucket.head(key),
    delete: (keys: string | string[]) => bucket.delete(keys),
    list: (options?: R2ListOptions) => bucket.list(options)
  };
  return outer as unknown as R2Bucket;
}

/**
 * A D1 binding where two runs read the same cursor before either writes: a batch holding a
 * statement that matches `hold` waits until `parties` calls with a statement matching `waitFor`
 * have run.
 */
export function interleaved(
  database: D1Database,
  options: { waitFor: RegExp; hold: RegExp; parties: number }
): D1Database {
  const inner = new WeakMap<object, D1PreparedStatement>();
  const sqlOf = new WeakMap<object, string>();
  let seen = 0;
  const gate = Promise.withResolvers<void>();
  const saw = (sql: string[]) => {
    if (!sql.some(text => options.waitFor.test(text))) return;
    seen += 1;
    if (seen >= options.parties) gate.resolve();
  };
  const wrap = (statement: D1PreparedStatement, sql: string): D1PreparedStatement => {
    const outer = {
      bind: (...values: unknown[]) => wrap(statement.bind(...values), sql),
      run: () => {
        saw([sql]);
        return statement.run();
      },
      all: () => {
        saw([sql]);
        return statement.all();
      },
      first: (column?: string) => {
        saw([sql]);
        return column === undefined ? statement.first() : statement.first(column);
      },
      raw: () => statement.raw()
    };
    inner.set(outer, statement);
    sqlOf.set(outer, sql);
    return outer as unknown as D1PreparedStatement;
  };
  const outer = {
    prepare: (sql: string) => wrap(database.prepare(sql), sql),
    batch: async (statements: D1PreparedStatement[]) => {
      const sql = statements.map(statement => sqlOf.get(statement) ?? "");
      saw(sql);
      if (sql.some(text => options.hold.test(text))) await gate.promise;
      return database.batch(statements.map(statement => inner.get(statement) ?? statement));
    },
    exec: (sql: string) => database.exec(sql)
  };
  return outer as unknown as D1Database;
}

/** The bench's bindings with every D1 call and R2 `get` counted into the returned log. */
export function tracked(env: Record<string, unknown>): {
  env: Record<string, unknown>;
  log: CallLog;
} {
  const log: CallLog = { calls: 0 };
  const wrapped: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(env)) {
    if (name.startsWith("DB_")) wrapped[name] = trackedDatabase(value as D1Database, log);
    else if (name === "MAPS") wrapped[name] = trackedBucket(value as R2Bucket, log);
    else wrapped[name] = value;
  }
  return { env: wrapped, log };
}
