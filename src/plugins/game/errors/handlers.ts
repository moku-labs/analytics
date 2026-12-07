/**
 * @file game plugin — the error handlers of the host's events: `flow:error` and a lost GPU. The
 * renderer pushes the lifecycle reason `"device-lost"` right before it emits `renderer:device-lost`,
 * so the plugin reads the loss from `lifecycle:changed` and needs no renderer dependency.
 */
import type { Kit } from "../kit";
import type { GameHooks, Scope } from "../types";

/** The message of `error.gpu-lost`: the engine reports the loss, not a thrown value. */
const deviceLost = { name: "DeviceLost", message: "The GPU device was lost.", stack: "" };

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
 * Builds the handler of a lost GPU: the lifecycle reason `"device-lost"` pushed records
 * `error.gpu-lost`.
 *
 * @param scope - The module scope.
 * @param kit - The modules.
 * @returns The guarded handler.
 */
export function createDeviceLostHandler(scope: Scope, kit: Kit): GameHooks["lifecycle:changed"] {
  return kit.guard.wrap("errors", event => {
    const isLost = event.reason === "device-lost" && event.action === "push";
    if (!scope.state.core.started || !isLost) return;
    kit.errors.record("error.gpu-lost", deviceLost, false);
  });
}
