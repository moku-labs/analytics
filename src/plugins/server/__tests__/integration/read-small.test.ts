/* oxlint-disable unicorn/no-null -- `players: null` and a hidden `value: null` are the wire values under test */
// The under-5 rule over stored cells (delta P1, R1, R2): rows of debug builds (`-dev` versions)
// shown with `debug: true`, mixed rows hidden as before, the values that keep the rule whatever
// the version, and the `sessions` of a row that sums cells over a key. The metric tables are
// seeded directly; the clock reads 2026-12-05T10:00Z, so 2026-12-03 and 2026-12-04 are completed.
import { describe, expect, it } from "vitest";
import type { Actor } from "../../types";
import { at, type Bench, bench, project } from "./harness";
import { hidden } from "./read-bench";

const reader: Actor = { id: "rita@example.com", role: "read" };

/** A completed day whose cells are all of debug builds. */
const debugDay = "2026-12-03";
/** A completed day whose cells mix a debug build and a release. */
const mixedDay = "2026-12-04";

const dev = "0.1.0-dev";
const release = "0.1.0";

/** One `metrics` row: metric, version, platform, k1, k2, count, sum, sessions. */
type Cell = [string, string, string, string, string, number, number, number];

/** One `metrics_detail` row: a cell with its country and install week. */
type DetailCell = { cell: Cell; country: string; week: string };

/** What a test writes into the game database. */
type Seed = {
  cells?: Record<string, Cell[]>;
  detail?: Record<string, DetailCell[]>;
  /** `metric_players` rows of a day: metric, version, platform, k1, k2, players, behind. */
  players?: Record<string, [string, string, string, string, string, number, number][]>;
  /** `player_days` rows of a day: player, version. */
  playerDays?: Record<string, [string, string][]>;
  /** `funnel_steps` rows: week, track, step, players, behind. */
  funnel?: [string, string, string, number, number][];
};

/** A row to insert: its values in the order of the table's columns. */
type Values = readonly (string | number)[];

/** The rows of a seed table by day, each with the day first. */
function byDay<T>(rows: Record<string, T[]> | undefined, valuesOf: (row: T) => Values): Values[] {
  return Object.entries(rows ?? {}).flatMap(([day, list]) =>
    list.map(row => [day, ...valuesOf(row)])
  );
}

/** The insert statements of one table. */
function inserts(game: D1Database, table: string, columns: string, rows: Values[]) {
  const marks = columns.split(",").map(() => "?");
  const sql = `INSERT INTO ${table} (${columns}) VALUES (${marks.join(", ")})`;
  return rows.map(row => game.prepare(sql).bind(...row));
}

/** Writes the seed and a counted `days` row for every day it names. */
async function seed(test: Bench, data: Seed): Promise<void> {
  const game = test.game;
  const tables = [data.cells, data.detail, data.players, data.playerDays];
  const days = [...new Set(tables.flatMap(rows => Object.keys(rows ?? {})))].toSorted();
  await game.batch([
    ...inserts(
      game,
      "days",
      "day, first_id, detail, players, dist",
      days.map((day, index) => [day, index + 1, "full", "full", "full"])
    ),
    ...inserts(
      game,
      "metrics",
      "day, metric, version, platform, k1, k2, count, sum, sessions",
      byDay(data.cells, cell => cell)
    ),
    ...inserts(
      game,
      "metrics_detail",
      "day, metric, version, platform, k1, k2, count, sum, sessions, country, install_week",
      byDay(data.detail, ({ cell, country, week }) => [...cell, country, week])
    ),
    ...inserts(
      game,
      "metric_players",
      "day, metric, version, platform, k1, k2, players, behind",
      byDay(data.players, row => row)
    ),
    ...inserts(
      game,
      "player_days",
      "day, player, version, platform, country, sample",
      byDay(data.playerDays, ([player, version]) => [
        player.padEnd(22, "x"),
        version,
        "android",
        "UA",
        1
      ])
    ),
    ...inserts(game, "funnel_steps", "week, track, step, players, behind", data.funnel ?? [])
  ]);
}

/** The value of a read that must succeed. */
function answerOf<T>(result: { ok: true; value: T } | { ok: false; status: number }): T {
  if (!result.ok) throw new Error(`refused ${result.status}`);
  return result.value;
}

/** The health cells of one day: 2 ended sessions, 2 active players, 2 loads, 2 lengths. */
function healthCells(version: string): Cell[] {
  return [
    ["sessions.status", version, "android", "exited", "", 2, 0, 2],
    ["sessions.byDevice", version, "android", "exited", "SM-A1", 2, 0, 2],
    ["players.active", version, "android", "", "", 2, 0, 2],
    ["sessions.loadDevice", version, "android", "SM-A1", "4", 2, 4000, 2],
    ["sessions.fps", version, "android", "", "", 2, 100, 2],
    ["dist.load", version, "android", "22", "", 2, 0, 2],
    ["dist.length", version, "android", "14", "", 2, 0, 2],
    ["sessions.count", version, "android", "", "", 2, 0, 2],
    ["economy.spend", version, "android", "gold", "shop", 2, 20, 2],
    ["economy.spend", version, "android", "gems", "shop", 1, 5, 1]
  ];
}

/** One more cell of each kind from a release, so the mixed day is not a debug day. */
function releaseCells(): Cell[] {
  return [
    ["sessions.status", release, "ios", "exited", "", 1, 0, 1],
    ["sessions.byDevice", release, "ios", "exited", "SM-A1", 1, 0, 1],
    ["players.active", release, "ios", "", "", 1, 0, 1],
    ["dist.load", release, "ios", "22", "", 1, 0, 1],
    ["sessions.count", release, "ios", "", "", 1, 0, 1],
    ["economy.spend", release, "ios", "gold", "shop", 1, 10, 1]
  ];
}

describe("the under-5 rule over stored cells", { timeout: 30_000 }, () => {
  // Catches a debug row still hidden (the console's testers see nothing), a debug row without its
  // `debug` mark, a mixed row shown because one of its cells is a debug build, and the player value
  // of a debug row left under "few". One bench, two days, each read answers both.
  it("debug rows are shown with debug: true, mixed rows are hidden as before", async () => {
    const test = await bench();
    await seed(test, {
      cells: {
        [debugDay]: healthCells(dev),
        [mixedDay]: [...healthCells(dev), ...releaseCells()]
      },
      players: {
        [debugDay]: [
          ["economy.spend", "*", "*", "gold", "shop", 2, 2],
          ["sessions.count", "*", "*", "", "", 2, 2]
        ],
        [mixedDay]: [
          ["economy.spend", "*", "*", "gold", "shop", 3, 3],
          ["sessions.count", "*", "*", "", "", 3, 3]
        ]
      },
      detail: {
        [debugDay]: [
          {
            cell: ["players.new", dev, "android", "", "", 2, 0, 2],
            country: "UA",
            week: "2026-W48"
          },
          {
            cell: ["players.retention", dev, "android", "1", "", 1, 0, 1],
            country: "UA",
            week: "2026-W48"
          },
          {
            cell: ["players.new", dev, "android", "", "", 2, 0, 2],
            country: "UA",
            week: "2026-W49"
          },
          {
            cell: ["players.retention", dev, "android", "1", "", 1, 0, 1],
            country: "UA",
            week: "2026-W49"
          },
          {
            cell: ["players.retention", release, "ios", "1", "", 1, 0, 1],
            country: "UA",
            week: "2026-W49"
          }
        ]
      },
      playerDays: {
        [debugDay]: [
          ["A1", dev],
          ["A2", dev]
        ],
        [mixedDay]: [
          ["A3", dev],
          ["A4", release]
        ]
      }
    });
    at("2026-12-05T10:00:00Z");
    const read = test.app.analytics.read;
    const both = { from: debugDay, to: mixedDay };

    // metrics.query: both keys of the metric, so the row is one stored players cell.
    const spend = answerOf(
      await read.metrics.query(test.env, reader, {
        project,
        metric: "economy.spend",
        range: both,
        by: ["currency", "where"]
      })
    );
    const shop = spend.rows.filter(row => row.currency === "gold");
    expect(shop).toEqual([
      {
        day: debugDay,
        currency: "gold",
        where: "shop",
        count: 2,
        sum: 20,
        sessions: 2,
        players: 2,
        playersWhy: null,
        debug: true
      },
      {
        day: mixedDay,
        currency: "gold",
        where: "shop",
        count: hidden,
        sum: hidden,
        sessions: hidden,
        players: null,
        playersWhy: "few"
      }
    ]);

    // A debug row summed over `k1` (2 and 1 sessions of one version: at least 2), and `perPlayer`
    // with 2 active players.
    const summed = answerOf(
      await read.metrics.query(test.env, reader, { project, metric: "economy.spend", range: both })
    );
    expect(summed.rows[0]).toMatchObject({ day: debugDay, count: 3, sessions: 2, debug: true });
    expect(summed.rows[1]).toMatchObject({ day: mixedDay, sessions: hidden });
    expect(summed.rows[1]).not.toHaveProperty("debug");
    const starts = answerOf(
      await read.metrics.query(test.env, reader, { project, metric: "sessions.count", range: both })
    );
    expect(starts.rows).toEqual([
      {
        day: debugDay,
        count: 2,
        perPlayer: 1,
        sessions: 2,
        players: 2,
        playersWhy: null,
        debug: true
      },
      {
        day: mixedDay,
        count: hidden,
        perPlayer: hidden,
        sessions: hidden,
        players: null,
        playersWhy: "few"
      }
    ]);

    // sessions.health by day: the debug day has its percentiles and player shares as numbers.
    const health = answerOf(
      await read.sessions.health(test.env, reader, { project, range: both, by: ["day"] })
    );
    const [debugHealth, mixedHealth] = health.rows;
    expect(debugHealth).toMatchObject({
      day: debugDay,
      sessions: 2,
      crashFree: 1,
      firstScreenMs: 2000,
      fps: 50,
      crashedPlayers: 0,
      crashFreePlayers: 1,
      players: 2,
      playersWhy: null,
      debug: true
    });
    expect(debugHealth?.firstScreenP50).toBeGreaterThan(0);
    expect(debugHealth?.firstScreenP90).toBeGreaterThan(0);
    expect(debugHealth?.lengthP50).toBeGreaterThan(0);
    expect(mixedHealth).toEqual({
      day: mixedDay,
      sessions: hidden,
      players: null,
      playersWhy: "few"
    });

    // sessions.health by device: the cells are summed over versions, the verdict too.
    const phones = await read.sessions.health(test.env, reader, {
      project,
      range: { from: debugDay, to: debugDay },
      by: ["device"]
    });
    expect(answerOf(phones).rows).toMatchObject([{ device: "SM-A1", sessions: 2, debug: true }]);
    const mixedPhones = answerOf(
      await read.sessions.health(test.env, reader, {
        project,
        range: { from: mixedDay, to: mixedDay },
        by: ["device"]
      })
    );
    expect(mixedPhones.rows).toEqual([
      { device: "SM-A1", ramGb: "4", sessions: hidden, players: null, playersWhy: "filter" }
    ]);

    // A distribution by day.
    const load = answerOf(
      await read.metrics.query(test.env, reader, {
        project,
        metric: "dist.load",
        range: both,
        by: ["day"]
      })
    );
    expect(load.rows[0]).toMatchObject({ day: debugDay, count: 2, sessions: 2, debug: true });
    expect(load.rows[0]?.p50).toBeGreaterThan(0);
    expect(load.rows[1]).toEqual({
      day: mixedDay,
      p50: hidden,
      p90: hidden,
      count: hidden,
      sessions: hidden,
      players: null,
      playersWhy: "filter"
    });

    // The retention cohort: W48 is all debug, W49 has a release cell among its returned ones.
    const retention = answerOf(
      await read.metrics.query(test.env, reader, {
        project,
        metric: "players.retention",
        range: { from: "2026-11-23", to: mixedDay }
      })
    );
    expect(retention.rows).toEqual([
      {
        day: "2026-11-23",
        installWeek: "2026-W48",
        dayN: "1",
        cohort: 2,
        returned: 1,
        sessions: 1,
        players: null,
        playersWhy: "filter",
        debug: true
      },
      {
        day: "2026-11-30",
        installWeek: "2026-W49",
        dayN: "1",
        cohort: hidden,
        returned: hidden,
        sessions: hidden,
        players: null,
        playersWhy: "filter"
      }
    ]);

    // players.unique: decided from `player_days.version` of every row counted.
    const unique = (day: string) =>
      read.players.unique(test.env, reader, { project, from: day, to: day });
    expect(answerOf(await unique(debugDay)).rows).toEqual([
      { players: 2, playersWhy: null, debug: true }
    ]);
    expect(answerOf(await unique(mixedDay)).rows).toEqual([{ players: null, playersWhy: "few" }]);
  });

  // Catches a funnel value of debug builds still hidden from the testers, and the debug path reaching
  // a value that holds no version or spans versions: the "All games" card, a players.activeWeek
  // cell. Only debug builds are in the database.
  it("with only debug versions a funnel value is shown with debug: true, the all-games card and a players.activeWeek cell stay hidden", async () => {
    const test = await bench();
    await seed(test, {
      cells: {
        [mixedDay]: [
          ["players.activeWeek", dev, "android", "", "", 2, 0, 2],
          ["players.active", dev, "android", "", "", 2, 0, 2]
        ],
        "2026-12-05": [["players.active", dev, "android", "", "", 2, 0, 2]]
      },
      funnel: [["2026-W49", "main", "intro:start", 2, 2]]
    });
    at("2026-12-05T10:00:00Z");
    const read = test.app.analytics.read;

    const funnel = answerOf(
      await read.metrics.query(test.env, reader, {
        project,
        metric: "progress.cohort",
        range: { from: mixedDay, to: mixedDay },
        by: ["installWeek", "track", "step", "event"]
      })
    );
    expect(funnel.rows).toEqual([
      {
        day: "2026-11-30",
        installWeek: "2026-W49",
        track: "main",
        step: "intro",
        event: "start",
        players: 2,
        playersWhy: null,
        debug: true
      }
    ]);

    const games = answerOf(await read.projects.list(test.env, reader, {}));
    expect(games[0]?.card).toMatchObject({
      playersToday: null,
      crashFreePlayers: null,
      platforms: { android: null, ios: null, web: null }
    });

    const week = answerOf(
      await read.metrics.query(test.env, reader, {
        project,
        metric: "players.active",
        window: "week",
        range: { from: mixedDay, to: mixedDay }
      })
    );
    expect(week.rows).toEqual([
      { day: mixedDay, count: hidden, sessions: hidden, players: null, playersWhy: "filter" }
    ]);
  });

  // Catches a row that sums cells over a key and adds their sessions (one packet in two cells is
  // counted twice, so 3 + 2 passes the rule), and the opposite mistake: a largest taken over
  // versions or countries, where a packet has one value and the sum is right.
  it("R1: over a key the sessions are the largest of the cells; over versions and countries the sum", async () => {
    const test = await bench();
    await seed(test, {
      cells: {
        [mixedDay]: [
          ["economy.earn", "1.0.3", "android", "gold", "level", 3, 30, 3],
          ["economy.earn", "1.0.3", "android", "gems", "level", 2, 20, 2],
          ["economy.blocked", "1.0.3", "android", "gold", "shop", 3, 30, 3],
          ["economy.blocked", "1.0.4", "android", "gems", "shop", 2, 20, 2]
        ]
      },
      detail: {
        [mixedDay]: [
          {
            cell: ["economy.spend", "1.0.3", "android", "gold", "shop", 3, 30, 3],
            country: "UA",
            week: "2026-W49"
          },
          {
            cell: ["economy.spend", "1.0.3", "android", "gold", "shop", 3, 30, 3],
            country: "PL",
            week: "2026-W49"
          }
        ]
      }
    });
    at("2026-12-05T10:00:00Z");
    const query = (metric: string, filters?: { country: string[] }) =>
      test.app.analytics.read.metrics.query(test.env, reader, {
        project,
        metric,
        range: { from: mixedDay, to: mixedDay },
        ...(filters ? { filters } : {})
      });

    const sameVersion = answerOf(await query("economy.earn"));
    expect(sameVersion.rows).toEqual([
      {
        day: mixedDay,
        count: hidden,
        sum: hidden,
        sessions: hidden,
        players: null,
        playersWhy: "filter"
      }
    ]);
    const twoVersions = answerOf(await query("economy.blocked"));
    expect(twoVersions.rows[0]).toMatchObject({ count: 5, sum: 50, sessions: 5 });
    const twoCountries = answerOf(await query("economy.spend", { country: ["UA", "PL"] }));
    expect(twoCountries.rows[0]).toMatchObject({ count: 6, sum: 60, sessions: 6 });
  });

  // Catches `perPlayer` shown for a group of fewer than 5 active players, from which their number
  // can be worked out, and one shown when the starts themselves are fewer than 5.
  it("R2: perPlayer is hidden with 4 active players and 9 sessions, and with 5 active and 4 sessions", async () => {
    const test = await bench();
    await seed(test, {
      cells: {
        [mixedDay]: [
          ["sessions.count", "1.0.3", "android", "", "", 9, 0, 9],
          ["players.active", "1.0.3", "android", "", "", 4, 0, 4],
          ["sessions.count", "1.0.3", "ios", "", "", 4, 0, 4],
          ["players.active", "1.0.3", "ios", "", "", 5, 0, 5],
          ["sessions.count", "1.0.3", "web", "", "", 10, 0, 10],
          ["players.active", "1.0.3", "web", "", "", 5, 0, 5]
        ]
      }
    });
    at("2026-12-05T10:00:00Z");
    const answer = answerOf(
      await test.app.analytics.read.metrics.query(test.env, reader, {
        project,
        metric: "sessions.count",
        range: { from: mixedDay, to: mixedDay },
        by: ["platform"]
      })
    );
    expect(answer.rows.map(row => [row.platform, row.count, row.perPlayer])).toEqual([
      ["android", 9, hidden],
      ["ios", hidden, hidden],
      ["web", 10, 2]
    ]);
  });

  // Catches `perPlayer` of a debug row shown as a number while a real version is among the active
  // players of its day: the debug path dropped the versions of the `players.active` cells, and the
  // 4 real active players could be worked out from the value.
  it("F1: perPlayer of a debug row is hidden when its day has 4 active players of a real version", async () => {
    const test = await bench();
    await seed(test, {
      cells: {
        [mixedDay]: [
          ["sessions.count", dev, "android", "", "", 6, 0, 6],
          ["players.active", dev, "android", "", "", 2, 0, 2],
          ["players.active", release, "ios", "", "", 4, 0, 4]
        ]
      }
    });
    at("2026-12-05T10:00:00Z");
    const answer = answerOf(
      await test.app.analytics.read.metrics.query(test.env, reader, {
        project,
        metric: "sessions.count",
        range: { from: mixedDay, to: mixedDay }
      })
    );
    expect(answer.rows).toMatchObject([
      { day: mixedDay, count: 6, sessions: 6, perPlayer: hidden, debug: true }
    ]);
  });

  // Catches a mixed row judged by its total: its dev part is shown on its own as a debug row (by
  // version, or with a version filter), so a total of 5 beside a dev 3 gives the 2 real ones away.
  // Each read below has a day of 3 dev + 2 real (or a player value of 5 less 3 dev) hidden, and a
  // day of 3 dev + 5 real (or 9 less 3) shown with its total and no `debug` key. A row of real
  // cells only keeps the rule as before (the R1 and R2 tests above).
  it("F2: a mixed row is judged by its real part: 3 dev + 2 real hidden, 3 dev + 5 real shown as 8", async () => {
    const small = debugDay;
    const large = mixedDay;
    const pair = (metric: string, k1: string, k2: string, real: number): Cell[] => [
      [metric, dev, "android", k1, k2, 3, 30, 3],
      [metric, release, "android", k1, k2, real, real * 10, real]
    ];
    const retention = (week: string, returned: number): DetailCell[] =>
      [...pair("players.retention", "1", "", returned), ...pair("players.new", "", "", 6)].map(
        cell => ({ cell, country: "UA", week })
      );
    const missingFew = { players: null, playersWhy: "few" };
    const test = await bench();
    await seed(test, {
      cells: {
        [small]: [
          ...pair("sessions.count", "", "", 2),
          ...pair("sessions.status", "exited", "", 2),
          ...pair("dist.load", "22", "", 2),
          ...pair("economy.spend", "gold", "shop", 6)
        ],
        [large]: [
          ...pair("sessions.count", "", "", 5),
          ...pair("sessions.status", "exited", "", 5),
          ...pair("dist.load", "22", "", 5),
          ...pair("economy.spend", "gold", "shop", 7)
        ]
      },
      detail: {
        [small]: retention("2026-W48", 2),
        [large]: retention("2026-W49", 5)
      },
      players: {
        [small]: [
          ["economy.spend", "*", "*", "gold", "shop", 5, 5],
          ["economy.spend", dev, "*", "gold", "shop", 3, 3],
          ["sessions.count", "*", "*", "", "", 5, 5],
          ["sessions.count", dev, "*", "", "", 3, 3]
        ],
        // The dev version's row of `sessions.count` was not stored: its player value is hidden.
        [large]: [
          ["economy.spend", "*", "*", "gold", "shop", 9, 9],
          ["economy.spend", dev, "*", "gold", "shop", 3, 3],
          ["sessions.count", "*", "*", "", "", 6, 6]
        ]
      },
      playerDays: {
        [small]: [
          ["A1", dev],
          ["A2", dev],
          ["A3", dev],
          ["B1", release],
          ["B2", release]
        ],
        [large]: [
          ["C1", dev],
          ["C2", dev],
          ["C3", dev],
          ...["D1", "D2", "D3", "D4", "D5", "D6"].map((id): [string, string] => [id, release])
        ]
      }
    });
    at("2026-12-05T10:00:00Z");
    const read = test.app.analytics.read;
    const range = { from: small, to: large };
    const query = (metric: string, by: string[], filters?: { version: string }) =>
      read.metrics.query(test.env, reader, {
        project,
        metric,
        range,
        by,
        ...(filters ? { filters } : {})
      });

    // metrics.query: the sessions of a day, and the dev row by version shown on its own.
    const starts = answerOf(await query("sessions.count", ["day"]));
    expect(starts.rows).toEqual([
      { day: small, count: hidden, perPlayer: null, sessions: hidden, ...missingFew },
      { day: large, count: 8, perPlayer: null, sessions: 8, ...missingFew }
    ]);
    const versions = answerOf(await query("sessions.count", ["day", "version"]));
    expect(versions.rows.filter(row => row.day === small)).toMatchObject([
      { version: release, count: hidden, sessions: hidden },
      { version: dev, count: 3, sessions: 3, debug: true }
    ]);

    // metrics.query: the player value of one stored row, less its dev version's row.
    const spend = answerOf(await query("economy.spend", ["day", "currency", "where"]));
    expect(spend.rows).toEqual([
      expect.objectContaining({ day: small, sessions: 9, ...missingFew }),
      expect.objectContaining({ day: large, sessions: 10, players: 9, playersWhy: null })
    ]);
    expect(spend.rows[1]).not.toHaveProperty("debug");

    // players.unique: the players none of whose rows is of a dev version.
    const unique = (day: string, filters?: { version: string }) =>
      read.players.unique(test.env, reader, {
        project,
        from: day,
        to: day,
        ...(filters ? { filters } : {})
      });
    expect(answerOf(await unique(small)).rows).toEqual([{ players: null, playersWhy: "few" }]);
    expect(answerOf(await unique(small, { version: dev })).rows).toEqual([
      { players: 3, playersWhy: null, debug: true }
    ]);
    expect(answerOf(await unique(large)).rows).toEqual([{ players: 9, playersWhy: null }]);

    // sessions.health, a distribution and the retention cohort.
    const health = answerOf(
      await read.sessions.health(test.env, reader, { project, range, by: ["day"] })
    );
    expect(health.rows.map(row => [row.day, row.sessions, row.debug])).toEqual([
      [small, hidden, undefined],
      [large, 8, undefined]
    ]);
    const load = answerOf(await query("dist.load", ["day"]));
    expect(load.rows.map(row => [row.day, row.count, row.sessions, row.debug])).toEqual([
      [small, hidden, hidden, undefined],
      [large, 8, 8, undefined]
    ]);
    const cohort = answerOf(
      await read.metrics.query(test.env, reader, {
        project,
        metric: "players.retention",
        range: { from: "2026-11-23", to: large }
      })
    );
    expect(cohort.rows.map(row => [row.installWeek, row.cohort, row.returned, row.debug])).toEqual([
      ["2026-W48", 9, hidden, undefined],
      ["2026-W49", 9, 8, undefined]
    ]);
  });
});
