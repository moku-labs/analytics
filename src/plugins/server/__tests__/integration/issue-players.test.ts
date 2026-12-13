import { describe, expect, it } from "vitest";
import type { Packet } from "../../../../protocol";
import { errorRecord } from "./errors-kit";
import { at, bench, packet, playerA, playerB, record, rows, rowsOf, send } from "./harness";

const start = record("session.start", { firstScreenMs: 2100, clock: "server" }, 0);
const stack = ["f (https://g.test/a.js:1:1)"];

/** A packet of one player with one error record per message. */
function withErrors(id: string, player: string, messages: string[]): Packet {
  return {
    ...packet(id, player),
    records: [start, ...messages.map(message => errorRecord("TypeError", message, stack))]
  };
}

describe("issue players", () => {
  // Catches a packet of invented errors that writes a row per error (N29), and a repeat that
  // writes its pairs again.
  it("issue players: the fourth error of a packet writes no pair", async () => {
    const test = await bench();
    at("2026-12-05T10:00:00Z");
    await send(test, packet("p-0", playerB));
    const sent = withErrors("p-1", playerA, ["a", "b", "c", "d"]);
    const written = await rowsOf(test, () => send(test, sent));
    // On a day that has a packet, a new player's first packet writes 5 (spec 04, its calendar row
    // included); the first 3 errors 1 each.
    expect(written).toBe(5 + 3);
    const pairs = await rows<{ raw: string; player: string; month: string }>(
      test.game,
      "SELECT raw, player, month FROM issue_players"
    );
    expect(pairs).toHaveLength(3);
    expect(pairs.every(pair => pair.player === playerA && pair.month === "2026-12")).toBe(true);
    const [stored] = await rows<{ errors: string }>(
      test.game,
      "SELECT errors FROM packets WHERE packet = 'p-1'"
    );
    const raws: string[] = JSON.parse(stored?.errors ?? "[]").map(
      (entry: { raw: string }) => entry.raw
    );
    expect(raws).toHaveLength(4);
    expect(pairs.map(pair => pair.raw).toSorted()).toEqual(raws.slice(0, 3).toSorted());

    expect(await rowsOf(test, () => send(test, sent))).toBe(0);
  });

  // Catches a cap that is never read (a popular error grows its pairs without end), a cap that
  // still costs a row, and a count past 1 000.
  it("issue players: after an hourly run at 1 000 pairs, the next pair is not written and issues.players is 1 000", async () => {
    const test = await bench();
    at("2026-12-05T10:00:00Z");
    await send(test, withErrors("p-1", playerA, ["a"]));
    const [pair] = await rows<{ raw: string }>(test.game, "SELECT raw FROM issue_players");
    const raw = pair?.raw ?? "";
    await test.game
      .prepare(
        "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 999) INSERT INTO issue_players (raw, player, month) SELECT ?, 'seeded-' || i, '2026-12' FROM n"
      )
      .bind(raw)
      .run();
    await test.app.analytics.rollup.hourly(test.env);
    expect(await rows(test.game, "SELECT players FROM issue_raw")).toEqual([{ players: 1000 }]);
    expect(await rows(test.game, "SELECT players FROM issues")).toEqual([{ players: 1000 }]);

    // A new player's first packet writes its 5 rows and no pair.
    expect(await rowsOf(test, () => send(test, withErrors("p-2", playerB, ["a"])))).toBe(5);
    expect(
      await rows(test.game, "SELECT COUNT(*) AS n FROM issue_players WHERE player = ?", playerB)
    ).toEqual([{ n: 0 }]);
    await test.app.analytics.rollup.hourly(test.env);
    expect(await rows(test.game, "SELECT players, sessions FROM issues")).toEqual([
      { players: 1000, sessions: 2 }
    ]);
    // Two hourly runs and two ingests over a local D1, beside the other integration files.
  }, 20_000);

  // Catches pairs kept forever ("players in the last 13 months") and a nightly run that deletes
  // the pairs of a raw fingerprint that is still in use.
  it("issue players: a pair 14 months old is deleted by the nightly run", async () => {
    const test = await bench({ budget: 1000 });
    const pair = test.game.prepare(
      "INSERT INTO issue_players (raw, player, month) VALUES (?, ?, ?)"
    );
    const raw = test.game.prepare(
      "INSERT INTO issue_raw (raw, build, platform, type, message, frames, first_day, last_day) VALUES (?, 31, 'web', 'TypeError', 'm', '[]', ?, ?)"
    );
    await test.game.batch([
      raw.bind("live", "2025-09-01", "2026-12-01"),
      raw.bind("gone", "2025-09-01", "2025-10-20"),
      pair.bind("live", "old", "2025-10"),
      pair.bind("live", "kept", "2025-12"),
      pair.bind("gone", "kept", "2025-12")
    ]);
    at("2026-12-05T03:23:00Z");
    await test.app.analytics.rollup.daily(test.env);
    expect(await rows(test.game, "SELECT raw, player FROM issue_players ORDER BY raw")).toEqual([
      { raw: "live", player: "kept" }
    ]);
    expect(await rows(test.game, "SELECT raw FROM issue_raw")).toEqual([{ raw: "live" }]);
  });

  // Catches a nightly delete that takes more than a tenth of the budget (N27) from ingest.
  it("the nightly deletes of issue rows stay within a tenth of the budget", async () => {
    const test = await bench({ budget: 30 });
    const pair = test.game.prepare(
      "INSERT INTO issue_players (raw, player, month) VALUES ('r', ?, '2025-01')"
    );
    await test.game.batch(Array.from({ length: 5 }, (_, index) => pair.bind(`p-${index}`)));
    at("2026-12-05T03:23:00Z");
    await test.app.analytics.rollup.daily(test.env);
    expect(await rows(test.game, "SELECT COUNT(*) AS n FROM issue_players")).toEqual([{ n: 2 }]);
  });
});
