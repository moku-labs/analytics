// `players.retention` (change 2026-12-30-honest-ends): the night files a return under the version,
// platform and country the player started with and reserves rows for it (S2), and the read gives a
// counted day N nobody returned on a row of 0 (S3). The tables are seeded directly.
import { describe, expect, it } from "vitest";
import type { MetricsQuery } from "../../read/types";
import { needsOf, readNight } from "../../rollup/night";
import type { Actor } from "../../types";
import { at, type Bench, bench, project } from "./harness";
import { hidden } from "./read-bench";
import { counted, single, table } from "./rollup-bench";

const reader: Actor = { id: "rita@example.com", role: "read" };
const yesterday = "2026-12-04";

/** Where a player is seen: version, platform, country. */
type Place = [version: string, platform: string, country: string];

/** A player of yesterday: the first day, where they started and where they came back. */
type Back = { player: string; firstDay: string; start: Place; now: Place };

/** Inserts the `players` row and the `player_days` row of 2026-12-04 of each player. */
async function seedBack(game: D1Database, players: Back[]): Promise<void> {
  await game.batch([
    game.prepare("INSERT INTO days (day, first_id) VALUES (?, 1)").bind(yesterday),
    ...players.flatMap(({ player, firstDay, start, now }) => [
      game
        .prepare(
          "INSERT INTO players (player, first_day, first_week, version, platform, country, last_month) VALUES (?, ?, '2026-W49', ?, ?, ?, '2026-12')"
        )
        .bind(player, firstDay, ...start),
      game
        .prepare(
          "INSERT INTO player_days (day, player, version, platform, country, sample) VALUES (?, ?, ?, ?, ?, 1)"
        )
        .bind(yesterday, player, ...now)
    ])
  ]);
}

describe("retention: filed by the start", { timeout: 30_000 }, () => {
  // Catches a return filed by the day it happened on: under a version, platform or country filter
  // the cohort (filed by the first day) and its returns would be other people.
  it("a player who started on 1.0.2 in one place and returned on 1.0.3 from another counts for the first, in metrics and metrics_detail", async () => {
    const test = await bench();
    await seedBack(test.game, [
      {
        player: "moved",
        firstDay: "2026-12-03",
        start: ["1.0.2", "android", "PL"],
        now: ["1.0.3", "web", "UA"]
      }
    ]);
    at("2026-12-05T03:23:00Z");
    await test.app.analytics.rollup.daily(test.env);
    const returned = "metric = 'players.retention'";
    expect(
      await table(
        test.game,
        `SELECT version, platform, k1, count, sessions FROM metrics WHERE ${returned}`
      )
    ).toEqual([["1.0.2", "android", "1", 1, 1]]);
    expect(
      await table(
        test.game,
        `SELECT version, platform, country, install_week, k1, count FROM metrics_detail WHERE ${returned}`
      )
    ).toEqual([["1.0.2", "android", "PL", "2026-W49", "1", 1]]);
    // The other cells keep the values of the day.
    expect(
      await table(
        test.game,
        "SELECT version, platform, country FROM metrics_detail WHERE metric = 'players.active'"
      )
    ).toEqual([["1.0.3", "web", "UA"]]);
  });

  // Catches a bound taken from the versions seen on the day: ten players back on one version make
  // eleven cells, over the 9 of the old bound, and a night would write rows it did not reserve. A
  // second player of one cell and one who is not back on a day N must not raise the count.
  it("needsOf covers a day whose returning players started on more versions than were seen that day", async () => {
    const test = await bench();
    const now: Place = ["2.0.0", "android", "UA"];
    const back = (player: string, version: string, firstDay = "2026-12-03"): Back => ({
      player,
      firstDay,
      start: [version, "android", "UA"],
      now
    });
    await seedBack(test.game, [
      ...Array.from({ length: 10 }, (_, index) => back(`p${index}`, `1.0.${index}`)),
      back("same-cell", "1.0.0"),
      back("day-five", "1.5.0", "2026-11-29")
    ]);
    await test.game
      .prepare(
        "INSERT INTO packets (id, packet, day, received_at, schema, version, build, platform, os, locale, country, player, install_week, sample, session, records, dropped, facts, steps, body) VALUES (1, 'p-1', ?, 0, '1-0-0', '2.0.0', 31, 'android', '1', 'en', 'UA', 'p0', '2026-W49', 1, 's', 0, 0, '[]', '', '{}')"
      )
      .bind(yesterday)
      .run();
    const night = await readNight(counted(test), yesterday);
    const needs = needsOf(night, 10_000);

    at("2026-12-05T03:23:00Z");
    await test.app.analytics.rollup.daily(test.env);
    const cells = Number(
      await single(
        test.game,
        "SELECT COUNT(*) FROM metrics WHERE metric IN ('players.active', 'players.new', 'players.crashed', 'players.payers', 'players.retention')"
      )
    );
    const returns = await single(
      test.game,
      "SELECT COUNT(*) FROM metrics WHERE metric = 'players.retention'"
    );
    expect(night.stats).toMatchObject({ groups: 1, players: 12, returns });
    expect(returns).toBe(10);
    expect(needs.folded).toBeGreaterThanOrEqual(cells);
  });
});

/** One `metrics_detail` cell: day, metric, version, install week, day N, players. */
type Cell = [string, string, string, string, string, number];

/** A cohort cell: the players new on a day. */
function fresh(day: string, week: string, players: number, version = "1.0.3"): Cell {
  return [day, "players.new", version, week, "", players];
}

/** A return cell: the players of a week back on day N. */
function back(day: string, week: string, dayN: string, players: number): Cell {
  return [day, "players.retention", "1.0.3", week, dayN, players];
}

/** Writes the detail cells and the `days` rows with the state of their detail. */
async function seedDetail(
  test: Bench,
  cells: Cell[],
  days: Record<string, "full" | "folded" | "none">
): Promise<void> {
  await test.game.batch([
    ...Object.entries(days).map(([day, detail], index) =>
      test.game
        .prepare("INSERT INTO days (day, first_id, detail) VALUES (?, ?, ?)")
        .bind(day, index + 1, detail)
    ),
    ...cells.map(([day, metric, version, week, dayN, players]) =>
      test.game
        .prepare(
          "INSERT INTO metrics_detail (day, metric, version, platform, country, install_week, k1, k2, count, sum, sessions) VALUES (?, ?, ?, 'android', 'UA', ?, ?, '', ?, 0, ?)"
        )
        .bind(day, metric, version, week, dayN, players, players)
    )
  ]);
}

/** The `players.retention` answer of the install week 2026-W48, or what `patch` asks for. */
async function answerFor(test: Bench, patch: Partial<MetricsQuery> = {}) {
  const answer = await test.app.analytics.read.metrics.query(test.env, reader, {
    project,
    metric: "players.retention",
    range: { from: "2026-11-23", to: "2026-11-29" },
    ...patch
  });
  if (!answer.ok) throw new Error(`refused ${answer.status}`);
  return answer.value;
}

/** The rows of `answerFor`. */
async function retentionOf(test: Bench, patch: Partial<MetricsQuery> = {}) {
  const { rows } = await answerFor(test, patch);
  return rows;
}

describe("retention: a week nobody returned from", { timeout: 30_000 }, () => {
  // Catches the week that vanishes from the page when nobody came back, and a 0 said a day early:
  // before the night of day 1 nobody has counted who returned.
  it("a cohort of 5 with no return has 0 on day 1 once that day is counted, and no row the day before", async () => {
    const test = await bench();
    await seedDetail(test, [fresh("2026-11-23", "2026-W48", 5)], { "2026-11-23": "full" });
    expect(await retentionOf(test)).toEqual([]);

    await seedDetail(test, [], { "2026-11-24": "full" });
    expect(await retentionOf(test)).toEqual([
      {
        day: "2026-11-23",
        installWeek: "2026-W48",
        dayN: "1",
        cohort: 5,
        returned: 0,
        sessions: 0,
        // oxlint-disable-next-line unicorn/no-null -- a retention row has no player value
        players: null,
        playersWhy: "filter"
      }
    ]);
  });

  // Catches a 0 said of a day whose detail was never written or has no install week (nobody knows
  // who returned), and a day no packet came on (12-07, no `days` row) taken for a missed one.
  it("a day N that was missed or folded has no row; one with no packet has 0", async () => {
    const test = await bench();
    await seedDetail(test, [fresh("2026-11-23", "2026-W48", 5)], {
      "2026-11-23": "full",
      "2026-11-24": "none",
      "2026-11-26": "folded",
      "2026-11-30": "full",
      "2026-12-08": "full"
    });
    const found = await retentionOf(test);
    expect(found.map(row => [row.dayN, row.returned])).toEqual([
      ["7", 0],
      ["14", 0]
    ]);
  });

  // Catches a 0 that tells a small cohort exists with its value beside it, and a debug cohort whose
  // testers read nothing.
  it("a hidden cohort gives hidden zeros, a debug cohort of 2 gives 0 with debug: true", async () => {
    const test = await bench();
    await seedDetail(
      test,
      [fresh("2026-11-23", "2026-W48", 4), fresh("2026-11-30", "2026-W49", 2, "0.1.0-dev")],
      { "2026-11-23": "full", "2026-11-24": "full", "2026-11-30": "full", "2026-12-01": "full" }
    );
    const found = await retentionOf(test, { range: { from: "2026-11-23", to: "2026-12-01" } });
    const ofDay1 = found.filter(row => row.dayN === "1");
    expect(ofDay1).toMatchObject([
      { installWeek: "2026-W48", cohort: hidden, returned: hidden, sessions: hidden },
      { installWeek: "2026-W49", cohort: 2, returned: 0, sessions: 0, debug: true }
    ]);
    expect(ofDay1[0]).not.toHaveProperty("debug");
  });

  // Catches day 14 sorted before day 3 as text, zeros put after the rows with a return, a return
  // lost because its week has no cohort or its day N is not over for the whole cohort (14 ends on
  // 12-13), and the days of the cohort taken without the filters (12-04 was missed: day 7 of the
  // players of Monday to Sunday runs over it, day 7 of those of 1.0.4, all of Sunday, does not).
  it("rows are by week, then N as a number; a return always has its row; first and last are of the filtered cohort", async () => {
    const test = await bench();
    await seedDetail(
      test,
      [
        back("2026-11-20", "2026-W47", "3", 6),
        fresh("2026-11-23", "2026-W48", 9),
        fresh("2026-11-29", "2026-W48", 5, "1.0.4"),
        back("2026-11-26", "2026-W48", "3", 7),
        back("2026-12-07", "2026-W48", "14", 6)
      ],
      { "2026-11-20": "full", "2026-12-04": "none", "2026-12-12": "full" }
    );
    const range = { from: "2026-11-16", to: "2026-11-29" };
    const found = async (patch: Partial<MetricsQuery> = {}) => {
      const rows = await retentionOf(test, { range, ...patch });
      return rows.map(row => [row.installWeek, row.dayN, row.cohort, row.returned]);
    };
    expect(await found()).toEqual([
      ["2026-W47", "3", 0, 6],
      ["2026-W48", "1", 14, 0],
      ["2026-W48", "3", 14, 7],
      ["2026-W48", "14", 14, 6]
    ]);
    expect(await found({ filters: { version: "1.0.4" } })).toEqual([
      ["2026-W48", "1", 5, 0],
      ["2026-W48", "3", 5, 0],
      ["2026-W48", "7", 5, 0]
    ]);
  });

  // Catches a 0 that speaks for the one player of Monday while the 20 of Sunday are not counted yet,
  // or never will be: Sunday + N missed, or a day between the two folded.
  it("1 player on Monday and 20 on Sunday: a 0 only once every day from Monday + N to Sunday + N is counted", async () => {
    const cohort = [fresh("2026-11-23", "2026-W48", 1), fresh("2026-11-29", "2026-W48", 20)];
    const daysN = async (days: Record<string, "full" | "folded" | "none">) => {
      const test = await bench();
      await seedDetail(test, cohort, days);
      const found = await retentionOf(test);
      return found.map(row => [row.dayN, row.returned]);
    };
    // 11-30 is Monday + 7 and Sunday + 1; 12-06 is Sunday + 7.
    expect(await daysN({ "2026-11-30": "full" })).toEqual([["1", 0]]);
    const all = [
      ["1", 0],
      ["3", 0],
      ["7", 0]
    ];
    expect(await daysN({ "2026-11-30": "full", "2026-12-06": "full" })).toEqual(all);
    expect(await daysN({ "2026-12-06": "none", "2026-12-08": "full" })).toEqual(all.slice(0, 2));
    expect(await daysN({ "2026-12-04": "folded", "2026-12-08": "full" })).toEqual(all.slice(0, 2));
  });

  // Catches a hole in the returns the answer keeps quiet about because it lies after the range, one
  // named past the last day a player of the range can return on, a folded day called missed, and the
  // days after the range named by a metric that has nothing there. Also the list of days read without
  // its last day (every such day since an old week), or cut 30 days after a range that ends mid-week
  // while the players of that week's Sunday can still return.
  it("detail.missing names a missed night up to 30 days after the Sunday of the last week, for players.retention alone", async () => {
    const test = await bench();
    await seedDetail(test, [fresh("2026-11-23", "2026-W48", 5)], {
      "2026-11-25": "none",
      "2026-12-01": "none",
      "2026-12-02": "folded",
      "2026-12-29": "none",
      "2026-12-30": "none",
      "2026-12-31": "full"
    });
    const { detail } = await answerFor(test);
    expect(detail).toEqual({
      through: "2026-12-31",
      folded: [],
      missing: ["2026-11-25", "2026-12-01", "2026-12-29"]
    });
    const midWeek = await answerFor(test, { range: { from: "2026-11-23", to: "2026-11-25" } });
    expect(midWeek.detail.missing).toEqual(["2026-11-25", "2026-12-01", "2026-12-29"]);
    const active = await answerFor(test, { metric: "players.active" });
    expect(active.detail.missing).toEqual(["2026-11-25"]);
  });
});
