/**
 * @file The envelope check and the one-pass check of a packet against a schema (spec 01 "the one
 * pass", spec 04 "Protocol").
 */
import { checkContext, holdsPlayer, withoutPlayer } from "./context";
import { factsOf } from "./facts";
import { isStateText, logEventPattern } from "./families";
import { limits } from "./limits";
import { lossesOf } from "./losses";
import {
  isCommit,
  isEnvelopeText,
  isIdentifier,
  isNumber,
  isRecord,
  listValues,
  ownValue,
  safely
} from "./read";
import { isCrash, keptAt } from "./sample";
import { asSchema } from "./schema";
import type {
  CheckResult,
  FamilyFields,
  FamilyKind,
  FieldValue,
  Packet,
  PacketRecord,
  Schema,
  SchemaList,
  Switch,
  Switches
} from "./types";

/** The quarantine verdict of `checkPacket`. */
type Quarantine = Extract<CheckResult, { verdict: "quarantine" }>;

/** A quarantine reason. */
type Reason = Quarantine["reason"];

/** What the check of one record or one field decided. */
type Outcome<T> = { keep: T } | { drop: true } | { quarantine: Reason; detail: string };

/**
 * The state of one pass: the schema, the switches, the packet's player id, the counters and the
 * lists read so far.
 */
type Pass = {
  schema: Schema;
  switches: Switches;
  player: string;
  droppedFields: number;
  droppedRecords: number;
  lists: Map<SchemaList, ReadonlySet<string>>;
};

const playerPattern = /^[\w-]{22}$/;
const regionPattern = /^(?:[A-Z]{2})?$/;
const platforms: ReadonlySet<unknown> = new Set(["android", "ios", "web"]);
const severities: ReadonlySet<unknown> = new Set(["debug", "info", "warn", "error", "fatal"]);
const positions: ReadonlySet<unknown> = new Set(["accept", "drop-field", "quarantine"]);
const refused: CheckResult = Object.freeze({ verdict: "refuse", reason: "not-a-packet" });
const dropped = Object.freeze({ drop: true as const });

/** The records whose `state` field is checked as text from code (not by the switches). */
const stateNames: ReadonlySet<string> = new Set(["session.start", "session.end"]);

/** The fields of an error record that hold text from the game's code. */
const errorTexts: ReadonlySet<string> = new Set(["type", "message", "stack"]);

/** The record of a log entry the schema does not know. */
const unknownLogName = "log.unknown";

/**
 * The default schema switches of contract 01: quarantine an unknown name, drop an unknown field,
 * quarantine a wrong type.
 *
 * @example
 * checkPacket(JSON.parse(body), schema, { ...defaultSwitches, unknownName: "drop-field" });
 */
export const defaultSwitches: Switches = Object.freeze({
  unknownName: "quarantine",
  unknownField: "drop-field",
  wrongType: "quarantine"
});

/**
 * Whether a value is a whole number of at least `least`.
 *
 * @param value - The value.
 * @param least - The smallest allowed.
 * @returns Whether it is one.
 */
function isWhole(value: unknown, least: number): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= least;
}

/**
 * Whether `from` has the fields of contract 01 and spec 04 with their types.
 *
 * @param from - The `from` block.
 * @returns Whether it is valid.
 */
function isFrom(from: unknown): boolean {
  if (!isRecord(from)) return false;
  const texts = [from.game, from.version, from.os, from.locale];
  return (
    texts.every(text => isEnvelopeText(text)) &&
    typeof from.build === "number" &&
    Number.isInteger(from.build) &&
    platforms.has(from.platform) &&
    (from.device === null || isEnvelopeText(from.device)) &&
    (from.ramGb === null || isNumber(from.ramGb)) &&
    typeof from.region === "string" &&
    regionPattern.test(from.region)
  );
}

/**
 * Whether `player` is exactly `{ id }` with 22 base64url characters.
 *
 * @param player - The `player` block.
 * @returns Whether it is valid.
 */
function isPlayer(player: unknown): boolean {
  if (!isRecord(player) || Object.keys(player).length !== 1) return false;
  return typeof player.id === "string" && playerPattern.test(player.id);
}

/**
 * Shape check of the envelope only: the type of every field of contract 01, `records` an array, a
 * `player.id` of 22 base64url characters, a `from.region` of two capital letters or `""`, and every
 * envelope string at most 64 characters of `[A-Za-z0-9 ._+/()-]`. `held` is not read: a packet with
 * or without it passes, and `checkPacket` keeps only a valid one. `from.commit` is not read
 * either: `checkPacket` keeps only a valid one. `droppedBy` is not read: a packet with it, without
 * it or with junk in it passes, and `checkPacket` keeps only a usable one. Never throws.
 *
 * @param value - The parsed request body.
 * @returns Whether the envelope is a packet.
 * @example
 * if (!isPacket(body)) return Response.json({ error: "not-a-packet" }, { status: 400 });
 */
export function isPacket(value: unknown): value is Packet {
  const read = (): boolean =>
    isRecord(value) &&
    isEnvelopeText(value.packet) &&
    isEnvelopeText(value.schema) &&
    isNumber(value.sentAfter) &&
    isFrom(value.from) &&
    isPlayer(value.player) &&
    isRecord(value.session) &&
    isEnvelopeText(value.session.id) &&
    isWhole(value.session.sample, 1) &&
    Array.isArray(value.records) &&
    isWhole(value.dropped, 0);
  return safely(read, () => false);
}

/**
 * Whether a value is a switch position.
 *
 * @param value - The value.
 * @returns Whether it is `accept`, `drop-field` or `quarantine`.
 */
function isSwitch(value: unknown): value is Switch {
  return positions.has(value);
}

/**
 * The project's switches, each one that is not a known position read as the default.
 *
 * @param switches - The switches as given.
 * @returns Three valid positions.
 */
function switchesOf(switches: unknown): Switches {
  const given: Record<string, unknown> = isRecord(switches) ? switches : {};
  const position = (key: keyof Switches): Switch => {
    const value = given[key];
    return isSwitch(value) ? value : defaultSwitches[key];
  };
  return {
    unknownName: position("unknownName"),
    unknownField: position("unknownField"),
    wrongType: position("wrongType")
  };
}

/**
 * The values of a schema list, read once per pass.
 *
 * @param pass - The pass.
 * @param list - The list.
 * @returns Its values.
 */
function listOf(pass: Pass, list: SchemaList): ReadonlySet<string> {
  const known = pass.lists.get(list);
  if (known) return known;
  const values = new Set(listValues(pass.schema, list));
  pass.lists.set(list, values);
  return values;
}

/** The kinds that are not text: `null` is allowed where the shell cannot report a value yet. */
const scalarFits: Readonly<Record<string, (value: unknown) => value is FieldValue>> = {
  number: (value): value is number | null => isNumber(value) || value === null,
  boolean: (value): value is boolean => typeof value === "boolean",
  identifier: (value): value is string | null => isIdentifier(value) || value === null
};

/**
 * A field value that fits its kind, cleaned (text from code cut to its cap), or `undefined`.
 *
 * @param kind - The kind of the field.
 * @param value - The value.
 * @param pass - The pass.
 * @returns The value to keep, or `undefined` for a wrong type.
 */
function fitted(kind: FamilyKind, value: unknown, pass: Pass): FieldValue | undefined {
  if (typeof kind === "string") {
    const fits = ownValue(scalarFits, kind);
    return fits?.(value) ? value : undefined;
  }
  if (typeof value !== "string") return undefined;
  if (Array.isArray(kind)) return kind.includes(value) ? value : undefined;
  if ("list" in kind) return listOf(pass, kind.list).has(value) ? value : undefined;
  return "text" in kind ? value.slice(0, kind.text) : undefined;
}

/**
 * Applies a switch to a field or a record the schema does not allow.
 *
 * @param position - The switch position.
 * @param reason - The quarantine reason.
 * @param detail - What is wrong, for the quarantine row.
 * @returns A drop, or the end of the pass.
 */
function switched(position: Switch, reason: Reason, detail: string): Outcome<never> {
  return position === "quarantine" ? { quarantine: reason, detail } : dropped;
}

/**
 * A quarantine verdict.
 *
 * @param reason - The reason.
 * @param detail - What is wrong, for the quarantine row.
 * @returns The verdict.
 */
function quarantined(reason: Reason, detail: string): Quarantine {
  return { verdict: "quarantine", reason, detail };
}

/**
 * The check of one field (steps 6 and 7; the context of step 8). A context is checked by
 * `checkContext` and dropped when it fails, whatever the switches say.
 *
 * @param name - The record name.
 * @param field - The field.
 * @param value - Its value.
 * @param kinds - The fields of the name.
 * @param pass - The pass.
 * @returns The value to keep, a drop, or the end of the pass.
 */
function checkField(
  name: string,
  field: string,
  value: unknown,
  kinds: FamilyFields,
  pass: Pass
): Outcome<FieldValue> {
  const kind = ownValue(kinds, field);
  const detail = `${name}.${field}`;
  if (kind === undefined) {
    const free = isIdentifier(field) && (isNumber(value) || typeof value === "boolean");
    const position = pass.switches.unknownField;
    if (position === "accept" && free) return { keep: value };
    return switched(position, "unknown-field", detail);
  }
  if (kind === "context") {
    const context = checkContext(value, pass.player);
    return context === undefined ? dropped : { keep: context };
  }
  const kept = fitted(kind, value, pass);
  return kept === undefined
    ? switched(pass.switches.wrongType, "wrong-type", detail)
    : { keep: kept };
}

/**
 * Whether a value has the record shape of step 4.
 *
 * @param value - The record.
 * @returns Whether it is `{ name, t, sev, by, a }` with the right types.
 */
function isRecordShape(value: unknown): value is PacketRecord {
  if (!isRecord(value)) return false;
  return (
    isIdentifier(value.name) &&
    isNumber(value.t) &&
    severities.has(value.sev) &&
    isIdentifier(value.by) &&
    isRecord(value.a)
  );
}

/**
 * A field as it is checked. The type, the message and the stack of an error never hold the
 * player's id, whatever the phone sent: every occurrence becomes `…`, before the cut to the field's
 * characters, so that the cut cannot leave a prefix of the id. Any other field is as sent.
 *
 * @param name - The record name.
 * @param field - The field.
 * @param value - The value as sent.
 * @param player - The packet's player id.
 * @returns The value to check.
 */
function sentValue(name: string, field: string, value: unknown, player: string): unknown {
  const isErrorText = name.startsWith("error.") && errorTexts.has(field);
  return isErrorText && typeof value === "string" ? withoutPlayer(value, player) : value;
}

/**
 * Whether the `event` of a `log.unknown` record is dropped: it is not the name of a log event
 * (`logEventPattern`), or it holds the player's id.
 *
 * @param value - The value as sent.
 * @param player - The packet's player id.
 * @returns Whether it may not be stored.
 */
function isBadLogEvent(value: unknown, player: string): boolean {
  return typeof value !== "string" || !logEventPattern.test(value) || holdsPlayer(value, player);
}

/**
 * Whether the `state` of a session record is dropped: it is not a state text (not a string, empty,
 * over 160 characters, a character outside the alphabet), or it holds the player's id. It is never
 * cut: a cut state would decode to something the game never said.
 *
 * @param value - The value as sent.
 * @param player - The packet's player id.
 * @returns Whether it may not be stored.
 */
function isBadState(value: unknown, player: string): boolean {
  return !isStateText(value) || holdsPlayer(value, player);
}

/**
 * Whether a field is dropped before it is checked: the `trail` of an error record of an older
 * build; the `state` of `session.start` and `session.end` that is no state text or holds the
 * player's id; on every record, a `screen` that holds the player's id (it would reach
 * `sessions.byScreen`, `issue_days.screen` and `issues.get`; a replacement by `…` is no
 * identifier and would quarantine the packet); and the `event` of `log.unknown` that is not the
 * name of a log event or holds the player's id.
 *
 * @param name - The record name.
 * @param field - The field.
 * @param value - The value as sent.
 * @param player - The packet's player id.
 * @returns Whether to drop and count it, whatever the switches say.
 */
function isDroppedField(name: string, field: string, value: unknown, player: string): boolean {
  if (field === "trail") return name.startsWith("error.");
  if (field === "event" && name === unknownLogName) return isBadLogEvent(value, player);
  if (field === "state" && stateNames.has(name)) return isBadState(value, player);
  return field === "screen" && typeof value === "string" && holdsPlayer(value, player);
}

/**
 * The check of one record (steps 4 to 8). The `trail` of an error record of an older build, a bad
 * `state` of `session.start` or `session.end` and, on any record, a `screen` that holds the
 * player's id are dropped and counted, whatever the switches say.
 *
 * @param raw - The record.
 * @param pass - The pass.
 * @returns The clean record, a drop, or the end of the pass.
 */
function checkRecord(raw: unknown, pass: Pass): Outcome<PacketRecord> {
  // The shape of the record comes first: `{ name, t, sev, by, a }`.
  if (!isRecordShape(raw)) return { quarantine: "malformed", detail: "record" };

  // The kinds of its fields come from the schema; a name it does not list goes to its switch.
  const { name, t, sev, by } = raw;
  const kinds = ownValue(pass.schema.fields, name);
  if (kinds === undefined) {
    const position = pass.switches.unknownName;
    return position === "accept"
      ? { keep: { name, t, sev, by, a: {} } }
      : switched(position, "unknown-name", name);
  }

  // Each field is dropped, quarantined or kept cleaned; a quarantine ends the pass.
  const a: [string, FieldValue][] = [];
  for (const [field, value] of Object.entries(raw.a)) {
    if (isDroppedField(name, field, value, pass.player)) {
      pass.droppedFields += 1;
      continue;
    }

    const sent = sentValue(name, field, value, pass.player);
    const outcome = checkField(name, field, sent, kinds, pass);
    if ("quarantine" in outcome) return outcome;
    if ("keep" in outcome) a.push([field, outcome.keep]);
    else pass.droppedFields += 1;
  }

  // The clean record has only the fields that were kept.
  return { keep: { name, t, sev, by, a: Object.fromEntries(a) } };
}

/**
 * The records of a packet checked one by one (steps 4 to 8).
 *
 * @param records - The records as sent.
 * @param pass - The pass.
 * @returns The clean records, or the quarantine that ended the pass.
 */
function checkRecords(records: readonly unknown[], pass: Pass): PacketRecord[] | Quarantine {
  const kept: PacketRecord[] = [];
  for (const [index, raw] of records.entries()) {
    const outcome = checkRecord(raw, pass);
    if ("keep" in outcome) kept.push(outcome.keep);
    else if ("drop" in outcome) pass.droppedRecords += 1;
    else {
      const detail = outcome.quarantine === "malformed" ? `records[${index}]` : outcome.detail;
      return quarantined(outcome.quarantine, detail);
    }
  }
  return kept;
}

/**
 * Whether a value is the `held` of a packet: a finite number of seconds, `>= 0`.
 *
 * @param held - The value as sent.
 * @returns Whether it is kept.
 */
function isHeld(held: unknown): held is number {
  return isNumber(held) && held >= 0;
}

/**
 * The packet with only the fields of the contract and the clean records. A `held` that is not a
 * finite number `>= 0` is left out; the packet stays. A `from.commit` that is not a commit is left
 * out; the packet stays. `droppedBy` is kept as `lossesOf` cleans it (at most 11 keys, none of them
 * text from the packet, after `dropped`); a field `lossesOf` refuses is left out and the packet
 * stays, nothing counted and nothing quarantined.
 *
 * @param packet - The packet that passed `isPacket`.
 * @param records - Its clean records.
 * @returns The packet to store.
 */
function cleanPacket(packet: Packet, records: PacketRecord[]): Packet {
  const { game, version, build, platform, os, device, ramGb, locale, region } = packet.from;
  const held: unknown = packet.held;
  const commit: unknown = packet.from.commit;
  const losses = lossesOf(packet.droppedBy);
  return {
    packet: packet.packet,
    schema: packet.schema,
    sentAfter: packet.sentAfter,
    ...(isHeld(held) ? { held } : {}),
    from: {
      game,
      version,
      build,
      ...(isCommit(commit) ? { commit } : {}),
      platform,
      os,
      device,
      ramGb,
      locale,
      region
    },
    player: { id: packet.player.id },
    session: { id: packet.session.id, sample: packet.session.sample },
    records,
    dropped: packet.dropped,
    ...(losses === undefined ? {} : { droppedBy: losses })
  };
}

/**
 * The flags of the player's day: a `session.end` whose status is a crash, any `purchase.done`.
 *
 * @param records - The clean records.
 * @returns The flags.
 */
function flagsOf(records: readonly PacketRecord[]): { crashed: boolean; paid: boolean } {
  const crashed = records.some(
    ({ name, a }) => name === "session.end" && typeof a.status === "string" && isCrash(a.status)
  );
  return { crashed, paid: records.some(({ name }) => name === "purchase.done") };
}

/**
 * Whether a session is sampled at 1 in `sample` and its player is outside the kept share.
 *
 * @param player - The player id.
 * @param sample - The session's sampling, keep one player of `sample`.
 * @returns Whether the packet must not have been sent.
 */
function isSampledOut(player: string, sample: number): boolean {
  return sample > 1 && !keptAt(player, sample);
}

/**
 * The one pass, on a value that may be anything.
 *
 * @param value - The parsed request body.
 * @param schema - The schema, or `undefined`.
 * @param switches - The switches.
 * @returns The verdict.
 */
function checked(value: unknown, schema: Schema | undefined, switches: Switches): CheckResult {
  // Refuse what is not a packet; quarantine a packet over the cap, sampled out or of no known schema.
  if (!isPacket(value)) return refused;
  const { player, session, records: sent } = value;
  if (sent.length > limits.records) return quarantined("over-cap", String(sent.length));
  if (isSampledOut(player.id, session.sample)) return quarantined("malformed", "sample");
  if (schema === undefined) return quarantined("unknown-schema", value.schema);

  // Check the records one by one; a quarantine ends the pass.
  const pass: Pass = {
    schema: asSchema(schema),
    switches: switchesOf(switches),
    player: player.id,
    droppedFields: 0,
    droppedRecords: 0,
    lists: new Map()
  };
  const records = checkRecords(sent, pass);
  if (!Array.isArray(records)) return records;

  // The verdict: the clean packet, its cells and the counts of what the pass removed.
  const packet = cleanPacket(value, records);
  const { droppedFields, droppedRecords } = pass;
  const flags = flagsOf(records);
  return {
    verdict: "ok",
    packet,
    ...factsOf(packet, pass.schema),
    droppedFields,
    droppedRecords,
    flags
  };
}

/**
 * Checks a packet against a schema in one pass and, when it is clean, computes its cells: refuse
 * what is not a packet, quarantine what is over the cap, sampled wrong, of an unknown schema or
 * against the switches, and clean the rest field by field (spec 01 "the one pass"). Never throws.
 *
 * @param value - The parsed request body.
 * @param schema - The schema the packet names, or `undefined` when the project does not know it.
 * @param switches - The project's three schema switches.
 * @returns The verdict, and for `ok` the clean packet, its cells, errors, steps and flags.
 * @example
 * checkPacket({}, undefined, defaultSwitches); // { verdict: "refuse", reason: "not-a-packet" }
 */
export function checkPacket(
  value: unknown,
  schema: Schema | undefined,
  switches: Switches
): CheckResult {
  return safely(
    () => checked(value, schema, switches),
    () => refused
  );
}
