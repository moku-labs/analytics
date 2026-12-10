/**
 * @file game plugin — the note of a lost GPU under `moku.analytics.gpu`: written synchronously at
 * the loss (the lifecycle push of `"device-lost"`), so a game the player closes while it stays
 * paused leaves it, and removed at the restore or read once by the next start (`errors/gpu.ts`).
 * One note at a time, two fields: it never grows. The consent switch going off and the deletion of
 * the player's data remove it with the session note.
 */
import { isObject, readKey, removeKey, writeKey } from "./store";
import type { Scope } from "./types";
import { maxTextChars } from "./wire";

/**
 * The stored note of a lost GPU that has not ended yet.
 *
 * @example
 * const note: GpuNote = { session: "s-91c2", at: 1_796_472_000_000 };
 */
export type GpuNote = {
  /** The id of the session the loss happened in, `""` when none was open. */
  session: string;
  /** The device time of the loss, in milliseconds. */
  at: number;
};

/**
 * Reads the note a previous run left, or `undefined` when there is none, it is unreadable, or its
 * fields are not the note's: a string `session` of at most 64 characters and a finite `at`.
 *
 * @param scope - The module scope.
 * @returns The note, or `undefined`.
 */
export function readGpuNote(scope: Scope): GpuNote | undefined {
  const stored = readKey(scope, "gpu");
  if (!isObject(stored)) return undefined;
  const { session, at } = stored;
  const isSession = typeof session === "string" && session.length <= maxTextChars;
  return isSession && typeof at === "number" && Number.isFinite(at) ? { session, at } : undefined;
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
