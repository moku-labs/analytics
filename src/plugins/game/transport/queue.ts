/**
 * @file game plugin — the queue of unsent packets under `moku.analytics.queue`: JSON text with the
 * day each was made, its bytes and the device time of its packing, at most `queuePackets`,
 * `queueDays` and `storageBytes`; the oldest goes first. The bytes of a packet are counted once,
 * when it is queued or read from an older install's queue that did not store them.
 */
import { utf8Length } from "../../../protocol/context";
import { daysBetween } from "../calendar";
import { isObject, readKey, writeKey } from "../store";
import type { QueuedPacket, Scope, TransportSettings } from "../types";

/**
 * Whether a stored entry is a packet: an object with the day and the body as text. Its `bytes` and
 * `at` are read apart, because an older install did not store them.
 *
 * @param entry - The stored entry.
 * @returns Whether it holds a day and a body.
 */
function isStoredPacket(
  entry: unknown
): entry is { day: string; body: string; bytes?: unknown; at?: unknown } {
  return isObject(entry) && typeof entry.day === "string" && typeof entry.body === "string";
}

/**
 * Whether a stored value is the device time of a packing: a finite number of milliseconds `>= 0`.
 *
 * @param at - The stored value.
 * @returns Whether it is one.
 */
function isPackedAt(at: unknown): at is number {
  return typeof at === "number" && Number.isFinite(at) && at >= 0;
}

/**
 * Reads the stored queue; an unreadable value is an empty queue, an unreadable entry is left out.
 * An entry without a valid byte count (an older install) is measured once here; its `at` is kept
 * only when it is a time, so a damaged one sends the packet without `held`.
 *
 * @param scope - The module scope.
 * @returns The stored queue, oldest first, each entry with its bytes.
 */
export function readQueue(scope: Scope): QueuedPacket[] {
  const stored = readKey(scope, "queue");
  if (!Array.isArray(stored)) return [];
  const queue: QueuedPacket[] = [];
  for (const entry of stored) {
    if (!isStoredPacket(entry)) continue;

    // The bytes, measured again when the stored count is not a count.
    const stated = entry.bytes;
    const isCounted = typeof stated === "number" && Number.isInteger(stated) && stated >= 0;
    const bytes = isCounted ? stated : utf8Length(entry.body);

    // The time of the packing, left out when it is no time.
    const { at } = entry;
    queue.push({ day: entry.day, body: entry.body, bytes, ...(isPackedAt(at) ? { at } : {}) });
  }
  return queue;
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
 * `queuePackets`, then past `storageBytes`. The bytes of an entry are its `bytes`, counted from the
 * body only when it has none; the kept entries are the same objects.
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
  // Too old: drop the packets older than the days the queue keeps (a day that cannot be read stays).
  const isTooOld = (entry: QueuedPacket): boolean =>
    daysBetween(entry.day, today) > transport.queueDays;
  const kept = queue.filter(entry => !isTooOld(entry));

  // Too many: drop the oldest past the packet limit.
  const overCount = Math.max(0, kept.length - transport.queuePackets);
  const counted = kept.slice(overCount);

  // Too big: drop the oldest until the bytes fit the storage limit.
  let bytes = 0;
  const sizes = counted.map(entry => entry.bytes ?? utf8Length(entry.body));
  for (const size of sizes) bytes += size;
  let first = 0;
  while (bytes > transport.storageBytes && first < counted.length) {
    bytes -= sizes[first] ?? 0;
    first += 1;
  }

  const result = counted.slice(first);
  return { queue: result, dropped: queue.length - result.length };
}
