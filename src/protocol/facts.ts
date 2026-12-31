/**
 * @file The metric cells, the error list and the progress steps of a clean packet (spec 01, the
 * cells table, as changed by spec 04 and by the split of the losses, `dropped.reason`).
 */
import { bucketOf } from "./buckets";
import { lossesOf } from "./losses";
import { isNumber, isRecord, ownValue, safely } from "./read";
import { isCrash } from "./sample";
import { asSchema } from "./schema";
import { sha256, utf8 } from "./sign";
import type { ErrorEntry, Fact, Packet, PacketFacts, PacketRecord, Schema } from "./types";

/** Frames kept of a stack, and frames read by the raw fingerprint (N7). */
const keptFrames = 20;
const fingerprintFrames = 3;

/** The fields of a record. */
type Fields = PacketRecord["a"];

/** Adds `count` and `sum` to the cell `(metric, k1, k2)`. */
type Put = (metric: string, k1: string, k2: string, count: number, sum: number) => void;

/** One pass of `factsOf`: the cell writer, the phone keys, the schema, the last balances. */
type Context = {
  put: Put;
  device: string;
  ram: string;
  schema: Schema;
  balances: Map<string, number>;
};

/** The cells of one kind of record. */
type Cells = (record: PacketRecord, context: Context) => void;

/**
 * A value as a key: a string as it is, a number or boolean as text, anything else `""`.
 *
 * @param value - The field value.
 * @returns The key text.
 */
function keyOf(value: unknown): string {
  if (typeof value === "string") return value;
  return isNumber(value) || typeof value === "boolean" ? String(value) : "";
}

/**
 * Adds a cell when the value is a number.
 *
 * @param context - The pass.
 * @param metric - The metric.
 * @param keys - `k1` and `k2`.
 * @param value - The value to sum.
 */
function putValue(context: Context, metric: string, keys: [string, string], value: unknown): void {
  if (isNumber(value)) context.put(metric, keys[0], keys[1], 1, value);
}

const startCells: Cells = ({ a }, context) => {
  const ms = isNumber(a.firstScreenMs) ? a.firstScreenMs : undefined;
  context.put("sessions.count", "", "", 1, ms ?? 0);
  context.put("sessions.clock", keyOf(a.clock), "", 1, 0);
  if (ms === undefined) return;
  context.put("sessions.loadDevice", context.device, context.ram, 1, ms);
  context.put("dist.load", String(bucketOf(ms, 2)), "", 1, 0);
};

/**
 * The length of a session from its `session.end`: `seconds`, its time in the foreground (0.0.6
 * on); else `t` for an own end of an older client; else none, for the late end of a killed session,
 * which carries the next session's `t`. A `seconds` of 0 is no length, late end or own, and does
 * not fall back to `t`: it is a launch that never reached the screen.
 *
 * @param record - The `session.end` record.
 * @returns The seconds, or `undefined` when there is no length.
 */
function lengthOf(record: PacketRecord): number | undefined {
  const { a, t } = record;
  if (isNumber(a.seconds)) return a.seconds === 0 ? undefined : a.seconds;
  if (typeof a.session === "string") return undefined;
  return isNumber(t) ? t : 0;
}

const endCells: Cells = (record, context) => {
  const { a } = record;
  const status = keyOf(a.status);
  const screen = keyOf(a.screen);
  const { put, device, ram } = context;

  // The status counts by group: all sessions, by phone model, by memory and by screen.
  put("sessions.status", status, "", 1, 0);
  put("sessions.byDevice", status, device, 1, 0);
  put("sessions.byRam", status, ram, 1, 0);
  put("sessions.byScreen", status, screen, 1, 0);

  // The length cells, whenever the length is known: also for a late end.
  const seconds = lengthOf(record);
  if (seconds !== undefined) {
    put("sessions.length", "", "", 1, seconds);
    put("dist.length", String(bucketOf(seconds, 2)), "", 1, 0);
  }

  // The crash cells, for a status that is a crash.
  if (!isCrash(status)) return;
  put("sessions.crashDevice", device, "", 1, 0);
  put("sessions.crashRam", ram, "", 1, 0);
  put("sessions.crashScreen", screen, "", 1, 0);
};

const perfCells: Cells = ({ a }, context) => {
  const keys: [string, string] = [context.device, context.ram];
  // The session health reads its fps from the foreground stretches: one summary each.
  putValue(context, "sessions.fps", ["", ""], a.fps);
  putValue(context, "perf.fps", keys, a.fps);
  putValue(context, "perf.slowShare", keys, a.slowShare);
  putValue(context, "perf.textureMb", keys, a.textureMb);
};

const slowScreenCells: Cells = ({ a }, context) => {
  putValue(context, "perf.slowScreen", [keyOf(a.screen), ""], a.slowShare);
};

const progressCells: Cells = ({ name, a }, context) => {
  context.put("progress.steps", keyOf(a.track), `${keyOf(a.step)}:${eventOf(name)}`, 1, 0);
};

const economyCells: Cells = ({ name, a }, context) => {
  const currency = keyOf(a.currency);
  context.put(name, currency, keyOf(a.where), 1, isNumber(a.sum) ? a.sum : 0);
  if (isNumber(a.balance)) context.balances.set(currency, a.balance);
};

const offerCells: Cells = ({ name, a }, context) => {
  context.put(name, keyOf(a.offer), keyOf(a.where), 1, 0);
};

const purchaseCells: Cells = ({ name, a }, context) => {
  const product = keyOf(a.product);
  context.put(name, product, keyOf(a.reason), 1, 0);
  const offer = keyOf(a.offer);
  if (offer !== "") context.put(`${name}Offer`, offer, product, 1, 0);
};

const gameCells: Cells = ({ name, a }, context) => {
  const kinds = Object.entries(ownValue(context.schema.fields, name) ?? {});
  const keyFields = kinds.filter(([, kind]) => kind === "boolean" || Array.isArray(kind));
  const keyAt = (index: number): string => {
    const field = keyFields[index];
    return field ? keyOf(a[field[0]]) : "";
  };
  const keys: [string, string] = [keyAt(0), keyAt(1)];
  context.put(name, keys[0], keys[1], 1, 0);
  for (const [field, kind] of kinds) {
    if (kind === "number") putValue(context, `${name}#${field}`, keys, a[field]);
  }
};

const cellsByName: Readonly<Record<string, Cells>> = {
  "session.start": startCells,
  "session.end": endCells,
  "perf.summary": perfCells,
  "perf.slow-screen": slowScreenCells
};

const cellsByFamily: Readonly<Record<string, Cells>> = {
  progress: progressCells,
  economy: economyCells,
  offer: offerCells,
  purchase: purchaseCells,
  game: gameCells
};

/**
 * The event of a record name: what follows the family, `"complete"` for `progress.complete`.
 *
 * @param name - The record name.
 * @returns The event.
 */
function eventOf(name: string): string {
  return name.slice(name.indexOf(".") + 1);
}

/**
 * The records of a packet that have the record shape, so a packet nobody checked cannot throw.
 *
 * @param packet - The packet.
 * @returns Its usable records.
 */
function recordsOf(packet: Packet): PacketRecord[] {
  const records: unknown[] = Array.isArray(packet.records) ? packet.records : [];
  return records.filter(
    (record): record is PacketRecord =>
      isRecord(record) && typeof record.name === "string" && isRecord(record.a)
  );
}

/**
 * The writer of a cell table: it adds the count and the sum to the cell of `(metric, k1, k2)`, or
 * makes the cell.
 *
 * @param cells - The table, keyed by the JSON of `[metric, k1, k2]`.
 * @returns The writer.
 */
function createPut(cells: Map<string, Fact>): Put {
  return (metric, k1, k2, count, sum) => {
    const key = JSON.stringify([metric, k1, k2]);
    const cell = cells.get(key);
    if (cell === undefined) cells.set(key, [metric, k1, k2, count, sum]);
    else cells.set(key, [metric, k1, k2, cell[3] + count, cell[4] + sum]);
  };
}

/**
 * The metric cells of a packet, one per distinct `(metric, k1, k2)`.
 *
 * @param packet - The packet.
 * @param records - Its usable records.
 * @param schema - The schema.
 * @returns The cells.
 */
function cellsOf(packet: Packet, records: PacketRecord[], schema: Schema): Fact[] {
  // The cell table, and the pass every record's cells are written through.
  const cells = new Map<string, Fact>();
  const put = createPut(cells);
  const from: Record<string, unknown> = isRecord(packet.from) ? packet.from : {};
  const balances = new Map<string, number>();
  const context: Context = {
    put,
    device: keyOf(from.device),
    ram: keyOf(from.ramGb),
    schema,
    balances
  };

  // The packet's own cell, then the cells of each record by its name or, failing that, its family.
  put("packets.schema", keyOf(packet.schema), "", 1, 0);
  for (const record of records) {
    const cellsOfRecord =
      ownValue(cellsByName, record.name) ??
      ownValue(cellsByFamily, record.name.slice(0, record.name.indexOf(".")));
    cellsOfRecord?.(record, context);
  }

  // The last balance of each currency, as a bucket of the distribution.
  for (const [currency, balance] of balances) {
    put("dist.balance", currency, String(bucketOf(balance, 1)), 1, 0);
  }

  // What the game lost before this packet: the packet and its records.
  if (isNumber(packet.dropped) && packet.dropped > 0) {
    put("dropped.packets", "", "", 1, 0);
    put("dropped.records", "", "", packet.dropped, 0);
  }

  // The same losses by reason, one cell each, read the way the stored body was cleaned. They do
  // not wait on `dropped`: a packet is one, whatever the total says.
  for (const [reason, count] of Object.entries(lossesOf(packet.droppedBy) ?? {})) {
    put("dropped.reason", reason, "", count, 0);
  }

  return [...cells.values()];
}

/**
 * The raw fingerprint of an error: the first 16 bytes, as hex, of `sha256` over the type, a line
 * break and the first 3 frames.
 *
 * @param type - The error type.
 * @param frames - Its frames.
 * @returns 32 hex digits.
 */
function fingerprintOf(type: string, frames: readonly string[]): string {
  const digest = sha256(utf8([type, ...frames.slice(0, fingerprintFrames)].join("\n")));
  return [...digest.subarray(0, 16)].map(byte => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * The text under which errors are counted: the type, the message and the first frame, if any. The
 * one place the rule is written; ingest and the server both reach it through the two key functions.
 *
 * @param type - The error type.
 * @param message - The message.
 * @param first - The first frame, or `undefined` for an error with no stack.
 * @returns The key text.
 */
function keyTextOf(type: string, message: string, first: string | undefined): string {
  return JSON.stringify(first === undefined ? [type, message] : [type, message, first]);
}

/**
 * The type, the message and the kept frames (the lines of the stack that are not blank) of an
 * `error.*` record, each read the way `keyOf` reads a field.
 *
 * @param a - The fields of the record.
 * @returns The three parts.
 */
function errorPartsOf(a: Fields): { type: string; message: string; frames: string[] } {
  const lines = keyOf(a.stack).split("\n");
  return {
    type: keyOf(a.type),
    message: keyOf(a.message),
    frames: lines.filter(line => line.trim() !== "").slice(0, keptFrames)
  };
}

/**
 * The key under which `errorsOf` counts a record: the type, the message and the first line of the
 * stack that is not blank. A record whose name does not start with `error.` has none. Exported from
 * this file only, for the server to find the entry of a stored record. Never throws.
 *
 * @param record - A record of a packet.
 * @returns The key text, or `undefined` for a record that is not `error.*`.
 * @example
 * const record = { name: "error.exception", t: 8, sev: "error", by: "board", a: { type: "TypeError", message: "x is undefined", stack: "at f (main.js:1:200)" } };
 * errorKeyOf(record);
 * // '["TypeError","x is undefined","at f (main.js:1:200)"]'
 * errorKeyOf({ ...record, name: "log.warn" });
 * // undefined
 */
export function errorKeyOf(record: PacketRecord): string | undefined {
  return errorOf(record)?.key;
}

/**
 * The parts of an `error.*` record and the key counted under them, worked out once: the stack is
 * split one time per record. The key text is written in `keyTextOf` only.
 *
 * @param record - A record of a packet.
 * @returns The key and the three parts, or `undefined` for a record that is not `error.*`.
 */
function errorOf(
  record: PacketRecord
): { key: string; type: string; message: string; frames: string[] } | undefined {
  if (!record.name.startsWith("error.")) return undefined;
  const { type, message, frames } = errorPartsOf(record.a);
  return { key: keyTextOf(type, message, frames[0]), type, message, frames };
}

/**
 * The same key as `errorKeyOf`, worked out from a stored error entry, so the entry that counted a
 * record is found by comparing two texts. Exported from this file only. Never throws for an entry
 * of the declared type.
 *
 * @param entry - A stored error entry (only `type`, `message` and `frames` are read).
 * @returns The key text.
 * @example
 * const entry = { type: "TypeError", message: "x is undefined", frames: ["at f (main.js:1:200)", "at g (main.js:2:1)"] };
 * entryKeyOf(entry);
 * // '["TypeError","x is undefined","at f (main.js:1:200)"]'
 */
export function entryKeyOf(entry: Pick<ErrorEntry, "type" | "message" | "frames">): string {
  return keyTextOf(entry.type, entry.message, entry.frames[0]);
}

/**
 * One entry per distinct `(type, message, first frame)` among the `error.*` records.
 *
 * @param records - The records.
 * @returns The error list.
 */
function errorsOf(records: readonly PacketRecord[]): ErrorEntry[] {
  const entries = new Map<string, ErrorEntry>();
  for (const [index, record] of records.entries()) {
    const error = errorOf(record);
    if (!error) continue;
    const { key, type, message, frames } = error;
    const entry = entries.get(key);
    if (entry) {
      entry.count += 1;
      continue;
    }

    // A key seen for the first time: its entry is made from this record, the first one of the key.
    const raw = fingerprintOf(type, frames);
    const screen = keyOf(record.a.screen);
    entries.set(key, { raw, type, message, frames, screen, count: 1, index });
  }
  return [...entries.values()];
}

/**
 * The distinct progress steps of the packet as a JSON array of
 * `track + "\u001F" + step + ":" + event`, or `""` without progress records.
 *
 * @param records - The records.
 * @returns The `steps` column.
 */
function stepsOf(records: readonly PacketRecord[]): string {
  const steps = new Set<string>();
  for (const { name, a } of records) {
    if (name.startsWith("progress.")) steps.add(stepOf(name, a));
  }
  return steps.size > 0 ? JSON.stringify([...steps]) : "";
}

/**
 * One progress step as the funnel stores it.
 *
 * @param name - The record name.
 * @param a - Its fields.
 * @returns `track + "\u001F" + step + ":" + event`.
 */
function stepOf(name: string, a: Fields): string {
  return `${keyOf(a.track)}\u001F${keyOf(a.step)}:${eventOf(name)}`;
}

/**
 * The cells, the error list and the distinct progress steps of a clean packet. One `Fact` per
 * distinct `(metric, k1, k2)`; counts are not multiplied by `session.sample`, and no `players.*`
 * cell is made: the server counts players from its own tables. Called by `checkPacket`; exported
 * for tests and for the game's dev mode. Never throws: what it cannot read adds nothing.
 *
 * @param packet - A packet that passed `checkPacket`.
 * @param schema - The schema it was checked against.
 * @returns The cells, the error list and the `steps` column.
 * @example
 * const schema = defineSchema({ version: "1-0-0" });
 * const from = { game: "mm", version: "1.0", build: 3, platform: "web", os: "", device: null, ramGb: null, locale: "en-US", region: "US" };
 * const packet = { packet: "p-1", schema: "1-0-0", sentAfter: 12, from, player: { id: "AAAAAAAAAAAAAAAAAAAAAA" }, session: { id: "s-1", sample: 1 }, records: [], dropped: 2 };
 * factsOf(packet, schema);
 * // { facts: [["packets.schema", "1-0-0", "", 1, 0], ["dropped.packets", "", "", 1, 0], ["dropped.records", "", "", 2, 0]], errors: [], steps: "" }
 * @example
 * // A packet that reports the split: one `dropped.reason` fact per reason, `k1` the reason.
 * factsOf({ ...packet, dropped: 5, droppedBy: { "records.buffer": 3, "fields.removed": 2 } }, schema).facts;
 * // [..., ["dropped.packets", "", "", 1, 0], ["dropped.records", "", "", 5, 0],
 * //  ["dropped.reason", "records.buffer", "", 3, 0], ["dropped.reason", "fields.removed", "", 2, 0]]
 */
export function factsOf(packet: Packet, schema: Schema): PacketFacts {
  const read = (): PacketFacts => {
    const records = recordsOf(packet);
    const facts = cellsOf(packet, records, asSchema(schema));
    return { facts, errors: errorsOf(records), steps: stepsOf(records) };
  };
  return safely(read, () => ({ facts: [], errors: [], steps: "" }));
}
