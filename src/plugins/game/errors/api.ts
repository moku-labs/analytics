/**
 * @file game plugin — `errors`: the game's errors as records with type, message, stack and the last
 * 50 records as `trail`. At most 10 distinct errors a session; a repeat only counts. The listeners
 * never call `preventDefault` and never swallow; the plugin's own failures stay with `guard`.
 */
import type { GameContext } from "../types";

/**
 * The record names of the errors module.
 */
export type ErrorName = "error.exception" | "error.rejection" | "error.flow" | "error.gpu-lost";

/**
 * The errors module.
 */
export type ErrorsApi = {
  /**
   * Records one error: keyed by type, message and first stack line; a new key past 10 is counted
   * in `dropped`. Marks the trail and asks for a flush.
   */
  record(name: ErrorName, error: unknown, handled: boolean): void;
  /**
   * Adds the `error` and `unhandledrejection` listeners on `window` when it exists.
   *
   * @returns The remover.
   */
  listen(): () => void;
};

/**
 * Builds the errors module.
 *
 * @param _ctx - The plugin context.
 * @throws {Error} Always, until build stage 3.
 */
export function createErrorsApi(_ctx: GameContext): ErrorsApi {
  throw new Error("not implemented");
}
