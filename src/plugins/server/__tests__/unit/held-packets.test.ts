// The two reads of `players.history` in the store: the rows of the column statements
// (`newestRows`), the body statements of exactly those ids (`packetBodies`) and the packets made of
// both (`heldPackets`): the order of the results, the packet bound counted over all of them, and no
// body asked for a row past the bound.
import { describe, expect, it } from "vitest";
import type { Packet } from "../../../../protocol";
import { bodyStatementIds, heldPackets, newestRows, packetBodies } from "../../store";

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

/** One row of the `newest` statement of `playerPackets`: the columns, no body. */
function row(id: number) {
  return {
    id,
    day: "2026-12-05",
    version: "1.0.3",
    platform: "android" as const,
    os: "14",
    device: "SM-A266B",
    ramGb: 4,
    session: `s-${id}`
  };
}

/** One row of a `packetBodies` statement. */
function bodyRow(id: number) {
  return { id, body: body(id), received: 1_765_000_000_000 + id };
}

/** A result of one statement, as D1 gives it. */
function result(rows: object[]): D1Result {
  return { results: rows, success: true, meta: {} } as unknown as D1Result;
}

/** A database that keeps the values each prepared statement is bound with. */
function binding() {
  const bound: unknown[][] = [];
  const database = {
    prepare: () => ({
      bind: (...values: unknown[]) => {
        bound.push(values);
        return {};
      }
    })
  } as unknown as D1Database;
  return { database, bound };
}

describe("store: the reads of players.history", () => {
  // Catches a limit counted per result and not over all of them (6 rows, not 4), results put in
  // another order, and body statements that ask for a row past the limit (the cost the two reads
  // exist for), more ids than `bodyStatementIds` in one statement, or a statement with no id.
  it("newestRows stops at the limit across results, and packetBodies asks the bodies of exactly those ids: rows past the limit are never fetched with a body", () => {
    const results = [
      result([row(9), row(8), row(7)]),
      result([row(6), row(5), row(4)]),
      undefined,
      result([])
    ];
    const rows = newestRows(results, 4);
    expect(rows).toEqual([row(9), row(8), row(7), row(6)]);

    const few = binding();
    expect(
      packetBodies(
        few.database,
        player,
        rows.map(kept => kept.id)
      )
    ).toHaveLength(1);
    expect(few.bound).toEqual([["[9,8,7,6]", player]]);

    const ids = Array.from({ length: 2 * bodyStatementIds + 1 }, (_, index) => 1000 - index);
    const many = binding();
    expect(packetBodies(many.database, player, ids)).toHaveLength(3);
    const asked = many.bound.map(values => JSON.parse(String(values[0])) as number[]);
    for (const chunk of asked) expect(chunk.length).toBeLessThanOrEqual(bodyStatementIds);
    expect(asked.flat()).toEqual(ids);

    const none = binding();
    expect(packetBodies(none.database, player, [])).toEqual([]);
    expect(none.bound).toEqual([]);
  });

  // Catches packets put in the order of the bodies and not of the rows, a body joined to another
  // row, a packet that keeps the player's id, and a row whose body is gone (deleted, or held back
  // by a `forget` row) answered with no body or thrown on.
  it("heldPackets joins each body to its row in the order of the rows, without the player block, and leaves out a row with no body", () => {
    const rows = [row(9), row(8), row(7), row(6)];
    const bodies = [result([bodyRow(6), bodyRow(9)]), undefined, result([bodyRow(7)])];
    const held = heldPackets(rows, bodies);
    expect(held.map(packet => packet.id)).toEqual([9, 7, 6]);
    expect(held[0]).toMatchObject({
      ...row(9),
      packet: { packet: "p-9", session: { id: "s-9" }, receivedAt: 1_765_000_000_009 }
    });
    expect(held[2]?.packet.packet).toBe("p-6");
    for (const packet of held) expect(Object.keys(packet.packet)).not.toContain("player");
    expect(JSON.stringify(held)).not.toContain(player);
    expect(heldPackets(rows, [])).toEqual([]);
  });
});
