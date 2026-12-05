/**
 * @file The metric cells, the error list and the progress steps of a clean packet (spec 01, the
 * cells table, as changed by spec 04).
 */
import type { Packet, PacketFacts, Schema } from "./types";

/**
 * The cells, the error list and the distinct progress steps of a clean packet. One `Fact` per
 * distinct `(metric, k1, k2)`; counts are not multiplied by `session.sample`. Called by
 * `checkPacket`; exported for tests and for the game's dev mode.
 *
 * @param _packet - A packet that passed `checkPacket`.
 * @param _schema - The schema it was checked against.
 * @throws {Error} Always, until build stage 1.
 * @example
 * factsOf(packet, schema).facts[0]; // ["packets.schema", "1-0-0", "", 1, 0]
 */
export function factsOf(_packet: Packet, _schema: Schema): PacketFacts {
  throw new Error("not implemented");
}
