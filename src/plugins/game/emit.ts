/**
 * @file game plugin — the three events of the plugin, emitted through the host context. A scope with no
 * host (`onStop`) emits nothing. No listener has to exist or answer, and a listener of the game that
 * throws never reaches the plugin: the event is a notification, not a call.
 */
import type { ForgottenEvent, ReceiptEvent, Scope, TimeEvent } from "./types";

/**
 * Emits `analytics:time`.
 *
 * @param scope - The module scope.
 * @param event - The game time and where it comes from.
 */
export function emitTime(scope: Scope, event: TimeEvent): void {
  try {
    scope.host?.emit("analytics:time", event);
  } catch {
    // A listener of the game failed: its error is the game's, the plugin goes on.
  }
}

/**
 * Emits `analytics:receipt`.
 *
 * @param scope - The module scope.
 * @param event - The purchase id of the call and the verdict.
 */
export function emitReceipt(scope: Scope, event: ReceiptEvent): void {
  try {
    scope.host?.emit("analytics:receipt", event);
  } catch {
    // A listener of the game failed: its error is the game's, the plugin goes on.
  }
}

/**
 * Emits `analytics:forgotten`.
 *
 * @param scope - The module scope.
 * @param event - How the request ended; the id only with `"refused"`.
 */
export function emitForgotten(scope: Scope, event: ForgottenEvent): void {
  try {
    scope.host?.emit("analytics:forgotten", event);
  } catch {
    // A listener of the game failed: its error is the game's, the plugin goes on.
  }
}
