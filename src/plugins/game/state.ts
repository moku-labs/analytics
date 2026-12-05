/**
 * @file game plugin — the state factory: the collector off, no session, empty buffers, the
 * default `control` of contract 02.
 */
import type { State } from "./types";

/**
 * Creates the empty state of one app. The collector stays off until `onStart` reads the config,
 * the consent and the stored `control`.
 *
 * @returns The empty state.
 */
export function createState(): State {
  return {
    on: false,
    failures: 0,
    dropped: 0,
    session: undefined,
    buffer: [],
    errors: new Map(),
    perf: { frames: 0, slow: 0, seconds: 0, screens: new Map() },
    // `only` is `null` on the wire (contract 02): every name and family is taken.
    // oxlint-disable-next-line unicorn/no-null -- the protocol type `Control.only` is `string[] | null`
    control: { collect: true, sample: 1, only: null, off: [], quietHours: 0 },
    sending: false,
    clock: undefined,
    disposers: []
  };
}
