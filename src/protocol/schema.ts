/**
 * @file `defineSchema` and the schema helpers: problems, the stored form and back, the field list
 * for the privacy policy, and the empty schema.
 */
import { cleanInput } from "./clean";
import { neverSent } from "./context";
import { families } from "./families";
import { isRecord, listValues, safely } from "./read";
import type { FamilyFields, FamilyKind, FieldRow, Schema, SchemaData, SchemaInput } from "./types";

/**
 * Freezes plain data the protocol built, all the way down.
 *
 * @param value - The data.
 * @returns The same data, frozen.
 */
function frozen<T>(value: T): T {
  if (typeof value !== "object" || value === null) return value;
  for (const inner of Object.values(value)) frozen(inner);
  return Object.freeze(value);
}

/**
 * The schema of a clean input: the input plus names, places, the field table and the problems.
 *
 * @param input - The clean input.
 * @param problems - What was left out of it.
 * @returns The frozen schema.
 */
function built(input: SchemaInput, problems: readonly string[]): Schema {
  const fields: Record<string, FamilyFields> = {
    ...families,
    ...Object.fromEntries(
      Object.entries(input.log ?? {}).map(([event, kinds]) => [`log.${event}`, kinds])
    ),
    ...Object.fromEntries(
      Object.entries(input.events ?? {}).map(([name, kinds]) => [`game.${name}`, kinds])
    )
  };
  const places = [...new Set([...Object.values(input.where ?? {}), "other"])];
  return frozen({ ...input, names: Object.keys(fields), places, fields, problems: [...problems] });
}

/**
 * Reads a schema input that may be anything. Never throws.
 *
 * @param raw - The input.
 * @returns The schema of its usable part, or one with no game values.
 */
function readSchema(raw: unknown): Schema {
  const problems: string[] = [];
  const read = () => built(cleanInput(raw, problems) ?? { version: "0-0-0" }, problems);
  return safely(read, unreadable);
}

/**
 * The schema of an input that threw while it was read.
 *
 * @returns A schema with no game values and one problem.
 */
function unreadable(): Schema {
  return built({ version: "0-0-0" }, ["the schema could not be read"]);
}

/**
 * Whether a value has the derived parts of a schema, as `defineSchema` or JSON made it.
 *
 * @param value - The value.
 * @returns Whether it can be used as a schema without reading it again.
 */
function isSchema(value: unknown): value is Schema {
  if (!isRecord(value) || typeof value.version !== "string" || !isRecord(value.fields)) {
    return false;
  }
  return [value.names, value.places, value.problems].every(part => Array.isArray(part));
}

/**
 * A schema from a value that should be one: itself, or read again from its input keys.
 *
 * @param value - The value.
 * @returns A schema.
 */
export function asSchema(value: unknown): Schema {
  return safely(() => (isSchema(value) ? value : readSchema(value)), unreadable);
}

/**
 * A schema with no game values, version `"0-0-0"`: the default of the game plugin's config. It
 * allows the framework names of the family table and nothing that needs a schema list to pass.
 *
 * @example
 * const config = { schema: emptySchema, switches: defaultSwitches }; // collects framework records only
 */
export const emptySchema: Schema = built({ version: "0-0-0" }, []);

/**
 * Freezes a copy of a schema input and derives `names`, `places` and the field table. Never
 * throws: an entry it cannot use (a name with a space, an empty list, a duplicate) is left out and
 * listed by `schemaProblems`; without a valid version nothing of the input is used.
 *
 * @param input - The game's schema input.
 * @returns The schema.
 * @example
 * const schema = defineSchema({
 *   version: "1-0-0",
 *   economy: { crystals: ["wallet", "crystals"] },
 *   where: { "shop/buyDeal": "shop.deal" },
 *   events: { "album.packOpened": { rarity: ["common", "rare"], fresh: "boolean" } }
 * });
 */
export function defineSchema<const S extends SchemaInput>(input: S): Schema<S> {
  // The runtime value is the clean part of `S`: equal to it when `schemaProblems` is empty.
  return readSchema(input) as Schema<S>;
}

/**
 * The human-readable problems of a schema, for the dev console and the CLI. Empty when clean.
 *
 * @param schema - The schema to look at.
 * @returns One line per entry that was left out.
 * @example
 * for (const problem of schemaProblems(schema)) console.warn(`schema: ${problem}`);
 */
export function schemaProblems(schema: Schema): string[] {
  return safely(
    () => asSchema(schema).problems.map(String),
    () => ["the schema could not be read"]
  );
}

/**
 * The form of a schema the server stores: its clean input as plain JSON, without the derived parts.
 *
 * @param schema - The schema to store.
 * @returns The stored form.
 * @example
 * const body = JSON.stringify(schemaData(schema)); // what `schema register` sends
 */
export function schemaData(schema: Schema): SchemaData {
  const read = (): SchemaData => {
    const {
      names: _names,
      places: _places,
      fields: _fields,
      problems: _problems,
      ...data
    } = asSchema(schema);
    return data;
  };
  return safely(read, () => ({ version: emptySchema.version }));
}

/**
 * Reads a stored schema back. Never throws: bad data gives a schema with no game values, and
 * `schemaProblems` lists what was wrong.
 *
 * @param data - The stored form, parsed from JSON.
 * @returns The schema.
 * @example
 * const schema = schemaFrom(JSON.parse(row.data)); // the server, per registered version
 */
export function schemaFrom(data: unknown): Schema {
  return readSchema(data);
}

const envelopeRows: readonly FieldRow[] = [
  { where: "packet", field: "packet", kind: "text", note: "random id of the packet" },
  { where: "packet", field: "schema", kind: "text", note: "version of the game's schema" },
  {
    where: "packet",
    field: "sentAfter",
    kind: "number",
    note: "seconds from the start to packing"
  },
  {
    where: "packet",
    field: "held",
    kind: "number",
    note: "seconds the packet waited on the phone before this send"
  },
  { where: "packet", field: "dropped", kind: "number", note: "records left out by the limits" },
  {
    where: "packet",
    field: "droppedBy",
    kind: "counts by reason",
    note: "how many records, fields and packets were left out on the phone, under a fixed list of reasons"
  },
  { where: "from", field: "game", kind: "text", note: "the game's name" },
  { where: "from", field: "version", kind: "text", note: "app version" },
  { where: "from", field: "build", kind: "number", note: "build number" },
  {
    where: "from",
    field: "commit",
    kind: "text or absent",
    note: "the short hash of the commit the build was made from, with -dirty when the tree had changes"
  },
  { where: "from", field: "platform", kind: "one of: android, ios, web", note: "platform" },
  { where: "from", field: "os", kind: "text", note: "OS version" },
  { where: "from", field: "device", kind: "text or empty", note: "phone model, where readable" },
  { where: "from", field: "ramGb", kind: "number or empty", note: "phone memory in GB" },
  { where: "from", field: "locale", kind: "text", note: "the game's language" },
  {
    where: "from",
    field: "region",
    kind: "two capital letters or empty",
    note: "the region setting of the phone, not where the player is"
  },
  {
    where: "player",
    field: "id",
    kind: "22 random characters",
    note: "random id made on the phone for this game, renewed every 13 months, linked to nothing"
  },
  { where: "session", field: "id", kind: "text", note: "random id of one session" },
  {
    where: "session",
    field: "sample",
    kind: "number",
    note: "the player is kept as one of this many"
  },
  { where: "record", field: "name", kind: "a name from the schema", note: "what happened" },
  { where: "record", field: "t", kind: "number", note: "seconds from the session start" },
  {
    where: "record",
    field: "sev",
    kind: "one of: debug, info, warn, error, fatal",
    note: "severity"
  },
  { where: "record", field: "by", kind: "a name from the code", note: "the part that wrote it" }
];

/** The kind of the error context, as the privacy list reads it. */
const contextKind =
  "the game state at the moment of the error, trimmed, without the excluded fields";

/**
 * The note of the error context: what it holds, what is never sent and the game's exclude paths.
 *
 * @param schema - The schema that holds the exclude paths.
 * @returns The note.
 */
function contextNote(schema: Schema): string {
  const paths = schema.context?.exclude.map(path => path.join(".")) ?? [];
  return [
    "the game graph and its last inputs, the player and session documents of the save, the screen",
    "(no text), performance readings and the last log lines, which may hold what the player typed",
    `into the game; never sent: a key containing ${neverSent.join(", ")} in any case,`,
    "and any text containing the player id;",
    `excluded by the game: ${paths.length > 0 ? paths.join(", ") : "nothing"}`
  ].join(" ");
}

/**
 * The kind of a field as text, and a note for a person.
 *
 * @param kind - The kind.
 * @param schema - The schema that holds the lists.
 * @returns The kind and the note.
 */
function described(kind: FamilyKind, schema: Schema): [kind: string, note: string] {
  if (kind === "number") return ["number", "a number the game measured or counted"];
  if (kind === "boolean") return ["true or false", "a yes or no the game set"];
  if (kind === "identifier") return ["a name from the code", "a name from the game's code"];
  if (kind === "context") return [contextKind, contextNote(schema)];
  const listed = "a value the schema lists, never text a person typed";
  if ("list" in kind) {
    const values = listValues(schema, kind.list).join(", ");
    return [`one of the schema's ${kind.list} values: ${values}`, listed];
  }
  if ("text" in kind) {
    return [`text from code, at most ${kind.text} characters`, "an error's text, never typed"];
  }
  return [`one of: ${kind.join(", ")}`, listed];
}

/** The note of the `event` of `log.unknown`: text from code, but the name of a log event. */
const logEventNote = "the name of a log event in the game's or the engine's code, never its data";

/** The note of the `state` of `session.start` and `session.end`: text from the game's code. */
const stateNote =
  "where the player is in the game, a text the game's code builds from the save (level, step, event ids), never text a person typed";

/**
 * The note of a field whose text is from code and is not an error's: the `event` of `log.unknown`
 * and the `state` of a session record. `undefined` for any other field.
 *
 * @param name - The record name.
 * @param field - The field.
 * @returns The note, or `undefined`.
 */
function codeNote(name: string, field: string): string | undefined {
  if (name === "log.unknown" && field === "event") return logEventNote;
  const isSession = name === "session.start" || name === "session.end";
  return isSession && field === "state" ? stateNote : undefined;
}

/**
 * The rows of every field of every record name of a schema.
 *
 * @param source - The schema.
 * @returns One row per field.
 */
function recordRows(source: Schema): FieldRow[] {
  return Object.entries(source.fields).flatMap(([name, kinds]) =>
    Object.entries(kinds).map(([field, kind]): FieldRow => {
      const [kindText, note] = described(kind, source);
      return { where: name, field, kind: kindText, note: codeNote(name, field) ?? note };
    })
  );
}

/**
 * Every field that can leave the phone, the envelope and the framework fields included: the list
 * for the privacy policy and the store forms.
 *
 * @param schema - The game's schema.
 * @returns One row per field.
 * @example
 * console.table(fieldsOf(schema)); // the list for the privacy policy
 */
export function fieldsOf(schema: Schema): FieldRow[] {
  return [
    ...envelopeRows,
    ...safely(
      () => recordRows(asSchema(schema)),
      () => recordRows(emptySchema)
    )
  ];
}
