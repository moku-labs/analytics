// The sweep under interleaving (delta spec A3): packets that land between a step's reads and its
// batch, requests taken while a pass runs, two walkers on one cursor value, midnight, and the
// put-back of an id whose packet landed on a day the pass did not walk. The interleaving is made by
// a game binding that runs other work right before a chosen batch (`raceBefore`).
import { describe, expect, it } from "vitest";
import type { StepOutcome } from "../../forget/step";
import {
  copyPacket,
  counterOf,
  cursorOf,
  forget,
  heldOf,
  holds,
  nothing,
  pick,
  raceBefore,
  step,
  stepUntilIdle,
  sweepBench
} from "./forget-kit";
import { at, type Bench, bench, packet, playerA, playerB, playerC, rows, send } from "./harness";

/** Steps until the cursor is in `state`. */
async function stepTo(test: Bench, state: string): Promise<void> {
  for (let index = 0; index < 20; index += 1) {
    const cursor = await cursorOf(test.game);
    if (cursor?.state === state) return;
    await step(test);
  }
  throw new Error(`never ${state}`);
}

/** A's only day is the open day 12-05; the pass of A is walked and waits in `ending`. */
async function endingOnOpenDay(): Promise<Bench> {
  const test = await bench();
  at("2026-12-04T10:00:00Z");
  await send(test, packet("p-b-1", playerB));
  at("2026-12-05T10:00:00Z");
  await send(test, packet("p-a-1", playerA));
  await send(test, packet("p-b-2", playerB));
  at("2026-12-05T10:05:00Z");
  await forget(test, playerA);
  await stepTo(test, "ending");
  return test;
}

/** Whether an id breaks the rule of A3 now: a forget row gone while a player_days row is left, or a packet on a day without its player_days row. */
async function breaksRule(test: Bench, player: string, inPass: boolean): Promise<string[]> {
  const broken: string[] = [];
  const held = await heldOf(test.game, player);
  if (held.forget === 0 && held.days > 0) broken.push("forget row gone, player_days left");
  if (inPass) {
    const orphans = await rows(
      test.game,
      "SELECT p.id FROM packets p WHERE p.player = ? AND NOT EXISTS (SELECT 1 FROM player_days d WHERE d.day = p.day AND d.player = p.player)",
      player
    );
    if (orphans.length > 0) broken.push("packet without its player_days row");
  }
  return broken;
}

describe("forget: interleaving", { timeout: 30_000 }, () => {
  // Catches a deleting statement without the cursor gate: the stale walker would delete again and
  // count its rows twice.
  it("forget: of two walkers that read the same cursor value one deletes and the other deletes nothing and stops, and each row is counted once", async () => {
    const test = await sweepBench();
    await forget(test, playerA);
    await stepTo(test, "walking");
    const before = await counterOf(test.game, "2026-12-05", "deletes.rows");
    let winner: StepOutcome | undefined;
    raceBefore(
      test,
      call => holds(call, "UPDATE cursors SET value"),
      async () => {
        winner = await step(test);
      }
    );
    const loser = await step(test);
    expect(winner).toMatchObject({ kind: "work", packets: 1 });
    expect(loser).toMatchObject({ kind: "lost", deleted: 0, packets: 0, written: 0 });
    expect(await counterOf(test.game, "2026-12-05", "deletes.rows")).toBe(
      before + (winner?.written ?? 0)
    );
  });

  // Catches a request that joins the running pass after its ids were fixed (its days were not
  // listed) or that is lost when the pass ends.
  it("forget: a request taken while a pass runs is served by the next pass, and its earlier packets are removed", async () => {
    const test = await sweepBench();
    await forget(test, playerA);
    await stepTo(test, "walking");
    await forget(test, playerB);
    const pass = await rows(test.game, "SELECT player, pass FROM forget ORDER BY player");
    expect(pass).toEqual([
      { player: playerA, pass: 1 },
      { player: playerB, pass: 0 }
    ]);
    await stepTo(test, "idle");
    expect(await cursorOf(test.game)).toMatchObject({ n: 1 });
    expect(await heldOf(test.game, playerB)).toMatchObject({ packets: 3, forget: 1 });
    await stepUntilIdle(test);
    expect(await cursorOf(test.game)).toMatchObject({ n: 2, state: "idle" });
    expect(await heldOf(test.game, playerA)).toEqual(nothing);
    expect(await heldOf(test.game, playerB)).toEqual(nothing);
  });

  // Catches a listing that takes ids of `pass = 0` (taken after the begin): their days would be
  // listed for a pass whose ending never takes them, or the other way round.
  it("forget: a request taken between the begin of a pass and its first step stays waiting and loses no packet", async () => {
    const test = await sweepBench();
    await forget(test, playerA);
    await step(test);
    await forget(test, playerB);
    await stepTo(test, "idle");
    const waiting = await rows(test.game, "SELECT pass FROM forget WHERE player = ?", playerB);
    expect(waiting).toEqual([{ pass: 0 }]);
    expect(await heldOf(test.game, playerB)).toMatchObject({ packets: 3, days: 3 });
    await stepUntilIdle(test);
    expect(await heldOf(test.game, playerB)).toEqual(nothing);
  });

  // Catches an ending batch bounded by the MAX(id) of the walk, or one keyed by the clock's day.
  it("forget: packets of the id that landed on the last walked day after the last walking step are removed by the ending batch also when midnight has passed since, and the forget row goes only then", async () => {
    const test = await endingOnOpenDay();
    at("2026-12-05T23:00:00Z");
    await send(test, packet("p-a-late", playerA));
    at("2026-12-06T00:10:00Z");
    await send(test, packet("p-c-1", playerC));
    expect(await heldOf(test.game, playerA)).toMatchObject({ packets: 1, days: 1, forget: 1 });
    await step(test);
    expect(await heldOf(test.game, playerA)).toEqual(nothing);
    expect(await cursorOf(test.game)).toMatchObject({ state: "idle" });
  });

  // Catches an ending batch with no bound on the tail it deletes: it could read a whole day.
  it("forget: an ending step that finds more than 50 000 packet ids after reached goes back to walking and deletes nothing", async () => {
    const test = await endingOnOpenDay();
    const cursor = await cursorOf(test.game);
    await copyPacket(test.game, 1, {
      id: (cursor?.reached ?? 0) + 60_000,
      packet: "p-far",
      player: playerB,
      day: "2026-12-05"
    });
    const back = await step(test);
    expect(back).toMatchObject({ kind: "work", deleted: 0 });
    expect(await cursorOf(test.game)).toMatchObject({ state: "walking", day: "2026-12-05" });
    expect(await heldOf(test.game, playerA)).toMatchObject({ days: 1, forget: 1 });
    await stepUntilIdle(test);
    expect(await heldOf(test.game, playerA)).toEqual(nothing);
  });

  // Catches an ending slice whose statements are not gated: the stale walker would run it again.
  it("forget: of two walkers on the same ending slice one deletes and the other stops", async () => {
    const test = await endingOnOpenDay();
    let winner: StepOutcome | undefined;
    raceBefore(
      test,
      call => holds(call, "UPDATE cursors SET value"),
      async () => {
        winner = await step(test);
      }
    );
    const loser = await step(test);
    expect(winner).toMatchObject({ kind: "work" });
    expect(winner?.deleted).toBeGreaterThan(0);
    expect(loser).toMatchObject({ kind: "lost", deleted: 0 });
    expect(await heldOf(test.game, playerA)).toEqual(nothing);
  });

  // Catches a forget row deleted for an id the listing never saw: its packets would stay.
  it("forget: an id taken between the begin batch and the listing has every packet removed before its forget row goes", async () => {
    const test = await sweepBench();
    await forget(test, playerA);
    await step(test);
    await forget(test, playerB);
    await stepUntilIdle(test, async () => {
      const held = await heldOf(test.game, playerB);
      if (held.forget === 0) expect(held).toEqual(nothing);
    });
    expect(await heldOf(test.game, playerB)).toEqual(nothing);
  });

  // Catches a walk of the open day bounded by a MAX(id) read before a packet landed, with nothing
  // after it to catch the packet.
  it("forget: a packet of the id accepted after the step read MAX(id) and before its batch is removed, or the forget row stays for the next pass", async () => {
    const test = await bench();
    at("2026-12-05T10:00:00Z");
    await send(test, packet("p-a-1", playerA));
    await send(test, packet("p-b-1", playerB));
    await forget(test, playerA);
    await stepTo(test, "walking");
    raceBefore(
      test,
      call => holds(call, "DELETE FROM packets"),
      () => send(test, packet("p-a-race", playerA))
    );
    await step(test);
    expect(await heldOf(test.game, playerA)).toMatchObject({ packets: 1, forget: 1 });
    await stepUntilIdle(test);
    expect(await heldOf(test.game, playerA)).toEqual(nothing);
  });

  // Catches the rule of A3 broken in between: a forget row deleted while a player_days row of its
  // id is left, or a packet left on a day whose player_days row is gone.
  it("forget: after every step of a pass with packets landing between steps, no forget row is gone while a player_days row of its id exists, and no packet of a pass id exists on a day without its player_days row", async () => {
    const test = await sweepBench();
    await forget(test, playerA);
    const times = ["2026-12-05T12:00:00Z", "2026-12-05T23:59:00Z", "2026-12-06T00:01:00Z"];
    let index = 0;
    const broken: string[] = [];
    await stepUntilIdle(test, async () => {
      broken.push(...(await breaksRule(test, playerA, true)));
      const time = times[index];
      index += 1;
      if (time === undefined) return;
      at(time);
      await send(test, packet(`p-b-x${index}`, playerB));
      await send(test, packet(`p-a-x${index}`, playerA));
    });
    expect(broken).toEqual([]);
    // A packet of 12-06 put the row back; the next pass, an hour on, finishes it.
    at("2026-12-06T02:00:00Z");
    await stepUntilIdle(test, async () => {
      broken.push(...(await breaksRule(test, playerA, true)));
    });
    expect(broken).toEqual([]);
    expect(await heldOf(test.game, playerA)).toEqual(nothing);
  });

  // Catches `keptDays` without the day after the clock's day: a packet stored one day ahead of the
  // clock of the step (a handler's clock ahead, midnight) would stay with its player_days row.
  it("forget: an id with a packet on the day after the clock's day is removed in full", async () => {
    const test = await bench();
    at("2026-12-05T10:00:00Z");
    await send(test, packet("p-a-1", playerA));
    await send(test, packet("p-b-1", playerB));
    at("2026-12-06T00:00:01Z");
    await send(test, packet("p-a-2", playerA));
    at("2026-12-05T23:59:59Z");
    await forget(test, playerA);
    await stepUntilIdle(test);
    expect(await heldOf(test.game, playerA)).toEqual(nothing);
    expect(await heldOf(test.game, playerB)).toMatchObject({ packets: 1, days: 1 });
  });

  // Catches a put-back id that waits for a new request that may never come.
  it("forget: a put-back id with no new request is finished by a pass an hour after the last one", async () => {
    const test = await endingOnOpenDay();
    at("2026-12-06T00:10:00Z");
    await send(test, packet("p-b-3", playerB));
    await send(test, packet("p-a-next", playerA));
    await step(test);
    expect(await rows(test.game, "SELECT pass FROM forget")).toEqual([{ pass: 2 }]);
    const cursor = await cursorOf(test.game);
    const ended = cursor?.ended ?? 0;
    at(new Date(ended + 59 * 60_000).toISOString());
    expect(await pick(step(test), "kind")).toBe("idle");
    at(new Date(ended + 60 * 60_000).toISOString());
    await stepUntilIdle(test);
    expect(await heldOf(test.game, playerA)).toEqual(nothing);
  });

  // Catches put-back ids that begin a pass every 5 minutes (a public key could keep them busy), or
  // that a new request leaves behind.
  it("forget: a pass of only put-back ids does not begin within an hour of the last pass, and a new request begins one at once and takes them along", async () => {
    const test = await endingOnOpenDay();
    at("2026-12-06T00:10:00Z");
    await send(test, packet("p-b-3", playerB));
    await send(test, packet("p-a-next", playerA));
    await step(test);
    at("2026-12-06T00:20:00Z");
    expect(await pick(step(test), "kind")).toBe("idle");
    await forget(test, playerB);
    expect(await pick(step(test), "kind")).toBe("work");
    const passes = await rows(test.game, "SELECT player, pass FROM forget ORDER BY player");
    expect(passes).toEqual([
      { player: playerA, pass: 1 },
      { player: playerB, pass: 1 }
    ]);
    await stepUntilIdle(test);
    expect(await heldOf(test.game, playerA)).toEqual(nothing);
    expect(await heldOf(test.game, playerB)).toEqual(nothing);
  });

  // Catches a late packet of the walked open day that stays, and one of an unwalked day whose
  // forget row is deleted anyway.
  it("forget: a packet of the id that lands on the same day during the pass is removed by the ending batch, and one on a day the pass did not walk puts the forget row back to waiting for the next pass", async () => {
    const same = await endingOnOpenDay();
    at("2026-12-05T11:00:00Z");
    await send(same, packet("p-a-same", playerA));
    await step(same);
    expect(await heldOf(same.game, playerA)).toEqual(nothing);
    const other = await endingOnOpenDay();
    at("2026-12-06T00:10:00Z");
    await send(other, packet("p-b-3", playerB));
    await send(other, packet("p-a-next", playerA));
    await step(other);
    expect(await heldOf(other.game, playerA)).toEqual({
      ...nothing,
      packets: 1,
      days: 1,
      forget: 1
    });
    expect(await rows(other.game, "SELECT pass FROM forget")).toEqual([{ pass: 2 }]);
  });
});
