import { describe, expect, it } from "vitest";
import { countFunnel } from "../../rollup/funnel";
import { readNight } from "../../rollup/night";
import { bench } from "./harness";
import { breakOn, counted, load, single, table } from "./rollup-bench";

const sunday = "2026-12-13";

// Counted by hand from the "funnel" fixture: installs of 2026-W49 (A, B) and 2026-W50 (C). A is on
// intro:start in packets 1 and 2 and counts once; B's last two packets have no steps.
const funnelTable = [
  ["2026-W49", "main", "board:start", 1, 1, 0],
  ["2026-W49", "main", "intro:complete", 1, 1, 0],
  ["2026-W49", "main", "intro:start", 2, 2, 0],
  ["2026-W50", "main", "board:start", 1, 1, 0],
  ["2026-W50", "main", "intro:start", 1, 1, 0]
];
const funnelSql =
  "SELECT week, track, step, players, behind, estimated FROM funnel_steps ORDER BY week, track, step";

type Options = { funnelRead?: number; chunkPackets?: number; database?: D1Database; day?: string };

/**
 * One nightly funnel count over the bench's game database, with the rows the funnel's own
 * statements read (the night's shared read before it is not the funnel's).
 */
async function count(test: Awaited<ReturnType<typeof bench>>, options: Options = {}) {
  const database = options.database ?? counted(test);
  const night = await readNight(database, options.day ?? sunday);
  const before = test.tally.read;
  const run = await countFunnel(database, night, {
    on: true,
    funnelRead: options.funnelRead ?? 1_000_000,
    allowance: { left: 20_000, rows: 0 },
    chunkPackets: options.chunkPackets ?? 50_000
  });
  return { ...run, read: test.tally.read - before };
}

/** Stores a read measure, as an earlier night would have. */
async function measured(game: D1Database, rows: number, packets: number): Promise<void> {
  await game
    .prepare("INSERT INTO cursors (name, value) VALUES ('funnel:read', ?)")
    .bind(JSON.stringify({ rows, packets }))
    .run();
}

async function fixture() {
  const test = await bench();
  await load(test.game, "funnel");
  return test;
}

function funnelOf(game: D1Database) {
  return single(game, "SELECT funnel FROM days WHERE day = ?", sunday);
}

describe("funnel", () => {
  it("funnel: two weeks of a fixture give the hand-counted players per step, a player on a step in two packets is 1", async () => {
    const test = await fixture();
    await count(test);
    expect(await table(test.game, funnelSql)).toEqual(funnelTable);
    expect(await funnelOf(test.game)).toBe("full");
  });

  it("funnel: two chunks equal one", async () => {
    const test = await fixture();
    await measured(test.game, 1, 7);
    // 7 packets in chunks of 4: 2 chunks, B in chunk 0, A and C in chunk 1.
    const run = await count(test, { chunkPackets: 4 });
    expect(run).toMatchObject({ chunks: 2, done: 2 });
    expect(await table(test.game, funnelSql)).toEqual(funnelTable);
    expect(await table(test.game, "SELECT * FROM funnel_steps_work")).toEqual([]);
    expect(await funnelOf(test.game)).toBe("full");
  });

  it("funnel: with limits.funnelRead below the window nothing is counted", async () => {
    const test = await fixture();
    await measured(test.game, 1000, 7);
    const run = await count(test, { funnelRead: 500 });
    expect(run.done).toBe(0);
    expect(await table(test.game, funnelSql)).toEqual([]);
    expect(await funnelOf(test.game)).toBe("allowance");
  });

  it("funnel: with T of 1 and B of 2 the value is doubled and estimated", async () => {
    const test = await fixture();
    // No measure yet: one chunk, chunk 0, holds B alone.
    const run = await count(test, { chunkPackets: 4 });
    expect(run).toMatchObject({ chunks: 2, done: 1 });
    expect(await table(test.game, funnelSql)).toEqual([
      ["2026-W49", "main", "intro:start", 2, 1, 1]
    ]);
    expect(await funnelOf(test.game)).toBe("part");
  });

  it("funnel: with one chunk an unchanged night writes 0 rows", async () => {
    const test = await fixture();
    await count(test);
    await count(test);
    const before = test.tally.written;
    await count(test);
    expect(test.tally.written - before).toBe(0);
    expect(await table(test.game, funnelSql)).toEqual(funnelTable);
  });

  it("funnel: a week whose first day was cut keeps its values", async () => {
    const test = await fixture();
    await test.game.batch([
      test.game.prepare(
        "INSERT INTO funnel_steps (week, track, step, players, behind, estimated) VALUES ('2026-W49', 'main', 'intro:start', 9, 9, 0)"
      ),
      test.game.prepare("DELETE FROM packets WHERE id = 1")
    ]);
    await count(test);
    expect(await table(test.game, funnelSql)).toEqual([
      ["2026-W49", "main", "intro:start", 9, 9, 0],
      ["2026-W50", "main", "board:start", 1, 1, 0],
      ["2026-W50", "main", "intro:start", 1, 1, 0]
    ]);
  });

  it("funnel: the rows read of a night stay within limits.funnelRead (summed meta.rows_read)", async () => {
    const test = await fixture();
    // Without a measure the first night does one chunk.
    const first = await count(test, { chunkPackets: 4 });
    expect(first).toMatchObject({ chunks: 2, done: 1 });
    // A night with room for both chunks stores the mean rows read of a chunk (the fixture's two
    // chunks differ: B has one step, A and C five).
    await count(test, { chunkPackets: 4 });
    const stored = await single(test.game, "SELECT value FROM cursors WHERE name = 'funnel:read'");
    const measure: { rows: number; packets: number } = JSON.parse(String(stored));
    expect(measure.packets).toBe(7);

    for (const [share, chunks] of [
      [2.2, 2],
      [1.5, 1]
    ] as const) {
      const funnelRead = Math.floor(share * measure.rows);
      const run = await count(test, { chunkPackets: 4, funnelRead });
      expect(run.done).toBe(chunks);
      expect(run.read).toBeLessThanOrEqual(funnelRead);
    }
  });

  it("funnel: a run stopped after chunk 1 of 2 leaves the old values and the next night is right", async () => {
    const test = await fixture();
    await test.game
      .prepare(
        "INSERT INTO funnel_steps (week, track, step, players, behind, estimated) VALUES ('2026-W49', 'main', 'intro:start', 9, 9, 0)"
      )
      .run();
    await measured(test.game, 1, 7);
    const dying = breakOn(counted(test), /INTO funnel_steps_work/, 2);
    await expect(count(test, { chunkPackets: 4, database: dying })).rejects.toThrow();
    expect(await table(test.game, funnelSql)).toEqual([
      ["2026-W49", "main", "intro:start", 9, 9, 0]
    ]);
    await count(test, { chunkPackets: 4, day: "2026-12-14" });
    expect(await table(test.game, funnelSql)).toEqual(funnelTable);
    expect(await table(test.game, "SELECT * FROM funnel_steps_work")).toEqual([]);
  });
});
