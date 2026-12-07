import { describe, expect, it } from "vitest";
import { cutBySize } from "../../retention/api";
import { at, bench, rows } from "./harness";

function dayAfter(day: string, days: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}

/** Two packets a day for `days` days from `from`, with their `days` rows. */
async function seed(game: D1Database, from: string, days: number): Promise<void> {
  const statements: D1PreparedStatement[] = [];
  let id = 1;
  for (let index = 0; index < days; index += 1) {
    const day = dayAfter(from, index);
    statements.push(game.prepare("INSERT INTO days (day, first_id) VALUES (?, ?)").bind(day, id));
    for (const _ of [1, 2]) {
      statements.push(
        game
          .prepare(
            "INSERT INTO packets (id, packet, day, received_at, schema, version, build, platform, os, locale, country, player, install_week, sample, session, records, dropped, facts, steps, body) VALUES (?, ?, ?, 0, '1-0-0', '1.0.0', 1, 'web', '1', 'en', '', 'p', '2026-W40', 1, 's', 0, 0, '[]', '', '{}')"
          )
          .bind(id, `p-${id}`, day)
      );
      id += 1;
    }
  }
  await game.batch(statements);
}

async function oldestDay(game: D1Database): Promise<unknown> {
  const [row] = await rows<{ day: string | null }>(game, "SELECT MIN(day) AS day FROM packets");
  return row?.day;
}

describe("retention", () => {
  it("cutBySize keeps as many packets as maxBytes holds at the current bytes per packet", () => {
    expect(cutBySize(1_000_000, 1, 1000, 500_000)).toBe(501);
    expect(cutBySize(1_000_000, 1, 1000, 2_000_000)).toBe(1);
    expect(cutBySize(1_000_000, 1, 1000, 0)).toBe(1001);
  });

  it("the cut by term and the cut by size, never more than 3 days a run", async () => {
    const byTerm = await bench({ retention: { hotDays: 30 } });
    await seed(byTerm.game, "2026-10-31", 36);
    at("2026-12-05T03:23:00Z");
    const first = await byTerm.app.analytics.rollup.daily(byTerm.env);
    expect(first.games).toMatchObject([{ project: "mm7k2", packets: 6, note: "" }]);
    expect(await oldestDay(byTerm.game)).toBe("2026-11-03");
    await byTerm.app.analytics.rollup.daily(byTerm.env);
    expect(await oldestDay(byTerm.game)).toBe("2026-11-06");
    const third = await byTerm.app.analytics.rollup.daily(byTerm.env);
    expect(third.games[0]?.packets).toBe(0);
    expect(await oldestDay(byTerm.game)).toBe("2026-11-06");
    const runs = await rows(byTerm.game, "SELECT kind, rows FROM runs ORDER BY id");
    expect(runs).toEqual([
      { kind: "retention", rows: 6 },
      { kind: "retention", rows: 6 },
      { kind: "retention", rows: 0 }
    ]);
    const [raw] = await rows(byTerm.game, "SELECT raw FROM days WHERE day = '2026-12-05'");
    expect(raw).toEqual({ raw: "2026-11-06" });

    const bySize = await bench({ retention: { hotDays: 365, maxBytes: 1 } });
    await seed(bySize.game, "2026-10-31", 36);
    await bySize.app.analytics.rollup.daily(bySize.env);
    expect(await oldestDay(bySize.game)).toBe("2026-11-03");
    // Four nightly runs over two databases, each with the metric parts before retention: about
    // 3 s alone, more beside the flood test.
  }, 20_000);

  it("player_days of day 33 and a players row 14 months old go, one 12 months old stays", async () => {
    const test = await bench({ budget: 20 });
    const insertDay = test.game.prepare(
      "INSERT INTO player_days (day, player, version, platform, country, sample) VALUES (?, ?, '1.0.0', 'web', '', 1)"
    );
    const insertPlayer = test.game.prepare(
      "INSERT INTO players (player, first_day, first_week, version, platform, country, last_month) VALUES (?, '2025-01-01', '2025-W01', '1.0.0', 'web', '', ?)"
    );
    await test.game.batch([
      insertDay.bind("2026-11-02", "a"),
      insertDay.bind("2026-11-04", "a"),
      insertPlayer.bind("old-1", "2025-10"),
      insertPlayer.bind("old-2", "2025-09"),
      insertPlayer.bind("old-3", "2025-08"),
      insertPlayer.bind("kept", "2025-12")
    ]);
    at("2026-12-05T03:23:00Z");
    await test.app.analytics.rollup.daily(test.env);
    expect(await rows(test.game, "SELECT day FROM player_days")).toEqual([{ day: "2026-11-04" }]);
    // A tenth of the budget of 20: two players a night; the runs row says one is left.
    const players = await rows<{ player: string }>(test.game, "SELECT player FROM players");
    expect(players.map(({ player }) => player).toSorted()).toEqual(["kept", "old-3"]);
    const [run] = await rows<{ note: string }>(test.game, "SELECT note FROM runs");
    expect(JSON.parse(run?.note ?? "{}")).toMatchObject({ playersLeft: 1 });
    // The tenth is one for the day (delta spec C): the second night is the next day.
    at("2026-12-06T03:23:00Z");
    await test.app.analytics.rollup.daily(test.env);
    const left = await rows<{ player: string }>(test.game, "SELECT player FROM players");
    expect(left).toEqual([{ player: "kept" }]);
  });

  it("player_days go at most 3 days a night", async () => {
    const test = await bench();
    const insertDay = test.game.prepare(
      "INSERT INTO player_days (day, player, version, platform, country, sample) VALUES (?, 'a', '1.0.0', 'web', '', 1)"
    );
    await test.game.batch(
      ["2026-10-01", "2026-10-02", "2026-10-03", "2026-10-04", "2026-10-05"].map(day =>
        insertDay.bind(day)
      )
    );
    at("2026-12-05T03:23:00Z");
    await test.app.analytics.rollup.daily(test.env);
    expect(await rows(test.game, "SELECT day FROM player_days ORDER BY day")).toEqual([
      { day: "2026-10-04" },
      { day: "2026-10-05" }
    ]);
  });

  it("deletes quarantine and counters past hotDays and metrics past months", async () => {
    const test = await bench();
    await test.game.batch([
      test.game.prepare(
        "INSERT INTO quarantine (day, received_at, reason, detail, schema, version, build, platform, size, body) VALUES ('2026-11-01', 0, 'r', 'd', 's', 'v', 1, 'web', 1, 'b'), ('2026-11-20', 0, 'r', 'd', 's', 'v', 1, 'web', 1, 'b')"
      ),
      test.game.prepare(
        "INSERT INTO counters (day, name, value) VALUES ('2026-11-01', 'packets.duplicate', 1), ('2026-11-20', 'packets.duplicate', 1)"
      ),
      test.game.prepare(
        "INSERT INTO metrics (day, metric, version, platform, k1, k2, count, sum, sessions) VALUES ('2025-10-31', 'm', '', '', '', '', 1, 0, 1), ('2025-11-01', 'm', '', '', '', '', 1, 0, 1)"
      )
    ]);
    at("2026-12-05T03:23:00Z");
    await test.app.analytics.rollup.daily(test.env);
    expect(await rows(test.game, "SELECT day FROM quarantine")).toEqual([{ day: "2026-11-20" }]);
    expect(await rows(test.game, "SELECT day FROM counters")).toEqual([{ day: "2026-11-20" }]);
    expect(await rows(test.game, "SELECT day FROM metrics")).toEqual([{ day: "2025-11-01" }]);
  });
});
