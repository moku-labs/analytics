/**
 * @file game plugin — fitting a packet into `packetBytes`. The cuts come in this order: the
 * contexts of the errors reduced to `flow` and `perf`, oldest error first; ordinary records, oldest
 * first; the contexts removed, oldest first; stacks down to 500 characters. Session records and the
 * errors themselves are never cut, and a packet is never dropped because of a context. Ordinary
 * records and stacks cut are counted; a context reduced or removed counts nothing, its `cut` says
 * so.
 */
import type { Packet, PacketRecord } from "../../../protocol";
import { utf8Length } from "../../../protocol/context";
import { isLasting } from "../lasting";
import { isObject } from "../store";

/** A stack cut keeps this many characters. */
const shortStack = 500;

/** A fitted packet: its body text and the entries the cuts removed. */
export type Fitted = { body: string; cuts: number };

/**
 * Whether a record is an error: its name starts with `error.`.
 *
 * @param record - The record.
 * @returns Whether its context and stack may be cut.
 */
function isError(record: PacketRecord): boolean {
  return record.name.startsWith("error.");
}

/**
 * Whether the context of a record was already cut by a packet: `cut` holds `reduced` or `removed`.
 *
 * @param context - The context.
 * @returns Whether a packet cut it.
 */
function isPackCut(context: Record<string, unknown>): boolean {
  const cut = context.cut;
  return Array.isArray(cut) && (cut.includes("reduced") || cut.includes("removed"));
}

/**
 * Reduces the context of one error record to `flow` and `perf`, with `cut: ["reduced"]`.
 *
 * @param record - An error record.
 * @returns Whether the context was reduced now.
 */
function reduceContext(record: PacketRecord): boolean {
  const context = record.a.context;
  if (!isObject(context) || isPackCut(context)) return false;
  const { flow, perf } = context;
  record.a = {
    ...record.a,
    context: {
      ...(flow === undefined ? {} : { flow }),
      ...(perf === undefined ? {} : { perf }),
      cut: ["reduced"]
    }
  };
  return true;
}

/**
 * Removes the context of one error record, leaving `{ cut: ["removed"] }`.
 *
 * @param record - An error record.
 * @returns Whether the context was removed now.
 */
function removeContext(record: PacketRecord): boolean {
  const context = record.a.context;
  if (!isObject(context)) return false;
  const cut = context.cut;
  if (Array.isArray(cut) && cut.includes("removed")) return false;
  record.a = { ...record.a, context: { cut: ["removed"] } };
  return true;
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
  let over = utf8Length(JSON.stringify(packet)) - limit;
  const removed = new Set<PacketRecord>();
  for (const record of packet.records) {
    if (over <= 0 && removed.size > 0) break;
    if (isLasting(record)) continue;
    removed.add(record);
    over -= utf8Length(JSON.stringify(record)) + 1;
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
 * @example
 * const fitted = fitPacket(packet, transport.packetBytes, state.core.dropped - state.transport.reported);
 * if (fitted !== undefined) queue.push({ day, body: fitted.body, bytes: utf8Length(fitted.body) });
 */
export function fitPacket(packet: Packet, limit: number, base: number): Fitted | undefined {
  let cuts = 0;
  const measure = (): Fitted | undefined => {
    packet.dropped = base + cuts;
    const body = JSON.stringify(packet);
    return utf8Length(body) <= limit ? { body, cuts } : undefined;
  };
  const errors = packet.records.filter(record => isError(record));

  // Cut 0: nothing, when the packet fits as it is.
  let fitted = measure();
  if (fitted !== undefined) return fitted;

  // Cut 1: the contexts, oldest error first, down to `flow` and `perf`; measured after each.
  for (const record of errors) {
    if (!reduceContext(record)) continue;
    fitted = measure();
    if (fitted !== undefined) return fitted;
  }

  // Cut 2: ordinary records, oldest first, until the packet fits or none is left.
  while (fitted === undefined && packet.records.some(record => !isLasting(record))) {
    cuts += dropOrdinary(packet, limit);
    fitted = measure();
  }
  if (fitted !== undefined) return fitted;

  // Cut 3: the contexts removed, oldest first; measured after each.
  for (const record of errors) {
    if (!removeContext(record)) continue;
    fitted = measure();
    if (fitted !== undefined) return fitted;
  }

  // Cut 4: the stacks, down to the short stack; the last one, so the packet may still not fit.
  for (const record of errors) cuts += cutStack(record, shortStack);
  return measure();
}
