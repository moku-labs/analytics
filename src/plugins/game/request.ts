/**
 * @file game plugin — the stored request to delete a player's data, under the key `forget`: read it
 * back, save it after a change, end it, and the check that the server's own term has passed.
 */
import { monthOf, monthsBetween } from "./calendar";
import { isPause } from "./pause";
import { playerPattern } from "./player";
import { isObject, readKey, removeKey, writeKey } from "./store";
import type { ForgetRequest, Scope } from "./types";

/**
 * Months after the month of the call at which the server's nightly run has deleted the rows on its
 * own (13 months after the last month of activity): the request is no longer asked for.
 */
const termMonths = 13;

/**
 * Whether a stored value has the id and the day of a request; the id is not checked against the
 * player pattern here.
 *
 * @param value - The parsed `forget` key.
 * @returns Whether it has both.
 */
function isStoredRequest(
  value: unknown
): value is { id: string; since: string; pause?: unknown; quietUntil?: unknown } {
  return isObject(value) && typeof value.id === "string" && typeof value.since === "string";
}

/**
 * Reads the stored request. A key that is not a request (no valid id, no day) gives `undefined`; a
 * pause or a quiet time that is not valid starts from none.
 *
 * @param scope - The module scope.
 * @returns The request, or `undefined`.
 */
export function readRequest(scope: Scope): ForgetRequest | undefined {
  // A key that is not a request gives none.
  const stored = readKey(scope, "forget");
  if (!isStoredRequest(stored) || !playerPattern.test(stored.id)) return undefined;

  // A pause or a quiet time that is not valid starts from none.
  const pause = stored.pause;
  const quiet = stored.quietUntil;
  return {
    id: stored.id,
    since: stored.since,
    pause: isPause(pause) ? { length: pause.length, left: pause.left } : { length: 0, left: 0 },
    quietUntil: typeof quiet === "number" && Number.isFinite(quiet) ? quiet : 0
  };
}

/**
 * Writes the request of the state, with its pause and quiet time, under `forget`.
 *
 * @param scope - The module scope.
 * @returns Whether it was stored; a storage that refuses only loses the pause and the quiet time.
 */
export function saveRequest(scope: Scope): boolean {
  return (
    scope.state.forget.forget !== undefined && writeKey(scope, "forget", scope.state.forget.forget)
  );
}

/**
 * Holds the pending request for the rest of this start with a new pause or quiet time, and saves
 * it: the write of the `forget` slice the sender in `transport/` makes after an answer.
 *
 * @param scope - The module scope.
 * @param request - The pending request, `state.forget.forget`.
 * @param change - Its doubled pause, or the moment its quiet time ends.
 * @example
 * holdRequest(scope, request, { pause: { length: 2, left: 2 } });
 * // request.pause is { length: 2, left: 2 }, no more sends in this start, and `forget` is stored again
 */
export function holdRequest(
  scope: Scope,
  request: ForgetRequest,
  change: Pick<ForgetRequest, "pause"> | Pick<ForgetRequest, "quietUntil">
): void {
  Object.assign(request, change);
  scope.state.forget.forgetHeld = true;
  saveRequest(scope);
}

/**
 * Ends the request: the key is removed (a failing storage keeps it; the server then answers
 * `taken: true` and writes nothing at a later start) and the state forgets it.
 *
 * @param scope - The module scope.
 */
export function endRequest(scope: Scope): void {
  removeKey(scope, "forget");
  scope.state.forget.forget = undefined;
}

/**
 * Whether the term of the server has passed: the month of the day the game asked is more than 13
 * months back. A day or a clock that is not a calendar value never expires.
 *
 * @param request - The request.
 * @param now - The wall clock, ms.
 * @returns Whether the request is no longer sent.
 */
export function isExpired(request: ForgetRequest, now: number): boolean {
  return monthsBetween(request.since.slice(0, 7), monthOf(now)) > termMonths;
}
