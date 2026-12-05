/**
 * @file The grouping of errors (contract 03 "Issues"): by error type and the top frames of our code
 * when mapped, by type and message when not; and how many raw fingerprints one hourly run resolves.
 */
import { sha256, utf8 } from "../../../protocol";
import type { SourceFrame } from "../sourcemaps/api";
import { positionOf } from "../sourcemaps/lookup";

/**
 * Subrequests one invocation may make on the Cloudflare Free plan.
 *
 * @example
 * const left = subrequests - 2 - 2 * games; // 2 queries of the shared database, 2 per game
 */
export const subrequests = 50;

/**
 * Frames of the stack a grouping key takes (N7).
 *
 * @example
 * const top = topPositions(frames); // at most topFrames lines
 */
export const topFrames = 3;

/**
 * Players an issue counts at most (N28); at the cap `playersCapped` is `true`.
 *
 * @example
 * const capped = players >= issuePlayersCap;
 */
export const issuePlayersCap = 1000;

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

/**
 * Raw fingerprints one hourly run may resolve: `floor((subrequests - 2 - 2 * games) / 6)`, at
 * least 0. Six is two ranged reads for each of the top 3 frames.
 *
 * @param games - The configured games.
 * @returns The bound of the run, over all games.
 * @example
 * resolveLimit(3); // 7: floor((50 - 2 - 6) / 6)
 */
export function resolveLimit(games: number): number {
  return Math.max(0, Math.floor((subrequests - 2 - 2 * games) / (2 * topFrames)));
}
