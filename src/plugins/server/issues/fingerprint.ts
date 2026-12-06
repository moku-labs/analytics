/**
 * @file The grouping of errors (contract 03 "Issues"): by error type and the top frames of our code
 * when mapped, by type and message when not. How many raw fingerprints one hourly run resolves is
 * `resolveLimit` of the root `bounds.ts`.
 */
import { sha256, utf8 } from "../../../protocol";
import { topFrames } from "../bounds";
import { positionOf } from "../lookup";
import type { SourceFrame } from "../types";

/**
 * The first `topFrames` lines of a stored stack that carry a position: the message line a V8
 * stack starts with is not a frame.
 *
 * @param frames - The raw lines, at most 20 (N7).
 * @returns At most `topFrames` lines.
 * @example
 * topPositions(["TypeError: x is undefined", "    at f (main.js:1:200)"]); // ["    at f (main.js:1:200)"]
 */
export function topPositions(frames: readonly string[]): string[] {
  return frames.filter(frame => positionOf(frame) !== undefined).slice(0, topFrames);
}

/**
 * The grouping key of an error: 32 hex digits of `sha256` over its type and its top mapped frames,
 * or over its type and message when no frame is mapped.
 *
 * @param type - The error type.
 * @param message - The message.
 * @param frames - The top frames after the map; empty when unmapped.
 * @returns The key, the `fingerprint` of `issues`.
 * @example
 * groupingKey("TypeError", "x is undefined", []); // the same key for every unmapped build
 */
export function groupingKey(type: string, message: string, frames: readonly SourceFrame[]): string {
  const parts =
    frames.length > 0
      ? ["mapped", type, ...frames.map(frame => `${frame.file}:${frame.line}`)]
      : ["unmapped", type, message];
  const digest = sha256(utf8(JSON.stringify(parts)));
  return [...digest.subarray(0, 16)].map(byte => byte.toString(16).padStart(2, "0")).join("");
}
