import { defineSchema } from "../../schema";
import type { FieldValue, Packet, PacketRecord } from "../../types";

/** A clean schema with a value in every list, used across the protocol tests. */
export const schema = defineSchema({
  version: "1-0-0",
  game: "memory-missing",
  progress: { main: { steps: ["intro", "board"] } },
  economy: { crystals: ["wallet", "crystals"], gems: ["wallet", "gems"] },
  offers: ["starter", "weekly"],
  products: ["pack.small", "pack.big"],
  where: { "shop/buyDeal": "shop.deal", "board/win": "board.win" },
  consent: ["settings", "analytics"],
  log: { "save.failed": { code: "number", kind: ["disk", "quota"] } },
  events: {
    "album.packOpened": { rarity: ["common", "rare"], fresh: "boolean", cards: "number" }
  }
});

/** A valid player id: 22 base64url characters. */
export const playerId = "Qm3x0c1bq7yJfT2aV9dKzA";

/**
 * One record with the usual envelope fields.
 *
 * @param name - The record name.
 * @param a - Its fields.
 * @param t - Seconds from the session start.
 * @returns The record.
 */
export function record(name: string, a: Record<string, FieldValue> = {}, t = 10): PacketRecord {
  return { name, t, sev: "info", by: "app", a };
}

/**
 * A valid packet holding the given records.
 *
 * @param records - The records.
 * @param patch - Envelope fields to replace.
 * @returns The packet.
 */
export function packetOf(records: PacketRecord[], patch: Partial<Packet> = {}): Packet {
  return {
    packet: "p-7f3a",
    schema: "1-0-0",
    sentAfter: 541.2,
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
    player: { id: playerId },
    session: { id: "s-91c2", sample: 1 },
    records,
    dropped: 0,
    ...patch
  };
}

/**
 * A packet as parsed JSON, so a test can break any part of it.
 *
 * @param records - The records.
 * @returns A deep copy of `packetOf(records)` typed loosely.
 */
export function rawPacketOf(records: unknown[] = []): Record<string, unknown> {
  const packet: Record<string, unknown> = structuredClone(packetOf([]));
  packet.records = records;
  return packet;
}
