/**
 * @file game plugin — the stored request to delete a player's data, under the key `forget`: read it
 * back, save it after a change, end it, and the check that the server's own term has passed.
 */
import { monthOf, monthsBetween } from "../calendar";
import { playerPattern } from "../identity/api";
import { isObject, readKey, removeKey, writeKey } from "../store";
import type { ForgetRequest, Scope } from "../types";

/**
 * Months after the month of the call at which the server's nightly run has deleted the rows on its
 * own (13 months after the last month of activity): the request is no longer asked for.
 */
const termMonths = 13;

/**
 * Whether a value is a whole number of at least 0.
 *
 * @param value - The value.
 * @returns Whether it is one.
 */
const isCount = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= 0;

/**
 * Reads the stored request. A key that is not a request (no valid id, no day) gives `undefined`; a
 * pause or a quiet time that is not valid starts from none.
 *
 * @param scope - The module scope.
 * @returns The request, or `undefined`.
 */
export function readRequest(scope: Scope): ForgetRequest | undefined {
  const stored = readKey(scope, "forget");
  if (!isObject(stored) || typeof stored.id !== "string" || typeof stored.since !== "string") {
    return undefined;
  }
  if (!playerPattern.test(stored.id)) return undefined;
  const pause = stored.pause;
  const quiet = stored.quietUntil;
  return {
    id: stored.id,
    since: stored.since,
    pause:
      isObject(pause) && isCount(pause.length) && isCount(pause.left)
        ? { length: pause.length, left: pause.left }
        : { length: 0, left: 0 },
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
  return scope.state.forget !== undefined && writeKey(scope, "forget", scope.state.forget);
}

/**
 * Ends the request: the key is removed (a failing storage keeps it; the server then answers
 * `taken: true` and writes nothing at a later start) and the state forgets it.
 *
 * @param scope - The module scope.
 */
export function endRequest(scope: Scope): void {
  removeKey(scope, "forget");
  scope.state.forget = undefined;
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
