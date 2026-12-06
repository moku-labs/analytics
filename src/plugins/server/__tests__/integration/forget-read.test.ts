// The read API around a deletion asked by a game (delta spec A3, A5): `players.get` and
// `players.export` of an id whose deletion runs, the admin `players.delete` beside the sweep, and
// the `deletes` member of `quality.summary`.
import { describe, expect, it } from "vitest";
import {
  forget,
  heldOf,
  holds,
  nothing,
  raceBefore,
  setCounter,
  stepUntilIdle,
  sweepBench
} from "./forget-kit";
import { at, bench, packet, playerA, playerB, project, rows, send } from "./harness";
import { readHttp } from "./read-bench";

const game = `/v1/read/projects/${project}`;

describe("forget: the read API", { timeout: 30_000 }, () => {
  // Catches a delete that needs the players row: after the request only the forget row is left.
  it("forget: admin players.delete of an id with a forget row and no players row removes its packets", async () => {
    const test = await sweepBench();
    await forget(test, playerA);
    expect(await heldOf(test.game, playerA)).toMatchObject({ players: 0, forget: 1, packets: 3 });
    const answer = await readHttp(test, "admin", `${game}/players/delete`, { id: playerA });
    expect(answer.status).toBe(200);
    expect(answer.body).toMatchObject({ deleted: { packets: 3, player: 0 }, more: false });
    expect(await heldOf(test.game, playerA)).toEqual({ ...nothing, forget: 1 });
  });

  // Catches a read that answers from a players row a late packet made again, while the deletion
  // the player asked for still runs.
  it("forget: after a late packet re-made the players row, players.get and players.export of an id with a forget row are still 404", async () => {
    const test = await sweepBench();
    await forget(test, playerA);
    at("2026-12-05T11:00:00Z");
    await send(test, packet("p-a-late", playerA));
    expect(await heldOf(test.game, playerA)).toMatchObject({ players: 1, forget: 1 });
    const got = await readHttp(test, "admin", `${game}/players/get`, { id: playerA });
    const exported = await readHttp(test, "admin", `${game}/players/export`, { id: playerA });
    expect([got.status, exported.status]).toEqual([404, 404]);
    const other = await readHttp(test, "admin", `${game}/players/get`, { id: playerB });
    expect(other.status).toBe(200);
  });

  // Catches a summary that leaves the deletions out, counts them over the range, or misses the
  // overdue ones.
  it("quality.summary: deletes carries pending, overdue, requests, rows and read", async () => {
    const test = await sweepBench();
    await forget(test, playerA);
    await test.game
      .prepare(
        "INSERT INTO forget (player, day, pass) VALUES ('Old0000000000000000000', '2026-11-28', 2), ('New0000000000000000000', '2026-11-29', 0)"
      )
      .run();
    await setCounter(test.game, "2026-12-05", "deletes.read", 4100);
    await setCounter(test.game, "2026-12-04", "deletes.rows", 999);
    const range = { from: "2026-12-01", to: "2026-12-05" };
    const answer = await readHttp(test, "read", `${game}/quality`, { range });
    expect(answer.status).toBe(200);
    expect((answer.body as { deletes: unknown }).deletes).toEqual({
      pending: 3,
      overdue: 1,
      requests: 1,
      rows: 4,
      read: 4100
    });
  });

  // Catches a last call bounded by the open day of its reads: a packet stored on a newer day in
  // between would stay with its player_days row.
  it("players.delete: a packet of the id stored on a newer day between the last call's reads and its batch leaves no packet and no player_days row", async () => {
    const test = await bench();
    at("2026-12-04T10:00:00Z");
    await send(test, packet("p-a-1", playerA));
    at("2026-12-05T10:00:00Z");
    await send(test, packet("p-b-1", playerB));
    at("2026-12-05T23:59:00Z");
    raceBefore(
      test,
      call => holds(call, "DELETE FROM players"),
      async () => {
        at("2026-12-06T00:01:00Z");
        await send(test, packet("p-b-2", playerB));
        await send(test, packet("p-a-2", playerA));
        at("2026-12-05T23:59:00Z");
      }
    );
    const answer = await readHttp(test, "admin", `${game}/players/delete`, { id: playerA });
    expect(answer.status).toBe(200);
    const held = await rows(
      test.game,
      "SELECT day FROM player_days WHERE player = ? UNION ALL SELECT day FROM packets WHERE player = ?",
      playerA,
      playerA
    );
    expect(held).toEqual([]);
  });

  // Catches an admin delete that deletes or rewrites the forget row, and one that leaves packets
  // older than `player_days` with nothing to finish them.
  it("players.delete: an id with a forget row keeps the row as it was, and with hotDays above 32 the last call leaves a forget row that the sweep finishes, the 40-day-old packet included", async () => {
    const kept = await sweepBench();
    await forget(kept, playerA);
    await kept.game.prepare("UPDATE forget SET pass = 2, day = '2026-12-01'").run();
    await readHttp(kept, "admin", `${game}/players/delete`, { id: playerA });
    expect(await rows(kept.game, "SELECT player, day, pass FROM forget")).toEqual([
      { player: playerA, day: "2026-12-01", pass: 2 }
    ]);
    const test = await bench({ retention: { hotDays: 60 } });
    at("2026-10-26T10:00:00Z");
    await send(test, packet("p-a-old", playerA));
    await test.game.prepare("DELETE FROM player_days").run();
    at("2026-12-05T10:00:00Z");
    await send(test, packet("p-a-1", playerA));
    await send(test, packet("p-b-1", playerB));
    const answer = await readHttp(test, "admin", `${game}/players/delete`, { id: playerA });
    expect(answer.body).toMatchObject({ deleted: { packets: 1 }, more: false });
    expect(await heldOf(test.game, playerA)).toEqual({ ...nothing, packets: 1, forget: 1 });
    await stepUntilIdle(test);
    expect(await heldOf(test.game, playerA)).toEqual(nothing);
  });
});
