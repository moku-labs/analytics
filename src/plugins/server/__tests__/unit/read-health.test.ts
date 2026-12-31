/* oxlint-disable unicorn/no-null -- `players: null` and `value: null` are the wire values under test */
// `sessions.health` over canned rows: the sums, the under-5 rule, the player cells and the scale of
// a part day, by time and by phone, screen or memory. The database is a fake that answers the one
// batch the query makes; the SQL itself is run by `read.test.ts` against a real D1.
import { describe, expect, it } from "vitest";
import { queryHealth } from "../../read/sessions";
import type { HealthQuery } from "../../read/types";

const now = Date.parse("2026-12-05T10:00:00Z");

type Cell = {
  day: string;
  version: string;
  metric: string;
  k1: string;
  k2: string;
  count: number;
  sum: number;
  sessions: number;
  real: number;
  debug: number;
};
type PlayerCell = {
  day: string;
  k1: string;
  version: string;
  platform: string;
  players: number;
  behind: number;
};
type DayRow = {
  day: string;
  detail: string;
  estimated: number;
  players: string | null;
  scale: number | null;
  dist: string | null;
};

/**
 * One summed cell; the fields a test does not name are zero or empty. Its plain `sessions` is its
 * `count` (a sample of 1) unless the test names it, and `real` and `debug` follow its version the
 * way the SQL gives them, unless the test names them (a cell summed over versions).
 */
function cell(day: string, metric: string, k1: string, patch: Partial<Cell> = {}): Cell {
  const base = { day, version: "1.0.3", metric, k1, k2: "", count: 0, sum: 0, ...patch };
  const sessions = patch.sessions ?? base.count;
  const isDebug = base.version.endsWith("-dev");
  return { ...base, sessions, real: isDebug ? 0 : sessions, debug: isDebug ? 1 : 0, ...patch };
}

/** One stored players cell. */
function playersCell(day: string, k1: string, patch: Partial<PlayerCell> = {}): PlayerCell {
  return { day, k1, version: "*", platform: "*", players: 0, behind: 0, ...patch };
}

/** One stored `sessions.count` players cell, with as many players as there are behind it. */
function storedCount(day: string, version: string, platform: string, players: number): PlayerCell {
  return playersCell(day, "sessions.count", { version, platform, players, behind: players });
}

/** One `days` row. */
function dayRow(day: string, patch: Partial<DayRow> = {}): DayRow {
  return {
    day,
    detail: "full",
    estimated: 0,
    players: "full",
    scale: null,
    dist: "full",
    ...patch
  };
}

/** A statement that remembers its SQL. */
function prepare(sql: string) {
  const statement = { sql, bind: () => statement };
  return statement;
}

/**
 * A database that answers the one batch of `queryHealth` with these rows: each statement of the
 * batch gets the rows of the table it reads, and its SQL is pushed onto `seen`.
 */
function fakeDatabase(
  rows: {
    cells?: Cell[];
    players?: PlayerCell[];
    days?: DayRow[];
    through?: string | null;
  },
  seen: string[] = []
): D1Database {
  const answers: [string, unknown[]][] = [
    ["FROM metrics ", rows.cells ?? []],
    ["FROM metric_players ", rows.players ?? []],
    ["FROM days WHERE day >=", rows.days ?? []],
    ["MAX(day) AS through", [{ through: rows.through ?? null }]]
  ];
  const batch = async (statements: { sql: string }[]) => {
    seen.push(...statements.map(statement => statement.sql));
    return statements.map(({ sql }) => ({
      results: answers.find(([part]) => sql.includes(part))?.[1] ?? []
    }));
  };
  return { prepare, batch } as unknown as D1Database;
}

/** A status cell: `count` sessions that ended this way. */
function status(day: string, name: string, count: number, metric = "sessions.status"): Cell {
  return cell(day, metric, name, { count, sessions: count });
}

describe("sessions.health by time", () => {
  // Catches a mean taken over the wrong cells, a status the five do not name counted as one of them
  // (or dropped from the sessions behind), a crash share that counts `abnormal`, a distribution of
  // a day that is not counted in full read as a percentile, a row of fewer than 5 sessions shown as
  // numbers, and a part day whose players are not multiplied (and not flagged as estimated).
  it("sums the cells of each day, hides a day of fewer than 5 sessions, and scales a part day", async () => {
    const cells = [
      status("2026-12-02", "ok", 3),
      status("2026-12-03", "ok", 6),
      status("2026-12-03", "crashed", 2),
      status("2026-12-03", "abnormal", 1),
      status("2026-12-03", "weird", 1),
      // The load time is read from the starts that carry one (delta R5).
      cell("2026-12-03", "sessions.loadDevice", "SM-A1", { count: 10, sum: 21_000, sessions: 10 }),
      cell("2026-12-03", "sessions.fps", "", { count: 10, sum: 580, sessions: 10 }),
      // A cell an older build stored: the read no longer shows it.
      cell("2026-12-03", "sessions.peakMb", "", { count: 3, sum: 1500, sessions: 3 }),
      // Its `sessions` is the plain number of active players the player shares need (delta R4).
      cell("2026-12-03", "players.active", "", { count: 6, sessions: 6 }),
      cell("2026-12-03", "players.crashed", "", { count: 2 }),
      cell("2026-12-03", "dist.load", "20", { count: 8 }),
      cell("2026-12-03", "dist.load", "21", { count: 2 }),
      cell("2026-12-03", "dist.load", "99", { count: 500 }),
      cell("2026-12-03", "dist.length", "30", { count: 10 }),
      status("2026-12-04", "ok", 6),
      cell("2026-12-04", "dist.load", "20", { count: 6 }),
      cell("2026-12-04", "dist.length", "30", { count: 6 })
    ];
    const answer = await queryHealth(
      fakeDatabase({
        cells,
        players: [
          playersCell("2026-12-03", "sessions.count", { players: 7, behind: 7 }),
          playersCell("2026-12-04", "sessions.count", { players: 4, behind: 6 })
        ],
        days: [
          dayRow("2026-12-02", { players: "raw-cut" }),
          dayRow("2026-12-03"),
          dayRow("2026-12-04", { detail: "folded", players: "part", scale: 2, dist: "raw-cut" })
        ],
        through: "2026-12-03"
      }),
      { project: "mm7k2", range: { from: "2026-12-02", to: "2026-12-04" }, by: ["day"] },
      now
    );

    expect(answer.estimated).toBe(true);
    expect(answer.detail).toEqual({ through: "2026-12-03", folded: ["2026-12-04"], missing: [] });
    expect(answer.ignored).toEqual([]);
    const [small, full, part] = answer.rows;
    // 3 sessions: the count is hidden and no value is read from the cells.
    expect(small).toEqual({
      day: "2026-12-02",
      sessions: { value: null, suppressed: true },
      players: null,
      playersWhy: "raw-cut"
    });
    // Ten sessions ended, nine of them in one of the five ways ("weird" is in none): the count is
    // the nine, and `crashed` are the crashes among them: an `abnormal` end is no crash.
    expect(full).toMatchObject({
      day: "2026-12-03",
      sessions: 9,
      status: { ok: 6, exited: 0, unhandled: 0, crashed: 2, abnormal: 1 },
      crashFree: 7 / 9,
      firstScreenMs: 2100,
      fps: 58,
      crashedPlayers: 2,
      crashFreePlayers: 1 - 2 / 6,
      players: 7,
      playersWhy: null
    });
    expect(full).not.toHaveProperty("peakMb");
    expect(full?.firstScreenP50).toBeGreaterThan(0);
    expect(full?.firstScreenP90).toBeGreaterThanOrEqual(full?.firstScreenP50 as number);
    expect(full?.lengthP50).toBeGreaterThan(0);
    // The part day: players 4 times the scale 2, no distribution (its dist is not full), and no
    // crashed players (no `players.active` cell was summed for it).
    expect(part).toMatchObject({
      day: "2026-12-04",
      sessions: 6,
      players: 8,
      playersWhy: null,
      firstScreenP50: null,
      firstScreenP90: null,
      lengthP50: null,
      crashedPlayers: null,
      crashFreePlayers: null
    });
  });

  // Catches `fps` divided by the sessions that ended (it is a mean over the foreground stretches,
  // one cell count each, killed sessions included), and a length percentile that counts the
  // sessions with no length: a session killed in the foreground adds its status but no
  // `dist.length` bucket (one killed in the background has a length when its client is 0.0.6 or
  // later).
  it("fps is the mean over the stretches, and a killed session counts as a session but not in the length percentile", async () => {
    const day = "2026-12-03";
    const lengths = [cell(day, "dist.length", "30", { count: 5 }), status(day, "ok", 5)];
    const killed = [status(day, "abnormal", 3)];
    const stretches = cell(day, "sessions.fps", "", { count: 12, sum: 600 });
    const ask = async (cells: Cell[]) => {
      const answer = await queryHealth(
        fakeDatabase({ cells, days: [dayRow(day)] }),
        { project: "mm7k2", range: { from: day, to: day }, by: ["day"] },
        now
      );
      return answer.rows[0];
    };
    const without = await ask([...lengths, stretches]);
    const withKilled = await ask([...lengths, ...killed, stretches]);
    // Twelve stretches of 50 over five or eight sessions: 50, not 120 or 75.
    expect(withKilled?.fps).toBe(50);
    expect(withKilled?.sessions).toBe(8);
    expect(without?.sessions).toBe(5);
    expect(withKilled?.lengthP50).toBe(without?.lengthP50);
    expect(withKilled?.lengthP50).toBeGreaterThan(0);
  });

  // Catches player values read for a range they do not belong to: a range of several days with no
  // day in the group, a list of versions (no stored cell has the level), a cell that was never
  // stored, and a version or platform filter of one value that is not looked up at its own level.
  it("a player value is given only for one day, one version level and one platform level", async () => {
    const day = "2026-12-04";
    const cells = [
      cell(day, "sessions.status", "ok", { count: 6, sessions: 6, version: "1.0.3" }),
      cell(day, "sessions.status", "ok", { count: 7, sessions: 7, version: "1.0.4" })
    ];
    const players = [
      playersCell(day, "sessions.count", {
        version: "1.0.3",
        platform: "ios",
        players: 5,
        behind: 5
      })
    ];
    const database = fakeDatabase({ cells, players, days: [dayRow(day)] });
    const range = { from: day, to: day };
    const rowsFor = async (query: Pick<HealthQuery, "by" | "filters">) => {
      const answer = await queryHealth(database, { project: "mm7k2", range, ...query }, now);
      return answer.rows;
    };

    const filtered = await rowsFor({
      by: ["version"],
      filters: { version: ["1.0.3", "1.0.4"] }
    });
    expect(filtered.map(row => row.playersWhy)).toEqual(["filter", "filter"]);

    const single = await rowsFor({
      by: ["version"],
      filters: { platform: "ios" }
    });
    expect(single.map(row => [row.version, row.players, row.playersWhy])).toEqual([
      ["1.0.3", 5, null],
      ["1.0.4", null, "filter"]
    ]);

    const wide = await queryHealth(
      database,
      { project: "mm7k2", range: { from: "2026-12-03", to: day }, by: ["version"] },
      now
    );
    expect(wide.rows.map(row => row.playersWhy)).toEqual(["filter", "filter"]);

    const few = fakeDatabase({
      cells,
      players: [playersCell(day, "sessions.count", { version: "1.0.3", players: 4, behind: 4 })],
      days: [dayRow(day)]
    });
    const hidden = await queryHealth(few, { project: "mm7k2", range, by: ["version"] }, now);
    expect(hidden.rows[0]).toMatchObject({ version: "1.0.3", players: null, playersWhy: "few" });
  });

  // Catches today's player values (the night has not counted them) given as numbers.
  it("the player value of today, and of a day the night has not counted, is missing with why today", async () => {
    const cells = [status("2026-12-05", "ok", 9), status("2026-12-04", "ok", 9)];
    const answer = await queryHealth(
      fakeDatabase({
        cells,
        players: [playersCell("2026-12-05", "sessions.count", { players: 9, behind: 9 })],
        days: [dayRow("2026-12-05", { players: null }), dayRow("2026-12-04", { players: null })]
      }),
      { project: "mm7k2", range: { from: "2026-12-04", to: "2026-12-05" }, by: ["day"] },
      now
    );
    expect(answer.rows.map(row => row.playersWhy)).toEqual(["today", "today"]);
    // No day has a mean to show: the cells hold no count of firstScreenMs.
    expect(answer.rows[0]).not.toHaveProperty("firstScreenMs");
  });
});

describe("sessions.health by phone, memory and screen", () => {
  const day = "2026-12-04";
  const range = { from: day, to: day };

  // Catches a model whose sessions are too few shown with numbers, the memory size of a model not
  // the one most of its sessions had (ties broken by the smaller text), a mean read from another
  // phone's cells, a model with only mean cells given a row, crashed players of a model with no
  // stored cell read as missing instead of 0, and a part day not multiplying them.
  it("by device: a row per model with 5 sessions or more, its common memory, its means and its crashed players", async () => {
    const cells = [
      cell(day, "sessions.byDevice", "ok", { k2: "SM-A1", count: 6, sessions: 6 }),
      cell(day, "sessions.byDevice", "crashed", { k2: "SM-A1", count: 1, sessions: 1 }),
      cell(day, "sessions.byDevice", "ok", { k2: "SM-B2", count: 3, sessions: 3 }),
      cell(day, "sessions.byDevice", "ok", { k2: "SM-C3", count: 5, sessions: 5 }),
      cell(day, "sessions.loadDevice", "SM-A1", { k2: "4", count: 4, sum: 8000 }),
      cell(day, "sessions.loadDevice", "SM-A1", { k2: "6", count: 2, sum: 5000 }),
      cell(day, "perf.fps", "SM-A1", { count: 6, sum: 300 }),
      cell(day, "perf.slowShare", "SM-A1", { count: 6, sum: 3 }),
      // Five values: a mean of fewer is left out (delta R3).
      cell(day, "perf.textureMb", "SM-A1", { count: 5, sum: 240 }),
      cell(day, "sessions.loadDevice", "SM-Z9", { k2: "2", count: 9, sum: 100 }),
      cell(day, "sessions.loadDevice", "SM-C3", { k2: "8", count: 1, sum: 10 }),
      cell(day, "sessions.loadDevice", "SM-C3", { k2: "2", count: 1, sum: 10 }),
      // The day's active players, which the crashed players of a phone need (delta R4).
      cell(day, "players.active", "", { count: 9, sessions: 9 })
    ];
    const players = [
      playersCell(day, "sessions.crashDevice\u001FSM-A1", { players: 1, behind: 1 })
    ];
    const build = (dayPatch: Partial<DayRow>) =>
      fakeDatabase({ cells, players, days: [dayRow(day, dayPatch)] });
    const asked: HealthQuery = { project: "mm7k2", range, by: ["device"] };

    const answer = await queryHealth(build({}), asked, now);
    expect(answer.estimated).toBe(false);
    expect(answer.rows.map(row => row.device)).toEqual(["SM-A1", "SM-B2", "SM-C3"]);
    const [first, small, third] = answer.rows;
    expect(first).toMatchObject({
      device: "SM-A1",
      ramGb: "4",
      sessions: 7,
      status: { ok: 6, exited: 0, unhandled: 0, crashed: 1, abnormal: 0 },
      firstScreenMs: 13_000 / 6,
      fps: 50,
      slowShare: 0.5,
      textureMb: 48,
      crashedPlayers: 1,
      players: null,
      playersWhy: "filter"
    });
    expect(small).toEqual({
      device: "SM-B2",
      ramGb: "",
      sessions: { value: null, suppressed: true },
      players: null,
      playersWhy: "filter"
    });
    // One session of each size: the tie goes to the smaller text, "2".
    expect(third).toMatchObject({ device: "SM-C3", ramGb: "2", crashedPlayers: 0 });

    const scaled = await queryHealth(build({ players: "part", scale: 3 }), asked, now);
    expect(scaled.estimated).toBe(true);
    expect(scaled.rows[0]).toMatchObject({ device: "SM-A1", crashedPlayers: 3 });

    // Today's players are not counted yet, so no model has crashed players to show.
    const todays = cells.map(each => ({ ...each, day: "2026-12-05" }));
    const open = fakeDatabase({
      cells: todays,
      players,
      days: [dayRow("2026-12-05", { players: null })]
    });
    const today = await queryHealth(
      open,
      { project: "mm7k2", range: { from: "2026-12-05", to: "2026-12-05" }, by: ["device"] },
      now
    );
    // The small model's row has no such value at all.
    expect(today.rows.map(row => row.crashedPlayers)).toEqual([null, undefined, null]);
  });

  // Catches a screen row with phone means (screens carry none), a memory row keyed by the model,
  // crashed players read for a range of several days or for a list of versions (no cell has that
  // level), and a ramGb row that takes its means from another key.
  it("by screen and by ramGb: status rows only keyed by their own group, crashed players only for one day at one level", async () => {
    const cells = [
      cell(day, "sessions.byScreen", "ok", { k2: "board", count: 8, sessions: 8 }),
      cell(day, "sessions.byScreen", "ok", { k2: "menu", count: 5, sessions: 5 }),
      cell(day, "perf.fps", "board", { count: 8, sum: 400 }),
      cell(day, "sessions.byRam", "ok", { k2: "4", count: 5, sessions: 5 }),
      cell(day, "perf.fps", "x", { k2: "4", count: 5, sum: 150 }),
      // The day's active players, which the crashed players of a memory size need (delta R4).
      cell(day, "players.active", "", { count: 5, sessions: 5 })
    ];
    const players = [
      playersCell(day, "sessions.crashScreen\u001Fboard", { players: 2, behind: 2 }),
      playersCell(day, "sessions.crashRam\u001F4", { players: 1, behind: 1 })
    ];
    const database = fakeDatabase({ cells, players, days: [dayRow(day)] });
    const screens = await queryHealth(database, { project: "mm7k2", range, by: ["screen"] }, now);
    expect(screens.rows.map(row => [row.screen, row.sessions, row.crashedPlayers])).toEqual([
      ["board", 8, 2],
      ["menu", 5, 0]
    ]);
    expect(screens.rows[0]).not.toHaveProperty("fps");

    const rams = await queryHealth(database, { project: "mm7k2", range, by: ["ramGb"] }, now);
    expect(rams.rows).toHaveLength(1);
    expect(rams.rows[0]).toMatchObject({ ramGb: "4", sessions: 5, fps: 30, crashedPlayers: 1 });

    const wide = await queryHealth(
      database,
      { project: "mm7k2", range: { from: "2026-12-03", to: day }, by: ["screen"] },
      now
    );
    expect(wide.rows.map(row => row.crashedPlayers)).toEqual([null, null]);
    const listed = await queryHealth(
      database,
      { project: "mm7k2", range, by: ["screen"], filters: { platform: ["ios", "android"] } },
      now
    );
    expect(listed.rows.map(row => row.crashedPlayers)).toEqual([null, null]);
  });
});

describe("sessions.health reads the stored players only where a row can use them", () => {
  const day = "2026-12-04";
  const one = { from: day, to: day };
  const wide = { from: "2026-12-03", to: day };

  /** Whether the batch of a query holds the `metric_players` statement. */
  async function asksPlayers(query: Omit<HealthQuery, "project">): Promise<boolean> {
    const seen: string[] = [];
    await queryHealth(
      fakeDatabase({ days: [dayRow(day)] }, seen),
      { project: "mm7k2", ...query },
      now
    );
    return seen.some(sql => sql.includes("metric_players"));
  }

  // Catches a statement that scans `metric_players` for a query whose rows are then thrown away:
  // a range of several days with no day in the group, by phone or screen over several days, and a
  // list of versions or platforms (no stored row has such a level). Each costs rows read for nothing.
  it("leaves the statement out when its rows could never be read", async () => {
    expect(await asksPlayers({ range: wide, by: ["version"] })).toBe(false);
    expect(
      await asksPlayers({ range: one, by: ["day"], filters: { version: ["1.0.3", "1.0.4"] } })
    ).toBe(false);
    expect(await asksPlayers({ range: wide, by: ["device"] })).toBe(false);
    expect(await asksPlayers({ range: wide, by: ["screen"] })).toBe(false);
    expect(
      await asksPlayers({ range: one, by: ["ramGb"], filters: { platform: ["ios", "web"] } })
    ).toBe(false);
  });

  // Catches the opposite mistake: a statement left out of a query that does read it, so every
  // player value turns into "filter".
  it("keeps the statement for one day, several days by day, and a single level", async () => {
    expect(await asksPlayers({ range: one, by: ["version"] })).toBe(true);
    expect(await asksPlayers({ range: wide, by: ["day"] })).toBe(true);
    expect(await asksPlayers({ range: wide, by: ["day", "version"] })).toBe(true);
    expect(await asksPlayers({ range: wide, by: ["day"], filters: { platform: ["ios"] } })).toBe(
      true
    );
    expect(await asksPlayers({ range: one, by: ["device"] })).toBe(true);
    expect(await asksPlayers({ range: one, by: ["screen"], filters: { version: "1.0.3" } })).toBe(
      true
    );
  });

  // Catches an index of the stored players that drops a part of the key (the day, the version level
  // or the platform level), so a row would read another cell's players. Two days, two versions and
  // a platform cell next to the "*" one, each with its own value.
  it("by day and version, each row reads the cell of its own day, version and platform level", async () => {
    const days = ["2026-12-02", "2026-12-03"];
    const cells = days.flatMap(each => [
      cell(each, "sessions.status", "ok", { count: 6, sessions: 6, version: "1.0.3" }),
      cell(each, "sessions.status", "ok", { count: 7, sessions: 7, version: "1.0.4" })
    ]);
    const players = [
      storedCount("2026-12-02", "1.0.3", "ios", 11),
      storedCount("2026-12-02", "1.0.3", "*", 12),
      storedCount("2026-12-02", "1.0.4", "ios", 13),
      storedCount("2026-12-03", "1.0.3", "ios", 21),
      storedCount("2026-12-03", "1.0.4", "ios", 23),
      storedCount("2026-12-03", "1.0.4", "*", 24)
    ];
    const database = fakeDatabase({ cells, players, days: days.map(each => dayRow(each)) });
    const range = { from: days[0] as string, to: days[1] as string };
    const answer = await queryHealth(
      database,
      { project: "mm7k2", range, by: ["day", "version"], filters: { platform: "ios" } },
      now
    );
    expect(answer.rows.map(row => [row.day, row.version, row.players])).toEqual([
      ["2026-12-02", "1.0.3", 11],
      ["2026-12-02", "1.0.4", 13],
      ["2026-12-03", "1.0.3", 21],
      ["2026-12-03", "1.0.4", 23]
    ]);
    const all = await queryHealth(database, { project: "mm7k2", range, by: ["day"] }, now);
    expect(all.rows.map(row => [row.day, row.players])).toEqual([
      ["2026-12-02", null],
      ["2026-12-03", null]
    ]);
  });
});

describe("sessions.health: each value has its own under-5 rule (delta R3 to R5)", () => {
  const day = "2026-12-03";
  const range = { from: day, to: day };

  /** The first row of a query over these cells on one counted day. */
  async function rowOf(cells: Cell[], by: HealthQuery["by"], players: PlayerCell[] = []) {
    const answer = await queryHealth(
      fakeDatabase({ cells, players, days: [dayRow(day)] }),
      { project: "mm7k2", range, by },
      now
    );
    return answer.rows[0];
  }

  // Catches percentiles and a mean of the load time given from 4 loads because 6 sessions ended
  // (the rule read the ended sessions only), and a length median from 4 lengths.
  it("R3: with 6 ended sessions and 4 loads the load percentiles are null and the mean is absent; 5 loads give them", async () => {
    const ended = status(day, "ok", 6);
    const lengths = cell(day, "dist.length", "30", { count: 4 });
    const loads = (count: number) => [
      cell(day, "sessions.loadDevice", "SM-A1", { k2: "4", count, sum: count * 1000 }),
      cell(day, "dist.load", "20", { count })
    ];

    const four = await rowOf([ended, lengths, ...loads(4)], ["day"]);
    expect(four).toMatchObject({
      sessions: 6,
      firstScreenP50: null,
      firstScreenP90: null,
      lengthP50: null
    });
    expect(four).not.toHaveProperty("firstScreenMs");

    const five = await rowOf([ended, lengths, ...loads(5)], ["day"]);
    expect(five?.firstScreenMs).toBe(1000);
    expect(five?.firstScreenP50).toBeGreaterThan(0);
    expect(five?.firstScreenP90).toBeGreaterThan(0);
    expect(five?.lengthP50).toBeNull();
  });

  // Catches a phone mean given from fewer than 5 values because the phone's row has 6 sessions.
  it("R3: a row by device with 6 ended sessions and 4 fps values has no fps; 5 slow-share values are given", async () => {
    const row = await rowOf(
      [
        cell(day, "sessions.byDevice", "ok", { k2: "SM-A1", count: 6, sessions: 6 }),
        cell(day, "perf.fps", "SM-A1", { k2: "4", count: 4, sum: 200 }),
        cell(day, "perf.slowShare", "SM-A1", { k2: "4", count: 5, sum: 1 })
      ],
      ["device"]
    );
    expect(row).toMatchObject({ device: "SM-A1", sessions: 6, slowShare: 0.2 });
    expect(row).not.toHaveProperty("fps");
  });

  // Catches the R3 rule read from `count`, which the rollup multiplies by the sample: one load of
  // a phone sampled at 10 is `count: 10` but one value, and the mean and percentiles of that one
  // load would give it away.
  it("R3 (review F3): one load cell of count 10 and sessions 1 gives no firstScreenMs and null percentiles", async () => {
    const row = await rowOf(
      [
        status(day, "ok", 6),
        cell(day, "sessions.loadDevice", "SM-A1", { k2: "4", count: 10, sum: 10_000, sessions: 1 }),
        cell(day, "dist.load", "20", { count: 10, sessions: 1 }),
        cell(day, "dist.length", "30", { count: 10, sessions: 1 })
      ],
      ["day"]
    );
    expect(row).toMatchObject({
      sessions: 6,
      firstScreenP50: null,
      firstScreenP90: null,
      lengthP50: null
    });
    expect(row).not.toHaveProperty("firstScreenMs");
  });

  // Catches the player shares given with fewer than 5 active players (who crashed can be worked
  // out), and the rule read from the scaled `count` of the active cell instead of its plain
  // `sessions`.
  it("R4: crashFreePlayers and crashedPlayers are null with 4 active players, numbers with 5", async () => {
    const cells = (active: number) => [
      status(day, "ok", 6),
      cell(day, "players.crashed", "", { count: 1, sessions: 1 }),
      cell(day, "players.active", "", { count: 8, sessions: active })
    ];
    expect(await rowOf(cells(4), ["day"])).toMatchObject({
      sessions: 6,
      crashedPlayers: null,
      crashFreePlayers: null
    });
    expect(await rowOf(cells(5), ["day"])).toMatchObject({
      crashedPlayers: 1,
      crashFreePlayers: 1 - 1 / 8
    });

    const crashCell = playersCell(day, "sessions.crashDevice\u001FSM-A1", {
      players: 1,
      behind: 1
    });
    const phone = (active: number) => [
      cell(day, "sessions.byDevice", "ok", { k2: "SM-A1", count: 6, sessions: 6 }),
      cell(day, "players.active", "", { count: 8, sessions: active })
    ];
    expect(await rowOf(phone(4), ["device"], [crashCell])).toMatchObject({
      device: "SM-A1",
      crashedPlayers: null
    });
    expect(await rowOf(phone(5), ["device"], [crashCell])).toMatchObject({ crashedPlayers: 1 });
  });

  // Catches a row by screen that shows who crashed with fewer than 5 active players in the range
  // (the rule was applied to rows by time, device and memory only).
  it("R4: a row by screen has crashedPlayers null with 4 active players, the number with 5", async () => {
    const crashCell = playersCell(day, "sessions.crashScreen\u001Fboard", {
      players: 1,
      behind: 1
    });
    const screen = (active: number) => [
      cell(day, "sessions.byScreen", "ok", { k2: "board", count: 6, sessions: 6 }),
      cell(day, "players.active", "", { count: 8, sessions: active })
    ];
    expect(await rowOf(screen(4), ["screen"], [crashCell])).toMatchObject({
      screen: "board",
      sessions: 6,
      crashedPlayers: null
    });
    expect(await rowOf(screen(5), ["screen"], [crashCell])).toMatchObject({
      screen: "board",
      crashedPlayers: 1
    });
  });

  // Catches the mean load time divided by every start (534.5 ms on the live data) instead of the
  // starts that carry a load time.
  it("R5: 17 starts, 7 of them with a load time summing 9087 ms, give a mean of 1298.14 ms", async () => {
    const row = await rowOf(
      [
        status(day, "ok", 17),
        cell(day, "sessions.count", "", { count: 17, sum: 9087, sessions: 17 }),
        cell(day, "sessions.loadDevice", "SM-A1", { k2: "4", count: 4, sum: 5000 }),
        cell(day, "sessions.loadDevice", "SM-B2", { k2: "6", count: 3, sum: 4087 })
      ],
      ["day"]
    );
    expect(row?.firstScreenMs).toBeCloseTo(9087 / 7, 6);
    expect(row?.firstScreenMs).toBeCloseTo(1298.14, 2);
  });
});

describe("sessions.health judges a mixed row by its real part (review F2)", () => {
  const day = "2026-12-03";
  const range = { from: day, to: day };
  const dev = "0.1.0-dev";
  const hidden = { value: null, suppressed: true };
  const noPlayers = { players: null, playersWhy: "few" };

  /** The rows of a query over these cells and stored players on one counted day. */
  async function rowsOf(cells: Cell[], by: HealthQuery["by"], players: PlayerCell[] = []) {
    const answer = await queryHealth(
      fakeDatabase({ cells, players, days: [dayRow(day)] }),
      { project: "mm7k2", range, by },
      now
    );
    return answer.rows;
  }

  // Catches a mixed row judged by its total: the dev row by version is shown as a number, so a day
  // of 5 shown beside it gives the 2 real sessions away (5 - 3). By device the cell is summed over
  // versions, so its `real` is what the SQL gives.
  it("3 dev + 2 real sessions are hidden although 5, the dev row by version is shown with debug; 3 dev + 5 real show 8", async () => {
    const devEnded = cell(day, "sessions.status", "ok", { count: 3, version: dev });
    const [mixed] = await rowsOf([status(day, "ok", 2), devEnded], ["day"]);
    expect(mixed).toEqual({ day, sessions: hidden, players: null, playersWhy: "filter" });

    const byVersion = await rowsOf([status(day, "ok", 2), devEnded], ["version"]);
    expect(byVersion.map(row => [row.version, row.sessions, row.debug])).toEqual([
      [dev, 3, true],
      ["1.0.3", hidden, undefined]
    ]);

    const [shownRow] = await rowsOf([status(day, "ok", 5), devEnded], ["day"]);
    expect(shownRow).toMatchObject({ day, sessions: 8 });
    expect(shownRow).not.toHaveProperty("debug");

    const phone = cell(day, "sessions.byDevice", "ok", { k2: "SM-A1", count: 5, real: 2 });
    const [device] = await rowsOf([phone], ["device"]);
    expect(device).toMatchObject({ device: "SM-A1", sessions: hidden });
  });

  // Catches the means, percentiles and player shares of a mixed row read from all its cells: each
  // has 5 behind it, 3 of them dev, so the dev rows would give the 2 real ones away.
  it("a mean, the load percentiles and the player shares of 3 dev + 2 real values are hidden", async () => {
    const both = (metric: string, k1: string, patch: Partial<Cell>) => [
      cell(day, metric, k1, { ...patch, count: 3, version: dev }),
      cell(day, metric, k1, { ...patch, count: 2 })
    ];
    const [row] = await rowsOf(
      [
        status(day, "ok", 6),
        ...both("sessions.loadDevice", "SM-A1", { k2: "4", sum: 5000 }),
        ...both("dist.load", "20", {}),
        ...both("players.active", "", {}),
        cell(day, "players.crashed", "", { count: 1 })
      ],
      ["day"]
    );
    expect(row).toMatchObject({
      sessions: 6,
      firstScreenP50: null,
      firstScreenP90: null,
      crashedPlayers: null,
      crashFreePlayers: null
    });
    expect(row).not.toHaveProperty("firstScreenMs");
    expect(row).not.toHaveProperty("debug");
  });

  // Catches the player value of a mixed row tested on all its players: the dev version's stored
  // row is shown on its own (a debug row), so 5 - 3 would give 2 real players away; and a mixed
  // row whose dev part was never stored shown as if it had none.
  it("the player value of a mixed day is tested on its players less the dev version's: 5 - 3 hidden, 9 - 3 shown", async () => {
    const cells = [
      status(day, "ok", 6),
      cell(day, "sessions.status", "ok", { count: 3, version: dev })
    ];
    const stored = (total: number, devPlayers?: number) => [
      storedCount(day, "*", "*", total),
      ...(devPlayers === undefined ? [] : [storedCount(day, dev, "*", devPlayers)])
    ];
    const [few] = await rowsOf(cells, ["day"], stored(5, 3));
    expect(few).toMatchObject({ sessions: 9, ...noPlayers });
    const [many] = await rowsOf(cells, ["day"], stored(9, 3));
    expect(many).toMatchObject({ sessions: 9, players: 9, playersWhy: null });
    const [unstored] = await rowsOf(cells, ["day"], stored(9));
    expect(unstored).toMatchObject(noPlayers);

    // A row with no dev cell reads the stored row as before.
    const [real] = await rowsOf([status(day, "ok", 6)], ["day"], stored(5));
    expect(real).toMatchObject({ players: 5, playersWhy: null });
  });
});
