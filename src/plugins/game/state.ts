/**
 * @file game plugin — the state factory: the collector off, no session, empty buffers, the
 * default `control` of contract 02 and a closed network.
 */
import type { Control } from "../../protocol";
import type { State } from "./types";

/**
 * The `control` a phone uses before the server said anything: collect everything, no sampling.
 *
 * @returns The default control.
 */
export function defaultControl(): Control {
  // `only` is `null` on the wire (contract 02): every name and family is taken.
  // oxlint-disable-next-line unicorn/no-null -- the protocol type `Control.only` is `string[] | null`
  return { collect: true, sample: 1, only: null, off: [], quietHours: 0 };
}

/**
 * Creates the empty state of one app. The collector stays off until the save is loaded and the
 * consent is read.
 *
 * @returns The empty state.
 */
export function createState(): State {
  return {
    on: false,
    started: false,
    consent: false,
    player: undefined,
    failures: 0,
    dropped: 0,
    reported: 0,
    session: undefined,
    buffer: [],
    errors: new Map(),
    lastError: "",
    perf: { frames: 0, slow: 0, seconds: 0, screens: new Map(), current: undefined },
    screen: "",
    backgroundAt: undefined,
    trailAt: 0,
    watched: new Map(),
    control: defaultControl(),
    queue: [],
    network: {
      open: false,
      held: false,
      quietUntil: 0,
      pause: { length: 0, left: 0 },
      last: { day: "", sent: 0 }
    },
    sending: false,
    forget: undefined,
    forgetHeld: false,
    clock: undefined,
    timeAsked: false,
    warned: new Set(),
    own: new WeakSet(),
    disposers: []
  };
}
