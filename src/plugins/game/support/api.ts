/**
 * @file game plugin — `support`: the `mailto:` link with the technical block of §11 and the player
 * id (spec 04). The contract is on `SupportApi` in `types.ts`.
 */
import type { GameContext, SupportApi } from "../types";

/**
 * Builds `app.analytics.support`.
 *
 * @param _ctx - The plugin context.
 * @throws {Error} Always, until build stage 3.
 */
export function createSupportApi(_ctx: GameContext): SupportApi {
  throw new Error("not implemented");
}
