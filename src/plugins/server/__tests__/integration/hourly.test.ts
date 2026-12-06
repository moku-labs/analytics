import { describe, expect, it } from "vitest";
import { at, bench, rowsOf } from "./harness";
import { load, single, table } from "./rollup-bench";

// Counted by hand from `fixtures/rollup/make.ts` ("day"): packets 1 to 7, `count` and `sum`
// multiplied by `sample` (B's packets 3 and 5 are sampled 1 in 2), `sessions` the packets behind
// the cell, `dist.*` left out. The run is at 03:17 on 2026-12-05, so today's player cells come from
// the two `player_days` rows of 2026-12-05 (A on android, C on ios, both sample 1, none new).
const hourlyTable = [
  ["2026-12-04", "economy.spend", "1.0.2", "android", "gold", "shop", 2, 30, 1],
  ["2026-12-04", "economy.spend", "1.0.3", "android", "gold", "bank", 2, 10, 1],
  ["2026-12-04", "economy.spend", "1.0.3", "android", "gold", "shop", 3, 18, 2],
  ["2026-12-04", "packets.schema", "1.0.3", "ios", "1-0-0", "", 1, 0, 1],
  ["2026-12-04", "sessions.count", "1.0.2", "android", "", "", 1, 2000, 1],
  ["2026-12-04", "sessions.count", "1.0.3", "android", "", "", 3, 7000, 2],
  ["2026-12-04", "sessions.count", "1.0.3", "ios", "", "", 1, 500, 1],
  ["2026-12-05", "players.active", "1.0.3", "android", "", "", 1, 0, 1],
  ["2026-12-05", "players.active", "1.0.3", "ios", "", "", 1, 0, 1],
  ["2026-12-05", "sessions.count", "1.0.3", "android", "", "", 1, 1500, 1],
  ["2026-12-05", "sessions.count", "1.0.3", "ios", "", "", 1, 700, 1]
];

const metricsSql =
  "SELECT day, metric, version, platform, k1, k2, count, sum, sessions FROM metrics ORDER BY day, metric, version, platform, k1, k2";

describe("rollup.hourly", () => {
  it("hourly: the cells equal the hand-counted table of the fixture", async () => {
    const test = await bench();
    await load(test.game, "day");
    at("2026-12-05T03:17:00Z");
    const report = await test.app.analytics.rollup.hourly(test.env);
    expect(report.games).toMatchObject([{ project: "mm7k2", packets: 7, note: "" }]);
    expect(await table(test.game, metricsSql)).toEqual(hourlyTable);
    expect(await single(test.game, "SELECT value FROM cursors WHERE name = 'hourly'")).toBe(7);
    expect(await single(test.game, "SELECT metrics_rows FROM days WHERE day = '2026-12-05'")).toBe(
      11
    );
    // A second run over the same packets changes nothing: the watermark.
    expect(await rowsOf(test, () => test.app.analytics.rollup.hourly(test.env))).toBe(0);
    expect(await table(test.game, metricsSql)).toEqual(hourlyTable);
  });

  it("hourly: a failed batch changes nothing and the next run repeats it", async () => {
    const test = await bench();
    await load(test.game, "day");
    // A packet whose facts SQLite cannot read fails the batch after the player cells ran.
    await test.game
      .prepare(
        "INSERT INTO packets (id, packet, day, received_at, schema, version, build, platform, os, locale, country, player, install_week, sample, session, records, dropped, facts, steps, body) VALUES (8, 'p-8', '2026-12-05', 0, '1-0-0', '1.0.3', 31, 'web', '1', 'en', '', 'p', '2026-W49', 1, 's', 0, 0, 'not json', '', '{}')"
      )
      .run();
    at("2026-12-05T03:17:00Z");
    const failed = await test.app.analytics.rollup.hourly(test.env);
    expect(failed.games[0]?.note).not.toBe("");
    expect(await table(test.game, "SELECT * FROM metrics")).toEqual([]);
    expect(await table(test.game, "SELECT * FROM cursors")).toEqual([]);
    expect(await single(test.game, "SELECT SUM(metrics_rows) FROM days")).toBe(0);

    await test.game.prepare("UPDATE packets SET facts = '[]' WHERE id = 8").run();
    const repeated = await test.app.analytics.rollup.hourly(test.env);
    expect(repeated.games[0]).toMatchObject({ packets: 8, note: "" });
    expect(await table(test.game, metricsSql)).toEqual(hourlyTable);
  });

  it("hourly: players.active, new, crashed, payers replace, and an unchanged cell is not rewritten", async () => {
    const test = await bench();
    await load(test.game, "day");
    at("2026-12-05T03:17:00Z");
    await test.app.analytics.rollup.hourly(test.env);
    // B comes back today with a crash and a purchase; E is new today on the web.
    const newPlayer = "Pp0Oo9Ii8Uu7Yy6Tt5Rr4E";
    await test.game.batch([
      test.game.prepare(
        "INSERT INTO player_days (day, player, version, platform, country, sample, crashed, paid) VALUES ('2026-12-05', 'Zz9y8x7w6v5u4t3s2r1q0A', '1.0.3', 'android', 'PL', 2, 1, 1)"
      ),
      test.game
        .prepare(
          "INSERT INTO players (player, first_day, first_week, version, platform, country, last_month) VALUES (?, '2026-12-05', '2026-W49', '1.0.3', 'web', '', '2026-12')"
        )
        .bind(newPlayer),
      test.game
        .prepare(
          "INSERT INTO player_days (day, player, version, platform, country, sample) VALUES ('2026-12-05', ?, '1.0.3', 'web', '', 1)"
        )
        .bind(newPlayer),
      // The night of 2026-12-04 is done, so the run at 04:17 finishes no night (delta S1.2.6).
      test.game.prepare(
        "INSERT INTO cursors (name, value) VALUES ('night', '2026-12-04'), ('retention', '2026-12-04')"
      )
    ]);
    at("2026-12-05T04:17:00Z");
    // Five cells change (active android, crashed, payers, active web, new web) and the day's
    // count moves once: 6 rows. The ios cell is the same and is not rewritten.
    expect(await rowsOf(test, () => test.app.analytics.rollup.hourly(test.env))).toBe(6);
    const players = await table(
      test.game,
      "SELECT metric, version, platform, count, sessions FROM metrics WHERE day = '2026-12-05' AND metric LIKE 'players.%' ORDER BY metric, platform"
    );
    expect(players).toEqual([
      ["players.active", "1.0.3", "android", 3, 2],
      ["players.active", "1.0.3", "ios", 1, 1],
      ["players.active", "1.0.3", "web", 1, 1],
      ["players.crashed", "1.0.3", "android", 2, 1],
      ["players.new", "1.0.3", "web", 1, 1],
      ["players.payers", "1.0.3", "android", 2, 1]
    ]);
    expect(await single(test.game, "SELECT metrics_rows FROM days WHERE day = '2026-12-05'")).toBe(
      16
    );
    at("2026-12-05T05:17:00Z");
    expect(await rowsOf(test, () => test.app.analytics.rollup.hourly(test.env))).toBe(0);
  });

  it("the hourly cron endpoint runs the hourly run", async () => {
    const test = await bench();
    await load(test.game, "day");
    at("2026-12-05T03:17:00Z");
    const controller = { cron: "17 * * * *", scheduledTime: Date.now(), noRetry: () => {} };
    await test.app.server.scheduled(controller, test.env, test.exec);
    expect(await table(test.game, metricsSql)).toEqual(hourlyTable);
  });
});
