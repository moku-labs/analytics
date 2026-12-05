/**
 * @file game plugin — `sessions`: closes a session the trail left open, starts a session with a
 * random id, the player id and the sampling of `control`, and follows background and resume.
 */
import type { GameContext, GameHooks } from "../types";
import type { EndStatus } from "./status";

/**
 * The sessions module.
 */
export type SessionsApi = {
  /**
   * Starts a session: a trail left open first gets its `session.end`; then a random id, the
   * player id from `identity`, `sample` from `control.sample` and `kept` from `keptAt`. A session
   * left out records and sends nothing but still writes its trail.
   */
  begin(): void;
  /** Ends the open session with `session.end` of this status, `fps` and `screen` from `perf`. */
  end(status: EndStatus): void;
  /** The first `flow:rest`: `session.start` gets `firstScreenMs`. */
  firstScreen(ticks: number): void;
  /**
   * Background → `session.background`, the trail is written and a flush asked; resume within
   * `backgroundSeconds` → `session.resume`, after it the old session ends `exited` and a new one
   * starts.
   */
  changed: GameHooks["lifecycle:changed"];
};

/**
 * Builds the sessions module.
 *
 * @param _ctx - The plugin context.
 * @throws {Error} Always, until build stage 3.
 */
export function createSessionsApi(_ctx: GameContext): SessionsApi {
  throw new Error("not implemented");
}
