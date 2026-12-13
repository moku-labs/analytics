// The monotone day of ingest (delta spec A3, "The rule everything rests on"): a packet whose handler
// read the clock on day D and commits after the first packet of D+1 is stored on D+1, so a day of
// `days` that has a later day never gains a packet.
import { describe, expect, it } from "vitest";
import { holds, raceBefore } from "./forget-kit";
import { at, bench, packet, playerA, playerB, record, rows, send } from "./harness";

/** Player A on D (12-05) at 10:00, then A's packet read at 23:59:59 commits after B's of 00:00:01. */
async function midnightRace(late: ReturnType<typeof packet>) {
  const test = await bench();
  at("2026-12-05T10:00:00Z");
  await send(test, packet("p-a-1", playerA));
  let firstOfNextDay = 0;
  raceBefore(
    test,
    call => holds(call, "INSERT OR IGNORE INTO packets"),
    async () => {
      at("2026-12-06T00:00:01Z");
      const before = test.tally.written;
      await send(test, packet("p-b-1", playerB));
      firstOfNextDay = test.tally.written - before;
    }
  );
  at("2026-12-05T23:59:59Z");
  const before = test.tally.written;
  const answer = await send(test, late);
  return { test, answer, late: test.tally.written - before - firstOfNextDay, firstOfNextDay };
}

describe("ingest at midnight", { timeout: 30_000 }, () => {
  // Catches the handler's clock day used as the stored day: the late packet would land on a closed
  // day (12-05) after 12-06 began, inside no id range a deletion walks as the day's.
  it("ingest: a packet whose handler read the clock on day D and commits after the first packet of D+1 is stored on D+1, and the ingest rows of stage 2 are unchanged", async () => {
    const { test, answer, late, firstOfNextDay } = await midnightRace(packet("p-a-2", playerA));
    expect(answer.body).toMatchObject({ status: "accepted", day: "2026-12-05" });
    const stored = await rows<{ packet: string; day: string }>(
      test.game,
      "SELECT packet, day FROM packets ORDER BY id"
    );
    expect(stored).toEqual([
      { packet: "p-a-1", day: "2026-12-05" },
      { packet: "p-b-1", day: "2026-12-06" },
      { packet: "p-a-2", day: "2026-12-06" }
    ]);
    expect(await rows(test.game, "SELECT day, first_id FROM days ORDER BY day")).toEqual([
      { day: "2026-12-05", first_id: 1 },
      { day: "2026-12-06", first_id: 2 }
    ]);
    const days = await rows(
      test.game,
      "SELECT day FROM player_days WHERE player = ? ORDER BY day",
      playerA
    );
    expect(days).toEqual([{ day: "2026-12-05" }, { day: "2026-12-06" }]);
    // The rows of stage 2: a new player's first packet of a day 6 (the days row and the calendar
    // row too), a known player's first packet of the day 3 (its calendar day, 12-05, already has
    // its row); the player's own facts keep the handler's day.
    expect([firstOfNextDay, late]).toEqual([6, 3]);
    const player = await rows(test.game, "SELECT first_day FROM players WHERE player = ?", playerA);
    expect(player).toEqual([{ first_day: "2026-12-05" }]);
  });

  // Catches a flag update keyed by the handler's day: it would set `crashed` on 12-05 (or on no row)
  // while the packet sits on 12-06.
  it("ingest: a crashed packet in the midnight race sets the flag on the player_days row of the day it was stored on", async () => {
    const crashed = packet("p-a-2", playerA, {
      records: [record("session.end", { status: "crashed" })]
    });
    const { test } = await midnightRace(crashed);
    const flags = await rows(
      test.game,
      "SELECT day, crashed FROM player_days WHERE player = ? ORDER BY day",
      playerA
    );
    expect(flags).toEqual([
      { day: "2026-12-05", crashed: 0 },
      { day: "2026-12-06", crashed: 1 }
    ]);
  });
});
