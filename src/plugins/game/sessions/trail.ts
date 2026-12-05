/**
 * @file game plugin — the trail of the open session under `moku.analytics.trail`, written
 * synchronously so a session the system kills leaves it: at start, at every background and resume,
 * at an error, at most once every 10 s otherwise.
 */
import type { GameContext } from "../types";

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
};

/**
 * Reads the trail a previous start left, or `undefined` when there is none or it is unreadable.
 *
 * @param _ctx - The plugin context.
 * @throws {Error} Always, until build stage 3.
 */
export function readTrail(_ctx: GameContext): Trail | undefined {
  throw new Error("not implemented");
}

/**
 * Writes the trail of the open session; a storage failure only loses it.
 *
 * @param _ctx - The plugin context.
 * @param _trail - The trail to store.
 * @throws {Error} Always, until build stage 3.
 */
export function writeTrail(_ctx: GameContext, _trail: Trail): void {
  throw new Error("not implemented");
}

/**
 * Removes the trail: the session ended with its end record.
 *
 * @param _ctx - The plugin context.
 * @throws {Error} Always, until build stage 3.
 */
export function clearTrail(_ctx: GameContext): void {
  throw new Error("not implemented");
}
