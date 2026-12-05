/**
 * @file game plugin — `identity`: the random player id (spec 04, "Game"). Stored under
 * `moku.analytics.player` as `{ id, month }`, rotated every 13 months, created only while
 * collection is on.
 */
import type { GameContext } from "../types";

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

/**
 * Builds the identity module.
 *
 * @param _ctx - The plugin context.
 * @throws {Error} Always, until build stage 3.
 */
export function createIdentityApi(_ctx: GameContext): IdentityApi {
  throw new Error("not implemented");
}
