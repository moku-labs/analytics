/**
 * @file game plugin — the plugin's keys on the phone (`player`, `last`, `trail`, `queue`,
 * `control`, `forget`, `gpu`, and `losses`, the loss counts no packet has reported yet), read and
 * written through `seams.storage`. A storage that throws or answers garbage only loses what it
 * held: a read gives `undefined`, a failed write is counted under `failures.storage`.
 */
import { drop } from "./state";
import type { Scope } from "./types";

/**
 * The keys the plugin keeps, all under the prefix `moku.analytics.`.
 *
 * @example
 * const key: StoreKey = "losses"; // moku.analytics.losses: { "records.buffer": 3 }
 */
export type StoreKey =
  | "player"
  | "last"
  | "trail"
  | "queue"
  | "control"
  | "forget"
  | "gpu"
  | "losses";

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
 * Reads one key as JSON and tells a damaged value from an absent one. A missing key and a storage
 * that throws give `undefined`; a stored text that is not JSON gives `null`, a value the caller
 * can take out. Where that difference does not matter, `readKey` reads the same key.
 *
 * @param scope - The module scope.
 * @param key - The key.
 * @returns The parsed value, `undefined` when nothing is stored, or `null` when the text is damaged.
 * @example
 * // moku.analytics.losses holds the text "{oops"
 * readPresentKey(scope, "losses"); // null: present, and not JSON
 * // moku.analytics.losses is not stored
 * readPresentKey(scope, "losses"); // undefined
 */
export function readPresentKey(scope: Scope, key: StoreKey): unknown {
  // Read the text: a storage that throws reads as nothing stored.
  let text: string | null;
  try {
    text = scope.seams.storage.get(key);
  } catch {
    return undefined;
  }

  // No text: the key is absent.
  if (typeof text !== "string") return undefined;

  // Parse it: a text that is not JSON is present and damaged.
  try {
    return JSON.parse(text) as unknown;
  } catch {
    // oxlint-disable-next-line unicorn/no-null -- a damaged value: present, and not JSON
    return null;
  }
}

/**
 * Writes one key as JSON, synchronously. A full or throwing storage only loses the value; it is
 * counted once under `failures.storage`, which touches no storage itself.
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
    drop(scope.state, "failures.storage", 1);
    return false;
  }
}

/**
 * Removes one key; a throwing storage is swallowed and counts nothing.
 *
 * @param scope - The module scope.
 * @param key - The key.
 * @returns Whether the storage took the removal: `false` when it threw and the key may stay.
 * @example
 * if (!removeKey(scope, "losses")) writeKey(scope, "losses", {}); // an empty value reads as none
 */
export function removeKey(scope: Scope, key: StoreKey): boolean {
  try {
    scope.seams.storage.remove(key);
    return true;
  } catch {
    // The key stays; the next start reads it and checks it.
    return false;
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
