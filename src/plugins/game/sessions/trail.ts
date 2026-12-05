/**
 * @file game plugin — the trail of the open session under `moku.analytics.trail`, written
 * synchronously so a session the system kills leaves it: at start, at every background and resume,
 * at an error, at most once every 10 s otherwise.
 */
import { isObject, readKey, removeKey, writeKey } from "../store";
import type { Scope } from "../types";

/**
 * The stored trail of an open session.
 */
export type Trail = {
  /** The session id. */
  id: string;
  /** The wall-clock start of the session, ms. */
  start: number;
  /** The last known `t`, seconds from the start. */
  t: number;
  /** The session was in the background when the trail was last written. */
  background: boolean;
  /** An error was seen in the session. */
  error: boolean;
  /** The session was kept by sampling: only a kept session's end is recorded at the next start. */
  kept: boolean;
  /** The exit reason the native shell reported, when it does (request N-3). */
  reason?: string;
};

/**
 * A stored number, or `0` when the value is not one.
 *
 * @param value - The stored value.
 * @returns The number.
 */
function number(value: unknown): number {
  return typeof value === "number" ? value : 0;
}

/**
 * Reads the trail a previous start left, or `undefined` when there is none or it is unreadable.
 *
 * @param scope - The module scope.
 * @returns The trail, or `undefined`.
 */
export function readTrail(scope: Scope): Trail | undefined {
  const stored = readKey(scope, "trail");
  if (!isObject(stored) || typeof stored.id !== "string" || stored.id === "") return undefined;
  const trail: Trail = {
    id: stored.id,
    start: number(stored.start),
    t: number(stored.t),
    background: stored.background === true,
    error: stored.error === true,
    kept: stored.kept !== false
  };
  if (typeof stored.reason === "string" && stored.reason !== "") trail.reason = stored.reason;
  return trail;
}

/**
 * Writes the trail of the open session; a storage failure only loses it.
 *
 * @param scope - The module scope.
 * @param trail - The trail to store.
 */
export function writeTrail(scope: Scope, trail: Trail): void {
  writeKey(scope, "trail", trail);
}

/**
 * Removes the trail: the session ended with its end record.
 *
 * @param scope - The module scope.
 */
export function clearTrail(scope: Scope): void {
  removeKey(scope, "trail");
}
