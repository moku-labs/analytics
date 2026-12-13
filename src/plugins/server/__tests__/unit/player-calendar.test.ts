// The time of a record and the calendar of one accepted packet (`recordAt`, `calendarOf`): the
// day a record happened on by server time, the bound of how far back a cell may lie, the two days a
// packet may write, and no throw on numbers a `Date` cannot hold.
import { describe, expect, it } from "vitest";
import type { Packet, PacketRecord } from "../../../../protocol";
import { calendarOf, recordAt } from "../../player-calendar";

const today = "2026-12-13";

/** A record with the usual envelope fields. */
function record(name: string, t: number, a: PacketRecord["a"] = {}): PacketRecord {
  return { name, t, sev: "info", by: "app", a };
}

/** A packet of the given time fields and records. */
function packet(patch: Partial<Packet>): Packet {
  return {
    packet: "p-1",
    schema: "1-0-0",
    sentAfter: 0,
    from: {
      game: "memory-missing",
      version: "1.0.3",
      build: 31,
      platform: "android",
      os: "14",
      device: "SM-A266B",
      ramGb: 4,
      locale: "ru",
      region: "UA"
    },
    player: { id: "Qm3x0c1bq7yJfT2aV9dKzA" },
    session: { id: "s-91c2", sample: 1 },
    records: [],
    dropped: 0,
    ...patch
  };
}

/** A packet with one record that happened exactly at `at`, received at `receivedAt`. */
function happenedAt(at: string, receivedAt: number): Packet {
  return packet({ held: (receivedAt - Date.parse(at)) / 1000, records: [record("game.tap", 0)] });
}

/** A cell with no flag. */
function plain(day: string) {
  return { day, crashed: false, paid: false };
}

describe("recordAt", () => {
  // Catches `ago` read on a record that is not a session.end, a negative or zero `ago` that moves
  // the time forward or by nothing in a wrong way, `ago` or `held` counted in seconds, and a missing
  // `held` read as NaN.
  it("recordAt: held, sentAfter and t are taken off; ago only on a session.end, only above 0", () => {
    const receivedAt = Date.parse("2026-12-13T09:00:00Z");
    const timed = { sentAfter: 100, held: 30 };
    const base = receivedAt - 30_000 - 92_000;
    expect(recordAt(timed, record("error.exception", 8, { ago: 50 }), receivedAt)).toBe(base);
    expect(recordAt(timed, record("session.end", 8, { ago: 43_200 }), receivedAt)).toBe(
      base - 43_200_000
    );
    expect(recordAt(timed, record("session.end", 8, { ago: 0.0004 }), receivedAt)).toBe(base);
    // oxlint-disable-next-line unicorn/no-null -- `ago: null` is a wire value a field can hold
    for (const ago of [-5, 0, null, "43200"]) {
      expect(recordAt(timed, record("session.end", 8, { ago }), receivedAt)).toBe(base);
    }
    expect(recordAt({ sentAfter: 100 }, record("game.tap", 8), receivedAt)).toBe(
      receivedAt - 92_000
    );
  });
});

describe("calendarOf", () => {
  // Catches the arrival day used for a cell: a packet played in the evening and sent at the next
  // launch would mark the morning it arrived.
  it("calendarOf: a packet held 14 hours over midnight gives yesterday", () => {
    const receivedAt = Date.parse("2026-12-13T09:00:00Z");
    const held = packet({
      sentAfter: 600,
      held: 14 * 3600,
      records: [record("session.start", 0), record("game.tap", 300)]
    });
    expect(calendarOf(held, receivedAt, today)).toEqual([plain("2026-12-12")]);
  });

  // Catches a flag put on every day of the packet, or on the day of the packet's last record, in
  // place of the day its own record happened on.
  it("calendarOf: a session over midnight gives two days, the purchase on its own", () => {
    const receivedAt = Date.parse("2026-12-13T00:30:00Z");
    const session = packet({
      sentAfter: 3600,
      held: 0,
      records: [
        record("session.start", 0),
        record("purchase.done", 600),
        record("session.end", 3500, { status: "crashed" })
      ]
    });
    expect(calendarOf(session, receivedAt, today)).toEqual([
      { day: "2026-12-12", crashed: false, paid: true },
      { day: "2026-12-13", crashed: true, paid: false }
    ]);
  });

  // Catches the crash of a killed session put on the day of the next launch that reported it.
  it("calendarOf: a late crashed end with ago of 12 hours marks yesterday crashed and today played", () => {
    const receivedAt = Date.parse("2026-12-13T09:00:00Z");
    const late = packet({
      sentAfter: 5,
      held: 0,
      records: [
        record("session.start", 0),
        record("session.end", 0, { status: "abnormal", session: "s-old", seconds: 42, ago: 43_200 })
      ]
    });
    expect(calendarOf(late, receivedAt, today)).toEqual([
      { day: "2026-12-12", crashed: true, paid: false },
      plain(today)
    ]);
  });

  // Catches the back bound off by one day or by one millisecond, and a record after the handler's
  // day written into a day that has not come yet.
  it("calendarOf: exactly calendarBackDays back stays; one day more, and a day after today, become today", () => {
    const receivedAt = Date.parse("2026-12-13T09:00:00Z");
    const edge = calendarOf(happenedAt("2026-12-06T00:00:00.000Z", receivedAt), receivedAt, today);
    expect(edge).toEqual([plain("2026-12-06")]);
    const past = calendarOf(happenedAt("2026-12-05T23:59:59.999Z", receivedAt), receivedAt, today);
    expect(past).toEqual([plain(today)]);
    const late = Date.parse("2026-12-13T23:00:00Z");
    const ahead = packet({ sentAfter: 0, held: 0, records: [record("game.tap", 3600)] });
    expect(calendarOf(ahead, late, today)).toEqual([plain(today)]);
  });

  // Catches a packet that writes a row for every day its records name (a forged packet could fill
  // seven past days), the oldest days kept in place of the newest, and the flags of a dropped day
  // lost.
  it("calendarOf: records on four days give the newest two, the older flags on the older", () => {
    const receivedAt = Date.parse("2026-12-13T09:00:00Z");
    const days = 86_400;
    const spread = packet({
      sentAfter: 3 * days + 10,
      held: 0,
      records: [
        record("session.end", 0, { status: "crashed" }),
        record("purchase.done", days),
        record("game.tap", 2 * days),
        record("game.tap", 3 * days)
      ]
    });
    expect(calendarOf(spread, receivedAt, today)).toEqual([
      { day: "2026-12-12", crashed: true, paid: true },
      plain(today)
    ]);
  });

  // Catches an empty packet (only losses to report) that gives no cell, or one on its arrival day.
  it("calendarOf: a packet with no records gives the day it was packed", () => {
    const receivedAt = Date.parse("2026-12-13T01:00:00Z");
    const empty = packet({ sentAfter: 900, held: 7200, records: [] });
    expect(calendarOf(empty, receivedAt, today)).toEqual([plain("2026-12-12")]);
  });

  // Catches a throw at ingest: `checkPacket` only checks these numbers are finite, and a time
  // outside the range of a `Date` would throw in `toISOString`; the packet would be answered
  // counted and lost.
  it("calendarOf: held 1e300, t -1e300, sentAfter 1e300 and ago 1e300 each give today's cell and do not throw", () => {
    const receivedAt = Date.parse("2026-12-13T09:00:00Z");
    const tap = [record("game.tap", 0)];
    const forged = [
      packet({ held: 1e300, records: tap }),
      packet({ held: 1e300, records: [] }),
      packet({ records: [record("game.tap", -1e300)] }),
      packet({ sentAfter: 1e300, records: tap }),
      packet({ sentAfter: -1e300, records: tap }),
      packet({ held: 1e306, records: [record("game.tap", 1e306)] }),
      packet({ records: [record("session.end", 0, { status: "crashed", ago: 1e300 })] })
    ];
    for (const each of forged) {
      expect(() => calendarOf(each, receivedAt, today)).not.toThrow();
    }
    expect(forged.map(each => calendarOf(each, receivedAt, today))).toEqual([
      [plain(today)],
      [plain(today)],
      [plain(today)],
      [plain(today)],
      [plain(today)],
      [plain(today)],
      [{ day: today, crashed: true, paid: false }]
    ]);
  });
});
