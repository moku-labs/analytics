// The budget of the scheduled runs (delta S1.2): the calls and the wall time of one invocation,
// the rotation over the games, the two night markers, the hourly run that finishes a night, and
// the gate that makes two runs over the same packets count them once.
import { afterEach, describe, expect, it, vi } from "vitest";
import { runMs, subrequests } from "../../bounds";
import { dailyRun } from "../../rollup/daily";
import { countFunnel } from "../../rollup/funnel";
import { readNight } from "../../rollup/night";
import { interleaved, tracked } from "./calls-bench";
import { errorRecord } from "./errors-kit";
import { at, bench, nightsDone, packet, project, record, send } from "./harness";
import { breakOn, counted, limitsOf, load, single, table } from "./rollup-bench";

const yesterday = "2026-12-04";
const many = Array.from({ length: 16 }, (_, index) => `g${String(index).padStart(2, "0")}`);
const openSql =
  "SELECT detail IS NULL OR players IS NULL OR dist IS NULL OR funnel IS NULL FROM days WHERE day = ?";
const distSql =
  "SELECT metric, version, platform, k1, k2, count, sessions FROM metrics WHERE day = ? AND metric LIKE 'dist.%' ORDER BY metric, version, platform, k1, k2";

const playersSql =
  "SELECT metric, version, platform, k1, k2, players, behind FROM metric_players WHERE day = ? ORDER BY metric, version, platform, k1, k2";

/** The columns of a packet besides `id` and `packet`. */
const packetColumns = [
  "day",
  "received_at",
  "schema",
  "version",
  "build",
  "platform",
  "os",
  "device",
  "ram_gb",
  "locale",
  "country",
  "player",
  "install_week",
  "sample",
  "session",
  "records",
  "dropped",
  "facts",
  "errors",
  "steps",
  "body"
];

/**
 * The day fixture with its 2026-12-04 copied 2000 times into that day (10 005 packets, two chunks
 * of the players per cell: B in chunk 0, A and C in chunk 1), and a stored measure that plans both.
 */
async function bigDay(game: D1Database): Promise<void> {
  await load(game, "day");
  const copied = packetColumns.map(column => `p.${column}`).join(", ");
  await game.batch([
    game.prepare("UPDATE packets SET id = id + 10000 WHERE id >= 6"),
    game.prepare("UPDATE days SET first_id = first_id + 10000 WHERE day = '2026-12-05'"),
    game.prepare(
      `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 2000)
       INSERT INTO packets (id, packet, ${packetColumns.join(", ")})
       SELECT p.id + 5 * n.i, p.packet || '-' || n.i, ${copied} FROM packets p, n WHERE p.id <= 5`
    ),
    game
      .prepare("INSERT INTO cursors (name, value) VALUES ('players:read', ?)")
      .bind(JSON.stringify({ rows: 1, packets: 10_005 }))
  ]);
}

/** The value of a night marker, or `undefined` before its first write. */
function markOf(game: D1Database, name: "night" | "retention"): Promise<unknown> {
  return single(game, "SELECT value FROM cursors WHERE name = ?", name);
}

/** The retention `runs` rows. */
async function retentionRuns(game: D1Database): Promise<number> {
  return Number(await single(game, "SELECT COUNT(*) FROM runs WHERE kind = 'retention'"));
}

/** Old counters past `hotDays`, one more than a statement deletes, so a retention says `more`. */
async function overBound(game: D1Database): Promise<void> {
  await game
    .prepare(
      "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 50001) INSERT INTO counters (day, name, value) SELECT '2026-01-01', 'c' || i, 1 FROM n"
    )
    .run();
}

/** The raw fingerprints one hourly run resolves from 9 new ones, with yesterday's night done or open. */
async function resolvedWith(done: boolean): Promise<number> {
  const test = await bench();
  at("2026-12-05T10:00:00Z");
  const errors = Array.from({ length: 9 }, (_, index) =>
    errorRecord("Error", `e${index}`, [`f (https://g.test/a.js:1:${index + 1})`])
  );
  const start = record("session.start", { firstScreenMs: 2100, clock: "server" }, 0);
  await send(test, { ...packet("p-1"), records: [start, ...errors] });
  if (done) await nightsDone(test.game, yesterday);
  await test.app.analytics.rollup.hourly(test.env);
  return Number(await single(test.game, "SELECT COUNT(*) FROM issue_raw WHERE issue IS NOT NULL"));
}

const issueSqls = [
  "SELECT fingerprint, sessions, players, status FROM issues ORDER BY fingerprint",
  "SELECT d.day, d.version, d.platform, d.device, d.screen, d.count FROM issue_days d ORDER BY 1, 2, 3, 4, 5",
  "SELECT raw, issue IS NOT NULL AS attached, sessions, players FROM issue_raw ORDER BY raw"
];

/** A bench with one packet of two errors of different raw fingerprints, not yet counted. */
async function withErrors() {
  const test = await bench();
  at("2026-12-05T03:17:00Z");
  const errors = ["a", "b"].map(name =>
    errorRecord("Error", name, [`f (https://g.test/${name}.js:1:1)`])
  );
  const start = record("session.start", { firstScreenMs: 2100, clock: "server" }, 0);
  await send(test, { ...packet("p-1"), records: [start, ...errors] });
  return test;
}

/** The issue tables of a game database, as rows. */
function issueSnapshot(game: D1Database) {
  return Promise.all(issueSqls.map(sql => table(game, sql)));
}

const funnelSql =
  "SELECT week, track, step, players, behind, estimated FROM funnel_players ORDER BY week, track, step";

/** A bench with the funnel fixture and the stored measure of an earlier night, so both chunks run. */
async function funnelBench() {
  const test = await bench();
  await load(test.game, "funnel");
  await test.game
    .prepare("INSERT INTO cursors (name, value) VALUES ('funnel:read', ?)")
    .bind(JSON.stringify({ rows: 1, packets: 7 }))
    .run();
  return test;
}

/** The funnel count of the fixture's Sunday in chunks of 4 packets, over the given database. */
async function funnelNight(database: D1Database) {
  return countFunnel(database, await readNight(database, "2026-12-13"), {
    on: true,
    funnelRead: 1_000_000,
    allowance: { left: 20_000, rows: 0 },
    chunkPackets: 4
  });
}

afterEach(() => {
  vi.useRealTimers();
});

describe("rollup: the budget of an invocation", { timeout: 60_000 }, () => {
  // Catches an hourly loop with no budget (it would pass 50 calls), and one that always starts
  // with the same game (that game is never left, the last one always is).
  it("rollup.hourly: with more games than the calls allow, the games not reached are in left and the next hour starts with another game", async () => {
    const test = await bench({ extraProjects: many });
    await load(test.game, "day");
    at("2026-12-05T02:17:00Z");
    const first = await test.app.analytics.rollup.hourly(test.env);
    expect(first.left).toBeGreaterThan(0);
    expect(first.games.length + first.left).toBe(many.length + 1);
    at("2026-12-05T03:17:00Z");
    const second = await test.newApp().analytics.rollup.hourly(test.env);
    expect(second.left).toBeGreaterThan(0);
    expect(second.games[0]?.project).not.toBe(first.games[0]?.project);
  });

  // Catches a call the accounting misses: the D1 calls of the batch, the resolve and the lookups,
  // and the R2 reads of the source maps, against a proxy of its own.
  it("rollup.hourly: calls made never pass subrequests (counted by a proxy on D1 and R2)", async () => {
    const test = await bench({ extraProjects: many, bucket: true });
    await load(test.game, "day");
    at("2026-12-05T05:17:00Z");
    const { env, log } = tracked(test.env);
    const report = await test.app.analytics.rollup.hourly(env as never);
    expect(report.games.length).toBeGreaterThan(0);
    expect(log.calls).toBeGreaterThan(subrequests - 6);
    expect(log.calls).toBeLessThanOrEqual(subrequests);
  });

  // Catches a stopped night that is lost for a day: the hourly run from 04:00 must finish it.
  it("rollup.daily: a night stopped by the budget writes no night, and the hourly run after 04:00 finishes it and writes it", async () => {
    const test = await bench();
    await load(test.game, "day");
    at("2026-12-05T03:17:00Z");
    await test.app.analytics.rollup.hourly(test.env);
    at("2026-12-05T03:23:00Z");
    const stopped = await test.newApp("shared", 17).analytics.rollup.daily(test.env);
    expect(stopped.games[0]?.note).toContain("calls");
    expect(await markOf(test.game, "night")).toBeUndefined();
    expect(await single(test.game, openSql, yesterday)).toBe(1);

    at("2026-12-05T05:17:00Z");
    const hourly = await test.app.analytics.rollup.hourly(test.env);
    expect(hourly.games[0]?.note).toBe("");
    expect(await markOf(test.game, "night")).toBe(yesterday);
    expect(await markOf(test.game, "retention")).toBe(yesterday);
    expect(await single(test.game, openSql, yesterday)).toBe(0);
  });

  // Catches a budget stop between player chunks that loses the cells counted: the stop left the
  // cursor `players:D`, and the next run took it for a failed run and deleted D's rows.
  it("rollup.daily: a night stopped by the budget between player chunks keeps the cells it counted", async () => {
    // Metric rows for the detail of 10 005 packets, so the plan keeps the players per cell.
    const test = await bench({ budget: 100_000 });
    await bigDay(test.game);
    at("2026-12-05T03:17:00Z");
    await test.app.analytics.rollup.hourly(test.env);
    // A day the last night never reached: one batch of the distributions and one of the players.
    await test.game.prepare("INSERT INTO days (day, first_id) VALUES ('2026-12-02', 0)").run();
    // 18 calls, 12 of them kept: the lookup, the read, the day's cells, the distributions of the
    // missed day and of D, the players of the missed day, then one player chunk.
    at("2026-12-05T03:23:00Z");
    const stopped = await test.newApp("shared", 18).analytics.rollup.daily(test.env);
    expect(stopped.games[0]?.note).toContain("calls");
    const counted0 = await table(test.game, playersSql, yesterday);
    expect(counted0.length).toBeGreaterThan(0);

    at("2026-12-05T05:17:00Z");
    await test.app.analytics.rollup.hourly(test.env);
    expect(await markOf(test.game, "night")).toBe(yesterday);
    expect(await table(test.game, playersSql, yesterday)).toEqual(counted0);
    const daySql = "SELECT players, players_scale FROM days WHERE day = ?";
    expect(await table(test.game, daySql, yesterday)).toEqual([["part", 2]]);
  });

  // Catches a night part that is not held by the budget, a `missed` batch counted outside it, and a
  // daily loop with no rotation.
  it("rollup.daily: calls never pass subrequests with a chunk backlog; games not reached are in left; the next day starts with another game", async () => {
    const test = await bench({ extraProjects: ["g1", "g2", "g3"] });
    await load(test.game, "day");
    // A day the last night never reached (a `missed` entry) and an open distribution cursor.
    await test.game.batch([
      test.game.prepare("INSERT INTO days (day, first_id) VALUES ('2026-12-02', 0)"),
      test.game.prepare("INSERT INTO cursors (name, value) VALUES ('dist:2026-12-03', 0)")
    ]);
    at("2026-12-05T03:17:00Z");
    await test.app.analytics.rollup.hourly(test.env);
    at("2026-12-05T03:23:00Z");
    const { env, log } = tracked(test.env);
    const first = await test.newApp().analytics.rollup.daily(env as never);
    expect(log.calls).toBeLessThanOrEqual(subrequests);
    expect(first.left).toBeGreaterThan(0);
    expect(first.games.length + first.left).toBe(4);
    at("2026-12-06T03:23:00Z");
    const next = tracked(test.env);
    const second = await test.newApp().analytics.rollup.daily(next.env as never);
    expect(next.log.calls).toBeLessThanOrEqual(subrequests);
    expect(second.games[0]?.project).not.toBe(first.games[0]?.project);
  });

  // Catches a run with no wall-time bound: past `runMs` the night stops and says why.
  it("rollup: a run past runMs stops with the note time", async () => {
    const test = await bench();
    await load(test.game, "day");
    at("2026-12-05T03:17:00Z");
    await test.app.analytics.rollup.hourly(test.env);
    at("2026-12-05T03:23:00Z");
    // The read of the night takes the whole wall time.
    const slow = breakOn(counted(test), /^$/);
    const game = {
      prepare: (sql: string) => slow.prepare(sql),
      batch: async (statements: D1PreparedStatement[]) => {
        const results = await slow.batch(statements);
        vi.setSystemTime(Date.now() + runMs);
        return results;
      },
      exec: (sql: string) => slow.exec(sql)
    };
    const report = await test.app.analytics.rollup.daily({ ...test.env, DB_GAME: game });
    expect(report.games[0]?.note).toBe("time");
    expect(await markOf(test.game, "night")).toBeUndefined();
  });

  // Catches a night continued before 04:00 (the daily run may not have run yet), and a scheduled
  // retention that runs again every hour while it says `more`.
  it("rollup.hourly before 04:00 UTC continues no night; scheduled retention runs once a day even when more is true", async () => {
    const test = await bench();
    await load(test.game, "day");
    await overBound(test.game);
    at("2026-12-05T03:17:00Z");
    await test.app.analytics.rollup.hourly(test.env);
    expect(await markOf(test.game, "night")).toBeUndefined();
    expect(await retentionRuns(test.game)).toBe(0);

    at("2026-12-05T05:17:00Z");
    await test.app.analytics.rollup.hourly(test.env);
    expect(await retentionRuns(test.game)).toBe(1);
    expect(await single(test.game, "SELECT COUNT(*) FROM counters WHERE day = '2026-01-01'")).toBe(
      1
    );
    at("2026-12-05T06:17:00Z");
    await test.app.analytics.rollup.hourly(test.env);
    expect(await retentionRuns(test.game)).toBe(1);
  });

  // Catches a game the daily run never reached whose retention waits for the next night.
  it("rollup.hourly after 04:00 does the retention of a game the daily run never reached and writes retention", async () => {
    const test = await bench();
    await load(test.game, "day");
    await test.game
      .prepare("INSERT INTO cursors (name, value) VALUES ('night', ?)")
      .bind(yesterday)
      .run();
    at("2026-12-05T05:17:00Z");
    const report = await test.app.analytics.rollup.hourly(test.env);
    expect(report.games[0]?.note).toBe("");
    expect(await retentionRuns(test.game)).toBe(1);
    expect(await markOf(test.game, "retention")).toBe(yesterday);
  });

  // Catches the hourly resolve that spends the calls a night needs: with yesterday's night open
  // from 04:00, the resolve takes fewer raw fingerprints than with the night done.
  it("rollup.hourly: nightReserve lowers the resolve limit while a night is open", async () => {
    const withDoneNight = await resolvedWith(true);
    const withOpenNight = await resolvedWith(false);
    expect(withDoneNight).toBe(Math.floor((subrequests - 3 - 3) / 6));
    expect(withDoneNight).toBeGreaterThan(withOpenNight);
  });
});

describe("rollup: two runs over the same packets", { timeout: 60_000 }, () => {
  // Catches a hand run whose adding batch is not gated on the watermark it read.
  it("a hand hourly run interleaved with a scheduled one over the same packets changes the metrics once", async () => {
    const admin = { id: "admin@example.com", role: "admin" as const };
    const metricsSql = "SELECT * FROM metrics ORDER BY day, metric, version, platform, k1, k2";
    const once = await bench();
    await load(once.game, "day");
    at("2026-12-05T03:17:00Z");
    await once.app.analytics.rollup.hourly(once.env);
    const expected = await table(once.game, metricsSql);

    const raced = await bench();
    await load(raced.game, "day");
    const game = interleaved(raced.env.DB_GAME as D1Database, {
      waitFor: /AS mark/,
      hold: /INSERT INTO metrics/,
      parties: 2
    });
    const env = { ...raced.env, DB_GAME: game };
    const [, hand] = await Promise.all([
      raced.app.analytics.rollup.hourly(env),
      raced.newApp().analytics.read.projects.run(env, admin, { project, kinds: ["hourly"] })
    ]);
    expect(hand).toMatchObject({ ok: true, value: { done: true } });
    expect(await table(raced.game, metricsSql)).toEqual(expected);
  });

  // Catches the resolve of a raw fingerprint adding its `issue_days` again: two resolves that read
  // the same unattached raw fingerprints both attach, and the second must write nothing more.
  it("two resolves of the same raw fingerprints over one window attach them and count their days once", async () => {
    const admin = { id: "admin@example.com", role: "admin" as const };
    const once = await withErrors();
    await once.app.analytics.rollup.hourly(once.env);
    const expected = await issueSnapshot(once.game);
    expect(expected[0]).toHaveLength(2);

    const raced = await withErrors();
    // Both runs read the watermark before either writes, then both read the raw fingerprints that
    // wait before either attaches them.
    const counting = interleaved(raced.env.DB_GAME as D1Database, {
      waitFor: /AS mark/,
      hold: /INSERT INTO metrics/,
      parties: 2
    });
    const game = interleaved(counting, {
      waitFor: /WHERE issue IS NULL ORDER BY/,
      hold: /UPDATE issue_raw SET issue/,
      parties: 2
    });
    const env = { ...raced.env, DB_GAME: game };
    const [, hand] = await Promise.all([
      raced.app.analytics.rollup.hourly(env),
      raced.newApp().analytics.read.projects.run(env, admin, { project, kinds: ["hourly"] })
    ]);
    expect(hand).toMatchObject({ ok: true, value: { done: true } });
    expect(await issueSnapshot(raced.game)).toEqual(expected);
  });

  // Catches a distribution chunk that is not gated on its cursor and on `days.dist`.
  it("two nights resumed from the same distribution cursor count each chunk once", async () => {
    const once = await bench();
    await load(once.game, "day");
    at("2026-12-05T03:17:00Z");
    await once.app.analytics.rollup.hourly(once.env);
    await dailyRun(counted(once), limitsOf(), Date.parse("2026-12-05T03:23:00Z"), 3);
    const expected = await table(once.game, distSql, yesterday);

    const raced = await bench();
    await load(raced.game, "day");
    await raced.app.analytics.rollup.hourly(raced.env);
    // The first night stops after its first chunk: the cursor holds packet 3.
    const dying = breakOn(counted(raced), /->> 0 LIKE 'dist/, 2);
    const night = Date.parse("2026-12-05T03:23:00Z");
    await expect(dailyRun(dying, limitsOf(), night, 3)).rejects.toThrow();
    const game = interleaved(counted(raced), {
      waitFor: /name IN \('funnel:read'/,
      hold: /->> 0 LIKE 'dist/,
      parties: 2
    });
    await Promise.all([dailyRun(game, limitsOf(), night, 3), dailyRun(game, limitsOf(), night, 3)]);
    expect(await table(raced.game, distSql, yesterday)).toEqual(expected);
  });

  // Catches a first chunk gated on the cursor only: two runs that both start the day add it twice.
  it("two nights that both start a day's distributions count it once", async () => {
    const once = await bench();
    await load(once.game, "day");
    at("2026-12-05T03:17:00Z");
    await once.app.analytics.rollup.hourly(once.env);
    await dailyRun(counted(once), limitsOf(), Date.parse("2026-12-05T03:23:00Z"), 3);
    const expected = await table(once.game, distSql, yesterday);

    const raced = await bench();
    await load(raced.game, "day");
    await raced.app.analytics.rollup.hourly(raced.env);
    const game = interleaved(counted(raced), {
      waitFor: /name IN \('funnel:read'/,
      hold: /->> 0 LIKE 'dist/,
      parties: 2
    });
    const night = Date.parse("2026-12-05T03:23:00Z");
    await Promise.all([dailyRun(game, limitsOf(), night, 3), dailyRun(game, limitsOf(), night, 3)]);
    expect(await table(raced.game, distSql, yesterday)).toEqual(expected);
  });

  // Catches funnel chunks that are not gated on their cursor: two nights that read the same state
  // add every chunk into `funnel_work` twice and the players per step come out doubled.
  it("two nights counting the funnel in chunks count each chunk once", async () => {
    const once = await funnelBench();
    expect(await funnelNight(counted(once))).toMatchObject({ chunks: 2, done: 2 });
    const expected = await table(once.game, funnelSql);

    const raced = await funnelBench();
    const game = interleaved(counted(raced), {
      waitFor: /name IN \('funnel:read'/,
      hold: /INTO funnel_work/,
      parties: 2
    });
    await Promise.all([funnelNight(game), funnelNight(game)]);
    expect(await table(raced.game, funnelSql)).toEqual(expected);
    expect(await table(raced.game, "SELECT * FROM funnel_work")).toEqual([]);
    expect(
      await single(raced.game, "SELECT COUNT(*) FROM cursors WHERE name = 'funnel:work'")
    ).toBe(0);
  });

  // Catches a resumed night that counts the funnel again: it reads the window once more, and with
  // the day's metric rows used up it turns D's `full` funnel into `allowance`.
  it("a night resumed after its funnel was counted neither reads the funnel again nor changes days.funnel", async () => {
    const test = await funnelBench();
    const night = Date.parse("2026-12-14T03:23:00Z");
    const funnelOf = () => single(test.game, "SELECT funnel FROM days WHERE day = '2026-12-13'");
    await dailyRun(counted(test), limitsOf(), night, 4);
    expect(await funnelOf()).toBe("full");
    const expected = await table(test.game, funnelSql);

    // A funnel statement in the resumed night rejects it.
    await dailyRun(breakOn(counted(test), /funnel_work|INTO funnel_players/), limitsOf(), night, 4);
    await dailyRun(counted(test), limitsOf({ metricsRows: 0 }), night, 4);
    expect(await funnelOf()).toBe("full");
    expect(await table(test.game, funnelSql)).toEqual(expected);
  });
});
