// A player's calendar (spec 04, `player_calendar`): the played days written by ingest beside
// `player_days`, their reads in `players.get` and `players.export`, their deletes by
// `players.delete`, the sweep and the nightly run, and the `at` of a late end in the read rows.
// Every test runs on a real local D1.
import { describe, expect, it } from "vitest";
import type { Packet, PacketRecord } from "../../../../protocol";
import type { Actor } from "../../types";
import { tracked } from "./calls-bench";
import {
  copyPacket,
  cursorOf,
  forget,
  holds,
  pick,
  raceBefore,
  step,
  stepUntilIdle,
  sweepBench
} from "./forget-kit";
import {
  at,
  type Bench,
  bench,
  packet,
  playerA,
  playerB,
  playerC,
  project,
  record,
  rows,
  rowsOf,
  send
} from "./harness";
import { keysOf, P1, readBench } from "./read-bench";

const dev: Actor = { id: "dev@example.com", role: "dev" };
const admin: Actor = { id: "admin@example.com", role: "admin" };
const hour = 3600;

/** The `player_calendar` rows of one id, oldest first. */
async function calendarRows(game: D1Database, player: string) {
  return rows<{ day: string; version: string; crashed: number; paid: number }>(
    game,
    "SELECT day, version, crashed, paid FROM player_calendar WHERE player = ? ORDER BY day",
    player
  );
}

/** The days of the `player_calendar` rows of one id, oldest first. */
async function calendarDays(game: D1Database, player: string): Promise<string[]> {
  const found = await calendarRows(game, player);
  return found.map(row => row.day);
}

/** A packet of one player that waited `held` seconds on the phone, with these records. */
function heldPacket(id: string, player: string, held: number, records?: PacketRecord[]): Packet {
  return packet(id, player, { held, ...(records ? { records } : {}) });
}

/** A cell of the read answers. */
function cell(day: string, flags: { crashed?: boolean; paid?: boolean; version?: string } = {}) {
  return {
    day,
    version: flags.version ?? "1.0.3",
    crashed: flags.crashed ?? false,
    paid: flags.paid ?? false
  };
}

/** Player A on 12-04 at 10:00, B's first packet of 12-05 at 09:00; the clock is then 12-05 10:00. */
async function dayWithPacket(): Promise<Bench> {
  const test = await bench();
  at("2026-12-04T10:00:00Z");
  await send(test, packet("p-a-1", playerA));
  at("2026-12-05T09:00:00Z");
  await send(test, packet("p-b-1", playerB));
  at("2026-12-05T10:00:00Z");
  return test;
}

/** One call of `players.export` by an admin: its part, or a throw for a refusal. */
async function exported(test: Bench, id: string, cursor?: string) {
  const answer = await test.app.analytics.read.players.export(test.env, admin, {
    project,
    id,
    ...(cursor === undefined ? {} : { cursor })
  });
  if (!answer.ok) throw new Error(`refused ${answer.status}`);
  return answer.value;
}

/** Every call of `players.delete` by an admin for one id, until `more` is false. */
async function deletedAll(test: Bench, id: string): Promise<void> {
  let cursor: string | undefined;
  for (let call = 0; call < 5; call += 1) {
    const part = await test.app.analytics.read.players.delete(test.env, admin, {
      project,
      id,
      ...(cursor === undefined ? {} : { cursor })
    });
    if (!part.ok) throw new Error(`refused ${part.status}`);
    if (!part.value.more) return;
    cursor = part.value.cursor;
  }
  throw new Error("the delete did not end");
}

/** Steps the sweep until its cursor is `ending`. */
async function stepUntilEnding(test: Bench): Promise<void> {
  for (let index = 0; index < 20; index += 1) {
    const cursor = await cursorOf(test.game);
    if (cursor?.state === "ending") return;
    await step(test);
  }
  throw new Error("the pass did not reach ending");
}

/** 50 player ids of the fixture of one letter. */
function fiftyIds(letter: string): string[] {
  return Array.from({ length: 50 }, (_, index) =>
    `${letter}${String(index).padStart(2, "0")}`.padEnd(22, "x")
  );
}

/** A list as a JSON literal inside SQL text. */
function literal(list: unknown[]): string {
  return JSON.stringify(list).replaceAll("'", "''");
}

/** A late end of a killed session that was last alive `ago` seconds before this start. */
function lateEnd(ago: number): PacketRecord {
  return {
    ...record("session.end", { status: "abnormal", session: "s-old", seconds: 42, ago }, 0),
    sev: "warn"
  };
}

describe("player calendar: ingest", { timeout: 30_000 }, () => {
  // Catches the calendar keyed by the stored day (the evening would show under the morning it
  // arrived), and a calendar that moved the player_days row off its stored day.
  it("ingest: a packet held over midnight writes player_days today and player_calendar yesterday", async () => {
    const test = await bench();
    at("2026-12-05T09:00:00Z");
    await send(test, heldPacket("p-a-1", playerA, 14 * hour));
    const days = await rows(test.game, "SELECT day FROM player_days WHERE player = ?", playerA);
    expect(days).toEqual([{ day: "2026-12-05" }]);
    expect(await calendarRows(test.game, playerA)).toEqual([
      { day: "2026-12-04", version: "1.0.3", crashed: 0, paid: 0 }
    ]);
  });

  // Catches an ungated statement (a repeat writes again), an update that writes a flag already
  // set, an insert without the flags (a new day with a flag costs 2), and a second insert of a day
  // that has its row.
  it("ingest: rows written: first packet of an event day 1 more, a later crash 1 more, a new player's packet with two days and a flag on each 2 more, anything else 0, a repeat 0", async () => {
    const test = await dayWithPacket();
    const crash = record("session.end", { status: "crashed" }, 10);
    const twoDays = packet("p-c-1", playerC, {
      sentAfter: 12 * hour,
      records: [
        record("session.start", { firstScreenMs: 2100, clock: "server" }, 0),
        record("purchase.done", { product: "pack.small" }, 100),
        { ...crash, t: 12 * hour - 10 }
      ]
    });
    const written = [
      await rowsOf(test, () => send(test, packet("p-a-2", playerA))),
      await rowsOf(test, () => send(test, packet("p-a-3", playerA, { records: [crash] }))),
      await rowsOf(test, () => send(test, twoDays)),
      await rowsOf(test, () => send(test, packet("p-a-4", playerA))),
      await rowsOf(test, () => send(test, packet("p-a-5", playerA, { records: [crash] }))),
      await rowsOf(test, () => send(test, heldPacket("p-a-6", playerA, 20 * hour))),
      await rowsOf(test, () => send(test, twoDays))
    ];
    // Today: a known player's first packet of the day 3, a later crash 3, a new player's packet
    // with two flags 6, any other packet 2, a repeat 0.
    expect(written).toEqual([4, 4, 8, 2, 2, 2, 0]);
    expect(await calendarRows(test.game, playerC)).toEqual([
      { day: "2026-12-04", version: "1.0.3", crashed: 0, paid: 1 },
      { day: "2026-12-05", version: "1.0.3", crashed: 1, paid: 0 }
    ]);
    expect(await calendarRows(test.game, playerA)).toEqual([
      { day: "2026-12-04", version: "1.0.3", crashed: 0, paid: 0 },
      { day: "2026-12-05", version: "1.0.3", crashed: 1, paid: 0 }
    ]);
  });

  // Catches a calendar statement without the gate: a forged repeat of today's packet id under
  // another player would write that player's cell, or a crash into the first sender's.
  it("ingest: a repeat of the packet id with another player and a crash writes no calendar row", async () => {
    const test = await dayWithPacket();
    const forged = packet("p-b-1", playerC, {
      held: 20 * hour,
      records: [record("session.end", { status: "crashed" })]
    });
    expect(await rowsOf(test, () => send(test, forged))).toBe(0);
    expect(await calendarRows(test.game, playerC)).toEqual([]);
    expect(await calendarRows(test.game, playerB)).toEqual([
      { day: "2026-12-05", version: "1.0.3", crashed: 0, paid: 0 }
    ]);
  });

  // Catches a phone that writes into any past day by sending a large `held`.
  it("ingest: held of 400 days writes today's cell only", async () => {
    const test = await bench();
    at("2026-12-05T10:00:00Z");
    await send(test, heldPacket("p-a-1", playerA, 400 * 24 * hour));
    expect(await calendarDays(test.game, playerA)).toEqual(["2026-12-05"]);
  });
});

describe("player calendar: reads", { timeout: 30_000 }, () => {
  // Catches `days` turned into the event days (export, delete and history read the packets through
  // it), and a calendar that shows the arrival day of a late packet.
  it("players.get: calendar holds the event days; days is unchanged", async () => {
    const test = await bench();
    at("2026-12-05T09:00:00Z");
    await send(test, heldPacket("p-a-1", playerA, 14 * hour));
    await send(test, packet("p-a-2", playerA, { records: [lateEnd(13 * hour)] }));
    const answer = await test.app.analytics.read.players.get(test.env, dev, {
      project,
      id: playerA
    });
    if (!answer.ok) throw new Error(`refused ${answer.status}`);
    expect(answer.value.days).toEqual([cell("2026-12-05", { crashed: true })]);
    // Without the calendar cursor the stored day is a cell too, its flag included.
    expect(answer.value.calendar).toEqual([
      cell("2026-12-04", { crashed: true }),
      cell("2026-12-05", { crashed: true })
    ]);
  });

  // Catches the rows stored before the table lost from the calendar, arrival cells kept after the
  // first retention run, and a merge that drops the flags of the stored row or the version of the
  // calendar row.
  it("players.get: without the cursor row every stored day is a cell; with it only stored days up to it, merged with the table", async () => {
    const test = await bench();
    await test.game.batch([
      test.game.prepare(
        "INSERT INTO days (day, first_id) VALUES ('2026-12-02', 1), ('2026-12-03', 1)"
      ),
      test.game
        .prepare(
          "INSERT INTO player_days (day, player, version, platform, country, sample, crashed) VALUES ('2026-12-02', ?1, '1.0.1', 'android', 'UA', 1, 1), ('2026-12-03', ?1, '1.0.1', 'android', 'UA', 1, 1)"
        )
        .bind(playerA)
    ]);
    at("2026-12-05T10:00:00Z");
    const bought = [record("purchase.done", { product: "pack.small" }, 12.5)];
    await send(test, heldPacket("p-a-1", playerA, 46 * hour, bought));
    await send(test, heldPacket("p-a-2", playerA, 14 * hour));
    const get = async () => {
      const answer = await test.app.analytics.read.players.get(test.env, dev, {
        project,
        id: playerA
      });
      if (!answer.ok) throw new Error(`refused ${answer.status}`);
      return answer.value;
    };
    const old = cell("2026-12-02", { crashed: true, version: "1.0.1" });
    const merged = cell("2026-12-03", { crashed: true, paid: true });
    const before = await get();
    // 12-05 is the stored day of both packets: its row has the purchase's flag.
    expect(before.calendar).toEqual([
      old,
      merged,
      cell("2026-12-04"),
      cell("2026-12-05", { paid: true })
    ]);
    await test.game
      .prepare("INSERT INTO cursors (name, value) VALUES ('calendar', '2026-12-03')")
      .run();
    const after = await get();
    expect(after.calendar).toEqual([old, merged, cell("2026-12-04")]);
    expect(after.days).toEqual(before.days);
  });

  // Catches a calendar only on the first call of an export, and a delete that leaves the id's
  // calendar rows behind, the ones past the 33 days a statement seeks included.
  it("players.export: calendar on every call; players.delete then leaves no player_calendar row of the id, also one older than 32 days", async () => {
    const test = await dayWithPacket();
    await send(test, packet("p-a-2", playerA));
    // A packet of A at id 60 000 on 12-05: the export walks two calls.
    await copyPacket(test.game, 1, {
      id: 60_000,
      packet: "p-far",
      player: playerA,
      day: "2026-12-05"
    });
    await test.game
      .prepare(
        "INSERT INTO player_calendar (day, player, version) VALUES ('2026-10-20', ?, '1.0.0')"
      )
      .bind(playerA)
      .run();
    const first = await exported(test, playerA);
    expect(first.more).toBe(true);
    const second = await exported(test, playerA, first.cursor);
    expect(second.more).toBe(false);
    const cells = [cell("2026-12-04"), cell("2026-12-05")];
    expect([first.calendar, second.calendar]).toEqual([cells, cells]);

    await deletedAll(test, playerA);
    expect(await calendarRows(test.game, playerA)).toEqual([]);
    expect(await calendarDays(test.game, playerB)).toEqual(["2026-12-05"]);
  });

  // Catches a late end whose row keeps the time of the next start (the list the console groups by
  // `at` and the calendar cell would disagree), `ago` taken off a time that has no `held` in
  // another way, and a key added to a row for it.
  it("records.search and players.history: the late end's at is receivedAt - ago; atExact and the row's keys are as before", async () => {
    const test = await bench();
    at("2026-12-05T10:00:00Z");
    const received = Date.parse("2026-12-05T10:00:00Z");
    const start = record("session.start", { firstScreenMs: 2100, clock: "server" }, 0);
    await send(
      test,
      packet("p-exact", playerA, { sentAfter: 0, held: 0, records: [lateEnd(43_200)] })
    );
    at("2026-12-05T10:05:00Z");
    const later = Date.parse("2026-12-05T10:05:00Z");
    await send(test, packet("p-old", playerA, { sentAfter: 0, records: [start, lateEnd(600)] }));

    const range = { from: "2026-12-05", to: "2026-12-05" };
    const found = await test.app.analytics.read.records.search(test.env, dev, { project, range });
    if (!found.ok) throw new Error(`refused ${found.status}`);
    const byPacket = new Map(found.value.rows.map(row => [row.packet, row]));
    expect(byPacket.get("p-exact")).toMatchObject({
      at: received - 43_200_000,
      atExact: true,
      record: { name: "session.end" }
    });
    expect(byPacket.get("p-old")).toMatchObject({ at: later - 600_000, atExact: false });

    const history = await test.app.analytics.read.players.history(test.env, admin, {
      project,
      player: playerA
    });
    if (!history.ok) throw new Error(`refused ${history.status}`);
    const ends = history.value.rows.filter(row => row.record.name === "session.end");
    expect(ends.map(row => [row.packet, row.at, row.atExact])).toEqual([
      ["p-old", later - 600_000, false],
      ["p-exact", received - 43_200_000, true]
    ]);
    const opened = history.value.rows.find(row => row.record.name === "session.start");
    expect(keysOf(ends[0] ?? {})).toEqual(keysOf(opened ?? {}));

    // The calendar cell of the crash is the day of that `at`.
    const player = await test.app.analytics.read.players.get(test.env, dev, {
      project,
      id: playerA
    });
    if (!player.ok) throw new Error(`refused ${player.status}`);
    expect(player.value.calendar.find(each => each.day === "2026-12-04")).toEqual(
      cell("2026-12-04", { crashed: true })
    );
  });

  // Catches the calendar read in a call of its own: `players.get` stays at three D1 calls.
  it("players.get makes 3 D1 calls on a fresh isolate: the lookup, the read of what is held with the two calendar statements in that batch, the audit row", async () => {
    const test = await readBench();
    const { env, log } = tracked(test.env);
    const app = test.newApp();
    const answer = await app.analytics.read.players.get(env as never, dev, { project, id: P1 });
    if (!answer.ok) throw new Error(`refused ${answer.status}`);
    expect(answer.value.calendar.map(each => each.day)).toEqual([
      "2026-12-03",
      "2026-12-04",
      "2026-12-05"
    ]);
    expect(log.calls).toBe(3);
  });
});

describe("player calendar: the sweep and the nightly run", { timeout: 60_000 }, () => {
  // Catches a sweep that leaves the calendar rows of its ids, and one that deletes another
  // player's.
  it("forget: the ending slice removes the calendar rows of its ids and of no other player", async () => {
    const test = await sweepBench();
    const other = await calendarRows(test.game, playerB);
    expect(other).toHaveLength(3);
    expect(await calendarDays(test.game, playerA)).toHaveLength(3);
    await forget(test, playerA);
    await stepUntilIdle(test);
    expect(await calendarRows(test.game, playerA)).toEqual([]);
    expect(await calendarRows(test.game, playerB)).toEqual(other);
  });

  // Catches a delete over the 32 kept days only: a packet stored on the day after the step's clock
  // day (delta spec A3) leaves its calendar row.
  it("forget: a calendar row on the day after today goes too", async () => {
    const test = await bench();
    at("2026-12-04T10:00:00Z");
    await send(test, packet("p-a-1", playerA));
    at("2026-12-05T10:00:00Z");
    await send(test, packet("p-b-1", playerB));
    at("2026-12-05T23:59:00Z");
    await forget(test, playerA);
    await stepUntilEnding(test);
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
    expect(await step(test)).toMatchObject({ kind: "work" });
    expect(await calendarRows(test.game, playerA)).toEqual([]);
    expect(await calendarDays(test.game, playerB)).toEqual(["2026-12-05", "2026-12-06"]);
  });

  // Catches a calendar delete that only reaches the rows there were at the request: a packet of
  // the id accepted meanwhile would keep its cell.
  it("forget: a packet of the id accepted between the request and the last step leaves no calendar row", async () => {
    const test = await sweepBench();
    await forget(test, playerA);
    expect(await pick(step(test), "kind")).toBe("work");
    at("2026-12-05T10:30:00Z");
    // Played on 12-02, a day A had no cell for.
    await send(test, heldPacket("p-a-late", playerA, 70 * hour));
    expect(await calendarDays(test.game, playerA)).toContain("2026-12-02");
    await stepUntilIdle(test);
    expect(await calendarRows(test.game, playerA)).toEqual([]);
  });

  // Catches the read bound of an ending slice measured on an empty table, and a calendar delete
  // that scans the table: with 32 days of rows for each of its 50 ids and as many rows of 50 other
  // players, the slice reads only the rows it deletes, by the key.
  it("forget: an ending slice of 50 ids with calendar rows on 32 days stays within limits.forgetRead", async () => {
    const test = await bench();
    const fifty = fiftyIds("C");
    // 32 days from 11-04 to 12-05 for each of the 100 ids, in one statement.
    await test.game.exec(
      [
        `INSERT INTO players (player, first_day, first_week, version, platform, country, last_month) SELECT value, '2026-11-04', '2026-W45', '1.0.3', 'android', 'UA', '2026-12' FROM json_each('${literal(fifty)}')`,
        `WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 31) INSERT INTO player_calendar (day, player, version) SELECT date('2026-11-04', '+' || i || ' days'), p.value, '1.0.3' FROM n, json_each('${literal([...fifty, ...fiftyIds("K")])}') p`
      ].join(";\n")
    );
    test.alive();
    at("2026-12-05T10:05:00Z");
    for (const player of fifty) await forget(test, player);
    const ending: number[] = [];
    for (let index = 0; index < 20; index += 1) {
      const cursor = await cursorOf(test.game);
      const state = cursor?.state;
      const outcome = await step(test);
      if (outcome.kind !== "work") break;
      if (state === "ending") ending.push(outcome.read);
    }
    const [read = 0] = ending;
    expect(ending).toHaveLength(1);
    // The 1 600 rows of the other 50 players stay.
    expect(await rows(test.game, "SELECT COUNT(*) AS n FROM player_calendar")).toEqual([
      { n: 1600 }
    ]);
    // Measured: 2091 rows on an empty calendar (1752 of them the put-back probe of player_days);
    // the 1 600 rows deleted add 4817, three reads a row and the gate. A delete that scanned the
    // table would read the other players' 1 600 rows too.
    expect(read).toBe(6908);
    const [row] = await rows<{ limits: string }>(test.shared, "SELECT limits FROM projects");
    expect(read).toBeLessThan(JSON.parse(row?.limits ?? "{}").forgetRead);
  });

  // Catches calendar rows kept for ever, a nightly delete without the 3-day bound, and a calendar
  // cursor that follows the clock (the arrival cells of the days after the first run would come
  // back as cells).
  it("retention: player_calendar past 32 days goes, at most 3 days a night; the calendar cursor is written once and not moved", async () => {
    const test = await bench();
    await test.game
      .prepare(
        `INSERT INTO player_calendar (day, player, version) SELECT value, ?, '1.0.0' FROM json_each('["2026-10-01","2026-10-02","2026-10-03","2026-10-04","2026-10-05","2026-11-04"]')`
      )
      .bind(playerA)
      .run();
    const cursor = () => rows(test.game, "SELECT value FROM cursors WHERE name = 'calendar'");
    at("2026-12-05T03:23:00Z");
    await test.app.analytics.rollup.daily(test.env);
    expect(await calendarDays(test.game, playerA)).toEqual([
      "2026-10-04",
      "2026-10-05",
      "2026-11-04"
    ]);
    expect(await cursor()).toEqual([{ value: "2026-12-05" }]);
    at("2026-12-06T03:23:00Z");
    await test.app.analytics.rollup.daily(test.env);
    expect(await calendarDays(test.game, playerA)).toEqual(["2026-11-04"]);
    expect(await cursor()).toEqual([{ value: "2026-12-05" }]);
  });
});
