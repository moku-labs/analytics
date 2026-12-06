/**
 * @file game plugin — `identity`: the random player id (spec 04, "Game"). Stored under
 * `moku.analytics.player` as `{ id, month }`, rotated every 13 months, created only while
 * collection is on. A stored id equal to the id of a pending forget request counts as absent.
 */
import { monthOf, monthsBetween } from "../calendar";
import type { GuardApi, IdentityApi } from "../modules";
import { playerPattern } from "../player";
import { isObject, readKey, removeKey, writeKey } from "../store";
import type { Scope } from "../types";

/** An id lives this many months. */
const lifeMonths = 13;

/**
 * Whether a stored value has an id and the month it was made.
 *
 * @param value - The parsed `player` key.
 * @returns Whether it has both.
 */
function isStoredId(value: unknown): value is { id: string; month: string } {
  return isObject(value) && typeof value.id === "string" && typeof value.month === "string";
}

/**
 * The stored id when it is valid and younger than 13 months at `month`.
 *
 * @param stored - The parsed `player` key.
 * @param month - The current month.
 * @returns The id, or `undefined`.
 */
function keptId(stored: unknown, month: string): string | undefined {
  if (!isStoredId(stored)) return undefined;
  const age = monthsBetween(stored.month, month);
  // A clock that went back gives a negative age: the id is kept, it never lives longer than 13 months of real time.
  return playerPattern.test(stored.id) && age < lifeMonths ? stored.id : undefined;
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
    if (state.identity.player !== undefined) return state.identity.player;
    const month = monthOf(seams.now());
    const kept = keptId(readKey(scope, "player"), month);
    // An id that was asked to be forgotten never runs a session, whether or not its key could be removed.
    if (kept !== undefined && kept !== state.forget.forget?.id) {
      state.identity.player = kept;
      return kept;
    }
    const id = seams.random();
    if (!playerPattern.test(id)) {
      guard.fail("identity", new TypeError("seams.random gave an id off the pattern"));
      return;
    }
    writeKey(scope, "player", { id, month });
    state.identity.player = id;
    return id;
  };

  const remove: IdentityApi["remove"] = () => {
    removeKey(scope, "player");
    state.identity.player = undefined;
  };

  return { player, remove };
}
