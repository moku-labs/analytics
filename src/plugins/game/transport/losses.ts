/**
 * @file game plugin — the loss counts no packet has reported yet, kept on the phone under the key
 * `losses` so a start after an app kill still reports them. The key holds counts under the ten
 * fixed reasons and nothing else: no player id, no session, no name, no time. It is read once a
 * start and taken out of storage at that read, written only at a pack and after a refused packet
 * when the counts changed, and emptied by the player's will. A storage that throws, is full or
 * answers garbage loses counts and nothing else: nothing here throws or waits.
 */
import type { LossCounts } from "../../../protocol";
import { limits } from "../../../protocol";
import { lossReasons } from "../../../protocol/losses";
import { carry, markReported, unreportedOf } from "../state";
import { isObject, removeKey, writeKey } from "../store";
import type { Scope } from "../types";

/** The key of the counts. */
const lossesKey = "losses";

/**
 * The stored value of the key, parsed, or `undefined` when nothing is stored. A storage that
 * throws reads as nothing stored; a text that is not JSON reads as `null`, a value to take out.
 *
 * @param scope - The module scope.
 * @returns The stored value, or `undefined`.
 */
function storedValue(scope: Scope): unknown {
  let text: string | null;
  try {
    text = scope.seams.storage.get(lossesKey);
  } catch {
    return undefined;
  }
  if (typeof text !== "string") return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    // oxlint-disable-next-line unicorn/no-null -- a damaged value: present, and not counts
    return null;
  }
}

/**
 * The counts of a stored value: each of the ten reasons whose value is a whole number from 1, cut
 * down to `limits.lossCount`. Any other key, `other` included, and any other value is left out.
 *
 * @param value - The parsed stored value.
 * @returns The counts that can be trusted.
 */
function storedCounts(value: unknown): LossCounts {
  const counts: LossCounts = {};
  if (!isObject(value)) return counts;
  for (const reason of lossReasons) {
    const count = Object.hasOwn(value, reason) ? value[reason] : undefined;
    if (typeof count === "number" && Number.isInteger(count) && count >= 1) {
      counts[reason] = Math.min(count, limits.lossCount);
    }
  }
  return counts;
}

/**
 * Takes the key out of storage: a removal, and when the storage refuses it a write of `{}`, which
 * reads as no counts. The only way the key is emptied.
 *
 * @param scope - The module scope.
 * @returns Whether one of the two worked.
 */
function erase(scope: Scope): boolean {
  return removeKey(scope, lossesKey) || writeKey(scope, lossesKey, {});
}

/**
 * Reads what an earlier start counted and did not report, and carries it into this start. The key
 * is taken out of storage first, whatever it held, so no later start reads the same counts; a
 * storage that will not let the key go gives its counts to nobody. A second load of one start, with
 * counts already carried, does nothing. It does not depend on consent.
 *
 * @param scope - The module scope.
 * @example
 * // moku.analytics.losses holds {"records.unknown":2} from a start the system killed.
 * loadLosses(scope);
 * unreportedOf(scope.state); // { "records.unknown": 2 }: the next packet reports them
 * // and the key is gone from storage
 */
export function loadLosses(scope: Scope): void {
  const { state } = scope;
  if (Object.keys(state.transport.carried).length > 0) return;
  const value = storedValue(scope);
  if (value === undefined) return;
  const kept = storedCounts(value);
  if (erase(scope) && Object.keys(kept).length > 0) carry(state, kept);
}

/**
 * Writes the unreported counts under `losses` when they differ from what the key holds, and takes
 * the key out when none is left. Nothing while the player's switch is off. A failed write is one
 * `failures.storage` and leaves the saved text as it was, so the next checkpoint tries again; it
 * starts no second write.
 *
 * @param scope - The module scope.
 * @example
 * // `pack` with an empty buffer, after two names the schema does not know:
 * saveLosses(scope); // moku.analytics.losses = {"records.unknown":2}
 * saveLosses(scope); // the same counts: no storage call
 */
export function saveLosses(scope: Scope): void {
  const { state } = scope;
  if (!state.core.consent) return;
  const counts = unreportedOf(state);
  const text = Object.keys(counts).length === 0 ? "" : JSON.stringify(counts);
  if (text === state.transport.savedLosses) return;
  const isSaved = text === "" ? erase(scope) : writeKey(scope, lossesKey, counts);
  if (isSaved) state.transport.savedLosses = text;
}

/**
 * Marks every count reported and empties the key: consent went off, or the player asked to be
 * forgotten. No count made before is sent afterwards; `status().dropped` does not go down.
 *
 * @param scope - The module scope.
 * @example
 * // The player switched analytics off in the settings.
 * clearLosses(scope);
 * unreportedOf(scope.state); // {}, and moku.analytics.losses is gone
 */
export function clearLosses(scope: Scope): void {
  markReported(scope.state);
  if (erase(scope)) scope.state.transport.savedLosses = "";
}
