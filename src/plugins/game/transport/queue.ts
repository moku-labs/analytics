/**
 * @file game plugin — the queue of unsent packets under `moku.analytics.queue`: JSON text with the
 * day each was made, at most `queuePackets`, `queueDays` and `storageBytes`; the oldest goes first.
 */
import { utf8 } from "../../../protocol";
import { daysBetween } from "../calendar";
import { isObject, readKey, writeKey } from "../store";
import type { QueuedPacket, Scope, TransportSettings } from "../types";

/**
 * The bytes of a text in UTF-8.
 *
 * @param text - The text.
 * @returns Its length in bytes.
 */
export function byteLength(text: string): number {
  return utf8(text).length;
}

/**
 * Reads the stored queue; an unreadable value is an empty queue, an unreadable entry is left out.
 *
 * @param scope - The module scope.
 * @returns The stored queue, oldest first.
 */
export function readQueue(scope: Scope): QueuedPacket[] {
  const stored = readKey(scope, "queue");
  if (!Array.isArray(stored)) return [];
  return stored.filter(
    (entry): entry is QueuedPacket =>
      isObject(entry) && typeof entry.day === "string" && typeof entry.body === "string"
  );
}

/**
 * Stores the queue; a storage failure only loses it.
 *
 * @param scope - The module scope.
 * @param queue - The queue to store.
 */
export function writeQueue(scope: Scope, queue: readonly QueuedPacket[]): void {
  writeKey(scope, "queue", queue);
}

/**
 * Cuts a queue to the limits, oldest first: packets older than `queueDays`, then past
 * `queuePackets`, then past `storageBytes`.
 *
 * @param queue - The queue, oldest first.
 * @param transport - The transport limits.
 * @param today - Today, `YYYY-MM-DD`.
 * @returns The queue that is kept and how many packets were dropped.
 * @example
 * const old = { day: "2026-11-20", body: "{}" };
 * const fresh = { day: "2026-12-04", body: "{}" };
 * trimQueue([old, fresh], { ...defaultTransport, queueDays: 7 }, "2026-12-05");
 * // { queue: [fresh], dropped: 1 }: the packet of 15 days ago is past queueDays
 */
export function trimQueue(
  queue: readonly QueuedPacket[],
  transport: TransportSettings,
  today: string
): { queue: QueuedPacket[]; dropped: number } {
  // Too old: drop the packets older than the days the queue keeps.
  const kept = queue.filter(entry => !(daysBetween(entry.day, today) > transport.queueDays));

  // Too many: drop the oldest past the packet limit.
  const overCount = Math.max(0, kept.length - transport.queuePackets);
  const counted = kept.slice(overCount);

  // Too big: drop the oldest until the bytes fit the storage limit.
  let bytes = 0;
  for (const entry of counted) bytes += byteLength(entry.body);
  let first = 0;
  while (bytes > transport.storageBytes && first < counted.length) {
    bytes -= byteLength(counted[first]?.body ?? "");
    first += 1;
  }

  const result = counted.slice(first);
  return { queue: result, dropped: queue.length - result.length };
}
