/**
 * @file game plugin — the hooks and the lifecycle. `start` registers the effect handler, the log
 * sink, the window listeners and the frame callback, and reads the trail, the queue and the stored
 * `control`: all synchronous, no network call, nothing with `project: ""`. `stop` writes the end of
 * the session, packs, clears the trail, makes one last send nobody waits for and runs every disposer.
 *
 * Skeleton: hard rule 1 holds in every build state, so all three do nothing until build stage 3.
 */
import type { GameContext, GameHooks, GameTeardownContext } from "./types";

/**
 * Builds the hooks on the host's events: `flow:edge` (records), `flow:rest` (transport),
 * `flow:error` (errors), `lifecycle:changed` (sessions). Each handler is guarded.
 *
 * @param _ctx - The plugin context.
 * @returns The hook handlers; none in the skeleton.
 */
export function createHooks(_ctx: GameContext): Partial<GameHooks> {
  return {};
}

/**
 * Starts the collector; see the file comment. Never throws.
 *
 * @param _ctx - The plugin context.
 */
export function start(_ctx: GameContext): void {
  // nothing to register until build stage 3
}

/**
 * Stops the collector with the teardown context; see the file comment. Never throws; silent, as the
 * teardown context has no log.
 *
 * @param _ctx - The teardown context.
 */
export function stop(_ctx: GameTeardownContext): void {
  // nothing to remove until build stage 3
}
