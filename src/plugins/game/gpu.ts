/**
 * @file game plugin — the note of a lost GPU under `moku.analytics.gpu`: written synchronously at
 * the loss (the lifecycle push of `"device-lost"` with collection on), so a game the player
 * closes while it stays paused leaves it. It is kept until the loss is recorded: removed at the
 * restore, or by the start that writes the late record (`errors/gpu.ts`); a start that writes none
 * marks it with the engine's word of a reload and keeps it. One note at a time, one field: it never
 * grows. The consent switch going off and the deletion of the player's data remove it.
 */
import { isObject, readKey, removeKey, writeKey } from "./store";
import type { Scope } from "./types";

/**
 * The stored note of a lost GPU that has not been recorded yet.
 */
export type GpuNote = {
  /** A start after the loss saw the engine's `renderer:gpu-lost-before` with `reloaded: true`. */
  reloaded: boolean;
};

/**
 * Reads the note a previous run left, or `undefined` when there is none, it is unreadable, or it is
 * not the note: an object with a boolean `reloaded`.
 *
 * @param scope - The module scope.
 * @returns The note, or `undefined`.
 */
export function readGpuNote(scope: Scope): GpuNote | undefined {
  const stored = readKey(scope, "gpu");
  return isObject(stored) && typeof stored.reloaded === "boolean"
    ? { reloaded: stored.reloaded }
    : undefined;
}

/**
 * Writes the note of a loss; a storage failure only loses it.
 *
 * @param scope - The module scope.
 * @param note - The note to store.
 */
export function writeGpuNote(scope: Scope, note: GpuNote): void {
  writeKey(scope, "gpu", note);
}

/**
 * Removes the note: the loss ended, was recorded, or may not be kept.
 *
 * @param scope - The module scope.
 */
export function clearGpuNote(scope: Scope): void {
  removeKey(scope, "gpu");
}
