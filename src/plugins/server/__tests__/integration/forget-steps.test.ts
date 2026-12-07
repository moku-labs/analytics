// The sweep of a deletion asked by a game (delta spec A3): what a pass removes, and from where it
// goes on. Each test drives `forgetStep` (or `forget.run`) on a real local D1.
import { describe, expect, it } from "vitest";
import {
  copyPacket,
  cursorOf,
  forget,
  heldOf,
  nothing,
  pick,
  raceBefore,
  step,
  stepUntilIdle,
  sweepBench
} from "./forget-kit";
import { at, bench, packet, playerA, playerB, rows, send } from "./harness";

const metricsSql = "SELECT * FROM metrics ORDER BY day, metric, version, platform, k1, k2";

describe("forget: the steps", { timeout: 30_000 }, () => {
  // Catches a table the sweep forgets, a forget row deleted while rows of its id remain, and a
  // delete that reaches the aggregates or another player.
  it("forget: the steps remove every row of the id from packets, quarantine, player_days, issue_players and players, and the forget row last; metrics are unchanged", async () => {
    const test = await sweepBench();
    at("2026-12-05T10:17:00Z");
    await test.app.analytics.rollup.hourly(test.env);
    const metrics = await rows(test.game, metricsSql);
    expect(await heldOf(test.game, playerA)).toEqual({
      packets: 3,
      quarantine: 1,
      days: 3,
      pairs: 1,
      players: 1,
      forget: 0
    });
    const other = await heldOf(test.game, playerB);
    at("2026-12-05T10:20:00Z");
    await forget(test, playerA);
    await stepUntilIdle(test, async () => {
      const held = await heldOf(test.game, playerA);
      if (held.forget === 0) expect(held).toEqual(nothing);
    });
    expect(await heldOf(test.game, playerA)).toEqual(nothing);
    expect(await heldOf(test.game, playerB)).toEqual(other);
    expect(await rows(test.game, metricsSql)).toEqual(metrics);
  });

  // Catches a sweep that only removes what was there at the request, and a later packet that still
  // finds a forget row (it must be a new player).
  it("forget: a packet of the id accepted between the request and the last step is removed too, and one after it is a new player", async () => {
    const test = await sweepBench();
    await forget(test, playerA);
    expect(await pick(step(test), "kind")).toBe("work");
    at("2026-12-05T10:30:00Z");
    await send(test, packet("p-a-late", playerA));
    await stepUntilIdle(test);
    expect(await heldOf(test.game, playerA)).toEqual(nothing);
    at("2026-12-05T10:40:00Z");
    await send(test, packet("p-a-new", playerA));
    expect(await heldOf(test.game, playerA)).toEqual({
      ...nothing,
      packets: 1,
      days: 1,
      players: 1
    });
    const player = await rows(test.game, "SELECT first_day FROM players WHERE player = ?", playerA);
    expect(player).toEqual([{ first_day: "2026-12-05" }]);
  });

  // Catches a run that starts the pass over (state kept in the isolate, not in the cursor row).
  it("forget: a pass stopped after one step is finished by the scheduled run from the cursor row (the first id range is not read again)", async () => {
    const test = await bench();
    at("2026-12-03T10:00:00Z");
    await send(test, packet("p-a-1", playerA));
    // A row of 12-03 at id 70 000: the day spans two ranges of 50 000 ids.
    await copyPacket(test.game, 1, {
      id: 70_000,
      packet: "p-gap",
      player: playerB,
      day: "2026-12-03"
    });
    at("2026-12-04T10:00:00Z");
    await send(test, packet("p-a-2", playerA));
    at("2026-12-05T10:05:00Z");
    await forget(test, playerA);
    const kinds = [];
    for (let index = 0; index < 3; index += 1) kinds.push(await pick(step(test), "kind"));
    expect(kinds).toEqual(["work", "work", "work"]);
    expect(await cursorOf(test.game)).toMatchObject({
      state: "walking",
      day: "2026-12-03",
      reached: 50_001
    });
    const starts: unknown[] = [];
    raceBefore(
      test,
      call => {
        for (const [index, sql] of call.sql.entries()) {
          if (sql.startsWith("DELETE FROM packets")) starts.push(call.values[index]?.[0]);
        }
        return false;
      },
      async () => {}
    );
    const report = await test.app.analytics.forget.run(test.env);
    expect(report.games).toMatchObject([{ note: "" }]);
    expect(starts).not.toContain(1);
    expect(starts[0]).toBe(50_001);
    expect(await heldOf(test.game, playerA)).toEqual(nothing);
  });

  // Catches a begin that runs its compare-and-set before the cursor row exists.
  it("forget: the first pass of a database with no cursors row begins and ends", async () => {
    const test = await sweepBench();
    await forget(test, playerA);
    expect(await cursorOf(test.game)).toBeUndefined();
    const outcomes = await stepUntilIdle(test);
    expect(outcomes.at(-1)?.kind).toBe("idle");
    expect(await cursorOf(test.game)).toEqual({
      n: 1,
      state: "idle",
      days: [],
      day: "",
      reached: 0,
      slice: 0,
      ended: Date.parse("2026-12-05T10:05:00Z")
    });
    expect(await heldOf(test.game, playerA)).toEqual(nothing);
  });

  // Catches a deleted newest row: its id would go to the next packet, below the hourly watermark.
  it("forget: after the newest packet of the table was the id's, the next packet gets a higher id than any before, the hourly run counts it, and no packets row holds the id", async () => {
    const test = await bench();
    at("2026-12-05T10:00:00Z");
    await send(test, packet("p-b-1", playerB));
    await send(test, packet("p-a-1", playerA));
    at("2026-12-05T10:17:00Z");
    await test.app.analytics.rollup.hourly(test.env);
    at("2026-12-05T10:20:00Z");
    await forget(test, playerA);
    await stepUntilIdle(test);
    await send(test, packet("p-b-2", playerB));
    const ids = await rows(test.game, "SELECT id, packet, player FROM packets ORDER BY id");
    expect(ids).toEqual([
      { id: 1, packet: "p-b-1", player: playerB },
      { id: 2, packet: "gone:2", player: "" },
      { id: 3, packet: "p-b-2", player: playerB }
    ]);
    at("2026-12-05T11:17:00Z");
    const hourly = await test.app.analytics.rollup.hourly(test.env);
    expect(hourly.games).toMatchObject([{ packets: 1 }]);
    const holding = await rows(
      test.game,
      "SELECT id FROM packets WHERE instr(packet || player || session || body || facts || steps, ?) > 0",
      playerA
    );
    expect(holding).toEqual([]);
  });

  // Catches a listing that walks only the days of `player_days`: a game that keeps packets longer
  // holds some with no such row.
  it("forget: with hotDays above 32 a packet of the id 40 days old is removed", async () => {
    const test = await bench({ retention: { hotDays: 60 } });
    at("2026-10-26T10:00:00Z");
    await send(test, packet("p-a-old", playerA));
    await test.game.prepare("DELETE FROM player_days").run();
    at("2026-12-05T10:00:00Z");
    await send(test, packet("p-a-1", playerA));
    await send(test, packet("p-b-1", playerB));
    await forget(test, playerA);
    await stepUntilIdle(test);
    expect(await heldOf(test.game, playerA)).toEqual(nothing);
    expect(await heldOf(test.game, playerB)).toMatchObject({ packets: 1, players: 1 });
  });

  // Catches a pass that ends only through the packets: an id with nothing to walk must still end.
  it("forget: a player with player_days rows and no held packets, and one with neither, each end with no forget row and no player_days row", async () => {
    const test = await sweepBench();
    await test.game.prepare("DELETE FROM packets WHERE player = ?").bind(playerA).run();
    await test.game.prepare("DELETE FROM player_days WHERE player = ?").bind(playerB).run();
    await test.game.prepare("DELETE FROM packets WHERE player = ?").bind(playerB).run();
    await forget(test, playerA);
    await forget(test, playerB);
    expect(await rows(test.game, "SELECT COUNT(*) AS n FROM forget")).toEqual([{ n: 2 }]);
    await stepUntilIdle(test);
    expect(await heldOf(test.game, playerA)).toEqual(nothing);
    expect(await heldOf(test.game, playerB)).toEqual(nothing);
  });

  // Catches a day called closed by the clock: its player_days row would go while packets can
  // still land on it.
  it("forget: a day is walked as closed only when days holds a later day; the newest day takes the ending path whatever the clock says", async () => {
    const test = await bench();
    at("2026-12-04T10:00:00Z");
    await send(test, packet("p-b-1", playerB));
    at("2026-12-05T10:00:00Z");
    await send(test, packet("p-a-1", playerA));
    await send(test, packet("p-b-2", playerB));
    at("2026-12-07T10:00:00Z");
    await forget(test, playerA);
    await step(test);
    await step(test);
    expect(await cursorOf(test.game)).toMatchObject({ state: "walking", days: ["2026-12-05"] });
    await step(test);
    expect(await cursorOf(test.game)).toMatchObject({
      state: "ending",
      day: "2026-12-05",
      reached: 4
    });
    expect(await heldOf(test.game, playerA)).toMatchObject({ packets: 0, days: 1, forget: 1 });
    await stepUntilIdle(test);
    expect(await heldOf(test.game, playerA)).toEqual(nothing);
  });

  // Catches a request refused for a player the 25-month delete left with `player_days` only.
  it("forget: a player whose players row the 25-month delete removed and who was active yesterday is taken and every packet removed", async () => {
    const test = await sweepBench();
    await test.game.prepare("DELETE FROM players WHERE player = ?").bind(playerA).run();
    at("2026-12-06T10:00:00Z");
    expect(await pick(forget(test, playerA), "body")).toEqual({ taken: true });
    expect(await heldOf(test.game, playerA)).toMatchObject({ forget: 1 });
    await stepUntilIdle(test);
    expect(await heldOf(test.game, playerA)).toEqual(nothing);
  });

  // Catches rows past their term that a retention backlog left: no packet points at them.
  it("forget: player_days rows of the id older than the 32 days are removed by the ending batch", async () => {
    const test = await sweepBench();
    await test.game
      .prepare(
        "INSERT INTO player_days (day, player, version, platform, country, sample) VALUES ('2026-10-20', ?, '1.0.3', 'android', 'UA', 1)"
      )
      .bind(playerA)
      .run();
    await forget(test, playerA);
    await stepUntilIdle(test);
    expect(await heldOf(test.game, playerA)).toEqual(nothing);
  });

  // Catches an id refused because it has neither row, in a game that holds its packets longer than
  // `player_days`.
  it("forget: with hotDays above 32 an id with packets and neither a players nor a player_days row is taken and its packets removed", async () => {
    const test = await bench({ retention: { hotDays: 60 } });
    at("2026-10-20T10:00:00Z");
    await send(test, packet("p-a-old", playerA));
    await test.game.prepare("DELETE FROM player_days").run();
    await test.game.prepare("DELETE FROM players").run();
    at("2026-12-05T10:00:00Z");
    await send(test, packet("p-b-1", playerB));
    expect(await pick(forget(test, playerA), "body")).toEqual({ taken: true });
    await stepUntilIdle(test);
    expect(await heldOf(test.game, playerA)).toEqual(nothing);
  });
});
