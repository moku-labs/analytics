import { describe, expect, expectTypeOf, it } from "vitest";
import { families } from "../../families";
import {
  defineSchema,
  emptySchema,
  fieldsOf,
  schemaData,
  schemaFrom,
  schemaProblems
} from "../../schema";
import type { Schema, SchemaInput } from "../../types";
import { checkPacket, defaultSwitches } from "../../validate";
import { packetOf, record, schema } from "./fixtures";

describe("defineSchema: a bad entry is left out and listed by schemaProblems", () => {
  // Catches a schema that throws on a typo, keeps a value that can never pass the server's check,
  // or drops it without telling the developer.
  it("leaves out a name with a space, an empty list, a duplicate and a free string kind", () => {
    const input = {
      version: "1-0-0",
      offers: ["starter", "bad name", "starter"],
      products: [],
      progress: { main: { steps: [] } },
      where: { "shop/buy deal": "shop.deal", "board/win": "board.win" },
      events: { "album.opened": { rarity: "string", cards: "number" } }
    } as unknown as SchemaInput;
    const defined = defineSchema(input);
    const problems = schemaProblems(defined);

    expect(defined.offers).toEqual(["starter"]);
    expect(defined.products).toBeUndefined();
    expect(defined.progress).toBeUndefined();
    expect(defined.places).toEqual(["board.win", "other"]);
    expect(defined.fields["game.album.opened"]).toEqual({ cards: "number" });
    for (const word of ["bad name", "duplicate", "products", "main", "shop/buy deal", "rarity"]) {
      expect(
        problems.some(problem => problem.includes(word)),
        word
      ).toBe(true);
    }
    expect(schemaProblems(schema)).toEqual([]);
  });

  // Catches each other entry a game can get wrong being kept (the game would send values the
  // server refuses, or read a save path that is not one) or left out without a word.
  it.each<[string, Record<string, unknown>, (defined: Schema) => unknown, unknown]>([
    ["game", { game: "Memory <Missing>" }, s => s.game, undefined],
    [
      "economy.crystals",
      { economy: { crystals: [], gems: ["gems"] } },
      s => s.economy,
      { gems: ["gems"] }
    ],
    ["economy", { economy: ["crystals"] }, s => s.economy, undefined],
    ["consent", { consent: "settings.analytics" }, s => s.consent, undefined],
    ["support", { support: { subject: "Help" } }, s => s.support, undefined],
    ["progress.main", { progress: { main: ["intro"] } }, s => s.progress, undefined],
    [
      "progress.main.path",
      { progress: { main: { steps: ["intro"], path: [""] } } },
      s => s.progress,
      { main: { steps: ["intro"] } }
    ],
    ["where.shop/buy", { where: { "shop/buy": "shop deal" } }, s => s.places, ["other"]],
    ["offers", { offers: "starter" }, s => s.offers, undefined],
    [
      "log.save.failed.code",
      { log: { "save.failed": { code: "string" } } },
      s => s.fields["log.save.failed"],
      {}
    ],
    [
      "events.opened",
      { events: { opened: { "a b": "number" } } },
      s => s.fields["game.opened"],
      {}
    ],
    [
      "catalog",
      { catalog: {} },
      s => Object.keys(s),
      Object.keys(defineSchema({ version: "1-0-0" }))
    ]
  ])("leaves out a bad %s", (word, entry, read, expected) => {
    const defined = defineSchema({ version: "1-0-0", ...entry } as SchemaInput);
    expect(read(defined)).toEqual(expected);
    const problems = schemaProblems(defined);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain(word);
  });

  // Catches a free event whose third key field is silently not grouped.
  it("says that a free event with three key fields groups by the first two", () => {
    const three = defineSchema({
      version: "1-0-0",
      events: { "album.opened": { a: ["x"], b: "boolean", c: ["y"] } }
    });
    expect(schemaProblems(three)).toHaveLength(1);
    expect(three.fields["game.album.opened"]).toHaveProperty("c");
  });

  // Catches a schema without a usable version that still claims game values.
  it("a schema without a valid version has no game values", () => {
    const bad = defineSchema({ version: "1.0.0", offers: ["starter"] });
    expect(bad.offers).toBeUndefined();
    expect(bad.names).toEqual(emptySchema.names);
    expect(schemaProblems(bad)).toHaveLength(1);
  });

  it("keeps literal names in its type, and refuses a free string kind", () => {
    const typed = defineSchema({ version: "1-0-0", offers: ["starter", "weekly"] });
    expectTypeOf(typed.offers).toEqualTypeOf<readonly ["starter", "weekly"]>();
    // @ts-expect-error a field of a free event cannot be a free string
    defineSchema({ version: "1-0-0", events: { opened: { label: "string" } } });
  });
});

describe("schemaFrom(schemaData(schema)) checks packets like the schema itself, and junk data gives an empty schema", () => {
  const packets = [
    packetOf([record("economy.spend", { currency: "crystals", sum: 2, where: "shop.deal" })]),
    packetOf([record("progress.start", { track: "main", step: "board" })]),
    packetOf([record("game.album.packOpened", { rarity: "rare", fresh: false, cards: 2 })]),
    packetOf([record("log.save.failed", { code: 5, kind: "quota" })]),
    packetOf([record("purchase.done", { product: "pack.big", offer: "starter" })]),
    packetOf([record("offer.shown", { offer: "nope", where: "shop.deal" })]),
    packetOf([record("game.unknown")])
  ];

  // Catches a stored schema that loses a list or a field on the way through JSON, which would
  // quarantine good packets on the server.
  it("gives the same verdicts and cells after a trip through JSON", () => {
    const json = JSON.stringify(schemaData(schema));
    const stored = schemaFrom(JSON.parse(json));
    expect(schemaProblems(stored)).toEqual([]);
    for (const packet of packets) {
      expect(checkPacket(packet, stored, defaultSwitches)).toEqual(
        checkPacket(packet, schema, defaultSwitches)
      );
    }
    expect(checkPacket(packets[0], stored, defaultSwitches).verdict).toBe("ok");
  });

  // Catches a server that throws on a corrupt stored schema, or that invents game values.
  it.each([
    JSON.parse("null"),
    "1-0-0",
    42,
    [],
    { version: 3 },
    { offers: ["x"] }
  ])("junk %j", junk => {
    const read = schemaFrom(junk);
    expect(read.names).toEqual(emptySchema.names);
    expect(read.places).toEqual(["other"]);
    expect(read.offers).toBeUndefined();
    expect(schemaProblems(read).length).toBeGreaterThan(0);
  });
});

describe("fieldsOf", () => {
  // Catches a field that leaves the phone and is missing from the privacy policy list, and a
  // removed field still listed.
  it("lists every envelope field and every field of every name, and none of the removed ones", () => {
    const listed = new Set(fieldsOf(schema).map(row => `${row.where}.${row.field}`));
    const envelope = [
      "packet.packet",
      "packet.schema",
      "packet.sentAfter",
      "packet.dropped",
      "player.id",
      "session.id",
      "session.sample",
      "record.name",
      "record.t",
      "record.sev",
      "record.by",
      ...[
        "game",
        "version",
        "build",
        "commit",
        "platform",
        "os",
        "device",
        "ramGb",
        "locale",
        "region"
      ].map(field => `from.${field}`)
    ];
    const recordFields = schema.names.flatMap(name =>
      Object.keys(schema.fields[name] ?? {}).map(field => `${name}.${field}`)
    );
    for (const field of [...envelope, ...recordFields]) expect(listed.has(field), field).toBe(true);
    expect(recordFields).toContain("game.album.packOpened.rarity");
    expect(Object.keys(families).every(name => schema.names.includes(name))).toBe(true);
    for (const removed of ["installWeek", "daysSinceInstall", "daysSinceLast", "firstToday"]) {
      expect(listed.has(`session.${removed}`), removed).toBe(false);
    }
    for (const removed of ["error.flow.trail", "session.end.peakMb", "session.end.reason"]) {
      expect(listed.has(removed), removed).toBe(false);
    }
  });

  // The privacy rule: catches the error context missing from the privacy list, described as a
  // list value no person typed, or listed without the game's own exclude paths.
  it("lists the context of every error name with what it holds, never sends and excludes", () => {
    const excluding = defineSchema({
      version: "1-0-0",
      context: {
        exclude: [
          ["session", "sheet"],
          ["inputs", "payload", "code"]
        ]
      }
    });
    const rows = fieldsOf(excluding).filter(row => row.field === "context");
    expect(rows.map(row => row.where).toSorted()).toEqual(
      Object.keys(families)
        .filter(name => name.startsWith("error."))
        .toSorted()
    );
    for (const row of rows) {
      expect(row.note).not.toContain("never text a person typed");
      expect(row.note).toContain("may hold what the player typed");
      expect(row.note).toContain("purchase");
      expect(row.note).toContain("player id");
      expect(row.note).toContain("session.sheet, inputs.payload.code");
    }
    const plain = fieldsOf(schema).find(row => row.field === "context");
    expect(plain?.note).toContain("excluded by the game: nothing");
  });

  // Catches `held` leaving the phone without a line in the privacy list, `sentAfter` still
  // described as the time of the send, and the event of `log.unknown` described as an error's text.
  it("lists held, sentAfter as the time to packing, and the event of log.unknown as a log name", () => {
    const rows = fieldsOf(schema);
    const row = (where: string, field: string) =>
      rows.find(listed => listed.where === where && listed.field === field);
    expect(row("packet", "held")).toEqual({
      where: "packet",
      field: "held",
      kind: "number",
      note: "seconds the packet waited on the phone before this send"
    });
    expect(row("packet", "sentAfter")?.note).toBe("seconds from the start to packing");
    expect(row("log.unknown", "event")).toEqual({
      where: "log.unknown",
      field: "event",
      kind: "text from code, at most 64 characters",
      note: "the name of a log event in the game's or the engine's code, never its data"
    });
  });
});

describe("fieldsOf: commit and state", () => {
  // Catches the commit or the state leaving the phone without a line in the privacy list, and the
  // state described as an error's text ("never typed") when it is the game's own promise.
  it("lists from.commit and the state of session.start and of session.end, the state rows with the state note", () => {
    const rows = fieldsOf(schema);
    const row = (where: string, field: string) =>
      rows.find(listed => listed.where === where && listed.field === field);
    expect(row("from", "commit")).toMatchObject({ kind: "text or absent" });
    for (const name of ["session.start", "session.end"]) {
      const state = row(name, "state");
      expect(state?.kind, name).toBe("text from code, at most 160 characters");
      expect(state?.note, name).toContain("never text a person typed");
      expect(state?.note, name).not.toContain("error");
    }
  });
});

describe("defineSchema: context.exclude", () => {
  // Catches an exclude list that grows without a bound, and a path that can never match (a part
  // that does not exist) kept silently.
  it("keeps the first 50 paths, leaves out a bad root and says both", () => {
    const paths = Array.from({ length: 51 }, (_, index) => ["player", `key${index}`]);
    const many = defineSchema({ version: "1-0-0", context: { exclude: paths } });
    expect(many.context?.exclude).toEqual(paths.slice(0, 50));
    expect(schemaProblems(many)).toEqual(["context.exclude: 51 paths; the first 50 are used"]);

    const input = {
      version: "1-0-0",
      context: { exclude: [["wallet", "crystals"], [], ["session", 3], ["player", "pin"]] }
    } as unknown as SchemaInput;
    const bad = defineSchema(input);
    expect(bad.context?.exclude).toEqual([["player", "pin"]]);
    expect(schemaProblems(bad)).toHaveLength(3);
    expect(schemaProblems(bad)[0]).toContain("does not start with player, session, flow");
  });

  // Catches exclude paths lost when the server stores the schema and reads it back.
  it("survives the stored form", () => {
    const defined = defineSchema({ version: "1-0-0", context: { exclude: [["logs"]] } });
    expect(schemaFrom(schemaData(defined)).context).toEqual({ exclude: [["logs"]] });
  });
});

describe("fieldsOf: the split of the losses", () => {
  // Catches a field that leaves the phone and is missing from the privacy list.
  it("fieldsOf lists the split of the losses", () => {
    const row = fieldsOf(schema).find(
      ({ where, field }) => where === "packet" && field === "droppedBy"
    );
    expect(row).toBeDefined();
  });
});
