/**
 * @file game plugin — the state factory and the writes of the root's `core` slice that module folders
 * make: the collector off, no session, empty buffers, the default `control` of contract 02 and a
 * closed network, one slice per owner. This file imports no module folder, so any module may call
 * `setOn`, `drop` and `setConsent` without an import cycle.
 */
import type { Control } from "../../protocol";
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
    core: { on: false, started: false, consent: false, screen: "", disposers: [], dropped: 0 },
    identity: { player: undefined },
    guard: { failures: 0, warned: new Set(), own: new WeakSet() },
    records: { buffer: [], watched: new Map(), unknownLogs: { session: "", counts: new Map() } },
    sessions: {
      session: undefined,
      backgroundAt: undefined,
      backgroundNow: undefined,
      backgroundState: undefined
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
      reported: 0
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
 * Counts records or packets lost this session: the write of `core.dropped` a module folder makes.
 *
 * @param state - The plugin state.
 * @param count - How many were lost.
 * @example
 * const state = createState();
 * drop(state, 3);
 * state.core.dropped; // 3: the next packet reports them
 */
export function drop(state: State, count: number): void {
  state.core.dropped += count;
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
