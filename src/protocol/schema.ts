/**
 * @file `defineSchema` and the schema helpers: problems, the stored form and back, the field list
 * for the privacy policy, and the empty schema.
 */
import { families } from "./families";
import type { FieldRow, Schema, SchemaData, SchemaInput } from "./types";

/**
 * A schema with no game values: the default of the game plugin's config. It allows the framework
 * names of the family table and nothing that needs a schema list to pass.
 *
 * @example
 * emptySchema.places; // ["other"]
 */
export const emptySchema: Schema = Object.freeze({
  version: "0-0-0",
  names: Object.freeze(Object.keys(families)),
  places: Object.freeze(["other"]),
  fields: families
});

/**
 * Freezes a schema input and derives `names`, `places` and the field table. Never throws: an entry
 * it cannot use (a name with a space, an empty list, a duplicate) is left out and listed by
 * `schemaProblems`.
 *
 * @param _input - The game's schema input.
 * @throws {Error} Always, until build stage 1.
 * @example
 * const schema = defineSchema({ version: "1-0-0", economy: { crystals: ["crystals"] } });
 */
export function defineSchema<const S extends SchemaInput>(_input: S): Schema<S> {
  throw new Error("not implemented");
}

/**
 * The human-readable problems of a schema, for the dev console and the CLI. Empty when clean.
 *
 * @param _schema - The schema to look at.
 * @throws {Error} Always, until build stage 1.
 * @example
 * schemaProblems(defineSchema({ version: "1-0-0", offers: ["bad name"] })); // one problem
 */
export function schemaProblems(_schema: Schema): string[] {
  throw new Error("not implemented");
}

/**
 * The form of a schema the server stores: plain JSON.
 *
 * @param _schema - The schema to store.
 * @throws {Error} Always, until build stage 1.
 * @example
 * JSON.stringify(schemaData(defineSchema({ version: "1-0-0" })));
 */
export function schemaData(_schema: Schema): SchemaData {
  throw new Error("not implemented");
}

/**
 * Reads a stored schema back. Never throws: bad data gives a schema with no game values, and
 * `schemaProblems` lists what was wrong.
 *
 * @param _data - The stored form, parsed from JSON.
 * @throws {Error} Always, until build stage 1.
 * @example
 * schemaFrom(JSON.parse('{"version":"1-0-0"}')).version; // "1-0-0"
 */
export function schemaFrom(_data: unknown): Schema {
  throw new Error("not implemented");
}

/**
 * Every field that can leave the phone, framework fields included: the list for the privacy
 * policy and the store forms.
 *
 * @param _schema - The game's schema.
 * @throws {Error} Always, until build stage 1.
 * @example
 * fieldsOf(emptySchema).some(row => row.where === "player" && row.field === "id"); // true
 */
export function fieldsOf(_schema: Schema): FieldRow[] {
  throw new Error("not implemented");
}
