/**
 * @file game plugin — the player's analytics switch, read from the save at `schema.consent`
 * (D13): off sends nothing and empties the buffer and the queue; on again uses the stored player id.
 */
import type { GameContext } from "../types";

/**
 * Reads the switch from the committed save through `modelPlugin`. A schema without `consent`
 * counts as on.
 *
 * @param _ctx - The plugin context.
 * @throws {Error} Always, until build stage 3.
 */
export function readConsent(_ctx: GameContext): boolean {
  throw new Error("not implemented");
}

/**
 * Switches the collector on or off at once. Off empties the buffer and the queue and keeps the
 * stored player id; on asks `identity` for the id before the new session starts.
 *
 * @param _ctx - The plugin context.
 * @param _on - The new value of the switch.
 * @throws {Error} Always, until build stage 3.
 */
export function applyConsent(_ctx: GameContext, _on: boolean): void {
  throw new Error("not implemented");
}
