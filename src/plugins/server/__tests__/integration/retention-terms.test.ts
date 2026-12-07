// The nightly deletes of `players` and of issue rows (delta spec B and C): the 25-month cap that the
// tenth of the budget does not hold, and the one tenth the two deletes share.
import { describe, expect, it } from "vitest";
import { at, bench, rows } from "./harness";

/** One `players` row. */
type Seed = { player: string; firstDay: string; lastMonth: string };

/** Inserts `players` rows of one version and platform. */
async function seedPlayers(game: D1Database, seeds: Seed[]): Promise<void> {
  const insert = game.prepare(
    "INSERT INTO players (player, first_day, first_week, version, platform, country, last_month) VALUES (?, ?, '2024-W01', '1.0.0', 'web', '', ?)"
  );
  await game.batch(seeds.map(seed => insert.bind(seed.player, seed.firstDay, seed.lastMonth)));
}

describe("retention of players and issues", () => {
  // Catches a 25-month delete held back by the tenth, or by the 13-month rule's `last_month`, and
  // a 24-month row taken. 2026-12 minus 25 months is 2024-11.
  it("retention: a players row whose first day is in the month 25 months back is deleted though its last month is this month and the tenth is used up; one of 24 months back stays", async () => {
    const test = await bench({ budget: 20 });
    await seedPlayers(test.game, [
      { player: "m25-a", firstDay: "2024-11-30", lastMonth: "2026-12" },
      { player: "m25-b", firstDay: "2024-11-01", lastMonth: "2026-12" },
      { player: "older-a", firstDay: "2024-01-15", lastMonth: "2026-12" },
      { player: "older-b", firstDay: "2023-06-15", lastMonth: "2026-12" },
      { player: "m24", firstDay: "2024-12-01", lastMonth: "2026-12" },
      // Past the 13 months by `last_month`, but the tenth (2 rows of a budget of 20) is used up.
      { player: "idle-13", firstDay: "2025-06-01", lastMonth: "2025-08" }
    ]);
    await test.game
      .prepare("INSERT INTO counters (day, name, value) VALUES ('2026-12-05', 'deletes.rows', 5)")
      .run();
    at("2026-12-05T03:23:00Z");
    await test.app.analytics.rollup.daily(test.env);
    const left = await rows<{ player: string }>(
      test.game,
      "SELECT player FROM players ORDER BY player"
    );
    expect(left.map(row => row.player)).toEqual(["idle-13", "m24"]);
    const [run] = await rows<{ note: string }>(test.game, "SELECT note FROM runs");
    expect(JSON.parse(run?.note ?? "{}")).toMatchObject({ playersLeft: 1 });
    const [counter] = await rows<{ value: number }>(
      test.game,
      "SELECT value FROM counters WHERE name = 'deletes.rows'"
    );
    // The 25-month deletes add to the counter (4 rows and the counter's own row) though the tenth
    // does not hold them.
    expect(counter?.value).toBe(10);
  });

  // Catches an issue delete that has a tenth of its own beside the players': one night's deletes of
  // both together may write at most a tenth of the budget (10 rows of 100) besides the counter.
  it("retention: the deletes of issues and of players of one night together stay within a tenth of the budget", async () => {
    const test = await bench({ budget: 100 });
    await seedPlayers(
      test.game,
      Array.from({ length: 8 }, (_, index) => ({
        player: `idle-${index}`,
        firstDay: "2025-06-01",
        lastMonth: "2025-08"
      }))
    );
    // 2025-01 is past the 13 months of a night in 2026-12.
    const pair = test.game.prepare(
      "INSERT INTO issue_players (raw, player, month) VALUES ('raw-1', ?, '2025-01')"
    );
    await test.game.batch(Array.from({ length: 8 }, (_, index) => pair.bind(`pair-${index}`)));
    at("2026-12-05T03:23:00Z");
    await test.app.analytics.rollup.daily(test.env);
    const players = await rows(test.game, "SELECT player FROM players");
    const pairs = await rows(test.game, "SELECT player FROM issue_players");
    // The players go first (8 rows), the issues have the 2 rows of the tenth that are left.
    expect(players).toEqual([]);
    expect(pairs).toHaveLength(6);
    const [counter] = await rows<{ value: number }>(
      test.game,
      "SELECT value FROM counters WHERE name = 'deletes.rows'"
    );
    expect(counter?.value).toBe(8 + 2 + 1);
    // The same day again: the tenth is spent, so nothing more goes.
    await test.app.analytics.rollup.daily(test.env);
    expect(await rows(test.game, "SELECT player FROM issue_players")).toHaveLength(6);
  });
});
