/**
 * @file The fixed bounds of the scheduled runs (`00-numbers.md` N11, N30, N37, N38), each in one
 * named constant so the owner's different answer changes one place. The funnel's window (N34),
 * which the read API reads too, is `funnelDays` of the root `bounds.ts`.
 */

/**
 * Packets one hourly run takes at most, and the packets of one nightly chunk of the distributions
 * and the funnel (N11): half of the 30 s batch limit at the measured local rate.
 *
 * @example
 * const through = Math.min(highest, watermark + runPackets); // 50 000 packets a run
 */
export const runPackets = 50_000;

/**
 * Packets of one chunk of the nightly players-per-cell count (N38): 50 000 took 36.5 s on the
 * local D1, over the 30 s batch.
 *
 * @example
 * const chunks = Math.ceil(packetsOfDay / playersPackets); // 10 000 packets a chunk
 */
export const playersPackets = 10_000;

/**
 * Chunks a nightly players-per-cell count of one day may take at most (N30); past it the day is
 * counted in part and scaled (spec 04).
 *
 * @example
 * const planned = Math.min(fitting, chunksOfDay, maxChunks); // at most 20
 */
export const maxChunks = 20;

/**
 * Chunks the nightly funnel count may take at most (N37).
 *
 * @example
 * const chunks = Math.min(fitting, chunksOfWindow, maxFunnelChunks); // at most 4
 */
export const maxFunnelChunks = 4;

/**
 * The days `player_days` covers a rolling window of active players ending on a day: 7 and 30.
 *
 * @example
 * const from = addDays(day, 1 - rollingDays.month);
 */
export const rollingDays = Object.freeze({ week: 7, month: 30 });

/**
 * Days back for the `players.retention` cells (spec 04).
 *
 * @example
 * retentionDays.map(n => addDays(day, -n));
 */
export const retentionDays: readonly number[] = Object.freeze([1, 3, 7, 14, 30]);
