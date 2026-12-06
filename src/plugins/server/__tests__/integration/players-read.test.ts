/* oxlint-disable unicorn/no-null -- `playersWhy: null` is the wire value under test */
// The players group of the read API over HTTP (stage 6): unique players, and what the three by-id
// methods reach. Each test fills a fresh local D1 with the read fixture and the real rollups.
import { describe, expect, it } from "vitest";
import { errorRecord } from "./errors-kit";
import { type Bench, packet, project, rows, send } from "./harness";
import {
  auditRows,
  bodyOf,
  fixturePlayers,
  P1,
  P2,
  readBench,
  readHttp,
  statusOf
} from "./read-bench";

const game = `/v1/read/projects/${project}`;
const threeDays = { from: "2026-12-03", to: "2026-12-05" };

/** Every row of the three metric tables, as JSON, to compare before and after. */
async function metricRows(test: Bench): Promise<string> {
  const tables = ["metrics", "metrics_detail", "metric_players"];
  const all = await Promise.all(
    tables.map(table => rows(test.game, `SELECT * FROM ${table} ORDER BY 1, 2, 3, 4, 5, 6, 7`))
  );
  return JSON.stringify(all);
}

/** The ids of the packets that hold a player's id, in any column that can. */
async function holding(test: Bench, id: string): Promise<number[]> {
  const found = await rows<{ id: number }>(
    test.game,
    "SELECT id FROM packets WHERE instr(packet || player || session || body || facts || steps, ?) > 0 ORDER BY id",
    id
  );
  return found.map(row => row.id);
}

/** Pairs for two players of two fingerprints, P1 on both. */
async function seedPairs(test: Bench): Promise<void> {
  await test.game.batch([
    test.game
      .prepare(
        "INSERT INTO issue_players (raw, player, month) VALUES ('raw-1', ?1, '2026-12'), ('raw-2', ?1, '2026-11'), ('raw-1', ?2, '2026-12')"
      )
      .bind(P1, P2)
  ]);
}

describe("players", { timeout: 60_000 }, () => {
  // Catches a unique count that adds the days (12 instead of 8), a paid or crashed flag that is
  // dropped, an under-5 group that shows its number, and a brake that reads before it refuses.
  it("players.unique: three days are fewer than the sum of the days; with paid and with crashed; past limits.uniqueRows it is 503 and reads nothing", async () => {
    const test = await readBench();
    const call = (body: object, bench: Bench = test) =>
      readHttp(bench, "read", `${game}/players/unique`, { ...threeDays, ...body });
    const [days] = await rows<{ sum: number }>(
      test.game,
      "SELECT SUM(n) AS sum FROM (SELECT COUNT(DISTINCT player) AS n FROM player_days WHERE day >= '2026-12-03' AND day <= '2026-12-05' GROUP BY day)"
    );
    // 2 players on 12-03, 8 on 12-04, 2 on 12-05: P1 and P2 come back, so three days hold 8.
    expect(days?.sum).toBe(12);
    expect(await bodyOf(call({}))).toEqual({
      estimated: false,
      rows: [{ players: 8, playersWhy: null }]
    });
    expect(await bodyOf(call({ filters: { paid: true } }))).toEqual({
      estimated: false,
      rows: [{ players: 6, playersWhy: null }]
    });
    expect(await bodyOf(call({ filters: { crashed: true } }))).toEqual({
      estimated: false,
      rows: [{ players: null, playersWhy: "few" }]
    });

    const limited = await readBench(true, { limits: { uniqueRows: 1 } });
    expect(await call({}, limited)).toMatchObject({ status: 503, body: { error: "stale" } });
    let touched = 0;
    const real = limited.env.DB_GAME as D1Database;
    limited.env.DB_GAME = new Proxy(real, {
      get: (target, property) => {
        if (property === "prepare" || property === "batch") touched += 1;
        return Reflect.get(target, property);
      }
    });
    expect(await call({}, limited)).toMatchObject({ status: 503, body: { error: "stale" } });
    expect(touched).toBe(0);
  });

  // Catches a delete that leaves a row of the id in any table, one that touches metrics, a player
  // that stays readable, and an id that does not start over on its next packet.
  it("players.delete: every row of the id is gone from packets, quarantine, player_days, players and issue_players; metrics are unchanged; players.get is 404; a later packet of the id is a new player", async () => {
    const test = await readBench();
    await seedPairs(test);
    const before = await metricRows(test);
    expect(await holding(test, P1)).toEqual([1, 3, 11, 12]);
    const deleted = await readHttp(test, "admin", `${game}/players/delete`, { id: P1 });
    expect(deleted.body).toEqual({
      deleted: { packets: 4, quarantine: 1, days: 3, player: 1 },
      more: false
    });
    expect(await holding(test, P1)).toEqual([]);
    expect(await rows(test.game, "SELECT id FROM quarantine WHERE instr(body, ?) > 0", P1)).toEqual(
      []
    );
    expect(await rows(test.game, "SELECT day FROM player_days WHERE player = ?", P1)).toEqual([]);
    expect(await rows(test.game, "SELECT player FROM players WHERE player = ?", P1)).toEqual([]);
    expect(await rows(test.game, "SELECT raw FROM issue_players WHERE player = ?", P1)).toEqual([]);
    // What belongs to other players stays.
    expect(await rows(test.game, "SELECT id FROM quarantine")).toHaveLength(2);
    expect(await rows(test.game, "SELECT raw FROM issue_players")).toEqual([{ raw: "raw-1" }]);
    expect(await holding(test, P2)).toEqual([2, 4, 13]);
    expect(await metricRows(test)).toBe(before);
    expect(await statusOf(readHttp(test, "dev", `${game}/players/get`, { id: P1 }))).toBe(404);
    expect(await statusOf(readHttp(test, "admin", `${game}/players/delete`, { id: P1 }))).toBe(404);

    await send(test, packet("p-after", P1));
    const [fresh] = await rows<{ first_day: string }>(
      test.game,
      "SELECT first_day FROM players WHERE player = ?",
      P1
    );
    expect(fresh?.first_day).toBe("2026-12-05");
    expect(await statusOf(readHttp(test, "dev", `${game}/players/get`, { id: P1 }))).toBe(200);
  });

  // Catches an export that skips the range past the first 50 000 ids, a cursor that repeats a
  // packet, a last call without the issue pairs, and a delete that removes more or less than the
  // export showed.
  it("players.export pages with more over two id ranges and equals what delete removes, the issue pairs included", async () => {
    const test = await readBench();
    await seedPairs(test);
    // A day far past the first: P1's third range starts beyond 50 000 ids from the first.
    await test.game.batch([
      test.game.prepare("INSERT INTO days (day, first_id) VALUES ('2026-12-06', 100000)"),
      test.game.prepare(
        "INSERT INTO packets (id, packet, day, received_at, schema, version, build, platform, os, device, ram_gb, locale, country, player, install_week, sample, session, records, dropped, facts, errors, steps, body) SELECT 100000, 'p-big', '2026-12-06', received_at, schema, version, build, platform, os, device, ram_gb, locale, country, player, install_week, sample, session, records, dropped, facts, errors, steps, replace(body, 'p-12', 'p-big') FROM packets WHERE id = 12"
      ),
      test.game
        .prepare(
          "INSERT INTO player_days (day, player, version, platform, country, sample) VALUES ('2026-12-06', ?, '1.0.3', 'android', 'UA', 1)"
        )
        .bind(P1)
    ]);
    type Part = {
      packets: { packet: string }[];
      days: { day: string }[];
      issues: { raw: string; month: string }[];
      more: boolean;
      cursor?: string;
    };
    const exported: Part[] = [];
    let cursor: string | undefined;
    do {
      const answer = await readHttp(test, "admin", `${game}/players/export`, {
        id: P1,
        ...(cursor === undefined ? {} : { cursor })
      });
      expect(answer.status).toBe(200);
      const part = answer.body as Part;
      exported.push(part);
      cursor = part.cursor;
    } while (cursor !== undefined);
    expect(exported).toHaveLength(2);
    const [one, two] = exported as [Part, Part];
    expect(one.more).toBe(true);
    expect(one.cursor).toBe("50001");
    expect(one.packets.map(item => item.packet)).toEqual(["p-1", "p-3", "p-11", "p-12"]);
    expect(one.issues).toEqual([]);
    expect(two.more).toBe(false);
    expect(two.packets.map(item => item.packet)).toEqual(["p-big"]);
    expect(two.issues).toEqual([
      { raw: "raw-1", month: "2026-12" },
      { raw: "raw-2", month: "2026-11" }
    ]);
    const packets = exported.flatMap(part => part.packets).length;
    const days = one.days.length;
    expect(two.days).toHaveLength(days);

    const before = await rows<{ id: number }>(
      test.game,
      "SELECT id FROM packets WHERE player = ? ORDER BY id",
      P1
    );
    expect(before.map(row => row.id)).toEqual([1, 3, 11, 12, 100_000]);
    const total = { packets: 0, days: 0, player: 0 };
    let next: string | undefined;
    do {
      const answer = await readHttp(test, "admin", `${game}/players/delete`, {
        id: P1,
        ...(next === undefined ? {} : { cursor: next })
      });
      const part = answer.body as {
        deleted: typeof total;
        more: boolean;
        cursor?: string;
      };
      total.packets += part.deleted.packets;
      total.days += part.deleted.days;
      total.player += part.deleted.player;
      next = part.cursor;
    } while (next !== undefined);
    // Delete removed exactly the packets and the days the export showed (the newest packet, 100 000,
    // is emptied: it holds nothing of the player), and the pairs it listed.
    expect(total).toEqual({ packets, days, player: 1 });
    expect(await holding(test, P1)).toEqual([]);
    expect(await rows(test.game, "SELECT raw FROM issue_players WHERE player = ?", P1)).toEqual([]);
    expect(await rows(test.game, "SELECT day FROM player_days WHERE player = ?", P1)).toEqual([]);
  });

  // Catches a `records.search` that drops its `player` filter (every player's packets come back),
  // and a body that still holds an id when no id was named.
  it("records.search with a player id lists that player's packets only; without it no row holds an id", async () => {
    const test = await readBench();
    const error = errorRecord("TypeError", "x is undefined", ["f (https://g.test/a.js:1:1)"]);
    await send(test, { ...packet("p-w1", P1), records: [error] });
    await send(test, { ...packet("p-w2", P2), records: [error] });
    await send(test, { ...packet("p-w3", P1), records: [error] });
    const search = (body: object) =>
      readHttp(test, "dev", `${game}/records`, { range: threeDays, ...body });
    const packetsOf = async (body: object) => {
      const answer = await search(body);
      expect(answer.status).toBe(200);
      const found = (answer.body as { rows: { packet: string }[] }).rows;
      return found.map(row => row.packet).toSorted();
    };
    expect(await packetsOf({})).toEqual(["p-w1", "p-w2", "p-w3"]);
    expect(await packetsOf({ player: P1 })).toEqual(["p-w1", "p-w3"]);
    expect(await packetsOf({ player: P2 })).toEqual(["p-w2"]);
    // A search that names no id answers with none.
    const unnamed = await search({});
    expect(unnamed.text).not.toContain(P1);
  });

  // Catches an id that is read from a URL: a query string is refused, and no route takes the id in
  // its path.
  it("a player id in a URL is refused", async () => {
    const test = await readBench();
    const query = await readHttp(test, "admin", `${game}/players/get?id=${P1}`, {});
    expect(query).toMatchObject({ status: 400, body: { error: "bad-input" } });
    const search = await readHttp(test, "admin", `${game}/records?player=${P1}`, {
      range: threeDays
    });
    expect(search.status).toBe(400);
    for (const route of [`${game}/players/${P1}`, `${game}/players/get/${P1}`]) {
      const request = new Request(`https://analytics.test${route}`, {
        method: "POST",
        headers: { "x-role": "admin", "x-actor": "admin@example.com" },
        body: JSON.stringify({})
      });
      const path = await test.app.server.handle(request, test.env, test.exec);
      expect(path.status, route).toBe(404);
    }
    expect(await holding(test, P1)).toEqual([1, 3, 11, 12]);
    // The refused calls left audit rows, and none holds the id.
    expect(JSON.stringify(await auditRows(test.shared))).not.toContain(P1);
    expect(fixturePlayers).toContain(P1);
  });
});
