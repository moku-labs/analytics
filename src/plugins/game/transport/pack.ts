/**
 * @file game plugin — fitting a packet into `packetBytes`. The cuts come in this order: the
 * contexts of the errors reduced to `flow` and `perf`, oldest error first; ordinary records, oldest
 * first; the contexts removed, oldest first; stacks down to 500 characters. Session records and the
 * errors themselves are never cut, and a packet is never dropped because of a context. Ordinary
 * records cut are counted under `records.fit` and stacks cut under `fields.removed`, in the
 * `droppedBy` of the packet that was cut; a context reduced or removed counts nothing, its `cut`
 * says so. The body of a queued packet is read here too: its id, and the text of a send with `held`.
 */
import type { LossCounts, Packet, PacketRecord } from "../../../protocol";
import { utf8Length } from "../../../protocol/context";
import { lossReasons } from "../../../protocol/losses";
import { secondMs } from "../calendar";
import { isLasting } from "../lasting";
import { isObject } from "../store";
import type { QueuedPacket } from "../types";

/** A stack cut keeps this many characters. */
const shortStack = 500;

/**
 * A fitted packet: its body text and what the counted cuts removed, the ordinary records cut
 * (`records.fit`) and the stacks shortened (`fields.removed`).
 *
 * @example
 * const fitted: Fitted = { body: '{"packet":"p-1",…,"dropped":151,"droppedBy":{…}}', cuts: { records: 150, stacks: 1 } };
 */
export type Fitted = { body: string; cuts: { records: number; stacks: number } };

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
    // The record's bytes and the comma that separated it from the next record.
    over -= utf8Length(JSON.stringify(record)) + 1;
  }
  packet.records = packet.records.filter(record => !removed.has(record));
  return removed.size;
}

/**
 * The split of a packet: `base` with the records cut added to `records.fit` and the stacks cut to
 * `fields.removed`, keys in the order of `lossReasons`, none at 0.
 *
 * @param base - The losses to report before any cut.
 * @param cuts - The counted cuts so far.
 * @returns The counts by reason.
 */
function splitOf(base: LossCounts, cuts: Fitted["cuts"]): LossCounts {
  const added: LossCounts = { "records.fit": cuts.records, "fields.removed": cuts.stacks };
  const split: LossCounts = {};
  for (const reason of lossReasons) {
    const count = (base[reason] ?? 0) + (added[reason] ?? 0);
    if (count > 0) split[reason] = count;
  }
  return split;
}

/**
 * Fits a packet into `limit` bytes. Before each measure `packet.droppedBy` is set to `base` plus
 * the counted cuts (the member is deleted when it has no key) and `packet.dropped` to its sum, so
 * the body is exact, holds the field inside the limit, and its split always adds up to `dropped`.
 * The packet and its records are changed in place.
 *
 * @param packet - The packet, with records the caller owns.
 * @param limit - `packetBytes`.
 * @param base - The losses to report before any cut, by reason: `unreportedOf(state)`.
 * @returns The body and the cuts, or `undefined` when even the last cut does not fit.
 * @example
 * const fitted = fitPacket(packet, 47_976, { "records.unknown": 2 });
 * // a packet that fits as it is: cuts { records: 0, stacks: 0 }, and the body ends
 * // "dropped":2,"droppedBy":{"records.unknown":2}}
 */
export function fitPacket(packet: Packet, limit: number, base: LossCounts): Fitted | undefined {
  const cuts = { records: 0, stacks: 0 };

  // Measure the packet as it is now: set its loss split and total, and return the body when it fits.
  const measure = (): Fitted | undefined => {
    const split = splitOf(base, cuts);
    const counts = Object.values(split);
    // No key at all when nothing was lost: the body is byte for byte a packet of before the split.
    if (counts.length === 0) Reflect.deleteProperty(packet, "droppedBy");
    else packet.droppedBy = split;
    packet.dropped = counts.reduce((total, count) => total + count, 0);
    const body = JSON.stringify(packet);
    return utf8Length(body) <= limit ? { body, cuts: { ...cuts } } : undefined;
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
    cuts.records += dropOrdinary(packet, limit);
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
  for (const record of errors) cuts.stacks += cutStack(record, shortStack);
  return measure();
}

/**
 * A queued body read back as an object, or `undefined` when it is not JSON of an object.
 *
 * @param body - The packet's JSON text.
 * @returns Its members.
 */
function parsedBody(body: string): Record<string, unknown> | undefined {
  try {
    const packet: unknown = JSON.parse(body);
    return isObject(packet) ? packet : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The id of a queued packet: the nonce the signed time of its answer must carry.
 *
 * @param body - The packet's JSON text.
 * @returns The id, or `""` for a body that is not a packet.
 */
export function packetIdOf(body: string): string {
  const packet = parsedBody(body);
  return typeof packet?.packet === "string" ? packet.packet : "";
}

/**
 * The text a send signs and posts: the entry's body with `held`, the seconds since its packing
 * with millisecond precision. The body as it is for an entry an older install queued (no `at`), a
 * device clock that went back, a body that is not a packet, and a body that `held` would push over
 * `packetBytes`. The entry is not changed: a retry works `held` out again.
 *
 * @param entry - The queued packet.
 * @param now - `seams.now()` of this send.
 * @param packetBytes - The byte cap of a body.
 * @returns The text to sign and post.
 */
export function sentBody(entry: QueuedPacket, now: number, packetBytes: number): string {
  // No wait to report: an entry of an older install, or a device clock that went back.
  const { at, body } = entry;
  if (at === undefined || now < at) return body;

  // A body that is no packet goes as it is.
  const packet = parsedBody(body);
  if (packet === undefined) return body;

  // The body with `held`, unless it would pass the cap.
  const held = Math.round(now - at) / secondMs;
  const text = JSON.stringify({ ...packet, held });
  return utf8Length(text) <= packetBytes ? text : body;
}
