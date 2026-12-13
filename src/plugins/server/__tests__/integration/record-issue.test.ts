/* oxlint-disable unicorn/no-null -- `issue: null` is the wire value of a record with no issue */
// The issue id and the index on the rows of `records.search` and `players.history`, and
// `records.get`, one record by its address (change `2026-12-13-issue-id-on-rows`). Issue ids are
// made the way `issues.test.ts` makes them: packets through ingest, yesterday's night marked done,
// the hourly run that resolves every raw fingerprint. A state the run does not leave is set by SQL.
import { describe, expect, it } from "vitest";
import type { Packet, PacketRecord } from "../../../../protocol";
import { limits } from "../../../../protocol";
import { playerHash } from "../../hash";
import { emptyNewest, searchPackets } from "../../store";
import type { Actor, ReadResult } from "../../types";
import { tracked } from "./calls-bench";
import { errorRecord } from "./errors-kit";
import {
  at,
  type Bench,
  bench,
  nightsDone,
  packet,
  playerA,
  project,
  record,
  send
} from "./harness";
import { auditRows, keysOf, readHttp, statusOf } from "./read-bench";

const dev: Actor = { id: "dev@example.com", role: "dev" };
const admin: Actor = { id: "admin@example.com", role: "admin" };
const today = { from: "2026-12-05", to: "2026-12-05" };
const game = `/v1/read/projects/${project}`;
const start = record("session.start", { firstScreenMs: 2100, clock: "server" }, 0);
const errorA = errorRecord("TypeError", "x is undefined", ["f (https://g.test/a.js:1:1)"]);
const errorB = errorRecord("RangeError", "bad index", ["q (https://g.test/b.js:7:9)"]);
/** A warn record that is not an error: no issue counts it. */
const warn: PacketRecord = { name: "log.unknown", t: 5, sev: "warn", by: "app", a: {} };

/** A packet of `playerA` with a `session.start` and then the given records. */
function withRecords(id: string, records: Packet["records"]): Packet {
  return { ...packet(id, playerA), records: [start, ...records] };
}

/**
 * Sends the packets on 2026-12-05 at 10:00, marks the night of 12-04 done and runs the hourly run,
 * which resolves every raw fingerprint to an issue.
 */
async function resolved(test: Bench, packets: readonly Packet[]): Promise<void> {
  await sent(test, packets);
  await nightsDone(test.game, "2026-12-04");
  await test.app.analytics.rollup.hourly(test.env);
}

/** Sends the packets on 2026-12-05 at 10:00, each answered `200`. */
async function sent(test: Bench, packets: readonly Packet[]): Promise<void> {
  at("2026-12-05T10:00:00Z");
  for (const each of packets) {
    const answer = await send(test, each);
    expect(answer.status).toBe(200);
  }
}

/** The value of an answer that must be `ok`. */
function okValue<T>(result: ReadResult<T>): T {
  if (!result.ok) throw new Error(`refused ${result.status} ${result.error}`);
  return result.value;
}

/** The rows of today's `records.search` as dev. */
async function searchRows(test: Bench) {
  const found = await test.app.analytics.read.records.search(test.env, dev, {
    project,
    range: today
  });
  return okValue(found).rows;
}

/** The ids of today's `issues.list`, by the issue's error type. */
async function issueIds(test: Bench): Promise<Map<string, string>> {
  const listed = await test.app.analytics.read.issues.list(test.env, dev, {
    project,
    range: today,
    sort: "last"
  });
  return new Map(okValue(listed).rows.map(row => [row.type, row.id]));
}

describe("records: the issue id on a row", () => {
  // Catches the id read by a second statement or by one query per packet: a page that costs more
  // calls. The number is the one the code made before the change: the project look-up, the ids of
  // the range, the packets of the window and the audit row.
  it("records.search makes 4 D1 calls on a fresh isolate for a page with an error whose issue is resolved", async () => {
    const test = await bench();
    await resolved(test, [withRecords("p-err", [errorA])]);
    const { env, log } = tracked(test.env);
    const app = test.newApp();
    const found = await app.analytics.read.records.search(env as never, dev, {
      project,
      range: today
    });
    expect(found.ok && found.value.rows).toHaveLength(1);
    expect(log.calls).toBe(4);
  });

  // Catches the raw fingerprint or a row id returned as the id, a number and not the string, and a
  // look-up in the wrong column.
  it("records.search: the row of an error carries the id issues.list gives its issue, and issues.get of that id answers its type", async () => {
    const test = await bench();
    await resolved(test, [withRecords("p-err", [errorA])]);
    const [row] = await searchRows(test);
    const ids = await issueIds(test);
    const id = ids.get("TypeError");
    expect(typeof id).toBe("string");
    expect(row?.issue).toBe(id);
    const issue = await test.app.analytics.read.issues.get(test.env, dev, {
      project,
      issue: id ?? ""
    });
    expect(okValue(issue).type).toBe("TypeError");
  });

  // Catches a missing key (the console cannot tell "no id yet" from an old server), a 503 when
  // `issue_raw` has no row or a row with no issue, and a packet with no errors that breaks the
  // statement of the page.
  it("records.search: before the hourly run, and for a fingerprint whose issue_raw row has no issue, every row has issue null and the page answers", async () => {
    const test = await bench();
    await sent(test, [withRecords("p-err", [errorA]), withRecords("p-warn", [warn])]);
    const before = await searchRows(test);
    expect(before.map(row => row.packet).toSorted()).toEqual(["p-err", "p-warn"]);
    for (const row of before) expect(row).toHaveProperty("issue", null);

    await nightsDone(test.game, "2026-12-04");
    await test.app.analytics.rollup.hourly(test.env);
    await test.game.prepare("UPDATE issue_raw SET issue = NULL").run();
    const after = await searchRows(test);
    expect(after).toHaveLength(2);
    for (const row of after) expect(row).toHaveProperty("issue", null);
  });

  // Catches one id for a packet with two errors, and the second record of an entry (other deeper
  // frames, the same key) left without an id.
  it("records.search: a packet with error A, error B and A again gives the rows A's id, B's id and A's id, each the id issues.list shows", async () => {
    const test = await bench();
    const again = errorRecord("TypeError", "x is undefined", [
      "f (https://g.test/a.js:1:1)",
      "h (https://g.test/c.js:3:3)"
    ]);
    await resolved(test, [withRecords("p-two", [errorA, errorB, again])]);
    const ids = await issueIds(test);
    const idA = ids.get("TypeError");
    const idB = ids.get("RangeError");
    expect(idA).not.toBe(idB);
    const rows = await searchRows(test);
    expect(rows.map(row => row.issue)).toEqual([idA, idB, idA]);
    expect(rows.map(row => row.index)).toEqual([1, 2, 3]);
  });

  // Catches a cap that is missing in SQL (the cost bound is gone), off by one, or applied to
  // records in place of entries.
  it("searchPackets looks up the first limits.errors entries of a packet: the rows of those read their ids and the row of the next reads null", async () => {
    const test = await bench();
    const errors = Array.from({ length: limits.errors + 1 }, (_, index) =>
      errorRecord(`E${index}Error`, "boom", ["f (https://g.test/a.js:1:1)"])
    );
    await sent(test, [withRecords("p-many", errors)]);
    // Every raw fingerprint linked to an issue numbered by its entry: a state no run leaves.
    await test.game
      .prepare(
        "INSERT INTO issue_raw (raw, issue, build, platform, type, message, frames, first_day, last_day) SELECT e.value ->> 'raw', e.key + 1, 31, 'android', 'T', 'm', '[]', '2026-12-05', '2026-12-05' FROM packets, json_each(packets.errors) e WHERE packets.packet = 'p-many'"
      )
      .run();
    const [found] = await searchPackets(test.game, { from: 1, to: 2 }, "", []);
    const issues: Record<string, number> = JSON.parse(found?.links?.issues ?? "{}");
    expect(Object.keys(issues)).toHaveLength(limits.errors);
    const rows = await searchRows(test);
    const linked = Array.from({ length: limits.errors }, (_, index) => String(index + 1));
    expect(rows.map(row => row.issue)).toEqual([...linked, null]);
  });

  // Catches one bad row that turns a whole page into `503` `stale`: a stored `errors` value that is
  // not JSON, an entry without a raw, an element that is not an object.
  it("records.search: three packets whose errors column is damaged read issue null and the fourth keeps its id", async () => {
    const test = await bench();
    const ids = ["p-1", "p-2", "p-3", "p-4"];
    await resolved(
      test,
      ids.map(id => withRecords(id, [errorA]))
    );
    const damage = [
      ["not json", "p-1"],
      ["[{}]", "p-2"],
      ['["abc"]', "p-3"]
    ];
    for (const [errors, id] of damage) {
      await test.game
        .prepare("UPDATE packets SET errors = ? WHERE packet = ?")
        .bind(errors, id)
        .run();
    }
    const rows = await searchRows(test);
    const issues = await issueIds(test);
    const byPacket = new Map(rows.map(row => [row.packet, row.issue]));
    expect(byPacket).toEqual(
      new Map([
        ["p-4", issues.get("TypeError")],
        ["p-3", null],
        ["p-2", null],
        ["p-1", null]
      ])
    );
    expect(byPacket.get("p-4")).toEqual(expect.any(String));
  });
});

describe("records: the issue id and the index on a history row", () => {
  // Catches the bodies statement left without the two columns (every history row `null`), and an
  // id on a row that is not an error.
  it("players.history: the row of an error carries the id issues.list gives, the session.start row of the same packet null", async () => {
    const test = await bench();
    await resolved(test, [withRecords("p-err", [errorA])]);
    const ids = await issueIds(test);
    const id = ids.get("TypeError");
    const page = okValue(
      await test.app.analytics.read.players.history(test.env, admin, { project, player: playerA })
    );
    expect(page.rows.map(row => [row.record.name, row.issue])).toEqual([
      ["error.exception", id],
      ["session.start", null]
    ]);
    expect(id).toEqual(expect.any(String));
  });

  // Catches an index counted after the filter of `records.search` or after the reversal of
  // `players.history`: the address would open another record.
  it("the index of a records.search row and of every players.history row opens its record in records.session", async () => {
    const test = await bench();
    await sent(test, [withRecords("p-idx", [errorA, warn, errorB])]);
    const session = okValue(
      await test.app.analytics.read.records.session(test.env, dev, { project, packet: "p-idx" })
    );
    const searched = await searchRows(test);
    const history = okValue(
      await test.app.analytics.read.players.history(test.env, admin, { project, player: playerA })
    ).rows;
    expect(searched.map(row => row.index)).toEqual([1, 2, 3]);
    expect(history.map(row => row.index)).toEqual([3, 1, 0]);
    for (const row of [...searched, ...history]) {
      expect(session.records[row.index]).toEqual(row.record);
    }
  });
});

describe("records.get: one record by its address", () => {
  // Catches a trail that holds the record itself or the records after it, a time worked out for
  // another record, a row built apart from the row of records.search, and a `links` or `player`
  // key in the answer.
  it("records.get: the answer is the records.search row of the record and the stored records before it", async () => {
    const test = await bench();
    await resolved(test, [withRecords("p-get", [errorA, errorB])]);
    const rows = await searchRows(test);
    const row = rows.find(each => each.index === 2);
    const view = okValue(
      await test.app.analytics.read.records.get(test.env, dev, {
        project,
        packet: "p-get",
        index: 2
      })
    );
    const { trail, ...asRow } = view;
    expect(asRow).toEqual(row);
    expect(view.issue).toEqual(expect.any(String));
    expect(trail).toEqual([start, errorA]);
    expect(keysOf(view)).toEqual([...keysOf(row ?? {}), "trail"].toSorted());
  });

  // Catches a `500` or `503` from parsing an emptied body, and an emptied row answered as a record.
  it("records.get is 404 not-found for an unknown packet, and for an emptied packet by its id and by gone:<id>", async () => {
    const test = await bench();
    await sent(test, [withRecords("p-get", [errorA])]);
    const get = (packetId: string) =>
      test.app.analytics.read.records.get(test.env, dev, { project, packet: packetId, index: 0 });
    const notFound = { ok: false, status: 404, error: "not-found" };
    expect(await get("p-none")).toEqual(notFound);
    expect(await get("p-get")).toMatchObject({ ok: true });
    await test.game.batch([emptyNewest(test.game, "id = ?", [1])]);
    expect(await get("p-get")).toEqual(notFound);
    expect(await get("gone:1")).toEqual(notFound);
  });

  // Catches a `200` with no `record` key for an index past the end.
  it("records.get is 404 not-found for an index equal to the number of records, and 200 for the last one", async () => {
    const test = await bench();
    await sent(test, [withRecords("p-get", [errorA])]);
    const get = (index: number) =>
      test.app.analytics.read.records.get(test.env, dev, { project, packet: "p-get", index });
    expect(await get(2)).toEqual({ ok: false, status: 404, error: "not-found" });
    expect(okValue(await get(1)).record).toEqual(errorA);
  });

  // Catches `Number("")`, `parseInt("2abc")` or a number in another notation reading a record the
  // caller did not name, and a query string taken as input.
  it("records.get over HTTP: an index text that is not the plain decimal of a whole number is 400 bad-input, and 2 reads record 2", async () => {
    const test = await bench();
    await sent(test, [withRecords("p-get", [errorA, errorB])]);
    const route = `${game}/packets/p-get/records`;
    for (const text of ["02", "2.0", "1e2", "2abc", "-1", "abc", "2?x=1"]) {
      const answer = await readHttp(test, "dev", `${route}/${text}`);
      expect(answer, text).toMatchObject({ status: 400, body: { error: "bad-input" } });
    }
    const two = await readHttp(test, "dev", `${route}/2`);
    expect(two).toMatchObject({ status: 200, body: { index: 2, record: errorB } });
  });

  // Catches one route taking the other's requests.
  it("the packet route answers the whole packet and the record route one record, for the same packet id", async () => {
    const test = await bench();
    await sent(test, [withRecords("p-get", [errorA])]);
    const whole = await readHttp(test, "dev", `${game}/packets/p-get`);
    const one = await readHttp(test, "dev", `${game}/packets/p-get/records/0`);
    expect(whole.status).toBe(200);
    expect(keysOf(whole.body as object)).toContain("records");
    expect(keysOf(whole.body as object)).not.toContain("record");
    expect(one.status).toBe(200);
    expect(keysOf(one.body as object)).toEqual(expect.arrayContaining(["record", "trail"]));
    expect(keysOf(one.body as object)).not.toContain("records");
  });

  // Catches a call that leaves no trace of which record was read, an index stored as text, and a
  // player id or its hash in the audit row.
  it("records.get: the audit row holds the packet and the index as a number, with the error of a refusal, and no player id or hash", async () => {
    const test = await bench();
    await sent(test, [withRecords("p-get", [errorA])]);
    const route = `${game}/packets/p-get/records`;
    expect(await statusOf(readHttp(test, "dev", `${route}/1`))).toBe(200);
    expect(await statusOf(readHttp(test, "dev", `${route}/9`))).toBe(404);
    expect(await statusOf(readHttp(test, "dev", `${route}/x`))).toBe(400);
    const audit = await auditRows(test.shared);
    const logged = audit.filter(row => row.method === "records.get");
    expect(logged.map(row => row.detail)).toEqual([
      { packet: "p-get", index: 1 },
      { packet: "p-get", index: 9, error: "not-found" },
      { error: "bad-input" }
    ]);
    const text = JSON.stringify(logged);
    expect(text).not.toContain(playerA);
    expect(text).not.toContain(playerHash(playerA));
  });

  // Catches a second statement for the id, or the packet read twice.
  it("records.get makes as many D1 calls on a fresh isolate as records.session of the same packet", async () => {
    const test = await bench();
    await resolved(test, [withRecords("p-get", [errorA])]);
    const input = { project, packet: "p-get" };
    const session = tracked(test.env);
    const one = await test
      .newApp()
      .analytics.read.records.session(session.env as never, dev, input);
    const record = tracked(test.env);
    const view = await test
      .newApp()
      .analytics.read.records.get(record.env as never, dev, { ...input, index: 1 });
    expect([one.ok, view.ok]).toEqual([true, true]);
    expect(record.log.calls).toBe(session.log.calls);
  });
});
