/**
 * @file game plugin — `identity`: the random player id (spec 04, "Game"). Stored under
 * `moku.analytics.player` as `{ id, month }`, rotated every 13 months, created only while
 * collection is on. A stored id equal to the id of a pending forget request counts as absent.
 */
import { monthOf, monthsBetween } from "../calendar";
import type { GuardApi } from "../guard/api";
import { isObject, readKey, writeKey } from "../store";
import type { Scope } from "../types";

/**
 * The identity module.
 */
export type IdentityApi = {
  /**
   * The player id: the stored one while it is younger than 13 months, else a new one from
   * `seams.random`, written with the current month. When storage fails the id lives for the session
   * only; a `seams.random` result that does not match the pattern is one caught failure and gives
   * `undefined`.
   */
  player(): string | undefined;
};

/** A player id: 22 characters of `[A-Za-z0-9_-]`. */
export const playerPattern = /^[\w-]{22}$/;

/** An id lives this many months. */
const lifeMonths = 13;

/**
 * The stored id when it is valid and younger than 13 months at `month`.
 *
 * @param stored - The parsed `player` key.
 * @param month - The current month.
 * @returns The id, or `undefined`.
 */
function keptId(stored: unknown, month: string): string | undefined {
  if (!isObject(stored) || typeof stored.id !== "string" || typeof stored.month !== "string") {
    return undefined;
  }
  const age = monthsBetween(stored.month, month);
  // A clock that went back gives a negative age: the id is kept, it never lives longer than 13 months of real time.
  return playerPattern.test(stored.id) && age < lifeMonths ? stored.id : undefined;
}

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

/**
 * Builds the identity module.
 *
 * @param scope - The module scope.
 * @param guard - The guard, for a random seam that answers junk.
 * @returns The identity module.
 */
export function createIdentityApi(scope: Scope, guard: GuardApi): IdentityApi {
  const { state, seams } = scope;

  const player: IdentityApi["player"] = () => {
    if (state.player !== undefined) return state.player;
    const month = monthOf(seams.now());
    const kept = keptId(readKey(scope, "player"), month);
    // An id that was asked to be forgotten never runs a session, whether or not its key could be removed.
    if (kept !== undefined && kept !== state.forget?.id) {
      state.player = kept;
      return kept;
    }
    const id = seams.random();
    if (!playerPattern.test(id)) {
      guard.fail("identity", new TypeError("seams.random gave an id off the pattern"));
      return;
    }
    writeKey(scope, "player", { id, month });
    state.player = id;
    return id;
  };

  return { player };
}
