// The newest packet row is never deleted (delta spec A3): `packets.id` is a plain INTEGER PRIMARY
// KEY, so SQLite would give the id of a deleted newest row to the next packet, below the hourly
// watermark and inside the day's budget count. The row is emptied instead, and every reader treats
// an emptied row (`player = ''`, `body = ''`) as nothing.
import { describe, expect, it } from "vitest";
import { readNight } from "../../rollup/night";
import { dropBelow, emptyNewest, readPacket, readStored } from "../../store/api";
import { errorRecord } from "./errors-kit";
import { at, type Bench, bench, packet, playerA, project, record, rows, send } from "./harness";
import { loadRead, P2, readBench, readHttp } from "./read-bench";

const game = `/v1/read/projects/${project}`;

/** Packets of two days of 2026-10, four packets in all, all of them past `hotDays`. */
async function seedOld(test: Bench): Promise<void> {
  const insert = (id: number, day: string) =>
    test.game
      .prepare(
        "INSERT INTO packets (id, packet, day, received_at, schema, version, build, platform, os, locale, country, player, install_week, sample, session, records, dropped, facts, steps, body) VALUES (?, ?, ?, 0, '1-0-0', '1.0.0', 1, 'web', '1', 'en', '', 'p', '2026-W40', 1, 's', 0, 0, '[]', '', '{}')"
      )
      .bind(id, `p-${id}`, day);
  await test.game.batch([
    test.game.prepare(
      "INSERT INTO days (day, first_id) VALUES ('2026-10-01', 1), ('2026-10-02', 3)"
    ),
    insert(1, "2026-10-01"),
    insert(2, "2026-10-01"),
    insert(3, "2026-10-02"),
    insert(4, "2026-10-02")
  ]);
}

/** The ids and the columns that hold the packet in the table, oldest first. */
async function held(test: Bench) {
  return rows<{ id: number; packet: string; day: string; player: string; body: string }>(
    test.game,
    "SELECT id, packet, day, player, body FROM packets ORDER BY id"
  );
}

describe("the newest packet row", () => {
  // Catches a delete that takes the newest row: its id would go to the next packet.
  it("players.delete: when the id owns the newest packet, the row is emptied, not deleted", async () => {
    const test = await readBench();
    const admin = await readHttp(test, "admin", `${game}/players/delete`, { id: P2 });
    expect(admin.body).toEqual({
      deleted: { packets: 3, quarantine: 0, days: 3, player: 1 },
      more: false
    });
    const left = await held(test);
    // Packets 2 and 4 are deleted; 13 is the newest and holds nothing of the player.
    expect(left.map(row => row.id)).toEqual([1, 3, 5, 6, 7, 8, 9, 10, 11, 12, 13]);
    expect(left.at(-1)).toEqual({
      id: 13,
      packet: "gone:13",
      day: "2026-12-05",
      player: "",
      body: ""
    });
    const holding = await rows(
      test.game,
      "SELECT id FROM packets WHERE instr(packet || player || session || body || facts || steps, ?) > 0",
      P2
    );
    expect(holding).toEqual([]);
    // The next packet gets a higher id, and that is the point of leaving the row.
    await send(test, packet("p-after", playerA));
    const [next] = await rows<{ id: number }>(
      test.game,
      "SELECT id FROM packets WHERE packet = 'p-after'"
    );
    expect(next?.id).toBe(14);
  });

  // Catches a retention cut that deletes the newest row when no day is inside `hotDays`.
  it("retention: a cut that would take the newest packet empties it, and the next packet gets a higher id", async () => {
    const test = await bench();
    await seedOld(test);
    at("2026-12-05T03:23:00Z");
    const first = await test.app.analytics.rollup.daily(test.env);
    expect(first.games).toMatchObject([{ project, packets: 4 }]);
    expect(await held(test)).toEqual([
      { id: 4, packet: "gone:4", day: "2026-10-02", player: "", body: "" }
    ]);
    const [run] = await rows<{ rows: number }>(test.game, "SELECT rows FROM runs");
    // The runs row counts the delete of the three rows, not the emptied one.
    expect(run?.rows).toBe(3);
    at("2026-12-05T10:00:00Z");
    await send(test, packet("p-after", playerA));
    const [next] = await rows<{ id: number }>(
      test.game,
      "SELECT id FROM packets WHERE packet = 'p-after'"
    );
    expect(next?.id).toBe(5);
  });

  // Catches an emptied row that is written again every night: an idle game would pay for it.
  it("retention: a second night on an idle game whose newest row is emptied writes 0 rows", async () => {
    const test = await bench();
    await seedOld(test);
    at("2026-12-05T03:23:00Z");
    await test.app.analytics.rollup.daily(test.env);
    const before = await held(test);
    // The statements of the cut, run on their own: neither writes a row.
    const cut = dropBelow(test.game, 5);
    const [empty, drop] = await test.game.batch([cut.empty, cut.drop]);
    expect(empty?.meta.rows_written).toBe(0);
    expect(drop?.meta.rows_written).toBe(0);
    at("2026-12-06T03:23:00Z");
    const second = await test.app.analytics.rollup.daily(test.env);
    expect(second.games).toMatchObject([{ project, packets: 0 }]);
    expect(await held(test)).toEqual(before);
    const runs = await rows<{ rows: number }>(test.game, "SELECT rows FROM runs ORDER BY id");
    expect(runs.map(run => run.rows)).toEqual([3, 0]);
  });

  // Catches a reader that parses the empty body of an emptied row (a 500), lists it, or loses the
  // issue whose sample it was.
  it("store: a packet emptied as the newest row reads as gone, is skipped by search, and an issue whose sample it was still answers", async () => {
    const test = await readBench();
    const start = record("session.start", { firstScreenMs: 2100, clock: "server" }, 0);
    const error = errorRecord("TypeError", "x is undefined", ["f (https://g.test/a.js:1:1)"]);
    await send(test, { ...packet("p-err", playerA), records: [start, error] });
    const stored = await readStored(test.game, 14);
    expect(stored?.packet).toBe("p-err");
    await test.game.batch([
      test.game.prepare(
        "INSERT INTO issues (issue, fingerprint, type, message, frame, first_day, last_day, first_version, last_version, sessions, players, sample_packet, sample_index) VALUES (1, 'f-1', 'TypeError', 'x is undefined', 'board.ts:88', '2026-12-05', '2026-12-05', '1.0.3', '1.0.3', 1, 1, 14, 1)"
      ),
      test.game.prepare(
        "INSERT INTO issue_days (issue, day, version, platform, device, screen, count) VALUES (1, '2026-12-05', '1.0.3', 'android', 'SM-A266B', 'board', 1)"
      )
    ]);
    const search = { range: { from: "2026-12-05", to: "2026-12-05" } };
    const sampled = await readHttp(test, "read", `${game}/issues/1`);
    expect(sampled.body).toHaveProperty("sample");
    const listed = await readHttp(test, "dev", `${game}/records`, search);
    expect((listed.body as { rows: { packet: string }[] }).rows.map(row => row.packet)).toEqual([
      "p-err"
    ]);
    await test.game.batch([emptyNewest(test.game, "id = ?", [14])]);
    expect(await readStored(test.game, 14)).toBeUndefined();
    expect(await readPacket(test.game, "p-err")).toBeUndefined();
    expect(await readPacket(test.game, "gone:14")).toBeUndefined();
    const after = await readHttp(test, "dev", `${game}/records`, search);
    expect(after.status).toBe(200);
    expect(after.body).toEqual({ rows: [], more: false });
    const answer = await readHttp(test, "read", `${game}/issues/1`);
    expect(answer.status).toBe(200);
    expect(answer.body).toMatchObject({ id: "1", sessions: 1 });
    expect(answer.body).not.toHaveProperty("sample");
  });

  // Catches a count that takes the emptied row for a packet, a session or a player. The three runs
  // differ only in what happened to packet 13 before the first hourly run: emptied, deleted, or
  // blanked in `player` alone (its facts left, so the explicit filter is what keeps it out).
  it("rollup: an emptied row adds no player and no session to any count", async () => {
    const tables = ["metrics", "metrics_detail", "metric_players", "days"];
    const run = async (strip: (test: Bench) => Promise<unknown>) => {
      const test = await bench();
      await loadRead(test.game);
      await strip(test);
      for (const [hour, night] of [
        ["2026-12-05T03:17:00Z", "2026-12-05T03:23:00Z"],
        ["2026-12-06T03:17:00Z", "2026-12-06T03:23:00Z"]
      ] as const) {
        at(hour);
        await test.app.analytics.rollup.hourly(test.env);
        at(night);
        await test.app.analytics.rollup.daily(test.env);
      }
      const dump: Record<string, unknown[]> = {};
      for (const table of tables) {
        dump[table] = await rows(test.game, `SELECT * FROM ${table} ORDER BY 1, 2, 3, 4, 5, 6, 7`);
      }
      return { dump, test };
    };
    const intact = await run(async () => {});
    const emptied = await run(test => test.game.batch([emptyNewest(test.game, "id = ?", [13])]));
    const deleted = await run(test => test.game.prepare("DELETE FROM packets WHERE id = 13").run());
    const blanked = await run(test =>
      test.game.prepare("UPDATE packets SET player = '' WHERE id = 13").run()
    );
    // Packet 13 is P2's session of 2026-12-05: the counts do see it while it is there.
    expect(intact.dump).not.toEqual(deleted.dump);
    expect(emptied.dump).toEqual(deleted.dump);
    expect(blanked.dump).toEqual(deleted.dump);
    // The night's own count of packets and phone groups leaves the emptied row out too.
    const night = await readNight(emptied.test.game, "2026-12-05");
    expect(night.stats).toMatchObject({ packets: 1, groups: 1 });
    const blankNight = await readNight(blanked.test.game, "2026-12-05");
    expect(blankNight.stats).toMatchObject({ packets: 1, groups: 1 });
  }, 60_000);
});
