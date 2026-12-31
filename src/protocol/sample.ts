/**
 * @file Sampling by player and the crash statuses (spec 04).
 */
import { sha256, utf8 } from "./sign";

const crashStatuses: ReadonlySet<unknown> = new Set(["crashed"]);

/**
 * Whether a player is kept at a sampling of one in `n`: `true` when `n <= 1`; else the first four
 * bytes of `sha256(utf8(player))`, read as a big-endian unsigned integer, are below
 * `Math.floor(2 ** 32 / n)`. So the players kept at 1 in 5 are inside those kept at 1 in 2.
 * Anything but a number `n` keeps the player.
 *
 * @param player - The player id.
 * @param n - Keep one player of `n`.
 * @returns Whether the player is kept.
 * @example
 * keptAt("AAAAAAAAAAAAAAAAAAAAAA", 1); // true: a sampling of 1 in 1 keeps every player
 * keptAt("AAAAAAAAAAAAAAAAAAAAAA", 2); // false: this player is outside the half that is kept
 */
export function keptAt(player: string, n: number): boolean {
  if (typeof n !== "number" || !(n > 1)) return true;
  const digest = new DataView(sha256(utf8(player)).buffer);
  return digest.getUint32(0) < Math.floor(2 ** 32 / n);
}

/**
 * Whether a `session.end` status counts as a crash: only a session that ended `crashed`. An
 * `abnormal` end, whose cause is not known, is not one. Open decision O7 adds or leaves out
 * `unhandled` here, and only here: the server's crash-free numbers use it too.
 *
 * @param status - The status of a `session.end` record.
 * @returns Whether it is a crash.
 * @example
 * const flags = { crashed: ends.some(end => isCrash(end.a.status)), paid };
 */
export function isCrash(status: string): boolean {
  return crashStatuses.has(status);
}
