/**
 * @file Guards for values that come from outside (a request body, a stored schema, a caller's
 * junk): the shapes the protocol trusts, the two text patterns, and the net that keeps every export
 * from throwing (rule 1). Internal to the protocol.
 */
import { limits } from "./limits";
import type { Schema, SchemaList } from "./types";

/** An identifier: 1 to 64 characters of `[A-Za-z0-9._/-]` (`by`, `reason`, `screen`, names). */
const identifierPattern = /^[\w./-]{1,64}$/;

/** An envelope string: at most 64 characters of `[A-Za-z0-9 ._+/()-]` (N8). */
const envelopePattern = /^[\w ./+()-]{0,64}$/;

/**
 * Whether a value is a plain object: not `null`, not an array.
 *
 * @param value - The value.
 * @returns Whether its keys can be read.
 */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Whether a value is an identifier: 1 to 64 characters of `[A-Za-z0-9._/-]`.
 *
 * @param value - The value.
 * @returns Whether it is one.
 */
export function isIdentifier(value: unknown): value is string {
  return typeof value === "string" && identifierPattern.test(value);
}

/**
 * Whether a value is an envelope string: at most 64 characters of `[A-Za-z0-9 ._+/()-]`.
 *
 * @param value - The value.
 * @returns Whether it is one.
 */
export function isEnvelopeText(value: unknown): value is string {
  return typeof value === "string" && envelopePattern.test(value);
}

/** A commit: 7 lowercase hex characters, then `-dirty` for a build from a changed tree. */
const commitPattern = new RegExp(`^[0-9a-f]{${limits.commitHex}}(?:-dirty)?$`);

/**
 * Whether a value is a commit hash as `from.commit` carries it: 7 lowercase hex characters,
 * optionally followed by `-dirty`. A value that is not a string is never one.
 *
 * @param value - The value.
 * @returns Whether it is one.
 * @example
 * isCommit("a1b2c3d"); // true
 * isCommit("a1b2c3d-dirty"); // true
 * isCommit("A1B2C3D"); // false
 */
export function isCommit(value: unknown): value is string {
  return typeof value === "string" && commitPattern.test(value);
}

/**
 * Whether a value is a finite number.
 *
 * @param value - The value.
 * @returns Whether it is one.
 */
export function isNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/**
 * Runs a read and gives the fallback when anything in it throws: a getter, a proxy, a value of a
 * type nobody expected. The last net of rule 1; the guards above catch the expected cases.
 *
 * @param read - The read.
 * @param fallback - The value when it throws.
 * @returns The read's value or the fallback.
 */
export function safely<T>(read: () => T, fallback: () => T): T {
  try {
    return read();
  } catch {
    return fallback();
  }
}

/**
 * The own value of a key, never one inherited from `Object.prototype` (`constructor`, `toString`).
 *
 * @param table - The object.
 * @param key - The key.
 * @returns The value, or `undefined`.
 */
export function ownValue<T>(table: Readonly<Record<string, T>>, key: string): T | undefined {
  return Object.hasOwn(table, key) ? table[key] : undefined;
}

/**
 * The values of one schema list.
 *
 * @param schema - The schema.
 * @param list - The list.
 * @returns Its values.
 */
export function listValues(schema: Schema, list: SchemaList): readonly string[] {
  const tracks = Object.entries(schema.progress ?? {});
  const values: Record<SchemaList, () => readonly string[]> = {
    track: () => tracks.map(([track]) => track),
    step: () => [...new Set(tracks.flatMap(([, track]) => track.steps))],
    currency: () => Object.keys(schema.economy ?? {}),
    place: () => schema.places,
    offer: () => schema.offers ?? [],
    product: () => schema.products ?? []
  };
  return values[list]();
}
