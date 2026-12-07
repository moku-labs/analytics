import { describe, expect, it } from "vitest";
import { dailyRun } from "../../rollup/daily";
import { readNight } from "../../rollup/night";
import { countPlayers } from "../../rollup/players";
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

// Chunk 0 of 2 (chunks of 3 packets) is B alone: sample 2, 1.0.3 on android, `economy.spend` gold
// in the shop and the bank. Its rows stay as counted: players 2, behind 1, never times the scale.
const chunkZeroTable = [
  ...["*", "1.0.3"].flatMap(version =>
    ["*", "android"].flatMap(platform =>
      ["*", "bank", "shop"].map(k2 => ["economy.spend", version, platform, "gold", k2, 2, 1])
    )
  ),
  ...["*", "1.0.3"].flatMap(version =>
    ["*", "android"].map(platform => ["sessions.count", version, platform, "", "", 2, 1])
  )
];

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

function scaleOf(game: D1Database, day = yesterday) {
  return single(game, "SELECT players_scale FROM days WHERE day = ?", day);
}

/** Stores the read measure of one chunk, as an earlier night would have. */
async function measured(game: D1Database, rows: number, packets: number): Promise<void> {
  await game
    .prepare("INSERT INTO cursors (name, value) VALUES ('players:read', ?)")
    .bind(JSON.stringify({ rows, packets }))
    .run();
}

/** Opens the fixture's day again, as if no night had counted it yet. */
async function reopen(game: D1Database): Promise<void> {
  await game.batch([
    game.prepare("DELETE FROM metric_players"),
    game.prepare("UPDATE days SET players = NULL, players_scale = NULL")
  ]);
}

type Options = { playersRead?: number; chunkPackets?: number };

/**
 * One nightly players count of the fixture's day, with the rows read by the count's own
 * statements (the night's shared read before it is not the count's).
 */
async function count(test: Awaited<ReturnType<typeof bench>>, options: Options = {}) {
  const database = counted(test);
  const nightOf = await readNight(database, yesterday);
  const before = test.tally.read;
  const run = await countPlayers(database, nightOf, {
    on: true,
    playersRead: options.playersRead ?? 1_000_000,
    allowance: { left: 20_000, rows: 0 },
    chunkPackets: options.chunkPackets ?? 3
  });
  return { ...run, read: test.tally.read - before };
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
    // A measure far below the brake lets both chunks run.
    await measured(test.game, 1, 5);
    // Chunks of 3 packets: 5 packets make 2 chunks; B is in chunk 0, A and C in chunk 1.
    await dailyRun(counted(test), limitsOf(), night, 3);
    expect(await table(test.game, playersSql, yesterday)).toEqual(playersTable);
    expect(await playersOf(test.game)).toBe("full");
    expect(await scaleOf(test.game)).toBe(1);
    expect(
      await table(test.game, "SELECT * FROM cursors WHERE name = ?", `players:${yesterday}`)
    ).toEqual([]);
  });

  it("metric_players: a run that failed after chunk 1 reads null and the next run removes the partial rows", async () => {
    const test = await counted0();
    await measured(test.game, 1, 5);
    const dying = breakOn(counted(test), /INTO metric_players/, 2);
    await expect(dailyRun(dying, limitsOf(), night, 3)).rejects.toThrow();
    // Chunk 0 is B alone: 4 level rows of sessions.count and 4 each of gold bank, shop and '*'.
    expect(await table(test.game, playersSql, yesterday)).toEqual(chunkZeroTable);
    expect(await playersOf(test.game)).toBeNull();
    // The next night removes the partial rows and does not try the day again.
    await dailyRun(counted(test), limitsOf(), nextNight, 3);
    expect(await table(test.game, playersSql, yesterday)).toEqual([]);
    expect(await playersOf(test.game)).toBe("allowance");
    expect(
      await table(test.game, "SELECT name FROM cursors WHERE name = ?", `players:${yesterday}`)
    ).toEqual([]);
  });

  it("metric_players: with a measure stored, the rows read of a night stay within limits.playersRead (summed meta.rows_read), and the first night does one chunk", async () => {
    const test = await counted0();
    const measureSql = "SELECT value FROM cursors WHERE name = 'players:read'";
    // Without a measure the first night does one chunk, however much the brake allows: chunk 0,
    // B alone.
    const first = await count(test, { playersRead: 1_000_000_000 });
    expect(first).toMatchObject({ chunks: 2, done: 1 });
    const chunkZero: { rows: number } = JSON.parse(String(await single(test.game, measureSql)));
    // A night with room for both chunks stores the mean rows read of a chunk with the day's
    // packets (the fixture's two chunks differ: B alone, then A and C).
    await reopen(test.game);
    expect(await count(test, { playersRead: 1_000_000_000 })).toMatchObject({ done: 2 });
    const stored = String(await single(test.game, measureSql));
    const measure: { rows: number; packets: number } = JSON.parse(stored);
    expect(measure.packets).toBe(5);

    // A stale measure of 1 row plans both chunks; after chunk 0 its real reads stop the night.
    const stale = JSON.stringify({ rows: 1, packets: 5 });
    for (const [kept, playersRead, chunks, status] of [
      [stored, Math.floor(2.2 * measure.rows), 2, "full"],
      [stored, Math.floor(1.5 * measure.rows), 1, "part"],
      [stored, Math.floor(0.5 * measure.rows), 0, "allowance"],
      [stale, Math.floor(1.5 * chunkZero.rows), 1, "part"]
    ] as const) {
      // Each night starts from the given measure (a night stores its own).
      await reopen(test.game);
      await test.game
        .prepare("UPDATE cursors SET value = ? WHERE name = 'players:read'")
        .bind(kept)
        .run();
      const run = await count(test, { playersRead });
      expect(run.done).toBe(chunks);
      expect(run.read).toBeLessThanOrEqual(playersRead);
      expect(await playersOf(test.game)).toBe(status);
      expect(
        await table(test.game, "SELECT name FROM cursors WHERE name = ?", `players:${yesterday}`)
      ).toEqual([]);
    }
    // The measure is not an open day: a night with nothing to count keeps it.
    await count(test);
    expect(await single(test.game, measureSql)).toBeDefined();
  });

  it("metric_players: with 1 of 2 chunks planned the day is part with scale 2 and the rows stay as counted", async () => {
    const test = await counted0();
    // A chunk is guessed at 1 000 rows: a brake of 1 500 plans 1 of the 2 chunks.
    await measured(test.game, 1000, 5);
    await dailyRun(counted(test), limitsOf({ playersRead: 1500 }), night, 3);
    expect(await table(test.game, playersSql, yesterday)).toEqual(chunkZeroTable);
    expect(await playersOf(test.game)).toBe("part");
    expect(await scaleOf(test.game)).toBe(2);
    // A planned part is a closed day: the next night neither deletes its rows nor counts it again.
    await dailyRun(counted(test), limitsOf(), nextNight, 3);
    expect(await table(test.game, playersSql, yesterday)).toEqual(chunkZeroTable);
    expect(await playersOf(test.game)).toBe("part");
  });

  it("metric_players: with limits.playersRead below one chunk nothing is counted and the day is allowance", async () => {
    const test = await counted0();
    await measured(test.game, 1000, 5);
    await dailyRun(counted(test), limitsOf({ playersRead: 500 }), night);
    expect(await table(test.game, playersSql, yesterday)).toEqual([]);
    expect(await playersOf(test.game)).toBe("allowance");
    expect(await scaleOf(test.game)).toBeNull();
  });

  it("metric_players: a day with cut packets reads raw-cut", async () => {
    const test = await counted0();
    await test.game.prepare("DELETE FROM packets WHERE id = 1").run();
    await dailyRun(counted(test), limitsOf(), night);
    expect(await playersOf(test.game)).toBe("raw-cut");
    expect(await table(test.game, playersSql, yesterday)).toEqual([]);
  });
});
