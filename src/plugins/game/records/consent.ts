/**
 * @file game plugin — the player's analytics switch, read from the save at `schema.consent`
 * (D13): off sends nothing and empties the buffer and the queue; on again uses the stored player id.
 */
import { modelPlugin } from "@moku-labs/game";
import { clearGpuNote } from "../gpu";
import type { Kit } from "../kit";
import { setConsent, setOn } from "../state";
import { isObject } from "../store";
import { clearTrail } from "../trail";
import type { GameContext, Scope } from "../types";

/**
 * The value at a path of a plain object, or `undefined` where the path leaves it.
 *
 * @param root - The object.
 * @param path - The keys, outermost first.
 * @returns The value.
 */
export function valueAt(root: unknown, path: readonly string[]): unknown {
  let value = root;
  for (const key of path) {
    if (!isObject(value) || !Object.hasOwn(value, key)) return undefined;
    value = value[key];
  }
  return value;
}

/**
 * Reads the committed player of the save.
 */
export type PlayerReader = () => unknown;

/**
 * The model API of the host.
 *
 * @param host - The plugin context.
 * @returns The API of `modelPlugin`.
 */
function modelOf(host: GameContext) {
  return host.require(modelPlugin);
}

/**
 * Builds the reader of the committed player of the save through `modelPlugin`. The model is
 * resolved on the first read, not on every event, and not at build time, before the host has
 * started; without a context the reader answers `undefined`.
 *
 * @param scope - The module scope.
 * @returns The reader.
 */
export function createPlayerReader(scope: Scope): PlayerReader {
  let model: ReturnType<typeof modelOf> | undefined;
  return () => {
    const { host } = scope;
    if (host !== undefined) model ??= modelOf(host);
    const snapshot: unknown = model?.store.snapshot();
    return isObject(snapshot) ? snapshot.player : undefined;
  };
}

/**
 * The switch in a player save that was read already. A schema without `consent` counts as on, and
 * so does any value at the path but `false`: the game decides when to ask, the plugin only obeys a
 * "no".
 *
 * @param scope - The module scope.
 * @param player - The committed player of the save, from a `PlayerReader`.
 * @returns Whether the player lets analytics collect.
 */
export function consentOf(scope: Scope, player: unknown): boolean {
  const path = scope.config.schema.consent;
  return path === undefined || valueAt(player, path) !== false;
}

/**
 * Reads the switch from the committed save, which is read only when the schema has a `consent`
 * path; see `consentOf` for the rule.
 *
 * @param scope - The module scope.
 * @param readPlayer - The reader of the committed player.
 * @returns Whether the player lets analytics collect.
 */
export function readConsent(scope: Scope, readPlayer: PlayerReader): boolean {
  return scope.config.schema.consent === undefined || consentOf(scope, readPlayer());
}

/**
 * Switches the collector on or off at once. Off empties the buffer and the queue, removes the trail
 * and the note of a lost GPU and ends the session without a record, keeping the stored player id; on starts a new session,
 * which asks `identity` for the id.
 *
 * @param scope - The module scope.
 * @param kit - The modules.
 * @param on - The new value of the switch.
 */
export function applyConsent(scope: Scope, kit: Kit, on: boolean): void {
  const { state } = scope;
  if (state.core.consent === on) return;
  setConsent(state, on);
  if (on) {
    kit.sessions.begin();
    return;
  }
  kit.records.clear();
  kit.transport.clear();
  clearTrail(scope);
  clearGpuNote(scope);
  kit.sessions.discard();
  setOn(state, false);
}
