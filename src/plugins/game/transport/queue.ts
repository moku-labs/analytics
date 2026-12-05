/**
 * @file game plugin — the queue of unsent packets under `moku.analytics.queue`: JSON text with the
 * day each was made, at most `queuePackets`, `queueDays` and `storageBytes`; the oldest goes first.
 */
import type { GameContext, TransportSettings } from "../types";

/**
 * One unsent packet: the exact body text and the day it was made.
 */
export type QueuedPacket = {
  /** The day the packet was made, `YYYY-MM-DD`. */
  day: string;
  /** The packet as the JSON text that is signed and sent. */
  body: string;
};

/**
 * Reads the stored queue; an unreadable value is an empty queue.
 *
 * @param _ctx - The plugin context.
 * @throws {Error} Always, until build stage 3.
 */
export function readQueue(_ctx: GameContext): QueuedPacket[] {
  throw new Error("not implemented");
}

/**
 * Stores the queue; a storage failure only loses it.
 *
 * @param _ctx - The plugin context.
 * @param _queue - The queue to store.
 * @throws {Error} Always, until build stage 3.
 */
export function writeQueue(_ctx: GameContext, _queue: readonly QueuedPacket[]): void {
  throw new Error("not implemented");
}

/**
 * Cuts a queue to the limits, oldest first: packets older than `queueDays`, then past
 * `queuePackets`, then past `storageBytes`.
 *
 * @param _queue - The queue, oldest first.
 * @param _transport - The transport limits.
 * @param _today - Today, `YYYY-MM-DD`.
 * @throws {Error} Always, until build stage 3.
 * @example
 * trimQueue([], defaultTransport, "2026-12-05"); // { queue: [], dropped: 0 }
 */
export function trimQueue(
  _queue: readonly QueuedPacket[],
  _transport: TransportSettings,
  _today: string
): { queue: QueuedPacket[]; dropped: number } {
  throw new Error("not implemented");
}
