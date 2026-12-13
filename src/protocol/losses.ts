/**
 * @file The reasons a game counts a loss under, and the one reader of the `droppedBy` field of a
 * packet (contract 01 as changed by 0.13.0). Internal to the protocol: the two plugins import it by
 * path, the root entry exports the types only.
 */
import { limits } from "./limits";
import { isRecord, safely } from "./read";
import type { LossCounts, LossReason } from "./types";

/**
 * The ten reasons, in the order of contract 01: the order of the keys of a `LossCounts`.
 *
 * @example
 * lossReasons[0]; // "records.buffer"
 * lossReasons.length; // 10
 */
export const lossReasons: readonly LossReason[] = Object.freeze([
  "records.buffer",
  "records.off",
  "records.unknown",
  "fields.removed",
  "errors.limit",
  "records.fit",
  "packets.queue",
  "packets.refused",
  "failures.storage",
  "failures.guard"
] as const);

/**
 * The name the server counts every unknown reason under.
 *
 * @example
 * lossesOf({ "records.shiny": 2 })?.[otherLoss]; // 2
 */
export const otherLoss = "other";

/** The names of `lossReasons`, for the lookup of a name that came from outside. */
const known: ReadonlySet<string> = new Set(lossReasons);

/**
 * Whether a count is a whole number from 1.
 *
 * @param count - The value.
 * @returns Whether it is one.
 */
function isCount(count: unknown): count is number {
  return typeof count === "number" && Number.isInteger(count) && count >= 1;
}

/**
 * The cleaned counts of a plain object, or `undefined` when one entry is no count.
 *
 * @param value - The object.
 * @returns The counts, or `undefined`.
 */
function countsOf(value: Record<string, unknown>): LossCounts | undefined {
  const names = Object.keys(value);
  if (names.length === 0 || names.length > limits.lossKeys) return undefined;

  // A known name keeps its count, cut to the cap; every other name adds to `other`.
  const counts = new Map<string, number>();
  let other = 0;
  for (const name of names) {
    const count = value[name];
    if (!isCount(count)) return undefined;
    const capped = Math.min(count, limits.lossCount);
    if (known.has(name)) counts.set(name, capped);
    else other += capped;
  }

  // The keys in the order of the list, then `other`, itself cut to the cap.
  const result: LossCounts = {};
  for (const reason of lossReasons) {
    const count = counts.get(reason);
    if (count !== undefined) result[reason] = count;
  }
  if (other > 0) result[otherLoss] = Math.min(other, limits.lossCount);
  return result;
}

/**
 * The loss counts of a value from outside, cleaned: a known reason keeps its count, every other
 * name (`other` included) adds to `other`, no name from the value is kept, each count is a whole
 * number from 1 to `limits.lossCount`, and the keys are in the order of `lossReasons`. A field with
 * more than `limits.lossKeys` keys, or with one entry that is not a whole number from 1, is not
 * trusted in part: `undefined`. The result fed back in is the same object. Never throws.
 *
 * @param value - The `droppedBy` of a packet, or anything.
 * @returns The cleaned counts, or `undefined` when the value is not usable.
 * @example
 * lossesOf({ "records.buffer": 3, "records.shiny": 2 }); // { "records.buffer": 3, other: 2 }
 * lossesOf({ "records.buffer": 0 }); // undefined: a count is a whole number from 1
 * lossesOf({ "records.fit": 5e9 }); // { "records.fit": 1_000_000 }: cut down to limits.lossCount
 */
export function lossesOf(value: unknown): LossCounts | undefined {
  return safely(
    () => (isRecord(value) ? countsOf(value) : undefined),
    // oxlint-disable-next-line unicorn/no-useless-undefined -- a field that cannot be read is not used
    () => undefined
  );
}
