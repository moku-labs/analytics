import { describe, expect, it } from "vitest";
import { factsOf } from "../../facts";
import { keptAt } from "../../sample";
import { base64url, sha256, utf8 } from "../../sign";
import type { CheckResult, FieldValue, PacketRecord, Switches } from "../../types";
import { checkPacket, defaultSwitches, isPacket } from "../../validate";
import { packetOf, playerId, rawPacketOf, record, schema } from "./fixtures";

const spend = (a: Record<string, FieldValue>): PacketRecord =>
  record("economy.spend", { currency: "crystals", sum: 25, where: "shop.deal", ...a });

const okOf = (result: CheckResult) => {
  if (result.verdict !== "ok") throw new Error(`expected ok, got ${JSON.stringify(result)}`);
  return result;
};

describe("checkPacket: each of the nine steps", () => {
  // Catches a server that parses and stores a body that is not a packet at all.
  it("1: a value that is not a packet is refused", () => {
    expect(checkPacket({ packet: "p-1" }, schema, defaultSwitches)).toEqual({
      verdict: "refuse",
      reason: "not-a-packet"
    });
  });

  // Catches a cap off by one: 300 records are a full packet, 301 are not allowed.
  it("2: 301 records are over-cap, 300 pass", () => {
    const many = Array.from({ length: 301 }, () => record("session.background"));
    expect(checkPacket(packetOf(many), schema, defaultSwitches)).toMatchObject({
      verdict: "quarantine",
      reason: "over-cap"
    });
    expect(checkPacket(packetOf(many.slice(1)), schema, defaultSwitches).verdict).toBe("ok");
  });

  // Catches a packet of a version the project never registered being checked against nothing.
  it("3: a schema the project does not know is unknown-schema, with the version in detail", () => {
    expect(checkPacket(packetOf([]), undefined, defaultSwitches)).toEqual({
      verdict: "quarantine",
      reason: "unknown-schema",
      detail: "1-0-0"
    });
  });

  // Catches a record missing a field, and a `by` that carries free text into storage.
  it("4: a record without t, or with a by that is not an identifier, is malformed", () => {
    const withoutT = { name: "session.background", sev: "info", by: "app", a: {} };
    const freeBy = { ...record("session.background"), by: "my name is Anna" };
    for (const bad of [withoutT, freeBy]) {
      expect(checkPacket(rawPacketOf([bad]), schema, defaultSwitches)).toMatchObject({
        verdict: "quarantine",
        reason: "malformed"
      });
    }
  });

  // Catches a name outside the schema slipping through with the default switch.
  it("5: an unknown name ends the pass with the name in detail", () => {
    expect(checkPacket(packetOf([record("game.nope")]), schema, defaultSwitches)).toEqual({
      verdict: "quarantine",
      reason: "unknown-name",
      detail: "game.nope"
    });
  });

  // Catches a field the schema does not know, and a field of the wrong type, being stored.
  it("6: an unknown field and a known field of the wrong type end the pass", () => {
    const quarantineFields: Switches = { ...defaultSwitches, unknownField: "quarantine" };
    expect(checkPacket(packetOf([spend({ color: 3 })]), schema, quarantineFields)).toEqual({
      verdict: "quarantine",
      reason: "unknown-field",
      detail: "economy.spend.color"
    });
    expect(checkPacket(packetOf([spend({ sum: "25" })]), schema, defaultSwitches)).toEqual({
      verdict: "quarantine",
      reason: "wrong-type",
      detail: "economy.spend.sum"
    });
  });

  // The privacy rule: catches text typed by a person passing as a list value, and text from code
  // refused instead of cut.
  it("7: a string no list allows is a wrong type, and text from code is cut, never refused", () => {
    const freeText = record("game.album.packOpened", { rarity: "hello from Anna" });
    expect(checkPacket(packetOf([freeText]), schema, defaultSwitches)).toMatchObject({
      verdict: "quarantine",
      reason: "wrong-type",
      detail: "game.album.packOpened.rarity"
    });

    const long = record("error.exception", {
      type: "T".repeat(200),
      message: "m".repeat(400),
      stack: "s".repeat(5000)
    });
    const a = okOf(checkPacket(packetOf([long]), schema, defaultSwitches)).packet.records[0]?.a;
    expect(a).toMatchObject({
      type: "T".repeat(120),
      message: "m".repeat(300),
      stack: "s".repeat(2000)
    });
  });

  // The privacy rule on the server: catches a context stored with a never-sent key or the player
  // id, and a context that is not an object stored or ending the pass.
  it("8: a context is re-checked; one that fails is dropped and counted, the record kept", () => {
    const context = {
      player: { gold: 75, purchaseToken: "t-1", note: `id ${playerId}` },
      missing: ["screen"]
    };
    const error = record("error.exception", { type: "TypeError", context });
    const kept = okOf(checkPacket(packetOf([error]), schema, defaultSwitches));
    expect(kept.packet.records[0]?.a.context).toEqual({
      player: { gold: 75 },
      missing: ["screen"]
    });

    const bad = { ...record("error.exception"), a: { type: "TypeError", context: "the save" } };
    const dropped = okOf(checkPacket(rawPacketOf([bad]), schema, defaultSwitches));
    expect(dropped.packet.records[0]?.a).toEqual({ type: "TypeError" });
    expect(dropped.droppedFields).toBe(1);
  });

  // The privacy rule on the server: catches the player id reaching `issues.message` through the
  // text of an error (a forged or an older build), every occurrence and also one the cut at 300
  // characters would leave as a prefix.
  it("8: every occurrence of the player id in an error's type, message and stack becomes …", () => {
    const error = record("error.exception", {
      type: `Err${playerId}`,
      message: `a ${playerId} b ${playerId}`,
      stack: `Error: x\n  at ${playerId} (a.js:1:1)\n  at ${playerId}`
    });
    const edge = record("error.flow", { message: `${"m".repeat(295)}${playerId}` });
    const a = okOf(checkPacket(packetOf([error, edge]), schema, defaultSwitches)).packet.records;
    expect(a[0]?.a).toEqual({
      type: "Err…",
      message: "a … b …",
      stack: "Error: x\n  at … (a.js:1:1)\n  at …"
    });
    expect(a[1]?.a.message).toBe(`${"m".repeat(295)}…`);
  });

  // The privacy rule on the server: catches the player id reaching `issue_days.screen` and
  // `issues.get` through the screen of an error record (a forged or an older build). The field is
  // dropped and counted, not rewritten to `…`; a clean screen stays.
  it("8: the screen of an error record that holds the player id is dropped and counted", () => {
    const leaking = record("error.exception", { type: "TypeError", screen: `board/${playerId}` });
    const clean = record("error.flow", { type: "RangeError", screen: "board" });
    const result = okOf(checkPacket(packetOf([leaking, clean]), schema, defaultSwitches));
    expect(result.packet.records[0]?.a).toEqual({ type: "TypeError" });
    expect(result.packet.records[1]?.a).toEqual({ type: "RangeError", screen: "board" });
    expect(result.droppedFields).toBe(1);
  });

  // The privacy rule on the server: catches a flow path with the player id (`profile/<id>`) that
  // travels on `session.end` and `perf.slow-screen`, where the error-only check let it through into
  // `sessions.byScreen`, `sessions.crashScreen` and, through `issues.get`, a trail. The field is
  // dropped and counted for every record; the packet stays ok; the cells keep an empty screen.
  it("8: a screen that holds the player id is dropped from every record, not only errors", () => {
    const leak = `profile/${playerId}`;
    const end = record("session.end", { status: "crashed", screen: leak });
    const slow = record("perf.slow-screen", { screen: leak, slowShare: 0.2 });
    const clean = record("perf.slow-screen", { screen: "board", slowShare: 0.3 });
    const error = record("error.exception", { type: "TypeError" });
    const result = okOf(checkPacket(packetOf([end, slow, clean, error]), schema, defaultSwitches));
    expect(result.packet.records[0]?.a).toEqual({ status: "crashed" });
    expect(result.packet.records[1]?.a).toEqual({ slowShare: 0.2 });
    expect(result.packet.records[2]?.a).toEqual({ screen: "board", slowShare: 0.3 });
    expect(result.droppedFields).toBe(2);
    expect(result.facts).toContainEqual(["sessions.byScreen", "crashed", "", 1, 0]);
    expect(result.facts).toContainEqual(["sessions.crashScreen", "", "", 1, 0]);
    expect(result.facts).toContainEqual(["perf.slowScreen", "", "", 1, 0.2]);
  });

  // Catches an older build's error trail stored as a field, or ending the pass of a whole packet
  // when unknown fields quarantine.
  it("8: the trail of an older build is dropped and counted, whatever the switches say", () => {
    const old = { ...record("error.flow"), a: { trail: [record("session.resume")] } };
    const strict: Switches = { ...defaultSwitches, unknownField: "quarantine" };
    for (const switches of [defaultSwitches, strict]) {
      const result = okOf(checkPacket(rawPacketOf([old]), schema, switches));
      expect(result.packet.records[0]?.a).toEqual({});
      expect(result.droppedFields).toBe(1);
    }
  });

  // Catches facts computed from the raw body instead of the cleaned packet, and envelope keys the
  // contract does not list travelling into storage.
  it("9: the cleaned packet goes to factsOf, without keys the contract does not list", () => {
    const raw = rawPacketOf([spend({ color: 3 })]);
    raw.note = "free text";
    (raw.from as Record<string, unknown>).email = "a@b.c";
    const result = okOf(checkPacket(raw, schema, defaultSwitches));
    expect(result.packet).not.toHaveProperty("note");
    expect(result.packet.from).not.toHaveProperty("email");
    expect(result.packet.records[0]?.a).not.toHaveProperty("color");
    const expected = factsOf(result.packet, schema);
    expect(result.facts).toEqual(expected.facts);
    expect(result.facts).toContainEqual(["economy.spend", "crystals", "shop.deal", 1, 25]);
  });
});

describe("checkPacket: the three switches in each position", () => {
  const unknownName = packetOf([record("game.nope", { x: 1 }), record("session.resume")]);
  const unknownField = packetOf([spend({ color: 3, label: "blue" })]);
  const wrongType = packetOf([spend({ sum: "25" })]);

  // Catches a switch position that does the work of another one, or a counter that is not
  // moved.
  it.each([
    [
      "unknownName",
      "accept",
      unknownName,
      { droppedRecords: 0, droppedFields: 0, records: 2, a: {} }
    ],
    ["unknownName", "drop-field", unknownName, { droppedRecords: 1, droppedFields: 0, records: 1 }],
    [
      "unknownField",
      "accept",
      unknownField,
      { droppedFields: 1, records: 1, a: { color: 3, sum: 25 } }
    ],
    ["unknownField", "drop-field", unknownField, { droppedFields: 2, records: 1, a: { sum: 25 } }],
    ["wrongType", "accept", wrongType, { droppedFields: 1, records: 1, a: {} }],
    ["wrongType", "drop-field", wrongType, { droppedFields: 1, records: 1, a: {} }]
  ] as const)("%s %s", (key, position, packet, expected) => {
    const result = okOf(checkPacket(packet, schema, { ...defaultSwitches, [key]: position }));
    expect(result.droppedFields).toBe(expected.droppedFields);
    expect(result.packet.records).toHaveLength(expected.records);
    if ("droppedRecords" in expected) expect(result.droppedRecords).toBe(expected.droppedRecords);
    if ("a" in expected) {
      const a = result.packet.records[0]?.a ?? {};
      for (const field of ["color", "label", "sum", "x"]) {
        expect(a[field], field).toEqual((expected.a as Record<string, unknown>)[field]);
      }
    }
  });

  it.each([
    ["unknownName", unknownName, "unknown-name", "game.nope"],
    ["unknownField", unknownField, "unknown-field", "economy.spend.color"],
    ["wrongType", wrongType, "wrong-type", "economy.spend.sum"]
  ] as const)("%s quarantine", (key, packet, reason, detail) => {
    const switches: Switches = {
      unknownName: "drop-field",
      unknownField: "drop-field",
      wrongType: "drop-field",
      [key]: "quarantine"
    };
    expect(checkPacket(packet, schema, switches)).toEqual({
      verdict: "quarantine",
      reason,
      detail
    });
  });
});

describe("checkPacket: a 21-character player id is not-a-packet", () => {
  // Catches a player id check that takes any string, or a player block with extra keys.
  it("refuses a 21-character id, a bad character and an extra key in player", () => {
    for (const player of [
      { id: "Qm3x0c1bq7yJfT2aV9dKz" },
      { id: "Qm3x0c1bq7yJfT2aV9dK+A" },
      { id: "Qm3x0c1bq7yJfT2aV9dKzA", device: "x" }
    ]) {
      const raw = rawPacketOf();
      raw.player = player;
      expect(checkPacket(raw, schema, defaultSwitches).verdict, JSON.stringify(player)).toBe(
        "refuse"
      );
    }
    expect(checkPacket(rawPacketOf(), schema, defaultSwitches).verdict).toBe("ok");
  });
});

describe("checkPacket: a sample the id does not match is quarantined", () => {
  const ids = Array.from({ length: 50 }, (_, index) =>
    base64url(sha256(utf8(`id ${index}`))).slice(0, 22)
  );

  // Catches a packet that claims a sampling its player was not kept at, which would multiply
  // its counts by 5.
  it("quarantines sample 5 for an id keptAt rejects, and accepts one it keeps", () => {
    const rejected = ids.find(id => !keptAt(id, 5)) ?? "";
    const kept = ids.find(id => keptAt(id, 5)) ?? "";
    const session = { id: "s-1", sample: 5 };
    expect(
      checkPacket(packetOf([], { player: { id: rejected }, session }), schema, defaultSwitches)
    ).toEqual({
      verdict: "quarantine",
      reason: "malformed",
      detail: "sample"
    });
    expect(
      checkPacket(packetOf([], { player: { id: kept }, session }), schema, defaultSwitches).verdict
    ).toBe("ok");
  });
});

describe("flags: a crashed end and a purchase", () => {
  // Catches a crash or a payment not marked on the player's day, and a flag set by the wrong
  // record.
  it.each([
    [[record("session.end", { status: "crashed" })], { crashed: true, paid: false }],
    [[record("session.end", { status: "abnormal" })], { crashed: false, paid: false }],
    [[record("purchase.done", { product: "pack.small" })], { crashed: false, paid: true }],
    [
      [
        record("session.end", { status: "unhandled" }),
        record("purchase.started", { product: "pack.small" })
      ],
      { crashed: false, paid: false }
    ]
  ])("case %#", (records, flags) => {
    expect(okOf(checkPacket(packetOf(records), schema, defaultSwitches)).flags).toEqual(flags);
  });
});

describe("held, the event of log.unknown, and an old server", () => {
  // Catches a server that refuses the packets of a client without `held` or of one with it, stores
  // a `held` that is no time, or refuses a whole packet for a bad `held`.
  it("isPacket takes a packet with or without held; checkPacket keeps 12.5 and leaves out a bad one", () => {
    expect(isPacket(packetOf([], { held: 12.5 }))).toBe(true);
    expect(isPacket(packetOf([]))).toBe(true);
    const kept = okOf(checkPacket(packetOf([], { held: 12.5 }), schema, defaultSwitches));
    expect(kept.packet.held).toBe(12.5);

    for (const held of [-1, "x", Number.POSITIVE_INFINITY]) {
      const raw = { ...rawPacketOf(), held };
      const result = okOf(checkPacket(raw, schema, defaultSwitches));
      expect(result.packet, String(held)).not.toHaveProperty("held");
    }
  });

  // The privacy rule on the server: catches a forged or an older `log.unknown` that carries free
  // text or the player id in `event` into storage, and a bad event that ends the pass.
  it("drops a log.unknown event with a { or the player id as a field and keeps the record", () => {
    const clean = record("log.unknown", { event: "assets: texture is not loaded yet" });
    const brace = record("log.unknown", { event: "render {secret}" });
    const leak = record("log.unknown", { event: `profile ${playerId}` });
    const result = okOf(checkPacket(packetOf([clean, brace, leak]), schema, defaultSwitches));
    expect(result.packet.records.map(({ a }) => a)).toEqual([
      { event: "assets: texture is not loaded yet" },
      {},
      {}
    ]);
    expect(result.droppedFields).toBe(2);
  });

  // Catches a packet of the new client refused or quarantined by a server whose schema does not
  // know `session.end.seconds` and `log.unknown.event` yet (packages 0.0.2 to 0.0.5).
  it("a schema without seconds and event accepts a packet with held, seconds and event", () => {
    const old = {
      ...schema,
      fields: {
        ...schema.fields,
        "session.end": {
          status: ["ok", "exited", "unhandled", "crashed", "abnormal"],
          screen: "identifier",
          session: "identifier"
        },
        "log.unknown": {}
      }
    } as const;
    const records = [
      record("session.end", { status: "ok", seconds: 150 }),
      record("log.unknown", { event: "assets: texture is not loaded yet" })
    ];
    const result = okOf(checkPacket(packetOf(records, { held: 7200 }), old, defaultSwitches));
    expect(result.packet.records.map(({ a }) => a)).toEqual([{ status: "ok" }, {}]);
    expect(result.droppedFields).toBe(2);
  });

  // Catches `ago` missing from the family table: the late end's field would be dropped as
  // unknown and the crash would fall on the day of the next launch.
  it("checkPacket: a session.end with ago 43200 keeps it in the clean packet", () => {
    const late = record("session.end", { status: "abnormal", session: "s-old", ago: 43_200 });
    const result = okOf(checkPacket(packetOf([late]), schema, defaultSwitches));
    expect(result.packet.records.map(({ a }) => a)).toEqual([
      { status: "abnormal", session: "s-old", ago: 43_200 }
    ]);
    expect(result.droppedFields).toBe(0);
  });

  // Catches a deploy order that loses the record: a server whose table has no `ago` must drop the
  // field and keep the record (the default switch), not refuse or quarantine the packet.
  it("checkPacket: a server table without ago drops the field and keeps the record", () => {
    const older = {
      ...schema,
      fields: {
        ...schema.fields,
        "session.end": {
          status: ["ok", "exited", "unhandled", "crashed", "abnormal"],
          screen: "identifier",
          session: "identifier",
          seconds: "number"
        }
      }
    } as const;
    const late = record("session.end", { status: "abnormal", session: "s-old", ago: 43_200 });
    const result = okOf(checkPacket(packetOf([late]), older, defaultSwitches));
    expect(result.packet.records.map(({ a }) => a)).toEqual([
      { status: "abnormal", session: "s-old" }
    ]);
    expect(result.droppedFields).toBe(1);
  });
});

describe("isPacket: a three-letter region is not-a-packet", () => {
  // Catches a region check that takes any text: a region is two capital letters or nothing.
  it.each([
    ["UA", true],
    ["", true],
    ["UAH", false],
    ["ua", false]
  ])("region %j", (region, expected) => {
    const raw = rawPacketOf();
    (raw.from as Record<string, unknown>).region = region;
    expect(isPacket(raw)).toBe(expected);
  });

  // The privacy rule for the envelope: catches a junk or free-text version multiplying rows.
  it("refuses a 65-character version and a version with a character outside the alphabet", () => {
    for (const version of ["1".repeat(65), "1.0 <script>"]) {
      const raw = rawPacketOf();
      (raw.from as Record<string, unknown>).version = version;
      expect(isPacket(raw), version).toBe(false);
    }
  });
});

describe("droppedBy: the split of the losses", () => {
  // Catches a server that refuses or quarantines the packets of a newer game, and one that stores
  // the raw field: isPacket does not read it, checkPacket keeps a clean one after `dropped`, folds
  // an unknown name into other and leaves a bad field out with the packet still ok.
  it("isPacket does not read it; checkPacket keeps a clean one after dropped, folds an unknown name and leaves a bad one out", () => {
    const sent: unknown[] = [
      undefined,
      { "records.buffer": 2, "records.off": 1 },
      "junk",
      { "records.buffer": -4 }
    ];
    for (const droppedBy of sent) {
      const raw = { ...rawPacketOf(), dropped: 3, droppedBy };
      expect(isPacket(raw), JSON.stringify(droppedBy)).toBe(true);
      expect(okOf(checkPacket(raw, schema, defaultSwitches)).verdict).toBe("ok");
    }

    const clean = okOf(
      checkPacket(
        { ...rawPacketOf(), dropped: 3, droppedBy: { "records.off": 1, "records.buffer": 2 } },
        schema,
        defaultSwitches
      )
    );
    expect(Object.keys(clean.packet).slice(-2)).toEqual(["dropped", "droppedBy"]);
    expect(clean.packet.droppedBy).toEqual({ "records.buffer": 2, "records.off": 1 });

    const newer = okOf(
      checkPacket(
        { ...rawPacketOf(), dropped: 3, droppedBy: { "records.buffer": 1, "records.shiny": 2 } },
        schema,
        defaultSwitches
      )
    );
    expect(newer.packet.droppedBy).toEqual({ "records.buffer": 1, other: 2 });
    expect(JSON.stringify(newer.packet)).not.toContain("shiny");

    for (const droppedBy of [undefined, "junk", { "records.buffer": -4 }, []]) {
      const bad = okOf(checkPacket({ ...rawPacketOf(), droppedBy }, schema, defaultSwitches));
      expect(bad.packet, JSON.stringify(droppedBy)).not.toHaveProperty("droppedBy");
      expect(bad.packet.dropped).toBe(0);
    }
  });
});
