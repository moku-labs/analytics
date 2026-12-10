/**
 * @file game plugin — the note of a lost GPU under `moku.analytics.gpu`: written synchronously at
 * the loss (the lifecycle push of `"device-lost"` with collection on), so a game the player
 * closes while it stays paused leaves it. It is kept until the loss is recorded: removed at the
 * restore, or by the start that writes the late record (`errors/gpu.ts`); a start that writes none
 * marks it with the engine's word of a reload and keeps it. One note at a time, two fields, the key
 * of the loss at most 64 characters: it never grows. The consent switch going off and the deletion
 * of the player's data remove it.
 */
import { isObject, readKey, removeKey, writeKey } from "./store";
import type { Scope } from "./types";

/** The most characters of a loss key that is kept; the engine's `"<wall ms>-<n>"` has about 16. */
const lossKeyLength = 64;

/**
 * The stored note of a lost GPU that has not been recorded yet.
 *
 * @example
 * const note: GpuNote = { reloaded: false, lossId: "1796884910031-1" };
 */
export type GpuNote = {
  /** A start after the loss saw the engine's `renderer:gpu-lost-before` with `reloaded: true`. */
  reloaded: boolean;
  /**
   * The engine's key of the loss (`lossId`, `@moku-labs/game` 0.15.259 and later), or `undefined`
   * from an engine that gives none: the field is then not stored.
   */
  lossId: string | undefined;
};

/**
 * The key of a loss as it may be kept and compared: a string of 1 to 64 characters.
 *
 * @param value - What the engine's log entry or the stored note holds as `lossId`.
 * @returns The key, or `undefined` for anything else.
 * @example
 * lossKeyOf("1796884910031-1"); // "1796884910031-1"
 * lossKeyOf(17); // undefined
 */
export function lossKeyOf(value: unknown): string | undefined {
  const isKey = typeof value === "string" && value.length > 0 && value.length <= lossKeyLength;
  return isKey ? value : undefined;
}

/**
 * Reads the note a previous run left, or `undefined` when there is none, it is unreadable, or it is
 * not the note: an object with a boolean `reloaded` and, when it has a `lossId`, a key of a loss.
 *
 * @param scope - The module scope.
 * @returns The note, or `undefined`.
 */
export function readGpuNote(scope: Scope): GpuNote | undefined {
  const stored = readKey(scope, "gpu");
  if (!isObject(stored) || typeof stored.reloaded !== "boolean") return undefined;

  // A note of an older engine or of 0.0.7 has no key; a key of another shape is damage.
  const lossId = lossKeyOf(stored.lossId);
  if (stored.lossId !== undefined && lossId === undefined) return undefined;
  return { reloaded: stored.reloaded, lossId };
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
