/**
 * @file game plugin — fitting a packet into `packetBytes`. The cuts come in the order of spec 03:
 * the trails of all but the newest error down to 10 records; ordinary records, oldest first; the
 * remaining trail down to 10; stacks down to 500 characters. Session records and the errors
 * themselves are never cut; every cut entry is counted.
 */
import type { Packet, PacketRecord } from "../../../protocol";
import { isLasting } from "../lasting";
import { byteLength } from "./queue";

/** A trail cut keeps this many records, the newest. */
const shortTrail = 10;

/** A stack cut keeps this many characters. */
const shortStack = 500;

/** A fitted packet: its body text and the entries the cuts removed. */
export type Fitted = { body: string; cuts: number };

/**
 * Cuts the trail of one record down to `size` records, the newest kept.
 *
 * @param record - An error record.
 * @param size - The records to keep.
 * @returns The records removed.
 */
function cutTrail(record: PacketRecord, size: number): number {
  const trail = record.a.trail;
  if (!Array.isArray(trail) || trail.length <= size) return 0;
  record.a = { ...record.a, trail: trail.slice(-size) };
  return trail.length - size;
}

/**
 * Cuts the stack of one record down to `size` characters.
 *
 * @param record - An error record.
 * @param size - The characters to keep.
 * @returns `1` when the stack was cut, else `0`.
 */
function cutStack(record: PacketRecord, size: number): number {
  const stack = record.a.stack;
  if (typeof stack !== "string" || stack.length <= size) return 0;
  record.a = { ...record.a, stack: stack.slice(0, size) };
  return 1;
}

/**
 * Removes the oldest ordinary records whose bytes cover what the packet is over the limit, at
 * least one.
 *
 * @param packet - The packet.
 * @param limit - `packetBytes`.
 * @returns The records removed.
 */
function dropOrdinary(packet: Packet, limit: number): number {
  let over = byteLength(JSON.stringify(packet)) - limit;
  const removed = new Set<PacketRecord>();
  for (const record of packet.records) {
    if (over <= 0 && removed.size > 0) break;
    if (isLasting(record)) continue;
    removed.add(record);
    over -= byteLength(JSON.stringify(record)) + 1;
  }
  packet.records = packet.records.filter(record => !removed.has(record));
  return removed.size;
}

/**
 * Fits a packet into `limit` bytes. `packet.dropped` is set to `base` plus the cuts before each
 * measure, so the body is exact. The packet and its records are changed in place.
 *
 * @param packet - The packet, with records the caller owns.
 * @param limit - `packetBytes`.
 * @param base - The losses to report before any cut.
 * @returns The body and the cuts, or `undefined` when even the last cut does not fit.
 */
export function fitPacket(packet: Packet, limit: number, base: number): Fitted | undefined {
  let cuts = 0;
  const measure = (): Fitted | undefined => {
    packet.dropped = base + cuts;
    const body = JSON.stringify(packet);
    return byteLength(body) <= limit ? { body, cuts } : undefined;
  };
  const errors = packet.records.filter(record => Array.isArray(record.a.trail));
  const newest = errors.at(-1);

  // Cut 0: nothing, when the packet fits as it is.
  let fitted = measure();
  if (fitted !== undefined) return fitted;

  // Cut 1: the trails of all but the newest error, down to the short trail.
  for (const record of errors) if (record !== newest) cuts += cutTrail(record, shortTrail);

  // Cut 2: ordinary records, oldest first, until the packet fits or none is left.
  fitted = measure();
  while (fitted === undefined && packet.records.some(record => !isLasting(record))) {
    cuts += dropOrdinary(packet, limit);
    fitted = measure();
  }
  if (fitted !== undefined) return fitted;

  // Cut 3: the trail of the newest error.
  if (newest !== undefined) cuts += cutTrail(newest, shortTrail);
  fitted = measure();
  if (fitted !== undefined) return fitted;

  // Cut 4: the stacks, down to the short stack; the last one, so the packet may still not fit.
  for (const record of errors) cuts += cutStack(record, shortStack);
  return measure();
}
