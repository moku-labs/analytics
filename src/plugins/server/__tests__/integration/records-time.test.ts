/* oxlint-disable unicorn/no-null -- `held: null` is the wire value under test */
// The time of a record in the read answers (delta T4): `records.search` rows carry `receivedAt`,
// `sentAfter`, `held`, `at` and `atExact`; `records.session` and the packets of `players.export`
// carry `receivedAt`. Ingest keeps a valid `held` in the stored body; some tests below send it
// through ingest, the others write it into `packets.body` to set an exact value.
import { describe, expect, it } from "vitest";
import type { Actor } from "../../types";
import { errorRecord } from "./errors-kit";
import { at, bench, packet, playerA, project, rows, send } from "./harness";

const dev: Actor = { id: "dev@example.com", role: "dev" };
const admin: Actor = { id: "admin@example.com", role: "admin" };
const today = { from: "2026-12-05", to: "2026-12-05" };

/** The `received_at` column of a packet. */
async function receivedOf(game: D1Database, id: string): Promise<number> {
  const [row] = await rows<{ received: number }>(
    game,
    "SELECT received_at AS received FROM packets WHERE packet = ?",
    id
  );
  return row?.received ?? Number.NaN;
}

describe("records: the time of a record", { timeout: 30_000 }, () => {
  // Catches an `at` that leaves out the wait on the phone or the record's place in the session
  // (or counts either in seconds instead of ms), `held` read from the wrong place, `atExact` true
  // for a packet without `held`, and the received time of one packet given to another.
  it("records.search: at counts held and sentAfter - t; without held it is approximate", async () => {
    const test = await bench();
    const error = { ...errorRecord("TypeError", "x is undefined", ["f (a.js:1:1)"]), t: 40 };
    at("2026-12-05T10:00:00Z");
    await send(test, packet("p-held", playerA, { sentAfter: 100, records: [error] }));
    at("2026-12-05T10:05:00Z");
    await send(test, packet("p-old", playerA, { sentAfter: 100, records: [error] }));
    await test.game
      .prepare("UPDATE packets SET body = json_set(body, '$.held', 7200) WHERE packet = 'p-held'")
      .run();
    const heldAt = await receivedOf(test.game, "p-held");
    const oldAt = await receivedOf(test.game, "p-old");
    expect(heldAt).toBe(Date.parse("2026-12-05T10:00:00Z"));
    expect(oldAt).toBe(Date.parse("2026-12-05T10:05:00Z"));

    const found = await test.app.analytics.read.records.search(test.env, dev, {
      project,
      range: today
    });
    if (!found.ok) throw new Error(`refused ${found.status}`);
    const byPacket = new Map(found.value.rows.map(row => [row.packet, row]));
    expect(byPacket.get("p-held")).toMatchObject({
      receivedAt: heldAt,
      sentAfter: 100,
      held: 7200,
      at: heldAt - 7_200_000 - 60_000,
      atExact: true,
      record: { name: "error.exception", t: 40 }
    });
    expect(byPacket.get("p-old")).toMatchObject({
      receivedAt: oldAt,
      sentAfter: 100,
      held: null,
      at: oldAt - 60_000,
      atExact: false
    });
  });

  // Catches `checkPacket` not keeping `held` in the stored body, so a packet that came through
  // ingest reaches the read with no `held` and an approximate time; and a negative `held` that
  // refuses the packet instead of being dropped.
  it("a packet sent through ingest keeps its held; a negative held is accepted and dropped", async () => {
    const test = await bench();
    const error = { ...errorRecord("TypeError", "x is undefined", ["f (a.js:1:1)"]), t: 40 };
    at("2026-12-05T10:00:00Z");
    const kept = await send(
      test,
      packet("p-kept", playerA, { sentAfter: 100, held: 7200, records: [error] })
    );
    at("2026-12-05T10:05:00Z");
    const negative = await send(
      test,
      packet("p-negative", playerA, { sentAfter: 100, held: -1, records: [error] })
    );
    expect([kept.status, negative.status]).toEqual([200, 200]);
    const keptAt = await receivedOf(test.game, "p-kept");
    const negativeAt = await receivedOf(test.game, "p-negative");
    expect(keptAt).toBe(Date.parse("2026-12-05T10:00:00Z"));
    expect(negativeAt).toBe(Date.parse("2026-12-05T10:05:00Z"));

    const found = await test.app.analytics.read.records.search(test.env, dev, {
      project,
      range: today
    });
    if (!found.ok) throw new Error(`refused ${found.status}`);
    const byPacket = new Map(found.value.rows.map(row => [row.packet, row]));
    expect(byPacket.get("p-kept")).toMatchObject({
      held: 7200,
      at: keptAt - 7_200_000 - 60_000,
      atExact: true
    });
    expect(byPacket.get("p-negative")).toMatchObject({
      held: null,
      at: negativeAt - 60_000,
      atExact: false
    });
  });

  // Catches a stored packet read without its received time, in the one-packet read and in the
  // export, and a `held` of the stored body dropped on the way out.
  it("records.session and players.export packets carry receivedAt", async () => {
    const test = await bench();
    at("2026-12-05T10:00:00Z");
    await send(test, packet("p-1", playerA, { sentAfter: 100 }));
    await test.game
      .prepare("UPDATE packets SET body = json_set(body, '$.held', 12.5) WHERE packet = 'p-1'")
      .run();
    const received = Date.parse("2026-12-05T10:00:00Z");

    const one = await test.app.analytics.read.records.session(test.env, dev, {
      project,
      packet: "p-1"
    });
    expect(one).toMatchObject({
      ok: true,
      value: { packet: "p-1", receivedAt: received, held: 12.5 }
    });

    const part = await test.app.analytics.read.players.export(test.env, admin, {
      project,
      id: playerA
    });
    if (!part.ok) throw new Error(`refused ${part.status}`);
    expect(part.value.packets.map(each => [each.packet, each.receivedAt])).toEqual([
      ["p-1", received]
    ]);
  });
});
