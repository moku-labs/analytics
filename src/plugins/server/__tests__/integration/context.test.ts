// The error context on the server (change 2026-12-05-analytics-v1, K2): what ingest stores of an
// error record's `a.context` after the protocol's `checkContext`, and what `issues.get` returns.
// Each packet goes through the real ingest path (`ingest.accept`) of a local D1.
import { describe, expect, it } from "vitest";
import type { Packet, PacketRecord } from "../../../../protocol";
import { limits } from "../../../../protocol";
import { type ContextInput, trimContext } from "../../../../protocol/context";
import { errorRecord } from "./errors-kit";
import { at, type Bench, bench, packet, playerA, project, record, rows, send } from "./harness";
import { reader } from "./read-bench";

const start = record("session.start", { firstScreenMs: 2100, clock: "server" }, 0);
const frames = ["f (https://g.test/a.js:1:1)"];

/** An error record with fields the family does not hold, as a forged or stale packet sends them. */
function errorWith(message: string, extra: Record<string, unknown>): PacketRecord {
  const base = errorRecord("TypeError", message, frames);
  return { ...base, a: { ...base.a, ...extra } as PacketRecord["a"] };
}

/** A packet of the test player with these error records after a session start. */
function errorPacket(id: string, errors: PacketRecord[]): Packet {
  return packet(id, playerA, { records: [start, ...errors] });
}

/** The error records of a stored packet (by its own id), as ingest stored them. */
async function storedErrors(test: Bench, id = "p-1"): Promise<PacketRecord[]> {
  const [stored] = await rows<{ body: string }>(
    test.game,
    "SELECT body FROM packets WHERE packet = ?",
    id
  );
  const body: Packet = JSON.parse(stored?.body ?? "{}");
  return body.records.filter(each => each.name.startsWith("error."));
}

/** A context whose player document holds one string, `blob`. */
const frame = (blob: string) => ({ player: { blob } });

/** A context holding a list of this many numbers: one node each. */
const many = (count: number) => ({ player: { list: Array.from({ length: count }, () => 1) } });

/** A context of the shape the phone sends, small enough to read at a glance. */
const good = {
  flow: {
    path: "board/merge",
    mode: "live",
    stack: [{ flow: "board", node: "merge" }],
    waiting: {}
  },
  player: { wallet: { crystals: 75 }, tutorial: { step: "talk" } },
  session: { sheet: "board" },
  missing: ["screen"],
  cut: ["player.album"]
};

describe("error context on the server", { timeout: 30_000 }, () => {
  // Catches a server that drops or changes a good context (the part lists, `missing` and `cut`
  // included), and an `issues.get` that returns the sample without it.
  it("a good context is stored whole and issues.get returns it in sample.record.a.context", async () => {
    const test = await bench();
    at("2026-12-05T10:00:00Z");
    const answer = await send(
      test,
      errorPacket("p-1", [errorWith("x is undefined", { context: good })])
    );
    expect(answer.body.status).toBe("accepted");
    const [stored] = await storedErrors(test);
    expect(stored?.a.context).toEqual(good);

    await test.app.analytics.rollup.hourly(test.env);
    const [issue] = await rows<{ issue: number }>(test.game, "SELECT issue FROM issues");
    const got = await test.app.analytics.read.issues.get(test.env, reader, {
      project,
      issue: String(issue?.issue)
    });
    if (!got.ok) throw new Error(`refused ${got.status} ${got.error}`);
    expect(got.value.sample?.record.a.context).toEqual(good);
    // The records before the error in the packet travel as before.
    expect(got.value.sample?.trail.map(each => each.name)).toEqual(["session.start"]);
  });

  // Catches a size check that is off by one in either direction: a context of exactly the ceiling is
  // kept, one byte more is dropped, and the record with its other fields stays.
  it("a context over limits.context.maxBytes is dropped, one of exactly maxBytes is kept, and the record stays", async () => {
    const test = await bench();
    at("2026-12-05T10:00:00Z");
    const overhead = JSON.stringify(frame("")).length;
    const exact = frame("x".repeat(limits.context.maxBytes - overhead));
    const over = frame("x".repeat(limits.context.maxBytes - overhead + 1));
    // One packet each: two contexts of this size would not fit one packet.
    const first = await send(test, errorPacket("p-1", [errorWith("exact", { context: exact })]));
    const second = await send(test, errorPacket("p-2", [errorWith("over", { context: over })]));
    expect([first.body.status, second.body.status]).toEqual(["accepted", "accepted"]);
    const [kept] = await storedErrors(test, "p-1");
    const [dropped] = await storedErrors(test, "p-2");
    expect(kept?.a.context).toEqual(exact);
    expect(dropped?.a).not.toHaveProperty("context");
    expect(dropped?.a).toMatchObject({ type: "TypeError", message: "over" });
  });

  // Catches a node count that is not checked on the server (a forged array of a few bytes a node
  // can be far past what the phone may send): 12 000 values are about 24 000 bytes, so only the
  // node ceiling can drop it.
  it("a context past limits.context.maxNodes is dropped and the record stays; 9 000 nodes are kept", async () => {
    const test = await bench();
    at("2026-12-05T10:00:00Z");
    const kept = many(9000);
    await send(
      test,
      errorPacket("p-1", [
        errorWith("kept", { context: kept }),
        errorWith("past", { context: many(limits.context.maxNodes + 2000) })
      ])
    );
    const [first, second] = await storedErrors(test);
    expect(first?.a.context).toEqual(kept);
    expect(second?.a).not.toHaveProperty("context");
    expect(second?.a).toMatchObject({ message: "past" });
  });

  // Catches a context that is not an object stored as it came (a string, an array, a number and
  // `null` are what a hand-made packet may hold), or a record lost with its context.
  it("a context that is not a plain object is dropped and the record stays", async () => {
    const test = await bench();
    at("2026-12-05T10:00:00Z");
    // oxlint-disable-next-line unicorn/no-null -- `null` is one of the wire values under test
    const forged = ["text", [1, 2, 3], 42, null];
    await send(
      test,
      errorPacket(
        "p-1",
        forged.map((context, index) => errorWith(`m${index}`, { context }))
      )
    );
    const stored = await storedErrors(test);
    expect(stored.map(each => each.a.message)).toEqual(["m0", "m1", "m2", "m3"]);
    for (const each of stored) expect(each.a).not.toHaveProperty("context");
  });

  // Catches a forged packet that stores what the phone may not send: a key containing a never-sent
  // name (in any case, as a part of a longer key), a string holding the packet's player id (as a
  // value, in an array, or as a key), and a part the phone never sends. The player id of the
  // envelope is the only place it is left in the stored packet.
  it("removes never-sent keys and strings holding the packet's player id, anywhere in the context", async () => {
    const test = await bench();
    at("2026-12-05T10:00:00Z");
    const forged = {
      player: {
        crystals: 75,
        note: `seen ${playerA} here`,
        purchaseToken: "GPA.33",
        nested: { Email: "a@b.c", ok: true, [`key${playerA}`]: 1 }
      },
      inputs: [{ outcome: "play", payload: playerA }],
      session: { ids: ["keep", `x${playerA}`], TransactionId: "t-1" },
      notes: { free: "text" }
    };
    await send(test, errorPacket("p-1", [errorWith("forged", { context: forged })]));
    const [stored] = await rows<{ body: string }>(test.game, "SELECT body FROM packets");
    const [error] = await storedErrors(test);
    expect(error?.a.context).toEqual({
      player: { crystals: 75, nested: { ok: true } },
      inputs: [{ outcome: "play" }],
      session: { ids: ["keep"] }
    });
    expect(stored?.body.split(playerA)).toHaveLength(2);
  });

  // Catches a stale build quarantined for the field its error records used to carry: the trail is
  // dropped whatever the project's `unknownField` switch says. The control shows the switch is on:
  // any other unknown field of the same record quarantines the packet.
  it("an old a.trail is dropped and the packet accepted, also with unknownField set to quarantine", async () => {
    const test = await bench();
    at("2026-12-05T10:00:00Z");
    await test.shared
      .prepare("UPDATE projects SET switches = ?")
      .bind(
        JSON.stringify({
          unknownName: "quarantine",
          unknownField: "quarantine",
          wrongType: "quarantine"
        })
      )
      .run();
    const trail = [{ name: "flow.edge", t: 3, sev: "info", by: "app", a: { to: "board" } }];
    const control = await send(test, errorPacket("p-0", [errorWith("control", { foo: 1 })]));
    expect(control.body.status).toBe("quarantined");

    const answer = await send(
      test,
      errorPacket("p-1", [errorWith("stale", { trail, context: good })])
    );
    expect(answer.body.status).toBe("accepted");
    const [stale] = await storedErrors(test);
    expect(stale?.a).not.toHaveProperty("trail");
    expect(stale?.a.context).toEqual(good);
  });

  // Catches a full context that does not fit the stored packet: the phone's own defaults (24 000
  // bytes of context from a 17 789-byte player document, ten inputs, thirty logs) go through the
  // server unchanged, and the stored packet is within `limits.packetBytes`.
  it("a full context at the phone's defaults is stored unchanged within limits.packetBytes", async () => {
    const test = await bench();
    at("2026-12-05T10:00:00Z");
    const album = Object.fromEntries(
      Array.from({ length: 300 }, (_, index) => [
        `card${index}`,
        { seen: index % 3 === 0, level: index % 7, stars: [1, 2, 3], at: 1_764_900_000 + index }
      ])
    );
    const input: ContextInput = {
      flow: {
        path: "board/merge",
        mode: "live",
        stack: [
          { flow: "main", node: "board" },
          { flow: "board", node: "merge", input: { from: [2, 3], to: [2, 4] } }
        ],
        waiting: {},
        failed: "board/merge"
      },
      inputs: Array.from({ length: limits.context.inputs }, (_, index) => ({
        path: "board/awaitIntent",
        outcome: "swap",
        payload: { from: [index, 1], to: [index, 2] },
        next: "board/merge"
      })),
      perf: {
        fps: 58,
        frameMs: 9.2,
        drawn: 58,
        textureMb: 412,
        views: 180,
        slowShare: 0.04,
        ramGb: 4
      },
      screen: {
        scene: "board",
        tree: { type: "column", children: [{ key: "claim", type: "button" }] }
      },
      logs: Array.from({ length: limits.context.logs }, (_, index) => ({
        level: "info",
        event: "save.written",
        t: index * 1.5
      })),
      player: { wallet: { crystals: 75, gold: 1200 }, album, tutorial: { step: "talk" } },
      session: { sheet: "board", moves: 14 }
    };
    const context = trimContext(input, { ...limits.context, player: playerA, exclude: [] });
    // A full one: most of the 24 000 bytes of the budget, with nothing cut.
    expect(JSON.stringify(context).length).toBeGreaterThan(20_000);
    expect(JSON.stringify(context).length).toBeLessThanOrEqual(limits.context.bytes);
    expect(context.cut).toBeUndefined();

    await send(test, errorPacket("p-1", [errorWith("full", { context })]));
    const [error] = await storedErrors(test);
    expect(error?.a.context).toEqual(context);
    const [size] = await rows<{ bytes: number }>(
      test.game,
      "SELECT LENGTH(CAST(body AS BLOB)) AS bytes FROM packets"
    );
    expect(size?.bytes).toBeLessThanOrEqual(limits.packetBytes);
  });
});
