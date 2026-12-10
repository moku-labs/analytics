/**
 * @file game plugin — the error handlers of the host's events: `flow:error` and a lost GPU. The
 * renderer pushes the lifecycle reason `"device-lost"` right before it emits `renderer:device-lost`
 * and pops it when it restored, so the plugin reads the loss from `lifecycle:changed` and needs no
 * renderer dependency; `errors/gpu.ts` decides the record.
 */
import type { Kit } from "../kit";
import type { GameHooks, Scope } from "../types";

/**
 * Builds the `flow:error` handler: records `error.flow`, handled, as the flow rolled back; the
 * event gives its context `failed`, `rolledBackTo` and `retry`.
 *
 * @param scope - The module scope.
 * @param kit - The modules.
 * @returns The guarded handler.
 */
export function createFlowErrorHandler(scope: Scope, kit: Kit): GameHooks["flow:error"] {
  return kit.guard.wrap("errors", event => {
    if (scope.state.core.started) kit.errors.record("error.flow", event.error, true, event);
  });
}

/**
 * Builds the handler of a lost GPU: the lifecycle reason `"device-lost"` goes to `kit.gpu`, which
 * stores the note at a push with collection on and records `error.gpu-lost`, handled, at the pop.
 *
 * @param scope - The module scope.
 * @param kit - The modules.
 * @returns The guarded handler.
 */
export function createDeviceLostHandler(scope: Scope, kit: Kit): GameHooks["lifecycle:changed"] {
  return kit.guard.wrap("errors", event => {
    if (scope.state.core.started) kit.gpu.changed(event);
  });
}
