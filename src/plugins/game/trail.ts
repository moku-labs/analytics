/**
 * @file game plugin — the trail of the open session under `moku.analytics.trail`, written
 * synchronously so a session the system kills leaves it: at start, at every background and resume,
 * and at an error. Nothing else writes it. Every write carries the screen; a write in the
 * background also carries the session's seconds in the foreground, so a session killed there is
 * closed with its length at the next start.
 */
import { isObject, readKey, removeKey, writeKey } from "./store";
import type { Scope } from "./types";

/**
 * The stored trail of an open session.
 *
 * @example
 * const trail: Trail = { id: "s-91c2", background: true, error: false, kept: true, seconds: 42, screen: "board" };
 */
export type Trail = {
  /** The session id. */
  id: string;
  /** The session was in the background when the trail was last written. */
  background: boolean;
  /** An error was seen in the session. */
  error: boolean;
  /** The session was kept by sampling: only a kept session's end is recorded at the next start. */
  kept: boolean;
  /** The exit reason the native shell reported, when it does (request N-3). */
  reason?: string;
  /**
   * The session's seconds in the foreground up to its background; written only in the background,
   * so a session killed in the foreground has no length. Absent in a trail of an install before
   * 0.0.6.
   */
  seconds?: number;
  /** The current flow node at the write; absent when there was none and before 0.0.6. */
  screen?: string;
};

/**
 * Reads the trail a previous start left, or `undefined` when there is none or it is unreadable.
 * `seconds` is read when it is a finite number `>= 0`, `screen` when it is a non-empty string.
 *
 * @param scope - The module scope.
 * @returns The trail, or `undefined`.
 */
export function readTrail(scope: Scope): Trail | undefined {
  const stored = readKey(scope, "trail");
  if (!isObject(stored) || typeof stored.id !== "string" || stored.id === "") return undefined;
  const trail: Trail = {
    id: stored.id,
    background: stored.background === true,
    error: stored.error === true,
    kept: stored.kept !== false
  };
  if (typeof stored.reason === "string" && stored.reason !== "") trail.reason = stored.reason;

  // The length and the screen of a trail of 0.0.6 or later, when they hold a value.
  const { seconds, screen } = stored;
  if (typeof seconds === "number" && Number.isFinite(seconds) && seconds >= 0) {
    trail.seconds = seconds;
  }
  if (typeof screen === "string" && screen !== "") trail.screen = screen;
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
