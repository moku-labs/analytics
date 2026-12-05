/**
 * @file game plugin — the error handlers of the host's events: `flow:error` and
 * `renderer:device-lost`. The renderer's event is typed only for a plugin that depends on the
 * renderer, which this one does not: its handler is registered inside the `ctx.has` branch.
 */
import type { Renderer } from "@moku-labs/game";
import type { GameContext, GameHooks } from "../types";

/**
 * Builds the `flow:error` handler: records `error.flow`.
 *
 * @param _ctx - The plugin context.
 * @throws {Error} Always, until build stage 3.
 */
export function createFlowErrorHandler(_ctx: GameContext): GameHooks["flow:error"] {
  throw new Error("not implemented");
}

/**
 * Builds the `renderer:device-lost` handler: records `error.gpu-lost`.
 *
 * @param _ctx - The plugin context.
 * @throws {Error} Always, until build stage 3.
 */
export function createDeviceLostHandler(
  _ctx: GameContext
): (event: Renderer.Events["renderer:device-lost"]) => void {
  throw new Error("not implemented");
}
