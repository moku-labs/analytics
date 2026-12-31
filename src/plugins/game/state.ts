/**
 * @file game plugin — the state factory and the writes of the root's `core` slice that module folders
 * make: the collector off, no session, empty buffers, the default `control` of contract 02 and a
 * closed network, one slice per owner. The loss counts live here too: `drop` counts a loss under
 * its reason, `unreportedOf`, `markReported` and `carry` keep what a packet has not reported yet.
 * This file imports no module folder, so any module may call `setOn`, `drop` and `setConsent`
 * without an import cycle.
 */
import type { Control, LossCounts, LossReason } from "../../protocol";
import { lossReasons } from "../../protocol/losses";
import type { State } from "./types";

/**
 * The `control` a phone uses before the server said anything: collect everything, no sampling.
 *
 * @returns The default control.
 * @example
 * defaultControl().collect; // true
 */
export function defaultControl(): Control {
  // `only` is `null` on the wire (contract 02): every name and family is taken.
  // oxlint-disable-next-line unicorn/no-null -- the protocol type `Control.only` is `string[] | null`
  return { collect: true, sample: 1, only: null, off: [], quietHours: 0 };
}

/**
 * Creates the empty state of one app, one slice per owner. The collector stays off until the save
 * is loaded and the consent is read.
 *
 * @returns The empty state.
 * @example
 * const state = createState();
 * state.core.on; // false: nothing is collected until a session begins
 * state.transport.queue; // []
 */
export function createState(): State {
  return {
    core: {
      on: false,
      started: false,
      consent: false,
      screen: "",
      disposers: [],
      dropped: 0,
      lost: {}
    },
    identity: { player: undefined },
    guard: { failures: 0, warned: new Set(), own: new WeakSet() },
    records: { buffer: [], watched: new Map(), unknownLogs: { session: "", counts: new Map() } },
    sessions: {
      session: undefined,
      backgroundAt: undefined,
      backgroundNow: undefined,
      backgroundState: undefined,
      launchedAway: false
    },
    errors: {
      session: "",
      errors: new Map(),
      lastError: "",
      contextOff: false,
      gpu: { open: false, before: false, reloaded: false, lossId: undefined, pending: undefined }
    },
    perf: { perf: { frames: 0, slow: 0, seconds: 0, screens: new Map(), current: undefined } },
    transport: {
      control: defaultControl(),
      from: undefined,
      queue: [],
      network: {
        open: false,
        held: false,
        quietUntil: 0,
        pause: { length: 0, left: 0 },
        last: { day: "", sent: 0 }
      },
      sending: false,
      reported: 0,
      reportedBy: {},
      carried: {},
      savedLosses: ""
    },
    clock: { clock: undefined, timeAsked: false },
    forget: { forget: undefined, forgetHeld: false }
  };
}

/**
 * Switches the collector on or off: the write of `core.on` a module folder makes (a session begins
 * or is wiped, the server says `collect: false`).
 *
 * @param state - The plugin state.
 * @param on - Whether the collector is on.
 * @example
 * const state = createState();
 * setOn(state, true);
 * state.core.on; // true: records are taken from now
 */
export function setOn(state: State, on: boolean): void {
  state.core.on = on;
}

/**
 * Counts `count` losses under `reason`, in the total `core.dropped` and in the split `core.lost`:
 * the one writer of both, so the values of `core.lost` always add up to `core.dropped`. A count
 * that is not a whole number above zero changes nothing and makes no key. It never touches storage.
 *
 * @param state - The plugin state.
 * @param reason - Why they were lost.
 * @param count - How many were lost, in the unit of the reason.
 * @example
 * const state = createState();
 * drop(state, "records.buffer", 3);
 * drop(state, "fields.removed", 0); // nothing: no key at 0
 * state.core.dropped; // 3
 * state.core.lost; // { "records.buffer": 3 }: the next packet reports them
 */
export function drop(state: State, reason: LossReason, count: number): void {
  if (!Number.isInteger(count) || count < 1) return;
  state.core.dropped += count;
  state.core.lost[reason] = (state.core.lost[reason] ?? 0) + count;
}

/**
 * The counts not yet in a packet, by reason: this start's losses less what a packet already
 * reported, plus what an earlier start left unreported. Keys in the order of `lossReasons`, none
 * at 0.
 *
 * @param state - The plugin state.
 * @returns The unreported counts.
 * @example
 * const state = createState();
 * drop(state, "records.off", 2);
 * carry(state, { "records.buffer": 4 });
 * unreportedOf(state); // { "records.buffer": 4, "records.off": 2 }
 */
export function unreportedOf(state: State): LossCounts {
  const { lost } = state.core;
  const { reportedBy, carried } = state.transport;
  const counts: LossCounts = {};
  for (const reason of lossReasons) {
    const count = (lost[reason] ?? 0) - (reportedBy[reason] ?? 0) + (carried[reason] ?? 0);
    if (count > 0) counts[reason] = count;
  }
  return counts;
}

/**
 * Marks every count reported: a packet carries them, or the player's will cleared them. The
 * carried counts of an earlier start are reported with them.
 *
 * @param state - The plugin state.
 * @example
 * const state = createState();
 * drop(state, "records.off", 2);
 * markReported(state);
 * unreportedOf(state); // {}
 * state.core.dropped; // 2: status() still shows the losses of this start
 */
export function markReported(state: State): void {
  state.transport.reported = state.core.dropped;
  state.transport.reportedBy = { ...state.core.lost };
  state.transport.carried = {};
}

/**
 * Takes the counts an earlier start left under the key `losses`: they are not reported yet, and
 * they are not losses of this start, so `core.dropped` and `core.lost` do not move.
 *
 * @param state - The plugin state.
 * @param counts - The counts read from storage, already checked.
 * @example
 * const state = createState();
 * carry(state, { "records.buffer": 4 });
 * state.core.dropped; // 0
 * unreportedOf(state); // { "records.buffer": 4 }
 */
export function carry(state: State, counts: LossCounts): void {
  state.transport.carried = { ...counts };
}

/**
 * Sets the player's analytics switch as read from the save: the write of `core.consent` a module
 * folder makes.
 *
 * @param state - The plugin state.
 * @param consent - The switch.
 * @example
 * const state = createState();
 * setConsent(state, true);
 * state.core.consent; // true: the player allows collecting
 */
export function setConsent(state: State, consent: boolean): void {
  state.core.consent = consent;
}
