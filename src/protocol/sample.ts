/**
 * @file Sampling by player and the crash statuses (spec 04).
 */

/**
 * Whether a player is kept at a sampling of one in `n`: `true` when `n <= 1`; else the first four
 * bytes of `sha256(utf8(player))`, read as a big-endian unsigned integer, are below
 * `Math.floor(2 ** 32 / n)`. The players kept at 1 in 5 are inside those kept at 1 in 2. Never
 * throws.
 *
 * @param _player - The player id.
 * @param _n - Keep one player of `n`.
 * @throws {Error} Always, until build stage 1.
 * @example
 * keptAt("Qm3x0c1bq7yJfT2aV9dKzA", 1); // true
 */
export function keptAt(_player: string, _n: number): boolean {
  throw new Error("not implemented");
}

/**
 * Whether a `session.end` status counts as a crash: `crashed` and `abnormal` (open decision O7 adds
 * or leaves out `unhandled` here, and only here).
 *
 * @param _status - The status of a `session.end` record.
 * @throws {Error} Always, until build stage 1.
 * @example
 * isCrash("abnormal"); // true
 */
export function isCrash(_status: string): boolean {
  throw new Error("not implemented");
}
