/**
 * @file game plugin — the trail of the open session under `moku.analytics.trail`, written
 * synchronously so a session the system kills leaves it: at start, at every background and resume,
 * and at an error nobody caught. Nothing else writes it. Every write carries the screen; a write in the
 * background also carries the session's seconds in the foreground and the state text of that
 * background, so a session killed there is closed with its length and its state at the next start.
 */
import { isStateText } from "../../protocol";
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
  /** An error nobody caught was seen in the session. */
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
  /**
   * The state text the game's function gave at the session's last background; written only in the
   * background, as `seconds` is, so the late end of a session killed there carries it. Absent in a
   * note written in the foreground and in a note of an install before contract 0.12.0.
   */
  state?: string;
  /**
   * The device wall clock in milliseconds (`seams.now()`) at the write of the note, so the next
   * start can say how long ago the session was last alive (`ago` of the late `session.end`).
   * Absent in a note of an install before this field.
   *
   * @example
   * const trail: Trail = { id: "s-91c2", background: false, error: false, kept: true, at: 1_765_620_000_000 };
   */
  at?: number;
};

/**
 * Whether a stored value is a finite number `>= 0`.
 *
 * @param value - The stored value.
 * @returns True for a finite number `>= 0`.
 */
function isNonNegativeNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

/**
 * Reads the trail a previous start left, or `undefined` when there is none or it is unreadable.
 * `seconds` is read when it is a finite number `>= 0`, `screen` when it is a non-empty string,
 * `state` when it is a state text (`isStateText`), `at` when it is a finite number `>= 0`: a
 * damaged note or one written by hand is not trusted.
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
  if (isNonNegativeNumber(seconds)) trail.seconds = seconds;
  if (typeof screen === "string" && screen !== "") trail.screen = screen;

  // The state of the last background, of a note of contract 0.12.0 or later.
  if (isStateText(stored.state)) trail.state = stored.state;

  // The time of the write: a finite number `>= 0`, as the time of a queued packet is.
  const { at } = stored;
  if (isNonNegativeNumber(at)) trail.at = at;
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
