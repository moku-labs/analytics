/**
 * @file game plugin — the plugin's keys on the phone (`player`, `last`, `trail`, `queue`,
 * `control`, `forget`, `gpu`), read and written through `seams.storage`. A storage that throws or answers garbage
 * only loses what it held: a read gives `undefined`, a failed write is counted in `dropped`.
 */
import type { Scope } from "./types";

/** The keys the plugin keeps, all under the prefix `moku.analytics.`. */
export type StoreKey = "player" | "last" | "trail" | "queue" | "control" | "forget" | "gpu";

/**
 * Reads one key as JSON. Storage that throws, a missing key and text that is not JSON all give
 * `undefined`; the caller checks the shape.
 *
 * @param scope - The module scope.
 * @param key - The key.
 * @returns The parsed value, or `undefined`.
 */
export function readKey(scope: Scope, key: StoreKey): unknown {
  try {
    const text = scope.seams.storage.get(key);
    return typeof text === "string" ? JSON.parse(text) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Writes one key as JSON, synchronously. A full or throwing storage only loses the value; it is
 * counted in `dropped`.
 *
 * @param scope - The module scope.
 * @param key - The key.
 * @param value - The value.
 * @returns Whether the value was stored.
 */
export function writeKey(scope: Scope, key: StoreKey, value: unknown): boolean {
  try {
    scope.seams.storage.set(key, JSON.stringify(value));
    return true;
  } catch {
    scope.state.core.dropped += 1;
    return false;
  }
}

/**
 * Removes one key; a throwing storage is ignored.
 *
 * @param scope - The module scope.
 * @param key - The key.
 */
export function removeKey(scope: Scope, key: StoreKey): void {
  try {
    scope.seams.storage.remove(key);
  } catch {
    // The key stays; the next start reads it and checks it.
  }
}

/**
 * The remover of something that was never registered.
 */
export function noop(): void {
  // nothing to remove
}

/**
 * Whether a value is a plain object.
 *
 * @param value - The value.
 * @returns Whether its keys can be read.
 */
export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Whether a value is a whole number of at least 0.
 *
 * @param value - The value.
 * @returns Whether it is one.
 * @example
 * isCount(3); // true
 * isCount(-1); // false
 */
export function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}
