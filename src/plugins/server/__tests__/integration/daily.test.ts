/* oxlint-disable unicorn/no-null -- a `days` status column reads SQL NULL until its part is tried */
import { describe, expect, it } from "vitest";
import { dailyRun } from "../../rollup/daily";
import { at, bench } from "./harness";
import { breakOn, counted, limitsOf, load, single, table } from "./rollup-bench";

const yesterday = "2026-12-04";

// The dist cells of 2026-12-04 counted by hand from the "day" fixture: `count` multiplied by
// `sample` (packet 3 is B's, sampled 1 in 2), `sessions` the packets.
const distTable = [
  ["dist.balance", "1.0.3", "ios", "gems", "4", 1, 1],
  ["dist.load", "1.0.2", "android", "23", "", 1, 1],
  ["dist.load", "1.0.3", "android", "21", "", 1, 1],
  ["dist.load", "1.0.3", "android", "23", "", 2, 1]
];
const distSql =
  "SELECT metric, version, platform, k1, k2, count, sessions FROM metrics WHERE day = ? AND metric LIKE 'dist.%' ORDER BY metric, version, platform, k1, k2";

/** The `days` columns the nightly run sets. */
function statusOf(game: D1Database, day = yesterday) {
  return table(game, "SELECT detail, players, dist, funnel FROM days WHERE day = ?", day);
}

describe("rollup.daily: the day's cells", () => {
  it("daily: retention cells for a 31-day fixture", async () => {
    const test = await bench();
    await load(test.game, "players");
    at("2026-12-05T03:23:00Z");
    await test.app.analytics.rollup.daily(test.env);
    // Players of 2026-12-04 whose first day is 1, 3, 7, 14 or 30 days before: r1 (1), r3a and r3b
    // (3, r3b on ios sampled 1 in 2), r7 (7), r14 (14, back on 1.0.2, filed under the 1.0.3 it
    // started with), r30 (30, web). r5 (5 days) and old (31 days) count in no cell.
    expect(
      await table(
        test.game,
        "SELECT version, platform, k1, count, sessions FROM metrics WHERE day = ? AND metric = 'players.retention' ORDER BY CAST(k1 AS INTEGER), platform",
        yesterday
      )
    ).toEqual([
      ["1.0.3", "android", "1", 1, 1],
      ["1.0.3", "android", "3", 1, 1],
      ["1.0.3", "ios", "3", 2, 1],
      ["1.0.3", "android", "7", 1, 1],
      ["1.0.3", "android", "14", 1, 1],
      ["1.0.3", "web", "30", 1, 1]
    ]);
    // The detail keeps the cohort: install week and country.
    expect(
      await table(
        test.game,
        "SELECT install_week, country, count FROM metrics_detail WHERE day = ? AND metric = 'players.retention' AND k1 = '3' ORDER BY platform",
        yesterday
      )
    ).toEqual([
      ["2026-W49", "UA", 1],
      ["2026-W49", "UA", 2]
    ]);
  });

  it("daily: rolling 7 and 30 days", async () => {
    const test = await bench();
    await load(test.game, "players");
    at("2026-12-05T03:23:00Z");
    await test.app.analytics.rollup.daily(test.env);
    // 7 days are 2026-11-28 to 2026-12-04: on android r1 (seen twice, once), r3a, r7, r14, r5, old
    // and w1; on ios r3b (sample 2); on the web r30. 30 days are 2026-11-05 to 2026-12-04: also
    // w2 (2026-11-27) on android and m1 (samples 2 and 1, so 2) on ios; x (2026-11-04) is out.
    expect(
      await table(
        test.game,
        "SELECT metric, version, platform, count, sessions FROM metrics WHERE day = ? AND metric IN ('players.activeWeek', 'players.activeMonth') ORDER BY metric, platform",
        yesterday
      )
    ).toEqual([
      ["players.activeMonth", "", "android", 8, 8],
      ["players.activeMonth", "", "ios", 4, 2],
      ["players.activeMonth", "", "web", 1, 1],
      ["players.activeWeek", "", "android", 7, 7],
      ["players.activeWeek", "", "ios", 2, 1],
      ["players.activeWeek", "", "web", 1, 1]
    ]);
  });
});

describe("rollup.daily: budget_days", () => {
  it("daily: budget_days holds the day's packets and its last step", async () => {
    const test = await bench({ budget: 6 });
    await load(test.game, "day");
    at("2026-12-05T03:23:00Z");
    await test.app.analytics.rollup.daily(test.env);
    // 5 packets of a budget of 6 is 83 %: sampled at the end of the day.
    const sql = "SELECT project, day, packets, step FROM budget_days";
    expect(await table(test.shared, sql)).toEqual([["mm7k2", yesterday, 5, "sample-2"]]);
  });
});

describe("rollup.daily: distributions", () => {
  it("daily: dist cells are written once and the hourly run writes none", async () => {
    const test = await bench();
    await load(test.game, "day");
    at("2026-12-05T03:17:00Z");
    await test.app.analytics.rollup.hourly(test.env);
    expect(await table(test.game, "SELECT * FROM metrics WHERE metric LIKE 'dist.%'")).toEqual([]);
    at("2026-12-05T03:23:00Z");
    await test.app.analytics.rollup.daily(test.env);
    expect(await table(test.game, distSql, yesterday)).toEqual(distTable);
    expect(await statusOf(test.game)).toMatchObject([[expect.anything(), "full", "full", "full"]]);
    // A second night over the same day counts nothing again.
    await test.app.analytics.rollup.daily(test.env);
    expect(await table(test.game, distSql, yesterday)).toEqual(distTable);
    // The day had a sampled packet: the read API says "estimated".
    expect(await single(test.game, "SELECT estimated FROM days WHERE day = ?", yesterday)).toBe(1);
  });

  it("daily: dist of a day in two chunks equals one chunk, and a stopped run resumes from the cursor", async () => {
    const whole = await bench();
    await load(whole.game, "day");
    at("2026-12-05T03:17:00Z");
    await whole.app.analytics.rollup.hourly(whole.env);
    // Chunks of 3 packets: ids 1 to 3, then 4 and 5.
    await dailyRun(counted(whole), limitsOf(), Date.parse("2026-12-05T03:23:00Z"), 3);
    expect(await table(whole.game, distSql, yesterday)).toEqual(distTable);

    const stopped = await bench();
    await load(stopped.game, "day");
    await stopped.app.analytics.rollup.hourly(stopped.env);
    // The second batch of the dist count (the read and the detail have `NOT LIKE 'dist.%'`).
    const dying = breakOn(counted(stopped), /->> 0 LIKE 'dist/, 2);
    await expect(
      dailyRun(dying, limitsOf(), Date.parse("2026-12-05T03:23:00Z"), 3)
    ).rejects.toThrow();
    expect(
      await single(stopped.game, "SELECT value FROM cursors WHERE name = ?", `dist:${yesterday}`)
    ).toBe(3);
    expect(await statusOf(stopped.game)).toEqual([["full", null, null, null]]);
    expect(await table(stopped.game, distSql, yesterday)).toEqual([
      ["dist.load", "1.0.2", "android", "23", "", 1, 1],
      ["dist.load", "1.0.3", "android", "21", "", 1, 1],
      ["dist.load", "1.0.3", "android", "23", "", 2, 1]
    ]);
    // The next night resumes 2026-12-04 from packet 4 and counts 2026-12-05 as its own day.
    await dailyRun(counted(stopped), limitsOf(), Date.parse("2026-12-06T03:23:00Z"), 3);
    expect(await table(stopped.game, distSql, yesterday)).toEqual(distTable);
    // The players count of 2026-12-04 never started that night: it is closed, not left open.
    expect(await statusOf(stopped.game)).toEqual([["full", "allowance", "full", null]]);
    expect(await table(stopped.game, "SELECT * FROM cursors WHERE name LIKE 'dist:%'")).toEqual([]);
  });
});

/** One night of the "day" fixture with `rowsLeft` metric rows allowed. */
async function night(rowsLeft: number) {
  const test = await bench({ limits: { metricsRows: rowsLeft } });
  await load(test.game, "day");
  at("2026-12-05T03:17:00Z");
  await test.app.analytics.rollup.hourly(test.env);
  await test.game.prepare("UPDATE days SET metrics_rows = 0").run();
  at("2026-12-05T03:23:00Z");
  await test.app.analytics.rollup.daily(test.env);
  return test;
}

describe("rollup.daily: stepping down", () => {
  // The needs of 2026-12-04 after the hourly run, by the estimates of `rollup/night.ts`: 7 cells
  // (6 counted for players), 13 fact elements, 3 version and platform groups, 3 players, 1
  // currency, no steps, 1 retention cell (B, new 7 days before). hourly = 7 + min(4 * 3 + 1, 5 * 3)
  // + 6 = 26; folded = 7 + 13 = 20; detail = 13 + 15 = 28; dist = min(13, 64 * 3 * 3) = 13;
  // players = 8 * 6 * 1 = 48; funnel = 0.
  // So: at least 115 everything; 67 to 114 no players and funnel; 54 to 66 no dist either;
  // 46 to 53 the detail folded; below 46 no detail.
  it("stepDown: with a short allowance the player cells go first, then detail folds, then the hourly run stops", async () => {
    const short = await night(100);
    expect(await statusOf(short.game)).toEqual([["full", "allowance", "full", "allowance"]]);
    expect(await table(short.game, "SELECT * FROM metric_players")).toEqual([]);

    const shorter = await night(52);
    expect(await statusOf(shorter.game)).toEqual([
      ["folded", "allowance", "allowance", "allowance"]
    ]);
    expect(
      await table(
        shorter.game,
        "SELECT DISTINCT country, install_week FROM metrics_detail WHERE day = ?",
        yesterday
      )
    ).toEqual([["", ""]]);

    // The day's rows are used up: the hourly run writes nothing and the watermark stays.
    await shorter.game.prepare("UPDATE days SET metrics_rows = 52").run();
    await shorter.game
      .prepare(
        "INSERT INTO packets (id, packet, day, received_at, schema, version, build, platform, os, locale, country, player, install_week, sample, session, records, dropped, facts, steps, body) VALUES (8, 'p-8', '2026-12-05', 0, '1-0-0', '1.0.3', 31, 'web', '1', 'en', '', 'p', '2026-W49', 1, 's', 0, 0, '[[\"sessions.count\",\"\",\"\",1,0]]', '', '{}')"
      )
      .run();
    at("2026-12-05T04:17:00Z");
    const before = shorter.tally.written;
    const report = await shorter.app.analytics.rollup.hourly(shorter.env);
    expect(report.games[0]).toMatchObject({ packets: 0, rows: 0, note: "allowance" });
    expect(shorter.tally.written).toBe(before);
    expect(await single(shorter.game, "SELECT value FROM cursors WHERE name = 'hourly'")).toBe(7);
  });

  it("stepDown: dist and the funnel are left out before detail folds", async () => {
    const test = await night(60);
    expect(await statusOf(test.game)).toEqual([["full", "allowance", "allowance", "allowance"]]);
    expect(await table(test.game, "SELECT * FROM metrics WHERE metric LIKE 'dist.%'")).toEqual([]);
    expect(
      await single(test.game, "SELECT COUNT(DISTINCT install_week) FROM metrics_detail")
    ).toBeGreaterThan(1);
  });
});
