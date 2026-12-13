/**
 * @file The packet, record, schema and check types of the protocol (contract 01, specs 01 and 04).
 * Plain types shared by the game plugin and the server plugin; no runtime code.
 */
import type { ErrorContext } from "./context";

/**
 * The platform a packet comes from.
 *
 * @example
 * const platform: Platform = "android";
 */
export type Platform = "android" | "ios" | "web";

/**
 * The severity of a record.
 *
 * @example
 * const sev: Severity = "error";
 */
export type Severity = "debug" | "info" | "warn" | "error" | "fatal";

/**
 * One value of a record field: a number, a boolean, a string from a schema list or from code,
 * `null` where a reading is missing (`fps` without a frame), or the `context` of an error.
 *
 * @example
 * const value: FieldValue = "crystals";
 */
export type FieldValue = number | boolean | string | null | ErrorContext;

/**
 * Where a packet comes from (contract 01, `from`; spec 04, `region`).
 *
 * @example
 * const from: PacketFrom = {
 *   game: "memory-missing", version: "1.0.3", build: 31, commit: "a1b2c3d", platform: "android",
 *   os: "14", device: "SM-A266B", ramGb: 4, locale: "ru", region: "UA"
 * };
 */
export type PacketFrom = {
  /** The game's name in the schema. Informational: the endpoint path names the project. */
  game: string;
  /** App version. */
  version: string;
  /** Build number. Source maps are stored under it. */
  build: number;
  /**
   * The short hash of the commit the build was made from: 7 lowercase hex characters, `-dirty`
   * after them when the tree had changes. Absent from a client before this field, from a dev page
   * and when the game gave none. Plain text: the commit may not exist on GitHub.
   */
  commit?: string;
  /** The platform. */
  platform: Platform;
  /** OS version. */
  os: string;
  /** Device model, `null` where the page cannot read it (iOS today). */
  device: string | null;
  /** Device memory in GB, `null` where unknown. */
  ramGb: number | null;
  /** The game's language. */
  locale: string;
  /** The region of the device's settings: two capital letters, or `""`. Not where the player is. */
  region: string;
};

/**
 * The session block of a packet (spec 04): its random id and the sampling it was kept at.
 *
 * @example
 * const session: PacketSession = { id: "s-91c2", sample: 1 };
 */
export type PacketSession = {
  /** Random id that lives one session. */
  id: string;
  /** The player was kept as one of `sample`; `1` means no sampling. */
  sample: number;
};

/**
 * One record of a packet (contract 01, "The record").
 *
 * @example
 * const record: PacketRecord = {
 *   name: "economy.spend", t: 230, sev: "info", by: "shop",
 *   a: { currency: "crystals", sum: 25, where: "starBank" }
 * };
 */
export type PacketRecord = {
  /** What happened. Only names from the schema, never built from values. */
  name: string;
  /** Seconds from the session start. */
  t: number;
  /** Severity. */
  sev: Severity;
  /** The part of the game or the engine that wrote it: an identifier. */
  by: string;
  /** The fields of this name, as the schema lists them. */
  a: { [field: string]: FieldValue };
};

/**
 * A reason the game counts a loss under (contract 01 as changed by 0.13.0). The unit is the first
 * part of the name.
 *
 * @example
 * const reason: LossReason = "records.buffer"; // a record pushed out of a full buffer
 */
export type LossReason =
  | "records.buffer"
  | "records.off"
  | "records.unknown"
  | "fields.removed"
  | "errors.limit"
  | "records.fit"
  | "packets.queue"
  | "packets.refused"
  | "failures.storage"
  | "failures.guard";

/**
 * Loss counts by reason: whole numbers above zero, a reason with no loss has no key. `other` is
 * written by the server only: the sum of the counts under names it does not know.
 *
 * @example
 * const counts: LossCounts = { "records.buffer": 3, "fields.removed": 2 };
 */
export type LossCounts = { [Reason in LossReason | "other"]?: number };

/**
 * One packet as the game sends it (contract 01, as changed by spec 04: `player`, `session`; by
 * 0.9.0: `held`; and by 0.13.0: `droppedBy`). A record happened at about
 * `received - held - (sentAfter - t)` seconds; without `held` (a client before 0.0.6) the wait in
 * the queue is unknown.
 *
 * @example
 * const packet: Packet = {
 *   packet: "p-7f3a", schema: "1-0-0", sentAfter: 541.2, held: 7200, from,
 *   player: { id: "Qm3x0c1bq7yJfT2aV9dKzA" }, session: { id: "s-91c2", sample: 1 }, records: [],
 *   dropped: 5, droppedBy: { "records.buffer": 3, "fields.removed": 2 }
 * };
 */
export type Packet = {
  /** Random id of this packet; the server takes each id once. */
  packet: string;
  /** Schema version, `"MODEL-REVISION-ADDITION"`. */
  schema: string;
  /** Seconds from the session start to the packing of the packet; it keeps this value in the queue. */
  sentAfter: number;
  /**
   * Seconds the packet waited on the phone between its packing and this send, with millisecond
   * precision, `>= 0`. Worked out again at every send and signed with the body; absent from a
   * client before 0.0.6, from a packet an older install queued, and when the device clock went back.
   */
  held?: number;
  /** Where the packet comes from. */
  from: PacketFrom;
  /** The random player id: 22 characters of `[A-Za-z0-9_-]`. */
  player: { id: string };
  /** The session block. */
  session: PacketSession;
  /** The records. */
  records: PacketRecord[];
  /** Records the collector threw away because of limits. */
  dropped: number;
  /**
   * `dropped` split by reason, with the delta semantics of `dropped`: what was lost since the
   * packet before. Only the reasons with a count; the key is absent when nothing was lost. Its
   * values add up to `dropped`. Absent from a client before 0.0.14 (the release sets the number).
   */
  droppedBy?: LossCounts;
};

/**
 * The collection settings an ingest answer carries (contract 02, "Answer").
 *
 * @example
 * const control: Control = { collect: true, sample: 1, only: null, off: [], quietHours: 0 };
 */
export type Control = {
  /** `false` turns collection off for the whole game until an answer says otherwise. */
  collect: boolean;
  /** Keep one player of N. */
  sample: number;
  /** `null`, or the record names and families that are still taken. */
  only: string[] | null;
  /** Families switched off from the console. */
  off: string[];
  /** Call no endpoint but `time` for this many hours. */
  quietHours: number;
};

/**
 * The signed server time (contract 02, "Time").
 *
 * @example
 * const time: SignedTime = { now: 1796472000000, nonce: "p-7f3a", sig: "MEUCIQ" };
 */
export type SignedTime = {
  /** Server time, milliseconds since the Unix epoch. */
  now: number;
  /** The caller's nonce, returned as sent. */
  nonce: string;
  /** ECDSA P-256 signature over `{project}.{nonce}.{now}`, base64url. */
  sig: string;
};

/**
 * The body of an ingest answer (contract 02, "Answer").
 *
 * @example
 * const answer: IngestAnswer = { status: "accepted", day: "2026-12-05", control, time };
 */
export type IngestAnswer = {
  /** What the server did with the packet. */
  status: "accepted" | "duplicate" | "quarantined" | "counted";
  /** The server's UTC day the packet was counted in. */
  day: string;
  /** The collection settings. */
  control: Control;
  /** The signed server time. */
  time: SignedTime;
};

/**
 * The kind of a field a game declares: a number, a boolean, or a value from this list.
 *
 * @example
 * const rarity: FieldKind = ["common", "rare"];
 */
export type FieldKind = "number" | "boolean" | readonly string[];

/**
 * The input of `defineSchema`: the game's own values (spec 01, "Types").
 *
 * @example
 * const input: SchemaInput = { version: "1-0-0", economy: { crystals: ["crystals"] } };
 */
export type SchemaInput = {
  /** `"MODEL-REVISION-ADDITION"`, for example `"1-0-0"`. */
  version: string;
  /** `from.game`, informational. */
  game?: string;
  /** Progress tracks: track -> its steps and the optional save path. */
  progress?: Record<string, { steps: readonly string[]; path?: readonly string[] }>;
  /** Currency -> save path of its balance. */
  economy?: Record<string, readonly string[]>;
  /** The offers. */
  offers?: readonly string[];
  /** The values of `purchase.product`. */
  products?: readonly string[];
  /** `"node/outcome"` -> place. */
  where?: Record<string, string>;
  /** Save path of the player's analytics switch. */
  consent?: readonly string[];
  /** The `mailto:` of the support link. */
  support?: { address: string; subject: string };
  /** Log event -> the fields allowed to leave the phone. */
  log?: Record<string, Record<string, FieldKind>>;
  /** Free events, `"album.packOpened"` -> fields. */
  events?: Record<string, Record<string, FieldKind>>;
  /**
   * The error context: `exclude` lists key lists never sent, each starting with `player`,
   * `session`, `flow`, `inputs` or `logs`, at most 50 of 1 to 10 keys.
   */
  context?: { exclude: readonly (readonly string[])[] };
};

/**
 * A schema list a family field takes its values from.
 *
 * @example
 * const list: SchemaList = "currency";
 */
export type SchemaList = "track" | "step" | "currency" | "place" | "offer" | "product";

/**
 * The kind of a field in the family table and in a schema's field table: a game kind, an
 * identifier, the `context` of an error, a value of a schema list, or text from code cut to a
 * number of characters.
 *
 * @example
 * const message: FamilyKind = { text: 300 };
 */
export type FamilyKind =
  | FieldKind
  | "identifier"
  | "context"
  | { readonly list: SchemaList }
  | { readonly text: number };

/**
 * The fields of one record name: field -> kind.
 *
 * @example
 * const offerFields: FamilyFields = { offer: { list: "offer" }, where: { list: "place" } };
 */
export type FamilyFields = Readonly<Record<string, FamilyKind>>;

/**
 * A schema: the frozen input plus derived data. `names` is every record name the schema allows,
 * families included; `places` the values of `where` plus `"other"`; `fields` the field table per
 * record name used by `checkPacket`; `problems` what `defineSchema` left out. Plain
 * JSON-serialisable data.
 *
 * @example
 * const schema: Schema = defineSchema({ version: "1-0-0", offers: ["starter"] });
 */
export type Schema<S extends SchemaInput = SchemaInput> = Readonly<S> & {
  /** Every record name the schema allows, families included. */
  readonly names: readonly string[];
  /** The values of `where` plus `"other"`. */
  readonly places: readonly string[];
  /** Record name -> its fields and kinds. */
  readonly fields: Readonly<Record<string, FamilyFields>>;
  /** The entries of the input that were left out, as lines for a person; empty when clean. */
  readonly problems: readonly string[];
};

/**
 * The stored form of a schema (`schemaData`), read back by `schemaFrom`: the input as plain JSON.
 *
 * @example
 * const data: SchemaData = { version: "1-0-0", offers: ["starter"] };
 */
export type SchemaData = SchemaInput;

/**
 * One field that can leave the phone, for the privacy policy (`fieldsOf`).
 *
 * @example
 * const row: FieldRow = { where: "player", field: "id", kind: "identifier", note: "random, rotates every 13 months" };
 */
export type FieldRow = {
  /** `"packet"` (the envelope), `"from"`, `"player"`, `"session"`, `"record"`, or a record name. */
  where: string;
  /** The field. */
  field: string;
  /** Its kind, as text. */
  kind: string;
  /** What it is, for a person. */
  note: string;
};

/**
 * One position of a schema switch.
 *
 * @example
 * const position: Switch = "drop-field";
 */
export type Switch = "accept" | "drop-field" | "quarantine";

/**
 * The three schema switches of a project (contract 01).
 *
 * @example
 * const switches: Switches = { unknownName: "quarantine", unknownField: "drop-field", wrongType: "quarantine" };
 */
export type Switches = {
  /** An unknown record name. */
  unknownName: Switch;
  /** An unknown field of a known name. */
  unknownField: Switch;
  /** A field of the wrong type. */
  wrongType: Switch;
};

/**
 * One metric cell a packet adds: metric, two keys, a count and a sum.
 *
 * @example
 * const fact: Fact = ["economy.spend", "crystals", "shop.deal", 2, 50];
 */
export type Fact = [metric: string, k1: string, k2: string, count: number, sum: number];

/**
 * One distinct error of a packet, by type, message and first frame (spec 01, `factsOf`).
 *
 * @example
 * const entry: ErrorEntry = {
 *   raw: "9f2c41d07a3be815c0d2e4f6a8b1c3d5", type: "TypeError", message: "x is undefined",
 *   frames: ["at f (main.js:1:200)"], screen: "board", count: 1, index: 4
 * };
 */
export type ErrorEntry = {
  /** The raw fingerprint: the first 16 bytes, as hex, of `sha256` of the type and the first 3 frames. */
  raw: string;
  /** The error type. */
  type: string;
  /** The message. */
  message: string;
  /** The raw lines of the stack, at most 20. */
  frames: string[];
  /** The flow node of the record, or `""`. */
  screen: string;
  /** How many times it occurs in the packet. */
  count: number;
  /** The position of its first record in `records`. */
  index: number;
};

/**
 * The verdict of `checkPacket` (spec 01, as changed by spec 04: `flags`).
 *
 * @example
 * const result: CheckResult = { verdict: "refuse", reason: "not-a-packet" };
 */
export type CheckResult =
  | {
      verdict: "ok";
      packet: Packet;
      facts: Fact[];
      errors: ErrorEntry[];
      steps: string;
      droppedFields: number;
      droppedRecords: number;
      flags: { crashed: boolean; paid: boolean };
    }
  | {
      verdict: "quarantine";
      reason:
        | "unknown-schema"
        | "unknown-name"
        | "unknown-field"
        | "wrong-type"
        | "malformed"
        | "over-cap";
      detail: string;
    }
  | { verdict: "refuse"; reason: "not-a-packet" };

/**
 * What `factsOf` returns for a clean packet: its cells, its error list, and `steps`, the JSON array
 * of its distinct `track + "\u001f" + step + ":" + event` strings, or `""` when it has none.
 *
 * @example
 * const result: PacketFacts = { facts: [["packets.schema", "1-0-0", "", 1, 0]], errors: [], steps: "" };
 */
export type PacketFacts = {
  /** The metric cells. */
  facts: Fact[];
  /** The distinct errors. */
  errors: ErrorEntry[];
  /** JSON array of the distinct progress steps, or `""`. */
  steps: string;
};
