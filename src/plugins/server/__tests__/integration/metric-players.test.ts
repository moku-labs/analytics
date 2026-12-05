import { describe, expect, it } from "vitest";
import { dailyRun } from "../../rollup/daily";
import { at, bench } from "./harness";
import { breakOn, counted, limitsOf, load, single, table } from "./rollup-bench";

const yesterday = "2026-12-04";
const night = Date.parse("2026-12-05T03:23:00Z");
const nextNight = Date.parse("2026-12-06T03:23:00Z");

// Counted by hand from the "day" fixture, packets 1 to 5 of 2026-12-04, `packets.*` and `dist.*`
// left out. A plays 1.0.2 and 1.0.3 on android (sample 1), B 1.0.3 on android (sample 2), C 1.0.3
// on ios. `economy.spend` has a second key (shop, bank), so its cells also get `k2` `'*'`;
// `sessions.count` has none. `players` sums the samples of the distinct players, `behind` counts
// them: A is 1 in every row that joins both of A's versions.
const playersTable = [
  ["economy.spend", "*", "*", "gold", "*", 3, 2],
  ["economy.spend", "*", "*", "gold", "bank", 2, 1],
  ["economy.spend", "*", "*", "gold", "shop", 3, 2],
  ["economy.spend", "*", "android", "gold", "*", 3, 2],
  ["economy.spend", "*", "android", "gold", "bank", 2, 1],
  ["economy.spend", "*", "android", "gold", "shop", 3, 2],
  ["economy.spend", "1.0.2", "*", "gold", "*", 1, 1],
  ["economy.spend", "1.0.2", "*", "gold", "shop", 1, 1],
  ["economy.spend", "1.0.2", "android", "gold", "*", 1, 1],
  ["economy.spend", "1.0.2", "android", "gold", "shop", 1, 1],
  ["economy.spend", "1.0.3", "*", "gold", "*", 3, 2],
  ["economy.spend", "1.0.3", "*", "gold", "bank", 2, 1],
  ["economy.spend", "1.0.3", "*", "gold", "shop", 3, 2],
  ["economy.spend", "1.0.3", "android", "gold", "*", 3, 2],
  ["economy.spend", "1.0.3", "android", "gold", "bank", 2, 1],
  ["economy.spend", "1.0.3", "android", "gold", "shop", 3, 2],
  ["sessions.count", "*", "*", "", "", 4, 3],
  ["sessions.count", "*", "android", "", "", 3, 2],
  ["sessions.count", "*", "ios", "", "", 1, 1],
  ["sessions.count", "1.0.2", "*", "", "", 1, 1],
  ["sessions.count", "1.0.2", "android", "", "", 1, 1],
  ["sessions.count", "1.0.3", "*", "", "", 4, 3],
  ["sessions.count", "1.0.3", "android", "", "", 3, 2],
  ["sessions.count", "1.0.3", "ios", "", "", 1, 1]
];
const playersSql =
  "SELECT metric, version, platform, k1, k2, players, behind FROM metric_players WHERE day = ? ORDER BY metric, version, platform, k1, k2";

/** A bench with the day fixture and the hourly run of 03:17 done. */
async function counted0() {
  const test = await bench();
  await load(test.game, "day");
  at("2026-12-05T03:17:00Z");
  await test.app.analytics.rollup.hourly(test.env);
  return test;
}

function playersOf(game: D1Database, day = yesterday) {
  return single(game, "SELECT players FROM days WHERE day = ?", day);
}

describe("metric_players", () => {
  it('metric_players: the level rows of a cell, a player on two versions is 1 in "all"', async () => {
    const test = await counted0();
    at("2026-12-05T03:23:00Z");
    await test.app.analytics.rollup.daily(test.env);
    expect(await table(test.game, playersSql, yesterday)).toEqual(playersTable);
    expect(await playersOf(test.game)).toBe("full");
  });

  it("metric_players: two chunks equal one", async () => {
    const test = await counted0();
    // Chunks of 3 packets: 5 packets make 2 chunks; B is in chunk 0, A and C in chunk 1.
    await dailyRun(counted(test), limitsOf(), night, 3);
    expect(await table(test.game, playersSql, yesterday)).toEqual(playersTable);
    expect(await playersOf(test.game)).toBe("full");
    expect(await table(test.game, "SELECT * FROM cursors WHERE name LIKE 'players:%'")).toEqual([]);
  });

  it("metric_players: a run stopped after chunk 1 reads null and the next run removes the partial rows", async () => {
    const test = await counted0();
    const dying = breakOn(counted(test), /INTO metric_players/, 2);
    await expect(dailyRun(dying, limitsOf(), night, 3)).rejects.toThrow();
    // Chunk 0 is B alone: 4 level rows of sessions.count and 4 each of gold bank, shop and '*'.
    expect(
      await single(test.game, "SELECT COUNT(*) FROM metric_players WHERE day = ?", yesterday)
    ).toBe(16);
    expect(await playersOf(test.game)).toBeNull();
    // The next night removes the partial rows and does not try the day again.
    await dailyRun(counted(test), limitsOf(), nextNight, 3);
    expect(await table(test.game, playersSql, yesterday)).toEqual([]);
    expect(await playersOf(test.game)).toBe("allowance");
    expect(
      await table(test.game, "SELECT name FROM cursors WHERE name = ?", `players:${yesterday}`)
    ).toEqual([]);
  });

  it("metric_players: a day with cut packets reads raw-cut", async () => {
    const test = await counted0();
    await test.game.prepare("DELETE FROM packets WHERE id = 1").run();
    await dailyRun(counted(test), limitsOf(), night);
    expect(await playersOf(test.game)).toBe("raw-cut");
    expect(await table(test.game, playersSql, yesterday)).toEqual([]);
  });
});
