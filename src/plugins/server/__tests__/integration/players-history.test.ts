/* oxlint-disable unicorn/no-null -- `held: null` of a row and `range: null` of a page are the wire values under test */
// `players.history` over HTTP and in process: one player's session, purchase, economy, error,
// progress and game records by the exact id, newest first, paged over the player's held days. Each
// test fills a fresh local D1, through the real ingest path or the read fixture.
import { describe, expect, it } from "vitest";
import { defineSchema, schemaData } from "../../../../protocol";
import { playerHash } from "../../hash";
import { bodyStatementIds, searchPagePackets } from "../../store";
import { tracked } from "./calls-bench";
import { errorRecord } from "./errors-kit";
import { type Call, forget, heldOf, raceBefore, sweepBench, wrapGame } from "./forget-kit";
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
  send
} from "./harness";
import { auditRows, keysOf, P1, P2, readBench, readHttp } from "./read-bench";

const game = `/v1/read/projects/${project}`;
const route = `${game}/players/history`;
const admin = { id: "admin@example.com", role: "admin" as const };

/** One row of the answer. */
type Row = {
  kind: string;
  day: string;
  version: string;
  platform: string;
  os: string;
  device: string | null;
  ramGb: number | null;
  session: string;
  packet: string;
  receivedAt: number;
  sentAfter: number;
  held: number | null;
  at: number;
  atExact: boolean;
  record: { name: string; t: number; sev: string; a: Record<string, unknown> };
};

/** The `200` body of one call. */
type HistoryBody = {
  rows: Row[];
  more: boolean;
  cursor?: string;
  range: { from: string; to: string } | null;
};

/** A schema with a currency, so `economy.*` records pass ingest. */
const withGold = defineSchema({
  version: "1-1-0",
  game: "memory-missing",
  economy: { gold: ["wallet", "gold"] },
  products: ["pack.small"]
});

/** One call of the history as admin; its status, its body and its text. */
async function history(test: Bench, body: object) {
  const answer = await readHttp(test, "admin", route, body);
  return { status: answer.status, body: answer.body as HistoryBody, text: answer.text };
}

/** The `[packet, name]` pairs of rows, in order. */
function pairsOf(found: readonly Row[]): string[][] {
  return found.map(row => [row.packet, row.record.name]);
}

/** The game binding of the bench, wrapped to keep the SQL and the values of every batch. */
function watchGame(test: Bench): Call[] {
  const calls: Call[] = [];
  test.env.DB_GAME = wrapGame(test.env.DB_GAME as D1Database, async call => {
    calls.push(call);
  });
  return calls;
}

/**
 * `playerA` with `searchPagePackets + 50` packets over two id ranges: `p-1` (id 1) and its copies
 * at the ids 3 to 251, `playerB`'s `p-b` at id 2, and a day 12-06 from id 152 that `playerA` has a
 * `player_days` row for. The ranges are `[1, 152)` (150 of her packets) and `[152, 252)` (100).
 */
async function twoRanges(): Promise<Bench> {
  const test = await bench();
  at("2026-12-05T10:00:00Z");
  await send(test, packet("p-1", playerA));
  await send(test, packet("p-b", playerB));
  await copyRowOne(test, 3, searchPagePackets + 51);
  await test.game.batch([
    test.game.prepare("INSERT INTO days (day, first_id) VALUES ('2026-12-06', 152)"),
    test.game
      .prepare(
        "INSERT INTO player_days (day, player, version, platform, country, sample) VALUES ('2026-12-06', ?, '1.0.3', 'android', 'UA', 1)"
      )
      .bind(playerA)
  ]);
  return test;
}

/** The ids `from` to `to` of `packets` as copies of row 1, `packet` and its body renamed `p-c<id>`. */
async function copyRowOne(test: Bench, from: number, to: number): Promise<void> {
  const columns =
    "day, received_at, schema, version, build, platform, os, device, ram_gb, locale, country, player, install_week, sample, session, records, dropped, facts, errors, steps";
  await test.game
    .prepare(
      `WITH RECURSIVE n(i) AS (SELECT ${from} UNION ALL SELECT i + 1 FROM n WHERE i < ${to})
       INSERT INTO packets (id, packet, ${columns}, body)
       SELECT n.i, 'p-c' || n.i, ${columns}, json_set(body, '$.packet', 'p-c' || n.i) FROM n, packets WHERE packets.id = 1`
    )
    .run();
}

/** The row ids of a page's packets (`p-1` is 1, `p-c<id>` is `<id>`), one per row. */
function idsOf(page: HistoryBody): number[] {
  return page.rows.map(row => Number(row.packet.replace(/^p-c?/, "")));
}

/** The whole numbers from `from` down to `to`, both included. */
function down(from: number, to: number): number[] {
  return Array.from({ length: from - to + 1 }, (_, index) => from - index);
}

/** The fields of an `economy.*` record in gold, at the place `"other"`. */
function gold(sum: number, balance: number) {
  return { currency: "gold", sum, where: "other", balance };
}

/**
 * Two players over two days through ingest: A's `p-a-1` (12-04, no `held`) and `p-a-2` (12-05,
 * `held: 30`), B's `p-b-1` and `p-b-2`; the schema has a currency. The clock is then 12-05 10:00.
 */
async function twoDays(): Promise<Bench> {
  const test = await bench();
  await test.app.analytics.read.projects.registerSchema(test.env, admin, {
    project,
    data: schemaData(withGold)
  });
  const start = record("session.start", { firstScreenMs: 2100, clock: "server" }, 0);
  at("2026-12-04T10:00:00Z");
  const before = [
    await send(test, {
      ...packet("p-a-1", playerA),
      schema: "1-1-0",
      sentAfter: 100,
      session: { id: "s-a1", sample: 1 },
      records: [
        start,
        record("economy.earn", gold(10, 120), 5),
        record("purchase.done", { product: "pack.small" }, 8),
        record("perf.summary", { fps: 60, slowShare: 0, textureMb: 100 }, 9),
        record("session.end", { status: "exited", screen: "board", seconds: 60 }, 60)
      ]
    }),
    await send(test, {
      ...packet("p-b-1", playerB),
      schema: "1-1-0",
      session: { id: "s-b1", sample: 1 },
      records: [start, record("economy.spend", gold(3, 7), 4)]
    })
  ];
  at("2026-12-05T10:00:00Z");
  const after = [
    await send(test, {
      ...packet("p-a-2", playerA),
      schema: "1-1-0",
      sentAfter: 100,
      held: 30,
      session: { id: "s-a2", sample: 1 },
      records: [
        start,
        { ...errorRecord("TypeError", "x is undefined", ["f (https://g.test/a.js:1:1)"]), t: 3 },
        record("economy.spend", gold(5, 115), 7)
      ]
    }),
    await send(test, {
      ...packet("p-b-2", playerB),
      schema: "1-1-0",
      session: { id: "s-b2", sample: 1 },
      records: [start, record("purchase.done", { product: "pack.small" }, 5)]
    })
  ];
  for (const sent of [...before, ...after]) expect(sent.body).toMatchObject({ status: "accepted" });
  return test;
}

/** P1 of the read fixture, plus a day 12-06 from id 100 000 whose one packet is P2's. */
async function farDay(): Promise<Bench> {
  const test = await readBench();
  await test.game.batch([
    test.game.prepare("INSERT INTO days (day, first_id) VALUES ('2026-12-06', 100000)"),
    test.game
      .prepare(
        "INSERT INTO packets (id, packet, day, received_at, schema, version, build, platform, os, device, ram_gb, locale, country, player, install_week, sample, session, records, dropped, facts, errors, steps, body) SELECT 100000, 'p-big', '2026-12-06', received_at, schema, version, build, platform, os, device, ram_gb, locale, country, ?2, install_week, sample, session, records, dropped, facts, errors, steps, replace(replace(body, 'p-12', 'p-big'), ?1, ?2) FROM packets WHERE id = 12"
      )
      .bind(P1, P2),
    test.game
      .prepare(
        "INSERT INTO player_days (day, player, version, platform, country, sample) VALUES ('2026-12-06', ?, '1.0.3', 'android', 'UA', 1)"
      )
      .bind(P1)
  ]);
  return test;
}

/** A schema with progress steps and two free events, one with a dot in its name. */
const withStory = defineSchema({
  version: "1-1-0",
  game: "memory-missing",
  progress: { main: { steps: ["intro", "board"] } },
  economy: { gold: ["wallet", "gold"] },
  events: {
    "album.packOpened": { rarity: ["common", "rare"], cards: "number" },
    taskDone: { count: "number" }
  }
});

/**
 * `withStory` registered, then at 12-05 10:00 `playerA`'s `p-a-1` of eight records (session,
 * progress, free events, economy, a `perf.summary`) and `playerB`'s `p-b-1` with a `progress.fail`
 * and a `game.taskDone`.
 */
async function storyDay(): Promise<Bench> {
  const test = await bench();
  await test.app.analytics.read.projects.registerSchema(test.env, admin, {
    project,
    data: schemaData(withStory)
  });
  at("2026-12-05T10:00:00Z");
  const start = record("session.start", { firstScreenMs: 2100, clock: "server" }, 0);
  const sent = [
    await send(test, {
      ...packet("p-a-1", playerA),
      schema: "1-1-0",
      sentAfter: 100,
      session: { id: "s-a1", sample: 1 },
      records: [
        start,
        record("progress.start", { track: "main", step: "intro", attempt: 1 }, 2),
        record("game.taskDone", { count: 3 }, 4),
        record("economy.earn", gold(10, 120), 5),
        record("game.album.packOpened", { rarity: "rare", cards: 5 }, 6),
        record("perf.summary", { fps: 60, slowShare: 0, textureMb: 100 }, 7),
        record("progress.complete", { track: "main", step: "intro", attempt: 1 }, 8),
        record("session.end", { status: "exited", screen: "board", seconds: 60 }, 60)
      ]
    }),
    await send(test, {
      ...packet("p-b-1", playerB),
      schema: "1-1-0",
      session: { id: "s-b1", sample: 1 },
      records: [
        start,
        record("progress.fail", { track: "main", step: "board", attempt: 2 }, 3),
        record("game.taskDone", { count: 9 }, 5)
      ]
    })
  ];
  for (const answer of sent) expect(answer.body).toMatchObject({ status: "accepted" });
  return test;
}

describe("players.history", { timeout: 60_000 }, () => {
  // Catches another player's records in the answer, an info-level record left out, a family that
  // gets in (`perf.summary`), an order other than newest packet first and last record first, a row
  // without its packet's columns or with a wrong time, a last page that still has a cursor, and an
  // answer that holds a player id.
  it("players.history end to end: packets of two players over two days sent through ingest come back for the named player only, newest first, with the info-level session, purchase and economy records and the error", async () => {
    const test = await twoDays();
    const answer = await history(test, { player: playerA });
    expect(answer.status).toBe(200);
    const page = answer.body;
    expect(pairsOf(page.rows)).toEqual([
      ["p-a-2", "economy.spend"],
      ["p-a-2", "error.exception"],
      ["p-a-2", "session.start"],
      ["p-a-1", "session.end"],
      ["p-a-1", "purchase.done"],
      ["p-a-1", "economy.earn"],
      ["p-a-1", "session.start"]
    ]);
    expect(page.rows.map(row => row.kind)).toEqual([
      "economy",
      "error",
      "session",
      "session",
      "purchase",
      "economy",
      "session"
    ]);
    for (const [index, row] of page.rows.entries()) {
      const newer = index < 3;
      expect(row.day).toBe(newer ? "2026-12-05" : "2026-12-04");
      expect(row.session).toBe(newer ? "s-a2" : "s-a1");
      expect(row).toMatchObject({
        version: "1.0.3",
        platform: "android",
        os: "14",
        device: "SM-A266B",
        ramGb: 4
      });
      expect(keysOf(row)).toEqual([
        "at",
        "atExact",
        "build",
        "commit",
        "day",
        "device",
        "held",
        "index",
        "issue",
        "kind",
        "os",
        "packet",
        "platform",
        "ramGb",
        "receivedAt",
        "record",
        "sentAfter",
        "session",
        "version"
      ]);
      if (newer) {
        const waited = Math.round((100 - row.record.t) * 1000);
        expect(row).toMatchObject({ held: 30, atExact: true });
        expect(row.at).toBe(row.receivedAt - 30_000 - waited);
      } else {
        expect(row).toMatchObject({ held: null, atExact: false });
      }
    }
    expect(page.rows.filter(row => row.record.sev === "info")).toHaveLength(6);
    expect(page.rows[3]?.record.a).toEqual({ status: "exited", screen: "board", seconds: 60 });
    expect(keysOf(page)).toEqual(["more", "range", "rows"]);
    expect(page.more).toBe(false);
    expect(page.range).toEqual({ from: "2026-12-04", to: "2026-12-05" });
    expect(answer.text).not.toContain(playerA);
    expect(answer.text).not.toContain(playerB);
    expect(answer.text).not.toContain("p-b-");
  });

  // Catches a `kinds` filter that is ignored or keeps another kind, and one that changes the walk
  // (another `more` or a cursor).
  it("players.history: kinds keeps the named kinds and changes neither more nor the cursor", async () => {
    const test = await twoDays();
    const all = await history(test, { player: playerA });
    const bought = await history(test, { player: playerA, kinds: ["purchase"] });
    expect(pairsOf(bought.body.rows)).toEqual([["p-a-1", "purchase.done"]]);
    const spent = await history(test, { player: playerA, kinds: ["economy", "error"] });
    expect(pairsOf(spent.body.rows)).toEqual([
      ["p-a-2", "economy.spend"],
      ["p-a-2", "error.exception"],
      ["p-a-1", "economy.earn"]
    ]);
    for (const page of [bought.body, spent.body]) {
      expect(keysOf(page)).toEqual(keysOf(all.body));
      expect(page.more).toBe(all.body.more);
      expect(page.range).toEqual(all.body.range);
    }
  });

  // Catches a progress or game record left out of the answer, a game event with a dotted name
  // given another kind or none, a record returned without its fields, new rows grouped at the end
  // instead of in packet order, `perf.summary` let in with them, and another player's progress or
  // event in the answer.
  it("players.history end to end: a player's progress steps and game events sent through ingest come back as progress and game rows with the whole record, in their place among the other rows", async () => {
    const test = await storyDay();
    const answer = await history(test, { player: playerA });
    expect(answer.status).toBe(200);
    const page = answer.body;
    expect(pairsOf(page.rows)).toEqual([
      ["p-a-1", "session.end"],
      ["p-a-1", "progress.complete"],
      ["p-a-1", "game.album.packOpened"],
      ["p-a-1", "economy.earn"],
      ["p-a-1", "game.taskDone"],
      ["p-a-1", "progress.start"],
      ["p-a-1", "session.start"]
    ]);
    expect(page.rows.map(row => row.kind)).toEqual([
      "session",
      "progress",
      "game",
      "economy",
      "game",
      "progress",
      "session"
    ]);
    expect(page.rows[1]?.record).toEqual({
      name: "progress.complete",
      t: 8,
      sev: "info",
      by: "app",
      a: { track: "main", step: "intro", attempt: 1 }
    });
    expect(page.rows[2]?.record).toEqual({
      name: "game.album.packOpened",
      t: 6,
      sev: "info",
      by: "app",
      a: { rarity: "rare", cards: 5 }
    });
    expect(page.rows[4]?.record).toEqual({
      name: "game.taskDone",
      t: 4,
      sev: "info",
      by: "app",
      a: { count: 3 }
    });
    for (const row of [page.rows[1], page.rows[2]]) {
      expect(keysOf(row ?? {})).toEqual([
        "at",
        "atExact",
        "build",
        "commit",
        "day",
        "device",
        "held",
        "index",
        "issue",
        "kind",
        "os",
        "packet",
        "platform",
        "ramGb",
        "receivedAt",
        "record",
        "sentAfter",
        "session",
        "version"
      ]);
      expect(row).toMatchObject({ day: "2026-12-05", session: "s-a1" });
    }
    expect(page.more).toBe(false);
    expect(keysOf(page)).toEqual(["more", "range", "rows"]);
    expect(answer.text).not.toContain(playerA);
    expect(answer.text).not.toContain("p-b-1");
    expect(answer.text).not.toContain("progress.fail");
  });

  // Catches the guard refusing a new kind, a filter that keeps `game` rows for `progress` or the
  // other way, a list of the four old kinds that lets a new kind in (a console built for 0.10.0
  // keeps its old answer), and a default that is not all six.
  it("players.history: kinds progress and game each alone keep only their rows, the four kinds of 0.10.0 named keep the answer of 0.10.0, and no list changes more, the cursor or the range", async () => {
    const test = await storyDay();
    const all = await history(test, { player: playerA });
    const named = async (kinds: string[]) => {
      const answer = await history(test, { player: playerA, kinds });
      expect(answer.status, kinds.join(",")).toBe(200);
      expect(keysOf(answer.body)).toEqual(keysOf(all.body));
      expect(answer.body.more).toBe(all.body.more);
      expect(answer.body.range).toEqual(all.body.range);
      return answer.body.rows.map(row => row.record.name);
    };
    expect(await named(["progress"])).toEqual(["progress.complete", "progress.start"]);
    expect(await named(["game"])).toEqual(["game.album.packOpened", "game.taskDone"]);
    expect(await named(["progress", "game"])).toEqual([
      "progress.complete",
      "game.album.packOpened",
      "game.taskDone",
      "progress.start"
    ]);
    expect(await named(["session", "purchase", "economy", "error"])).toEqual([
      "session.end",
      "economy.earn",
      "session.start"
    ]);
    expect(await named(["session", "purchase", "economy", "error", "progress", "game"])).toEqual(
      all.body.rows.map(row => row.record.name)
    );
  });

  // Catches a history that drops a record with no fields, or that asks the schema whether an event
  // is declared, and an accepted name of another prefix getting in with the game events.
  it("players.history: a game event the schema does not know, stored through the unknownName accept switch, is a game row with empty fields, and an unknown log event stored the same way is not a row", async () => {
    const test = await bench();
    await test.shared
      .prepare("UPDATE projects SET switches = ?")
      .bind(
        JSON.stringify({
          unknownName: "accept",
          unknownField: "drop-field",
          wrongType: "quarantine"
        })
      )
      .run();
    at("2026-12-05T10:00:00Z");
    const sent = await send(test, {
      ...packet("p-1", playerA),
      records: [
        record("session.start", { firstScreenMs: 2100, clock: "server" }, 0),
        record("game.secretRoom", { door: 3 }, 4),
        record("log.mystery", { door: 3 }, 6)
      ]
    });
    expect(sent.body).toMatchObject({ status: "accepted" });
    const answer = await history(test, { player: playerA });
    expect(answer.status).toBe(200);
    expect(pairsOf(answer.body.rows)).toEqual([
      ["p-1", "game.secretRoom"],
      ["p-1", "session.start"]
    ]);
    expect(answer.body.rows[0]?.kind).toBe("game");
    expect(answer.body.rows[0]?.record).toEqual({
      name: "game.secretRoom",
      t: 4,
      sev: "info",
      by: "app",
      a: {}
    });
    expect(answer.text).not.toContain("log.mystery");
  });

  // Catches a history open to a role other than admin.
  it("players.history is refused for dev and read with 403 forbidden and answers admin", async () => {
    const test = await bench();
    at("2026-12-05T10:00:00Z");
    await send(test, packet("p-1", playerA));
    for (const role of ["dev", "read"] as const) {
      const answer = await readHttp(test, role, route, { player: playerA });
      expect(answer, role).toMatchObject({ status: 403, body: { error: "forbidden" } });
    }
    const answer = await history(test, { player: playerA });
    expect(answer.status).toBe(200);
    expect(pairsOf(answer.body.rows)).toEqual([["p-1", "session.start"]]);
  });

  // Catches a walk that does not reach the ids below `playerCallIds` from the top, one that reads
  // an id twice or skips one, a window with no packet of the player that ends the chain, another
  // player's packet in it, and a cursor outside the held ids that is refused.
  it("players.history pages newest first over the playerCallIds boundary: every record exactly once, then more is false with no cursor", async () => {
    const test = await farDay();
    const range = { from: "2026-12-03", to: "2026-12-06" };
    const first = await history(test, { player: P1 });
    expect(first.status).toBe(200);
    expect(first.body).toEqual({ rows: [], more: true, cursor: "50001", range });
    const second = await history(test, { player: P1, cursor: "50001" });
    expect(second.status).toBe(200);
    expect(keysOf(second.body)).toEqual(["more", "range", "rows"]);
    expect(second.body).toMatchObject({ more: false, range });
    // Both calls together: each of P1's 12 history records once, in order, and nothing else
    // (`perf.summary` of `p-3` is not a row).
    expect(pairsOf([...first.body.rows, ...second.body.rows])).toEqual([
      ["p-12", "economy.spend"],
      ["p-12", "session.start"],
      ["p-11", "session.start"],
      ["p-3", "session.end"],
      ["p-3", "progress.complete"],
      ["p-3", "progress.start"],
      ["p-3", "purchase.done"],
      ["p-3", "economy.spend"],
      ["p-3", "economy.spend"],
      ["p-3", "session.start"],
      ["p-1", "economy.spend"],
      ["p-1", "session.start"]
    ]);
    expect(second.text).not.toContain("p-big");
    const outside = await history(test, { player: P1, cursor: "0" });
    expect(outside).toMatchObject({ status: 200, body: { rows: [], more: false, range } });
  });

  // Catches a packet bound counted per statement and not over the batch (300 packets, not 200),
  // a next call that starts above the last packet returned (a packet twice) or below it (one
  // lost), and a `kinds` filter that changes the cursor.
  it("players.history returns at most searchPagePackets packets a call and the next call goes on below the last one: every packet exactly once", async () => {
    const test = await twoRanges();
    const calls = watchGame(test);

    const first = await history(test, { player: playerA });
    expect(first.status).toBe(200);
    const batches = calls.filter(call => call.sql.some(sql => sql.includes("ORDER BY id DESC")));
    expect(batches).toHaveLength(1);
    expect(batches[0]?.values).toEqual([
      [152, 252, playerA, searchPagePackets],
      [1, 152, playerA, searchPagePackets]
    ]);
    expect(idsOf(first.body)).toEqual(down(251, 52));
    expect(first.body).toMatchObject({ more: true, cursor: "52" });

    const second = await history(test, { player: playerA, cursor: "52" });
    expect(idsOf(second.body)).toEqual([...down(51, 3), 1]);
    expect(keysOf(second.body)).toEqual(["more", "range", "rows"]);
    expect(second.body.more).toBe(false);
    const all = [...idsOf(first.body), ...idsOf(second.body)];
    expect(new Set(all).size).toBe(250);
    expect(all).toHaveLength(250);
    expect(`${first.text}${second.text}`).not.toContain('"p-b"');

    const none = await history(test, { player: playerA, kinds: ["purchase"] });
    expect(none.body).toMatchObject({ rows: [], more: true, cursor: "52" });
  });

  // Catches bodies fetched past the packet bound: a range read with its bodies (each statement
  // has its own limit, so two ranges send 250 bodies to keep 200), a body read of more ids than the
  // page keeps, or of ids other than the newest ones.
  it("players.history requests the bodies of at most searchPagePackets packets from D1 when the ranges hold more of the player", async () => {
    const test = await twoRanges();
    const calls = watchGame(test);
    const first = await history(test, { player: playerA });
    expect(first.status).toBe(200);
    // Every statement of the call that reads `body` names its ids, at most `bodyStatementIds`.
    const reads = calls.flatMap(call =>
      call.sql.flatMap((sql, index) => (sql.includes("body") ? [call.values[index] ?? []] : []))
    );
    const asked = reads.map(values => JSON.parse(String(values[0])) as number[]);
    for (const [index, ids] of asked.entries()) {
      expect(reads[index]?.[1]).toBe(playerA);
      expect(ids.length).toBeLessThanOrEqual(bodyStatementIds);
    }
    expect(asked.flat()).toEqual(down(251, 52));
    expect(asked.flat().length).toBeLessThanOrEqual(searchPagePackets);
  });

  // Catches a `forget` row written after the read of what is held that does not stop the call
  // from answering the player's records: the body read must check it again.
  it("players.history: a forget row written after the read of what is held leaves the call with no row of the player", async () => {
    const test = await readBench();
    const race = raceBefore(
      test,
      call => call.batch === 2,
      () =>
        test.game
          .prepare("INSERT INTO forget (player, day, pass) VALUES (?, '2026-12-05', 0)")
          .bind(P1)
          .run()
    );
    const answer = await history(test, { player: P1 });
    race.restore();
    expect(answer.status).toBe(200);
    expect(answer.body.rows).toEqual([]);
    // The body batch still ran: the empty answer is its forget check, not a skipped read.
    expect(race.batches()).toBe(3);
    expect(await heldOf(test.game, P1)).toMatchObject({ forget: 1 });
  });

  // Catches a history answered for an id nobody has, and one answered while the deletion a game
  // asked for runs, also once a late packet made the `players` row again.
  it("players.history of an unknown id is 404, and of an id with a forget row is 404 also after a late packet re-made its players row", async () => {
    const test = await sweepBench();
    const notFound = { status: 404, body: { error: "not-found" } };
    expect(await history(test, { player: playerC })).toMatchObject(notFound);
    const known = await history(test, { player: playerA });
    expect(known.status).toBe(200);
    await forget(test, playerA);
    expect(await history(test, { player: playerA })).toMatchObject(notFound);
    await send(test, packet("p-a-late", playerA));
    expect(await heldOf(test.game, playerA)).toMatchObject({ players: 1, forget: 1 });
    expect(await history(test, { player: playerA })).toMatchObject(notFound);
    const other = await history(test, { player: playerB });
    expect(other.status).toBe(200);
  });

  // Catches a cursor, a kinds list or an id the guard lets through, a malformed cursor of an
  // unknown id answered 404 (the guard must refuse first), and an id taken from a URL.
  it("players.history: a cursor that is not digits, a kinds list that is empty, repeated or unknown, and an id that is not 22 characters are 400 bad-input", async () => {
    const test = await readBench();
    const bodies: object[] = [];
    for (const cursor of ["abc", "1e3", "-5", "12345678901234567", "", 5]) {
      bodies.push({ player: P1, cursor }, { player: playerC, cursor });
    }
    for (const kinds of [[], ["session", "session"], ["log"], "session"]) {
      bodies.push({ player: P1, kinds });
    }
    bodies.push({ player: `${P1}x` }, { player: P1.slice(1) }, {}, { id: P1 });
    for (const body of bodies) {
      const answer = await readHttp(test, "admin", route, body);
      expect(answer, JSON.stringify(body)).toMatchObject({
        status: 400,
        body: { error: "bad-input" }
      });
    }
    const query = await readHttp(test, "admin", `${route}?player=${P1}`, {});
    expect(query).toMatchObject({ status: 400, body: { error: "bad-input" } });
  });

  // Catches an audit row that holds the id, one that drops the cursor or the kinds, and a refused
  // call that leaves no row.
  it("players.history: the audit row holds the hash of the id with the cursor and the kinds, never the id; refused calls are audited too", async () => {
    const test = await readBench();
    await readHttp(test, "admin", route, { player: P1, kinds: ["error"], cursor: "50001" });
    await readHttp(test, "dev", route, { player: P1 });
    await readHttp(test, "admin", route, { player: P1, cursor: "abc" });
    const logged = await auditRows(test.shared);
    const details = logged.filter(row => row.method === "players.history").map(row => row.detail);
    expect(details).toEqual([
      { player: playerHash(P1), kinds: ["error"], cursor: "50001" },
      { error: "forbidden" },
      { error: "bad-input" }
    ]);
    expect(JSON.stringify(logged)).not.toContain(P1);
  });

  // Catches a player with no held day answered as unknown, or with `range` of something.
  it("players.history of a player with no held day answers no rows, range null and more false", async () => {
    const test = await bench();
    at("2026-12-05T10:00:00Z");
    await send(test, packet("p-1", playerA));
    await test.game.prepare("DELETE FROM player_days WHERE player = ?").bind(playerA).run();
    const answer = await history(test, { player: playerA });
    expect(answer.status).toBe(200);
    expect(answer.body).toEqual({ rows: [], more: false, range: null });
  });

  // Catches a history that makes more D1 calls than the five it is bounded by: a read per range,
  // a second read of what is held, a statement run outside the batch, bodies read one by one. P1
  // has 12 rows (2 + 7 + 1 + 2): the progress and game rows add rows, never calls.
  it("players.history makes 5 D1 calls on a fresh isolate: the lookup, the read of what is held, one batch of packet columns, one batch of bodies and the audit row", async () => {
    const test = await readBench();
    const { env, log } = tracked(test.env);
    const app = test.newApp();
    const answer = await app.analytics.read.players.history(env as never, admin, {
      project,
      player: P1
    });
    expect(answer).toMatchObject({ ok: true, value: { more: false } });
    expect(answer.ok && answer.value.rows).toHaveLength(12);
    expect(log.calls).toBe(5);
  });

  // Catches a change of the export's statement through the new parameter of `playerPackets`, a
  // history range statement without the range condition, the newest order or the packet bound, or
  // with the body, and a body read that is not by the ids kept, of the player, with the forget check.
  it("players.export runs the statement it ran before, and players.history the same range condition newest first with a limit and no body, then the bodies of the ids kept", async () => {
    const test = await readBench();
    const calls = watchGame(test);
    const part = await readHttp(test, "admin", `${game}/players/export`, { id: P1 });
    expect(part.status).toBe(200);
    const exported = calls[1];
    expect(exported?.sql.at(-1)).toContain("issue_players");
    const exportSql = exported?.sql.slice(0, -1) ?? [];
    expect(exportSql).toHaveLength(3);
    for (const sql of exportSql) {
      expect(sql).toBe(
        "SELECT body, received_at AS received FROM packets WHERE id >= ? AND id < ? AND player = ? ORDER BY id"
      );
    }
    calls.length = 0;
    const page = await history(test, { player: P1 });
    expect(page.status).toBe(200);
    expect(calls).toHaveLength(3);
    const read = calls[1];
    expect(read?.sql).toHaveLength(3);
    for (const [index, sql] of (read?.sql ?? []).entries()) {
      expect(sql).toBe(
        "SELECT id, day, version, platform, os, device, ram_gb AS ramGb, session FROM packets WHERE id >= ? AND id < ? AND player = ? ORDER BY id DESC LIMIT ?"
      );
      expect(read?.values[index]?.at(-1)).toBe(searchPagePackets);
    }
    // P1's packets 12, 11, 3 and 1 of the fixture, newest first, in one statement.
    expect(calls[2]?.sql).toEqual([
      "SELECT id, body, received_at AS received, errors, (SELECT json_group_object(CASE WHEN e.type = 'object' THEN e.value ->> 'raw' END, (SELECT r.issue FROM issue_raw r WHERE r.raw = CASE WHEN e.type = 'object' THEN e.value ->> 'raw' END)) FROM json_each(CASE WHEN json_valid(packets.errors) THEN packets.errors END) e WHERE e.key < 10 AND CASE WHEN e.type = 'object' THEN e.value ->> 'raw' END IS NOT NULL) AS issues FROM packets WHERE id IN (SELECT value FROM json_each(?1)) AND player = ?2 AND NOT EXISTS (SELECT 1 FROM forget WHERE player = ?2)"
    ]);
    expect(calls[2]?.values).toEqual([["[12,11,3,1]", P1]]);
  });

  // Catches a cursor that reaches the audit row raw (a player id pasted there by mistake) or the
  // game database.
  it("players.history: a player id pasted as the cursor is refused at the guard and no audit row holds a raw id", async () => {
    const test = await readBench();
    const calls = watchGame(test);
    const answer = await readHttp(test, "admin", route, { player: P1, cursor: P2 });
    expect(answer).toMatchObject({ status: 400, body: { error: "bad-input" } });
    const logged = await auditRows(test.shared);
    const own = logged.filter(row => row.method === "players.history");
    expect(own.map(row => row.detail)).toEqual([{ error: "bad-input" }]);
    expect(JSON.stringify(logged)).not.toContain(P1);
    expect(JSON.stringify(logged)).not.toContain(P2);
    expect(calls).toEqual([]);
  });

  // Catches a full page of typical packets that the method cannot parse or answer: a bound that
  // stops early, rows lost on the way, or a page that says more is left with no id below it.
  it("players.history answers one full page of searchPagePackets packets of the typical 13 KB size", {
    timeout: 120_000
  }, async () => {
    const test = await bench();
    at("2026-12-05T10:00:00Z");
    // Eight distinct errors (`limits.errors` is 10), each stack under its 2 000 characters.
    const frames = Array.from(
      { length: 16 },
      (_, index) =>
        `frame${index} (https://g.test/assets/game-${"a1b2c3d4".repeat(9)}.js:1:${index})`
    );
    const errors = Array.from({ length: 8 }, (_, index) =>
      errorRecord(`Error${index}`, `failure number ${index}`, frames)
    );
    const sent = await send(test, {
      ...packet("p-1", playerA),
      records: [record("session.start", { firstScreenMs: 2100, clock: "server" }, 0), ...errors]
    });
    expect(sent.body).toMatchObject({ status: "accepted" });
    const [size] = await rows<{ bytes: number }>(
      test.game,
      "SELECT length(body) AS bytes FROM packets WHERE id = 1"
    );
    expect(size?.bytes).toBeGreaterThanOrEqual(13_000);
    await copyRowOne(test, 2, searchPagePackets);
    const answer = await history(test, { player: playerA });
    expect(answer.status).toBe(200);
    expect(new Set(answer.body.rows.map(row => row.packet)).size).toBe(searchPagePackets);
    expect(answer.body.rows).toHaveLength(searchPagePackets * (1 + errors.length));
    expect(answer.body.more).toBe(false);
    expect(keysOf(answer.body)).toEqual(["more", "range", "rows"]);
  });
});
