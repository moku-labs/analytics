/* oxlint-disable unicorn/no-null -- `crashedPlayers: null` and `players: null` are the wire values under test */
// Crash numbers (change 2026-12-30-honest-ends, S1): with `config.crashesMeasured` left at its
// default no answer gives one and each names those it leaves out; with it on no answer has the key
// `unmeasured`. The read fixture has one crash on 2026-12-04 (P3) and one end of unknown cause (P5).
import { describe, expect, it } from "vitest";
import type { Actor, UniqueQuery } from "../../types";
import {
  at,
  type Bench,
  type BenchOptions,
  bench,
  packet,
  playerA,
  project,
  record,
  rows,
  send
} from "./harness";
import { P1, readBench } from "./read-bench";
import { table } from "./rollup-bench";

const admin: Actor = { id: "admin@example.com", role: "admin" };
const day4 = "2026-12-04";
const range = { from: day4, to: day4 };

/** P3 of the read fixture: the player whose session crashed on 2026-12-04. */
const P3 = "Cb".padEnd(22, "x");

/** The value of a read that must succeed. */
function answerOf<T>(result: { ok: true; value: T } | { ok: false; status: number }): T {
  if (!result.ok) throw new Error(`refused ${result.status}`);
  return result.value;
}

/** A game database that must not be read. */
function refuse(): never {
  throw new Error("the game database was read");
}

/** The read fixture with today's card at 8 active players of whom 2 have a crash mark. */
async function crashBench(options: BenchOptions = {}): Promise<Bench> {
  const test = await readBench(true, options);
  await test.game
    .prepare(
      "INSERT OR REPLACE INTO metrics (day, metric, version, platform, k1, k2, count, sum, sessions) VALUES ('2026-12-05', 'players.active', '1.0.3', 'android', '', '', 8, 0, 8), ('2026-12-05', 'players.crashed', '1.0.3', 'android', '', '', 2, 0, 2)"
    )
    .run();
  return test;
}

/** `metrics.query` of one metric over 2026-12-04. */
async function query(test: Bench, metric: string) {
  const { metrics } = test.app.analytics.read;
  return answerOf(await metrics.query(test.env, admin, { project, metric, range }));
}

/** Every answer that has a crash number, each through the app. */
async function answersOf(test: Bench) {
  const { read } = test.app.analytics;
  const health = async (by: "day" | "device") =>
    answerOf(await read.sessions.health(test.env, admin, { project, range, by: [by] }));
  const unique = async (patch: Partial<UniqueQuery>) =>
    answerOf(await read.players.unique(test.env, admin, { project, ...range, ...patch }));
  const player = { project, id: P3 };
  return {
    byDay: await health("day"),
    byDevice: await health("device"),
    metric: answerOf(
      await read.metrics.query(test.env, admin, { project, metric: "players.crashed", range })
    ),
    unique: await unique({ filters: { crashed: true } }),
    groups: await unique({ filters: { crashed: true }, by: "platform" }),
    card: answerOf(await read.projects.list(test.env, admin, {}))[0]?.card,
    view: answerOf(await read.players.get(test.env, admin, player)),
    part: answerOf(await read.players.export(test.env, admin, player))
  };
}

describe("crash numbers", { timeout: 30_000 }, () => {
  // Catches a deployment that says "no crash" (a 0, a 100 %, a `crashed: true` of an unknown end)
  // of something no game can report, a value taken away without its name in `unmeasured`, and a
  // default that measures.
  it("by default no answer gives a crash number and each names what it does not measure", async () => {
    const found = await answersOf(await crashBench({ crashesMeasured: false }));

    const healthNames = ["crashFree", "crashedPlayers", "crashFreePlayers", "status.crashed"];
    expect(found.byDay.unmeasured).toEqual(healthNames);
    const [day] = found.byDay.rows;
    expect(day).not.toHaveProperty("crashFree");
    expect(day).toMatchObject({
      sessions: 8,
      status: { ok: 1, exited: 5, unhandled: 0, crashed: 1, abnormal: 1 },
      crashedPlayers: null,
      crashFreePlayers: null,
      players: 8
    });
    expect(found.byDevice.unmeasured).toEqual(healthNames);
    const [phone] = found.byDevice.rows;
    expect(phone).toMatchObject({ device: "SM-A266B", sessions: 5, crashedPlayers: null });
    expect(phone).not.toHaveProperty("crashFreePlayers");

    expect(found.metric).toMatchObject({
      rows: [],
      unmeasured: ["players.crashed"],
      detail: { through: day4 }
    });
    expect(found.unique).toEqual({
      estimated: false,
      rows: [{ players: null, playersWhy: "filter" }],
      unmeasured: ["crashed"]
    });
    expect(found.groups).toEqual({ estimated: false, rows: [], unmeasured: ["crashed"] });
    expect(found.card).toMatchObject({
      playersToday: 8,
      crashFreePlayers: null,
      unmeasured: ["crashFreePlayers"]
    });

    const quiet = [{ day: day4, version: "1.0.3", crashed: false, paid: true }];
    expect(found.view).toMatchObject({ days: quiet, calendar: quiet, unmeasured: ["crashed"] });
    expect(found.part).toMatchObject({ days: quiet, calendar: quiet, unmeasured: ["crashed"] });
  });

  // Catches the key left on an answer that measures, and the numbers hidden there too.
  it("with crashesMeasured on no answer has the key unmeasured and the numbers are given", async () => {
    const found = await answersOf(await crashBench());
    expect(JSON.stringify(found)).not.toContain("unmeasured");
    expect(found.byDay.rows[0]).toMatchObject({ crashFree: 0.875, crashedPlayers: 1 });
    expect(found.byDevice.rows[0]).toMatchObject({ crashedPlayers: 1 });
    expect(found.metric.rows).toHaveLength(1);
    expect(found.unique.rows).toEqual([{ players: null, playersWhy: "few" }]);
    expect(found.card).toMatchObject({ crashFreePlayers: 0.75 });
    const crashed = [{ day: day4, version: "1.0.3", crashed: true, paid: true }];
    expect(found.view).toMatchObject({ days: crashed, calendar: crashed });
    expect(found.part).toMatchObject({ days: crashed, calendar: crashed });
  });

  // Catches a crash metric asked for by its own name that still shows its stored cells, which an older
  // server also made from ends of unknown cause.
  it("metrics.query of crashes by device, memory and screen has no rows and names the metric, and has its rows with crashesMeasured on", async () => {
    const names = ["sessions.crashDevice", "sessions.crashRam", "sessions.crashScreen"];
    const silent = await crashBench({ crashesMeasured: false });
    const measuring = await crashBench();
    for (const metric of names) {
      expect(await query(silent, metric)).toMatchObject({ rows: [], unmeasured: [metric] });
      const given = await query(measuring, metric);
      expect(given.rows).toHaveLength(1);
      expect(given).not.toHaveProperty("unmeasured");
    }
  });

  // Catches a metric or a unique count that has nothing to do with crashes marked as unmeasured or
  // emptied, and an answer about crashes that pays for a read or comes before the range check.
  it("players.unique with crashed reads no game table and still refuses a long range; other reads keep their rows and have no key", async () => {
    const test = await crashBench({ crashesMeasured: false });
    const { read } = test.app.analytics;
    const env = { ...test.env, DB_GAME: { prepare: refuse, batch: refuse, exec: refuse } };
    const crashed = { project, ...range, filters: { crashed: true as const } };
    expect(await read.players.unique(env, admin, crashed)).toMatchObject({
      ok: true,
      value: { unmeasured: ["crashed"] }
    });
    expect(await read.players.unique(env, admin, { ...crashed, from: "2026-11-01" })).toEqual({
      ok: false,
      status: 400,
      error: "range"
    });

    expect(answerOf(await read.players.unique(test.env, admin, { project, ...range }))).toEqual({
      estimated: false,
      rows: [{ players: 8, playersWhy: null }]
    });
    const active = answerOf(
      await read.metrics.query(test.env, admin, { project, metric: "players.active", range })
    );
    expect(active.rows).toHaveLength(1);
    expect(active).not.toHaveProperty("unmeasured");
  });

  // Catches the key on the first call of an export only: the console reads every page.
  it("players.export names crashed on every call", async () => {
    const test = await crashBench({ crashesMeasured: false });
    // The day of 2026-12-05 ends far above: the walk of P1 takes two calls.
    await test.game.prepare("UPDATE packets SET id = 60000 WHERE id = 13").run();
    const exported = async (cursor?: string) =>
      answerOf(
        await test.app.analytics.read.players.export(test.env, admin, {
          project,
          id: P1,
          ...(cursor === undefined ? {} : { cursor })
        })
      );
    const first = await exported();
    expect(first.more).toBe(true);
    const second = await exported(first.cursor);
    expect([first.unmeasured, second.unmeasured]).toEqual([["crashed"], ["crashed"]]);
  });

  // Catches an end of unknown cause stored as a crash: a flag of the player's day or calendar, or a
  // crash cell of the hourly run or the night.
  it("an abnormal end sets no flag and writes no crash cell, and is counted under its own status", async () => {
    const test = await bench();
    at("2026-12-04T10:00:00Z");
    const end = record("session.end", { status: "abnormal", screen: "board", seconds: 60 });
    const start = record("session.start", { firstScreenMs: 2100, clock: "server" }, 0);
    await send(test, packet("p-a-1", playerA, { records: [start, end] }));
    at("2026-12-05T03:17:00Z");
    await test.app.analytics.rollup.hourly(test.env);
    at("2026-12-05T03:23:00Z");
    await test.app.analytics.rollup.daily(test.env);

    for (const name of ["player_days", "player_calendar"]) {
      expect(await rows(test.game, `SELECT day, crashed FROM ${name}`)).toEqual([
        { day: day4, crashed: 0 }
      ]);
    }
    for (const name of ["metrics", "metrics_detail", "metric_players"]) {
      expect(
        await table(test.game, `SELECT DISTINCT metric FROM ${name} WHERE metric LIKE '%crash%'`)
      ).toEqual([]);
    }
    expect(
      await table(test.game, "SELECT k1, count FROM metrics WHERE metric = 'sessions.status'")
    ).toEqual([["abnormal", 1]]);
  });
});
