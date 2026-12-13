/**
 * @file game plugin — `records`: the one door into the session buffer. It drops what the schema,
 * `control` or the buffer limit does not allow, keeps only the fields the schema or the family table
 * lists with the right type (the privacy filter), and stamps `t` from the tick counter.
 */
import type { FamilyFields, FamilyKind, FieldValue, Schema, SchemaList } from "../../../protocol";
import { isLasting } from "../lasting";
import type { RecordsApi } from "../modules";
import { drop } from "../state";
import { isObject } from "../store";
import type { Scope, State } from "../types";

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

/** The values of each schema list, as sets: what a field of kind `{ list }` may hold. */
type SchemaLists = ReadonlyMap<SchemaList, ReadonlySet<string>>;

/** Every schema list. */
const schemaLists: readonly SchemaList[] = [
  "track",
  "step",
  "currency",
  "place",
  "offer",
  "product"
];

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
 * The values of every schema list, built once for a schema.
 *
 * @param schema - The schema.
 * @returns Each list with its values as a set.
 */
function listSetsOf(schema: Schema): SchemaLists {
  return new Map(schemaLists.map(list => [list, new Set(listOf(schema, list))]));
}

/**
 * A value that fits its kind, cut to its cap where it is text from code, or `undefined`. `null`
 * passes where the shell cannot report a number or an identifier yet.
 *
 * @param kind - The kind of the field.
 * @param value - The value.
 * @param lists - The lists of the schema.
 * @returns The value to keep, or `undefined`.
 */
function fitted(kind: FamilyKind, value: FieldValue, lists: SchemaLists): FieldValue | undefined {
  if (typeof kind === "string") return fittedPlain(kind, value) ? value : undefined;
  if (typeof value !== "string") return undefined;
  if (Array.isArray(kind)) return kind.includes(value) ? value : undefined;
  if ("list" in kind) return lists.get(kind.list)?.has(value) ? value : undefined;
  return "text" in kind ? value.slice(0, kind.text) : undefined;
}

/**
 * Whether a value fits one of the plain kinds: a number, a boolean, an identifier, a context (an
 * object). `null` fits a number and an identifier.
 *
 * @param kind - The plain kind.
 * @param value - The value.
 * @returns Whether it is kept as it is.
 */
function fittedPlain(
  kind: "number" | "boolean" | "identifier" | "context",
  value: FieldValue
): boolean {
  if (kind === "boolean") return typeof value === "boolean";
  if (kind === "context") return isObject(value);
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
 * @param lists - The lists of the schema.
 * @returns The clean fields and how many were removed.
 */
function cleanFields(
  kinds: FamilyFields,
  fields: { [field: string]: FieldValue },
  lists: SchemaLists
): { a: { [field: string]: FieldValue }; removed: number } {
  const a: { [field: string]: FieldValue } = {};
  let removed = 0;
  for (const [field, value] of Object.entries(fields)) {
    const kind = Object.hasOwn(kinds, field) ? kinds[field] : undefined;
    const kept = kind === undefined ? undefined : fitted(kind, value, lists);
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
  const { off, only } = state.transport.control;
  if (off.includes(family)) return false;
  return only === null || only.includes(name) || only.includes(family);
}

/**
 * Makes room for one record in a full buffer by dropping its oldest ordinary record.
 *
 * @param state - The plugin state.
 * @param size - The buffer limit.
 * @returns Whether there is room now.
 */
function makeRoom(state: State, size: number): boolean {
  if (state.records.buffer.length < size) return true;
  const index = state.records.buffer.findIndex(record => !isLasting(record));
  if (index === -1) return false;
  state.records.buffer.splice(index, 1);
  drop(state, "records.buffer", 1);
  return true;
}

/**
 * The record name a `track` input stands for: a free event of the schema (`game.<name>`, also when
 * given without the prefix) or a name of a game family; `undefined` for anything else.
 *
 * @param names - Every record name the schema allows.
 * @param name - The name as given.
 * @returns The record name, or `undefined`.
 */
function trackedName(names: ReadonlySet<string>, name: string): string | undefined {
  const known = (candidate: string) => names.has(candidate);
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

  // The schema is frozen config: its lists and names are looked up as sets built once.
  const lists = listSetsOf(config.schema);
  const names: ReadonlySet<string> = new Set(config.schema.names);

  const add: RecordsApi["add"] = (name, sev, by, fields) => {
    // A session that is not sampled in takes nothing, and counts nothing.
    const session = state.sessions.session;
    if (session !== undefined && !session.kept && state.core.on) return;

    // Drop what would not be taken whatever its name: the collector off or no session.
    if (!state.core.on || session === undefined) {
      drop(state, "records.off", 1);
      return;
    }

    // Drop a name the schema does not know, then one `control` does not let through.
    const kinds = Object.hasOwn(config.schema.fields, name)
      ? config.schema.fields[name]
      : undefined;
    if (kinds === undefined) {
      drop(state, "records.unknown", 1);
      return;
    }
    if (!allowed(state, name)) {
      drop(state, "records.off", 1);
      return;
    }

    // Keep only the fields of the right type, and make room in a full buffer.
    const { a, removed } = cleanFields(kinds, fields, lists);
    drop(state, "fields.removed", removed);
    if (!makeRoom(state, transport.records)) {
      drop(state, "records.buffer", 1);
      return;
    }

    // Stamp the time since the session began and buffer the record.
    const t = Math.round(seams.ticks() - session.startedTicks) / 1000;
    state.records.buffer.push({ name, t, sev, by, a });
  };

  const track: RecordsApi["track"] = input => {
    const name = trackedName(names, String(input.name));
    // A name that resolves to nothing counts here, before `add`, in any state of the collector.
    if (name === undefined) {
      drop(state, "records.unknown", 1);
      return;
    }
    add(name, "info", "game", { ...input.fields });
  };

  const accepts: RecordsApi["accepts"] = name => {
    const session = state.sessions.session;
    return (
      state.core.on &&
      session?.kept === true &&
      Object.hasOwn(config.schema.fields, name) &&
      allowed(state, name)
    );
  };

  const addFirst: RecordsApi["addFirst"] = (name, sev, by, fields) => {
    // A record that made room for itself, or was dropped, leaves the length as it was: it stays.
    const before = state.records.buffer.length;
    add(name, sev, by, fields);
    const added = state.records.buffer.length > before ? state.records.buffer.pop() : undefined;
    if (added !== undefined) state.records.buffer.unshift(added);
  };

  const fieldsOf: RecordsApi["fieldsOf"] = (name, fields) => {
    const kinds = Object.hasOwn(config.schema.fields, name)
      ? config.schema.fields[name]
      : undefined;
    return kinds === undefined ? undefined : cleanFields(kinds, fields, lists).a;
  };

  const take: RecordsApi["take"] = () => {
    const taken = state.records.buffer;
    state.records.buffer = [];
    return taken;
  };

  const clear: RecordsApi["clear"] = () => {
    state.records.buffer = [];
  };

  return { add, accepts, addFirst, track, fieldsOf, take, clear };
}
