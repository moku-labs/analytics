/**
 * @file The grouping of errors (contract 03 "Issues"): by error type and the top frames of our code
 * when mapped, by type and message when not; and how many raw fingerprints one hourly run resolves.
 */
import type { SourceFrame } from "../sourcemaps/api";

/**
 * Subrequests one invocation may make on the Cloudflare Free plan.
 *
 * @example
 * const left = subrequests - 2 - 2 * games; // 2 queries of the shared database, 2 per game
 */
export const subrequests = 50;

/**
 * Frames of the stack a fingerprint and a grouping key take.
 *
 * @example
 * const top = frames.slice(0, topFrames);
 */
export const topFrames = 3;

/**
 * Players an issue counts at most; at the cap `playersCapped` is `true` (spec 04).
 *
 * @example
 * const capped = players >= issuePlayersCap;
 */
export const issuePlayersCap = 1000;

/**
 * The grouping key of an error: its type and top mapped frames, or its type and message when no
 * frame is mapped.
 *
 * @param _type - The error type.
 * @param _message - The message.
 * @param _frames - The top frames after the map; empty when unmapped.
 * @throws {Error} Always, until build stage 5.
 * @example
 * groupingKey("TypeError", "x is undefined", []); // the same key for every unmapped build
 */
export function groupingKey(
  _type: string,
  _message: string,
  _frames: readonly SourceFrame[]
): Promise<string> {
  throw new Error("not implemented");
}

/**
 * Raw fingerprints one hourly run may resolve: `floor((subrequests - 2 - 2 * games) / 6)`, at
 * least 0.
 *
 * @param _games - The configured games.
 * @throws {Error} Always, until build stage 5.
 * @example
 * resolveLimit(3); // 7: floor((50 - 2 - 6) / 6)
 */
export function resolveLimit(_games: number): number {
  throw new Error("not implemented");
}
