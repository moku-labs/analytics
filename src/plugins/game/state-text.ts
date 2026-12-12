/**
 * @file game plugin — the state text of a session: the one place that calls the game's `state`
 * function (`Config.state`, a `StateReader`) over the committed save. Its failure costs the field
 * and nothing else: one plain `try`/`catch`, not `guard`, whose catches count toward the fuse;
 * nothing logged, nothing counted. Shared by `sessions`, which calls it for a start and at a
 * background; not the consent reader of `records/`.
 */
import { modelPlugin } from "@moku-labs/game";
import { isStateText } from "../../protocol";
import { holdsPlayer } from "../../protocol/context";
import type { Scope } from "./types";

/** The rejection handler of a dropped promise: the reason is the game's, so it goes nowhere. */
function ignore(): void {
  // Nothing: attaching it is what marks the rejection as handled.
}

/**
 * Calls the game's state function once over the two committed documents of the save and the game
 * time, and keeps what it returns only when it is a state text (`isStateText`) that does not hold
 * the player id. Without a function, without the host (`onStop`), on a throw anywhere and for any
 * other value: `undefined`, with nothing logged and nothing counted.
 *
 * @param scope - The module scope.
 * @param player - The session's player id, which the text may not hold.
 * @param now - The game time in milliseconds (`ClockApi.now`).
 * @returns The state text, or `undefined`.
 */
export function stateTextOf(scope: Scope, player: string, now: () => number): string | undefined {
  const reader = scope.config.state;
  const { host } = scope;
  if (typeof reader !== "function" || host === undefined) return undefined;

  // The game's code: a throw costs the field only, never the fuse. The promise of an `async`
  // function is dropped, and its rejection is handled here so the page's `unhandledrejection`
  // listener does not record it as the game's own `error.rejection`.
  let value: unknown;
  try {
    const snapshot = host.require(modelPlugin).store.snapshot();
    value = reader(snapshot.player, snapshot.session, now());
    const settle = (value as { then?: unknown } | null | undefined)?.then;
    if (typeof settle === "function") settle.call(value, undefined, ignore);
  } catch {
    return undefined;
  }

  // Only a plain text that does not hold the player id goes out.
  return isStateText(value) && !holdsPlayer(value, player) ? value : undefined;
}
