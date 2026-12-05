/**
 * @file game plugin — `records`: the one door into the session buffer. It drops what the schema,
 * `control` or the buffer limit does not allow, keeps only the fields the schema or the family table
 * lists with the right type (the privacy filter), and stamps `t` from the tick counter.
 */
import type {
  FamilyFields,
  FamilyKind,
  FieldValue,
  PacketRecord,
  Schema,
  SchemaList,
  Severity
} from "../../../protocol";
import { limits } from "../../../protocol";
import type { Scope, State, TrackInput } from "../types";

/**
 * The records module.
 */
export type RecordsApi = {
  /**
   * Adds one record to the buffer, or drops it and counts it in `dropped`: the collector is off,
   * the name is not in `schema.names`, its family is in `control.off`, `control.only` is set and
   * does not match. A full buffer drops its oldest record that is neither an error nor a session
   * record. A session left out by sampling records nothing and counts nothing.
   */
  add(name: string, sev: Severity, by: string, fields: { [field: string]: FieldValue }): void;
  /** Adds a record the game said with `track`: a free event or one of the four game families. */
  track(input: TrackInput): void;
  /** The last 50 records of the buffer, each without a trail of its own: an error's `trail`. */
  trail(): PacketRecord[];
  /** Empties the buffer: consent was switched off. */
  clear(): void;
};

/** An identifier: 1 to 64 characters of `[A-Za-z0-9._/-]`. */
const identifierPattern = /^[\w./-]{1,64}$/;

/** The families a game may name through `track`; the others are written by the plugin. */
const gameFamilies: ReadonlySet<string> = new Set([
  "game",
  "progress",
  "economy",
  "offer",
  "purchase"
]);

/**
 * The values of one schema list.
 *
 * @param schema - The schema.
 * @param list - The list.
 * @returns Its values.
 */
function listOf(schema: Schema, list: SchemaList): readonly string[] {
  const tracks = Object.entries(schema.progress ?? {});
  if (list === "track") return tracks.map(([track]) => track);
  if (list === "step") return tracks.flatMap(([, track]) => track.steps);
  if (list === "currency") return Object.keys(schema.economy ?? {});
  if (list === "place") return schema.places;
  return (list === "offer" ? schema.offers : schema.products) ?? [];
}

/**
 * A value that fits its kind, cut to its cap where it is text from code, or `undefined`. `null`
 * passes where the shell cannot report a number or an identifier yet.
 *
 * @param kind - The kind of the field.
 * @param value - The value.
 * @param schema - The schema with the lists.
 * @returns The value to keep, or `undefined`.
 */
function fitted(kind: FamilyKind, value: FieldValue, schema: Schema): FieldValue | undefined {
  if (typeof kind === "string") return fittedPlain(kind, value) ? value : undefined;
  if (typeof value !== "string") return undefined;
  if (Array.isArray(kind)) return kind.includes(value) ? value : undefined;
  if ("list" in kind) return listOf(schema, kind.list).includes(value) ? value : undefined;
  return "text" in kind ? value.slice(0, kind.text) : undefined;
}

/**
 * Whether a value fits one of the plain kinds: a number, a boolean, an identifier, a trail.
 * `null` fits a number and an identifier.
 *
 * @param kind - The plain kind.
 * @param value - The value.
 * @returns Whether it is kept as it is.
 */
function fittedPlain(
  kind: "number" | "boolean" | "identifier" | "trail",
  value: FieldValue
): boolean {
  if (kind === "boolean") return typeof value === "boolean";
  if (kind === "trail") return Array.isArray(value);
  if (value === null) return true;
  return kind === "number"
    ? Number.isFinite(value)
    : typeof value === "string" && identifierPattern.test(value);
}

/**
 * The fields the kinds allow, each of the right type; the count of the fields left out.
 *
 * @param kinds - The fields of the record name.
 * @param fields - The fields as given.
 * @param schema - The schema.
 * @returns The clean fields and how many were removed.
 */
function cleanFields(
  kinds: FamilyFields,
  fields: { [field: string]: FieldValue },
  schema: Schema
): { a: { [field: string]: FieldValue }; removed: number } {
  const a: { [field: string]: FieldValue } = {};
  let removed = 0;
  for (const [field, value] of Object.entries(fields)) {
    const kind = Object.hasOwn(kinds, field) ? kinds[field] : undefined;
    const kept = kind === undefined ? undefined : fitted(kind, value, schema);
    if (kept === undefined) removed += 1;
    else a[field] = kept;
  }
  return { a, removed };
}

/**
 * Whether `control` lets a record name through: its family is not switched off and, when `only`
 * is set, the name or its family is listed.
 *
 * @param state - The plugin state.
 * @param name - The record name.
 * @returns Whether the record is taken.
 */
function allowed(state: State, name: string): boolean {
  const family = name.split(".")[0] ?? name;
  const { off, only } = state.control;
  if (off.includes(family)) return false;
  return only === null || only.includes(name) || only.includes(family);
}

/**
 * Whether a record survives a full buffer: errors and session records do.
 *
 * @param record - The record.
 * @returns Whether it is kept before ordinary records.
 */
export function isLasting(record: PacketRecord): boolean {
  return record.name.startsWith("error.") || record.name.startsWith("session.");
}

/**
 * Makes room for one record in a full buffer by dropping its oldest ordinary record.
 *
 * @param state - The plugin state.
 * @param size - The buffer limit.
 * @returns Whether there is room now.
 */
function makeRoom(state: State, size: number): boolean {
  if (state.buffer.length < size) return true;
  const index = state.buffer.findIndex(record => !isLasting(record));
  if (index === -1) return false;
  state.buffer.splice(index, 1);
  state.dropped += 1;
  return true;
}

/**
 * The record name a `track` input stands for: a free event of the schema (`game.<name>`, also when
 * given without the prefix) or a name of a game family; `undefined` for anything else.
 *
 * @param schema - The schema.
 * @param name - The name as given.
 * @returns The record name, or `undefined`.
 */
function trackedName(schema: Schema, name: string): string | undefined {
  const known = (candidate: string) => schema.names.includes(candidate);
  const family = name.split(".")[0] ?? "";
  if (gameFamilies.has(family) && known(name)) return name;
  return known(`game.${name}`) ? `game.${name}` : undefined;
}

/**
 * Builds the records module.
 *
 * @param scope - The module scope.
 * @returns The records module.
 */
export function createRecordsApi(scope: Scope): RecordsApi {
  const { state, config, transport, seams } = scope;

  const add: RecordsApi["add"] = (name, sev, by, fields) => {
    const session = state.session;
    if (session !== undefined && !session.kept && state.on) return;
    const kinds = Object.hasOwn(config.schema.fields, name)
      ? config.schema.fields[name]
      : undefined;
    if (!state.on || session === undefined || kinds === undefined || !allowed(state, name)) {
      state.dropped += 1;
      return;
    }
    const { a, removed } = cleanFields(kinds, fields, config.schema);
    state.dropped += removed;
    if (!makeRoom(state, transport.records)) {
      state.dropped += 1;
      return;
    }
    const t = Math.round(seams.ticks() - session.startedTicks) / 1000;
    state.buffer.push({ name, t, sev, by, a });
  };

  const track: RecordsApi["track"] = input => {
    const name = trackedName(config.schema, String(input.name));
    if (name === undefined) {
      state.dropped += 1;
      return;
    }
    add(name, "info", "game", { ...input.fields });
  };

  const trail: RecordsApi["trail"] = () =>
    state.buffer.slice(-limits.trail).map(record => {
      const { trail: _nested, ...a } = record.a;
      return { ...record, a };
    });

  const clear: RecordsApi["clear"] = () => {
    state.buffer = [];
  };

  return { add, track, trail, clear };
}
