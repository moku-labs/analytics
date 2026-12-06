/**
 * @file game plugin — the player id as the storage holds it: the pattern an id must match and the
 * read of the stored id. Shared by `identity`, which makes the id, and by `forget`, which asks for
 * its data to be deleted.
 */
import { isObject, readKey } from "./store";
import type { Scope } from "./types";

/** A player id: 22 characters of `[A-Za-z0-9_-]`. */
export const playerPattern = /^[\w-]{22}$/;

/**
 * The id stored under `player`, of any age: the server holds data under it until it is deleted.
 * Reads only; never makes an id.
 *
 * @param scope - The module scope.
 * @returns The stored id, or `undefined`.
 */
export function storedPlayer(scope: Scope): string | undefined {
  const stored = readKey(scope, "player");
  return isObject(stored) && typeof stored.id === "string" && playerPattern.test(stored.id)
    ? stored.id
    : undefined;
}
