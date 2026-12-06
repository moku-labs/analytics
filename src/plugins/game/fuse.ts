/**
 * @file game plugin — the fuse of the session: the check that three caught failures blew it, and
 * the switching off of the collector with its disposers. Shared by `guard`, which blows it, and by
 * the modules that stop work once it is blown.
 */
import { limits } from "../../protocol";
import type { State } from "./types";

/**
 * Whether the fuse of the session is blown.
 *
 * @param state - The plugin state.
 * @returns `true` after three caught failures.
 */
export function blown(state: State): boolean {
  return state.guard.failures >= limits.fuse;
}

/**
 * Switches the collector off and runs every disposer, each on its own.
 *
 * @param state - The plugin state.
 */
export function dispose(state: State): void {
  state.core.on = false;
  const disposers = state.core.disposers.splice(0);
  for (const disposer of disposers) {
    try {
      disposer();
    } catch {
      // A remover that throws leaves its listener; the collector is off and it checks `on`.
    }
  }
}
