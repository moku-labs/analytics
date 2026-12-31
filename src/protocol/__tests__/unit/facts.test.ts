import { describe, expect, it } from "vitest";
import { bucketOf } from "../../buckets";
import { entryKeyOf, errorKeyOf, factsOf } from "../../facts";
import type { ErrorEntry, Fact, PacketRecord } from "../../types";
import { packetOf, record, schema } from "./fixtures";

const factsFrom = (records: PacketRecord[], patch = {}): Fact[] =>
  factsOf(packetOf(records, patch), schema).facts;

const start = record("session.start", { firstScreenMs: 3200, clock: "server" }, 0);
const end = (status: string, a = {}): PacketRecord =>
  record("session.end", { status, screen: "board", ...a }, 300);
const crashed = end("crashed");
const earn = (currency: string, balance: number): PacketRecord =>
  record("economy.earn", { currency, sum: 1, where: "other", balance });
const error = (type: string, message: string, frames: string[]): PacketRecord =>
  record("error.exception", { type, message, stack: frames.join("\n"), screen: "board" });
const unknown = JSON.parse("null");

// A packet's records for the error key: two records of one `(type, message, first frame)` with
// other deeper frames, a second message, a numeric type, no stack, a stack that starts with blank
// lines, and a `log.warn` between them that carries the same fields as the first error.
const mixedTop = ["at a (m.js:1:1)", "at b (m.js:2:1)", "at c (m.js:3:1)"];
const mixedRecords: PacketRecord[] = [
  start,
  record("error.exception", {
    type: "TypeError",
    message: "x is undefined",
    stack: [...mixedTop, "at d (m.js:4:1)"].join("\n"),
    screen: "board"
  }),
  record("log.warn", {
    type: "TypeError",
    message: "x is undefined",
    stack: mixedTop.join("\n")
  }),
  record("error.exception", {
    type: "TypeError",
    message: "x is undefined",
    stack: [...mixedTop, "at e (m.js:9:1)"].join("\n"),
    screen: "board"
  }),
  record("error.exception", {
    type: "TypeError",
    message: "y is undefined",
    stack: [...mixedTop, "at d (m.js:4:1)"].join("\n"),
    screen: "board"
  }),
  record("error.exception", {
    type: 42,
    message: "boom",
    stack: "at n (m.js:1:1)",
    screen: "board"
  }),
  record("error.exception", { type: "Error", message: "no stack" }),
  record("error.exception", {
    type: "Error",
    message: "blank first",
    stack: "\n  \nat z (m.js:5:1)\nat y (m.js:6:1)",
    screen: "board"
  })
];

describe("factsOf: one case per row of the cells table, the three crash cells of spec 04 among them", () => {
  // Each row catches its cell being dropped, keyed by the wrong field, or summing the wrong value.
  it.each<[string, PacketRecord[], Fact]>([
    ["packets.schema", [], ["packets.schema", "1-0-0", "", 1, 0]],
    ["sessions.count", [start], ["sessions.count", "", "", 1, 3200]],
    ["sessions.clock", [start], ["sessions.clock", "server", "", 1, 0]],
    ["sessions.status", [end("ok")], ["sessions.status", "ok", "", 1, 0]],
    ["sessions.byDevice", [end("ok")], ["sessions.byDevice", "ok", "SM-A266B", 1, 0]],
    ["sessions.byRam", [end("ok")], ["sessions.byRam", "ok", "4", 1, 0]],
    ["sessions.byScreen", [end("ok")], ["sessions.byScreen", "ok", "board", 1, 0]],
    ["sessions.length", [end("ok")], ["sessions.length", "", "", 1, 300]],
    [
      "sessions.fps",
      [record("perf.summary", { fps: 55, slowShare: 0.1 })],
      ["sessions.fps", "", "", 1, 55]
    ],
    ["sessions.crashDevice", [crashed], ["sessions.crashDevice", "SM-A266B", "", 1, 0]],
    ["sessions.crashRam", [crashed], ["sessions.crashRam", "4", "", 1, 0]],
    ["sessions.crashScreen", [crashed], ["sessions.crashScreen", "board", "", 1, 0]],
    [
      "progress.steps",
      [record("progress.complete", { track: "main", step: "board" })],
      ["progress.steps", "main", "board:complete", 1, 0]
    ],
    [
      "economy.*",
      [record("economy.spend", { currency: "crystals", sum: 25, where: "shop.deal" })],
      ["economy.spend", "crystals", "shop.deal", 1, 25]
    ],
    [
      "offer.*",
      [record("offer.shown", { offer: "starter", where: "shop.deal" })],
      ["offer.shown", "starter", "shop.deal", 1, 0]
    ],
    [
      "purchase.*",
      [record("purchase.failed", { product: "pack.small", reason: "store-closed" })],
      ["purchase.failed", "pack.small", "store-closed", 1, 0]
    ],
    [
      "perf.fps",
      [record("perf.summary", { fps: 55, slowShare: 0.1, textureMb: 120 })],
      ["perf.fps", "SM-A266B", "4", 1, 55]
    ],
    [
      "perf.slowShare",
      [record("perf.summary", { fps: 55, slowShare: 0.1, textureMb: 120 })],
      ["perf.slowShare", "SM-A266B", "4", 1, 0.1]
    ],
    [
      "perf.textureMb",
      [record("perf.summary", { fps: 55, slowShare: 0.1, textureMb: 120 })],
      ["perf.textureMb", "SM-A266B", "4", 1, 120]
    ],
    [
      "perf.slowScreen",
      [record("perf.slow-screen", { screen: "board", slowShare: 0.2 })],
      ["perf.slowScreen", "board", "", 1, 0.2]
    ],
    [
      "game.N",
      [record("game.album.packOpened", { rarity: "rare", fresh: true, cards: 5 })],
      ["game.album.packOpened", "rare", "true", 1, 0]
    ],
    [
      "game.N#F",
      [record("game.album.packOpened", { rarity: "rare", fresh: true, cards: 5 })],
      ["game.album.packOpened#cards", "rare", "true", 1, 5]
    ]
  ])("%s", (_, records, fact) => {
    expect(factsFrom(records)).toContainEqual(fact);
  });

  // Catches the dropped counters missing, or counting packets where they should count records.
  it("dropped.packets and dropped.records when the collector dropped records", () => {
    const facts = factsFrom([], { dropped: 7 });
    expect(facts).toContainEqual(["dropped.packets", "", "", 1, 0]);
    expect(facts).toContainEqual(["dropped.records", "", "", 7, 0]);
    expect(factsFrom([]).some(([metric]) => metric.startsWith("dropped."))).toBe(false);
  });

  // Catches a crash cell made for a status that is not a crash.
  it("no crash cell for an end that is not a crash", () => {
    const metrics = factsFrom([end("unhandled")]).map(([metric]) => metric);
    expect(metrics.filter(metric => metric.startsWith("sessions.crash"))).toEqual([]);
  });

  // Catches an end nobody can explain counted as a crash by phone, memory and screen, or dropped
  // from the status counts together with its crash cells.
  it("an abnormal end adds its sessions.status cell and no crash cell", () => {
    const facts = factsFrom([end("abnormal")]);
    expect(facts).toContainEqual(["sessions.status", "abnormal", "", 1, 0]);
    expect(facts.filter(([metric]) => metric.startsWith("sessions.crash"))).toEqual([]);
  });

  // Catches an unknown device or memory written as "null", which would make a group of its own.
  it("a device and memory the page cannot read are ''", () => {
    const from = { ...packetOf([]).from, device: unknown, ramGb: unknown };
    const facts = factsFrom([end("ok")], { from });
    expect(facts).toContainEqual(["sessions.byDevice", "ok", "", 1, 0]);
    expect(facts).toContainEqual(["sessions.byRam", "ok", "", 1, 0]);
  });

  // Catches one cell per record instead of one per key, which would multiply rows.
  it("two spends of one currency in one place give one cell with the counts added", () => {
    const one = record("economy.spend", { currency: "crystals", sum: 25, where: "shop.deal" });
    const two = record("economy.spend", { currency: "crystals", sum: 10, where: "shop.deal" });
    const cells = factsFrom([one, two]).filter(([metric]) => metric === "economy.spend");
    expect(cells).toEqual([["economy.spend", "crystals", "shop.deal", 2, 35]]);
  });

  // Catches a late end, carried in the next start's packet, that is not counted.
  it("a late session.end with a.session is counted in the packet that carries it", () => {
    const late = end("abnormal", { session: "s-old" });
    expect(factsFrom([late, start])).toContainEqual(["sessions.status", "abnormal", "", 1, 0]);
  });

  // Catches the dead fields of session.end coming back as cells: an old build's fps would be
  // counted twice beside perf.summary, and peakMb was always empty (K1.4, K1.5).
  it("a session.end with an old fps and peakMb adds no sessions.fps or sessions.peakMb cell", () => {
    const old = end("ok", { fps: 58, peakMb: 412 });
    const metrics = factsFrom([old]).map(([metric]) => metric);
    expect(metrics).not.toContain("sessions.fps");
    expect(metrics).not.toContain("sessions.peakMb");
  });

  // Catches the late end of a killed session, stamped with the next session's t (about 0), adding
  // a length of ~0 that skews the mean session length (K1.2).
  it("a killed session's late end adds its status cell and no sessions.length or dist.length cell", () => {
    const late = record("session.end", { status: "abnormal", session: "s-old" }, 0.4);
    const facts = factsFrom([start, late]);
    expect(facts).toContainEqual(["sessions.status", "abnormal", "", 1, 0]);
    const lengths = facts.filter(([metric]) => ["sessions.length", "dist.length"].includes(metric));
    expect(lengths).toEqual([]);
  });

  // Catches the late end of a session killed in the background left without the length it
  // carries, and an own end whose length is read from `t` (the background in it) when it carries
  // its foreground `seconds`.
  it("the length is a.seconds when the end carries it, late or own; t only without it", () => {
    const late = record("session.end", { status: "exited", session: "s-old", seconds: 40 }, 0.4);
    const facts = factsFrom([late, start]);
    expect(facts).toContainEqual(["sessions.length", "", "", 1, 40]);
    expect(facts).toContainEqual(["dist.length", String(bucketOf(40, 2)), "", 1, 0]);

    const own = factsFrom([end("ok", { seconds: 150 })]);
    expect(own).toContainEqual(["sessions.length", "", "", 1, 150]);
    expect(own).toContainEqual(["dist.length", String(bucketOf(150, 2)), "", 1, 0]);
  });

  // Catches a launch that never reached the screen counted as a session of 0 s, also through the
  // fall back to `t`, and a short real session thrown out with it.
  it.each<[string, Record<string, string>, number]>([
    ["own", {}, 300],
    ["late", { session: "s-old" }, 0.4]
  ])("%s end: seconds 0 gives no length cell, seconds 1 gives one", (_, extra, t) => {
    const lengthsOf = (seconds: number): Fact[] =>
      factsFrom([record("session.end", { status: "exited", seconds, ...extra }, t)]).filter(
        ([metric]) => ["sessions.length", "dist.length"].includes(metric)
      );

    expect(lengthsOf(0)).toEqual([]);
    expect(lengthsOf(1)).toEqual([
      ["sessions.length", "", "", 1, 1],
      ["dist.length", String(bucketOf(1, 2)), "", 1, 0]
    ]);
  });
});

describe("factsOf: the ago of a late end", () => {
  // Catches a cell made from `ago` (a metric, a key or a sum): the late end's facts must be the
  // facts of the same end without it.
  it("a late end with ago makes the same cells as one without", () => {
    const without = record("session.end", { status: "abnormal", session: "s-old" }, 0.4);
    const withAgo = record(
      "session.end",
      { status: "abnormal", session: "s-old", ago: 43_200 },
      0.4
    );
    expect(factsFrom([start, withAgo])).toEqual(factsFrom([start, without]));
  });
});

describe("factsOf: makes no players.* cell", () => {
  // Catches a players.* cell or purchase.sessions coming back: the server counts players from
  // its own tables (spec 04).
  it("for a packet holding every family", () => {
    const records = [
      start,
      crashed,
      record("progress.start", { track: "main", step: "intro" }),
      record("economy.earn", { currency: "gems", sum: 5, where: "board.win", balance: 9 }),
      record("offer.opened", { offer: "weekly", where: "other" }),
      record("purchase.done", { product: "pack.big", offer: "weekly" }),
      record("perf.summary", { fps: 60 }),
      record("game.album.packOpened", { rarity: "common" })
    ];
    const metrics = factsFrom(records, { dropped: 1 }).map(([metric]) => metric);
    expect(metrics.length).toBeGreaterThan(20);
    expect(metrics.filter(metric => metric.startsWith("players."))).toEqual([]);
    expect(metrics).not.toContain("purchase.sessions");
  });
});

const sessionRecords = (state: Record<string, string>): PacketRecord[] => [
  record("session.start", { firstScreenMs: 3200, clock: "server", ...state }, 0),
  record("progress.start", { track: "main", step: "intro" }),
  error("TypeError", "x is not a function", ["at a (a.js:1:1)"]),
  record("session.end", { status: "crashed", screen: "board", seconds: 90, ...state }, 300)
];

describe("factsOf: reads no state and no commit", () => {
  // Catches a cell, an error or a step keyed by the state text or by the commit: a metric key
  // from either would multiply rows with every build and every level.
  it("a packet with state on its session records and commit in from gives the facts, errors and steps of the same packet without them", () => {
    const without = factsOf(packetOf(sessionRecords({})), schema);
    const withBoth = packetOf(sessionRecords({ state: "L12 X15 E05:4/tea" }));
    withBoth.from = { ...withBoth.from, commit: "a1b2c3d-dirty" };
    const result = factsOf(withBoth, schema);
    expect(result).toEqual(without);
  });
});

describe("factsOf: the three dist cells, the last balance of a currency wins", () => {
  // Catches a bucket of the wrong value or scale, and a balance counted once per record instead
  // of once per currency with the last balance.
  it("dist.load, dist.length and one dist.balance per currency", () => {
    const noBalance = record("economy.spend", { currency: "crystals", sum: 1, where: "other" });
    const facts = factsFrom([
      start,
      earn("crystals", 1000),
      earn("gems", 3),
      earn("crystals", 75),
      noBalance,
      end("ok")
    ]);

    expect(facts).toContainEqual(["dist.load", String(bucketOf(3200, 2)), "", 1, 0]);
    expect(facts).toContainEqual(["dist.length", String(bucketOf(300, 2)), "", 1, 0]);
    const balances = facts.filter(([metric]) => metric === "dist.balance");
    expect(balances).toEqual([
      ["dist.balance", "crystals", String(bucketOf(75, 1)), 1, 0],
      ["dist.balance", "gems", String(bucketOf(3, 1)), 1, 0]
    ]);
  });
});

describe("factsOf: sessions.loadDevice", () => {
  // Catches the load time by phone keyed or summed like another cell.
  it("is keyed by device and memory and sums firstScreenMs", () => {
    expect(factsFrom([start])).toContainEqual(["sessions.loadDevice", "SM-A266B", "4", 1, 3200]);
  });
});

describe("factsOf: steps holds each distinct step once and is '' without progress records", () => {
  // Catches a step written twice (the funnel would count it per packet), the event left out,
  // and a '[]' that the funnel's `steps <> ''` would read as a step list.
  it("lists track, unit separator, step and event once each", () => {
    const records = [
      record("progress.start", { track: "main", step: "intro" }),
      record("progress.complete", { track: "main", step: "intro" }),
      record("progress.start", { track: "main", step: "intro" })
    ];
    const { steps } = factsOf(packetOf(records), schema);
    expect(JSON.parse(steps)).toEqual(["main\u001Fintro:start", "main\u001Fintro:complete"]);
    expect(factsOf(packetOf([start]), schema).steps).toBe("");
  });
});

describe("factsOf: a purchase with an offer makes both cells, without one only the first", () => {
  // Catches the offer cell missing, keyed the other way round, or made for a plain shop purchase.
  it("purchase.startedOffer next to purchase.started", () => {
    const withOffer = factsFrom([
      record("purchase.started", { product: "pack.big", offer: "weekly" })
    ]);
    expect(withOffer).toContainEqual(["purchase.started", "pack.big", "", 1, 0]);
    expect(withOffer).toContainEqual(["purchase.startedOffer", "weekly", "pack.big", 1, 0]);

    const plain = factsFrom([record("purchase.started", { product: "pack.big" })]);
    expect(plain).toContainEqual(["purchase.started", "pack.big", "", 1, 0]);
    expect(plain.some(([metric]) => metric.endsWith("Offer"))).toBe(false);
  });
});

describe("factsOf: the error list", () => {
  const top = ["at a (m.js:1:1)", "at b (m.js:2:1)", "at c (m.js:3:1)"];

  // Catches a fingerprint that reads below the third frame (one bug split into many issues) or
  // ignores the type (two bugs merged), and a repeat that is not counted on its first entry.
  it("the raw fingerprint reads the type and the first 3 frames only", () => {
    const records = [
      start,
      error("TypeError", "x is undefined", [...top, "at d (m.js:4:1)"]),
      error("TypeError", "y is undefined", [...top, "at e (m.js:9:1)"]),
      error("RangeError", "x is undefined", top),
      error("TypeError", "x is undefined", [...top, "at d (m.js:4:1)"])
    ];
    const { errors } = factsOf(packetOf(records), schema);
    expect(errors).toHaveLength(3);
    const [first, second, third] = errors;
    expect(first?.raw).toMatch(/^[\da-f]{32}$/);
    expect(first?.raw).toBe(second?.raw);
    expect(third?.raw).not.toBe(first?.raw);
    expect(first).toMatchObject({ type: "TypeError", screen: "board", count: 2, index: 1 });
  });

  // Catches a stack of a thousand lines kept whole in the errors column.
  it("keeps at most 20 frames", () => {
    const frames = Array.from({ length: 30 }, (_, index) => `at f${index} (m.js:${index}:1)`);
    const { errors } = factsOf(packetOf([error("TypeError", "x", frames)]), schema);
    expect(errors[0]?.frames).toEqual(frames.slice(0, 20));
  });
});

describe("factsOf: the whole error list of a mixed packet", () => {
  // Catches a change of the key text, the order of entries, a fingerprint, a count or an index: no
  // other test pins a whole entry. The literal is the output taken before the key was shared.
  it("gives exactly the entries the first version gave", () => {
    expect(factsOf(packetOf(mixedRecords), schema).errors).toEqual([
      {
        raw: "03685f02d0c941fd3759ad21136d395a",
        type: "TypeError",
        message: "x is undefined",
        frames: ["at a (m.js:1:1)", "at b (m.js:2:1)", "at c (m.js:3:1)", "at d (m.js:4:1)"],
        screen: "board",
        count: 2,
        index: 1
      },
      {
        raw: "03685f02d0c941fd3759ad21136d395a",
        type: "TypeError",
        message: "y is undefined",
        frames: ["at a (m.js:1:1)", "at b (m.js:2:1)", "at c (m.js:3:1)", "at d (m.js:4:1)"],
        screen: "board",
        count: 1,
        index: 4
      },
      {
        raw: "cc904d02ab4584e530e694cc667068f1",
        type: "42",
        message: "boom",
        frames: ["at n (m.js:1:1)"],
        screen: "board",
        count: 1,
        index: 5
      },
      {
        raw: "54a0e8c17ebb21a11f8a25b8042786ef",
        type: "Error",
        message: "no stack",
        frames: [],
        screen: "",
        count: 1,
        index: 6
      },
      {
        raw: "e7d4fe37e7011f27500fc9392bd53bf6",
        type: "Error",
        message: "blank first",
        frames: ["at z (m.js:5:1)", "at y (m.js:6:1)"],
        screen: "board",
        count: 1,
        index: 7
      }
    ]);
  });
});

describe("errorKeyOf and entryKeyOf", () => {
  // Catches a server-side key that differs from the ingest key for a value `keyOf` normalizes (a
  // numeric type, a missing stack) or for a stack with a blank first line: the row would get no id,
  // or the id of another error.
  it("a record and the entry that counted it have one key, and the entry's count and index agree", () => {
    // The server reads both sides back from stored text, so both go through JSON text here.
    const recordText = JSON.stringify(mixedRecords);
    const entryText = JSON.stringify(factsOf(packetOf(mixedRecords), schema).errors);
    const records: PacketRecord[] = JSON.parse(recordText);
    const entries: ErrorEntry[] = JSON.parse(entryText);
    let errorRecords = 0;
    for (const item of records) {
      const key = errorKeyOf(item);
      if (key === undefined) continue;
      errorRecords += 1;
      const matching = entries.filter(entry => entryKeyOf(entry) === key);
      expect(matching).toHaveLength(1);
      const firstOfKey = records.findIndex(other => errorKeyOf(other) === key);
      const sameKey = records.filter(other => errorKeyOf(other) === key).length;
      expect(matching[0]).toMatchObject({ count: sameKey, index: firstOfKey });
    }
    expect(errorRecords).toBe(6);
    expect(entries.reduce((sum, entry) => sum + entry.count, 0)).toBe(errorRecords);
  });

  // Catches a `players.history` row of a non-error record that gets the issue of an error with the
  // same fields.
  it("a record that is not error.* has no key, whatever its fields", () => {
    const fields = { type: "TypeError", message: "x is undefined", stack: mixedTop.join("\n") };
    for (const name of ["session.start", "log.warn", "game.thing", "errors.exception", "error"]) {
      expect(errorKeyOf(record(name, fields))).toBeUndefined();
    }
    expect(errorKeyOf(record("error.exception", fields))).toBeTypeOf("string");
  });
});

describe("factsOf: dropped.reason", () => {
  // Catches the split written into `k1` of `dropped.records` (it would double every total read
  // without `k1`), a count put in `sum`, and an unknown name used as a metric key.
  it("dropped.reason per entry beside the two totals", () => {
    const facts = factsFrom([], {
      dropped: 9,
      droppedBy: { "fields.removed": 2, "records.buffer": 3, "x.y": 4 }
    });
    expect(facts).toContainEqual(["dropped.reason", "records.buffer", "", 3, 0]);
    expect(facts).toContainEqual(["dropped.reason", "fields.removed", "", 2, 0]);
    expect(facts).toContainEqual(["dropped.reason", "other", "", 4, 0]);
    expect(facts).toContainEqual(["dropped.packets", "", "", 1, 0]);
    expect(facts).toContainEqual(["dropped.records", "", "", 9, 0]);
    expect(facts.filter(([metric]) => metric === "dropped.reason").map(fact => fact[1])).toEqual([
      "records.buffer",
      "fields.removed",
      "other"
    ]);
  });

  // Catches an old game's packets changing their cells, a reason fact that waits for
  // `dropped > 0`, and a direct call with junk that throws or makes a cell under a free name.
  it("an old packet makes the facts of today; the facts read the field the way the store does", () => {
    expect(factsFrom([], { dropped: 2 })).toEqual([
      ["packets.schema", "1-0-0", "", 1, 0],
      ["dropped.packets", "", "", 1, 0],
      ["dropped.records", "", "", 2, 0]
    ]);

    const alone = factsFrom([], { droppedBy: { "records.off": 1 } });
    expect(alone).toContainEqual(["dropped.reason", "records.off", "", 1, 0]);
    expect(alone.some(([metric]) => metric === "dropped.packets")).toBe(false);

    for (const droppedBy of ["junk", { "records.off": 0 }, [1]]) {
      const junk = factsFrom([], { dropped: 1, droppedBy });
      expect(junk.some(([metric]) => metric === "dropped.reason")).toBe(false);
    }
  });
});
