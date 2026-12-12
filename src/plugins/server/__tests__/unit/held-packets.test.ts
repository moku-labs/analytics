// The rows of the `players.history` statements as held packets (`heldPackets`): the order of the
// results, the packet bound counted over all of them, and no parse of a row past the bound.
import { describe, expect, it } from "vitest";
import type { Packet } from "../../../../protocol";
import { heldPackets } from "../../store";

const player = "Qm3x0c1bq7yJfT2aV9dKzA";

/** A stored body of the player, with its `player` block. */
function body(id: number): string {
  const stored: Packet = {
    packet: `p-${id}`,
    schema: "1-0-0",
    sentAfter: 12.5,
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
    player: { id: player },
    session: { id: `s-${id}`, sample: 1 },
    records: [],
    dropped: 0
  };
  return JSON.stringify(stored);
}

/** One row of the `newest` statement of `playerPackets`; `text` replaces the body. */
function row(id: number, text = body(id)) {
  return {
    id,
    day: "2026-12-05",
    version: "1.0.3",
    platform: "android",
    os: "14",
    device: "SM-A266B",
    ramGb: 4,
    session: `s-${id}`,
    body: text,
    received: 1_765_000_000_000 + id
  };
}

/** A result of one statement, as D1 gives it. */
function result(rows: object[]): D1Result {
  return { results: rows, success: true, meta: {} } as unknown as D1Result;
}

describe("store: heldPackets", () => {
  // Catches a limit counted per result and not over all of them (8 packets, not 4), results put in
  // another order, a packet that keeps the player's id, a row past the limit that is parsed (and
  // throws), and an `undefined` result that throws or adds a packet.
  it("heldPackets keeps the order of the results, stops at the limit across results and does not parse a row past it", () => {
    const results = [
      result([row(9), row(8), row(7)]),
      result([row(6), row(5, "not json"), row(4, "not json")])
    ];
    const held = heldPackets(results, 4);
    expect(held.map(packet => packet.id)).toEqual([9, 8, 7, 6]);
    expect(held[0]).toMatchObject({
      id: 9,
      day: "2026-12-05",
      version: "1.0.3",
      platform: "android",
      os: "14",
      device: "SM-A266B",
      ramGb: 4,
      session: "s-9",
      packet: { packet: "p-9", receivedAt: 1_765_000_000_009 }
    });
    for (const packet of held) expect(Object.keys(packet.packet)).not.toContain("player");
    expect(JSON.stringify(held)).not.toContain(player);
    // With room for the rows that are not JSON, they are parsed: the limit is what skipped them.
    expect(() => heldPackets(results, 6)).toThrow();
    // A result that is missing or has no rows adds nothing.
    expect(heldPackets([undefined, result([]), result([row(3)])], 4).map(item => item.id)).toEqual([
      3
    ]);
  });
});
