/**
 * @file game plugin — `transport`: packs the buffer into a packet of contract 01, keeps the queue,
 * and sends one request at a time after the first `flow:rest`, at most `packetsPerDay` a day. In
 * `dev` mode a packet is one `ctx.log.info` line and is not sent.
 */
import type { GameContext } from "../types";

/**
 * The transport module.
 */
export type TransportApi = {
  /**
   * Turns the buffer into a packet and puts it into the queue. Over `packetBytes` it is cut until
   * it fits, each cut counted: the trails of all but the newest error down to 10 records; ordinary
   * records, oldest first; the remaining trails down to 10; stacks down to 500 characters. Session
   * records and the errors themselves are never cut.
   */
  pack(): void;
  /** Sends the oldest queued packet when the network is open and nothing is on its way. */
  send(): void;
  /** A `flow:rest`: the first one opens the network; later ones send when something waits. */
  rest(): void;
  /** Packets waiting on the phone. */
  queued(): number;
};

/**
 * Builds the transport module.
 *
 * @param _ctx - The plugin context.
 * @throws {Error} Always, until build stage 3.
 */
export function createTransportApi(_ctx: GameContext): TransportApi {
  throw new Error("not implemented");
}
