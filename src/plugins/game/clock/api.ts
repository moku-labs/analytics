/**
 * @file game plugin — `clock`: the verified server time. A sample comes with every ingest answer, or
 * from one `GET {endpoint}/v1/time/{project}?nonce=…` after the first `flow:rest` when no packet was
 * sent. Emits `analytics:time` on every verified sample and every change of source; the player's
 * analytics switch does not turn it off (§17).
 */
import type { SignedTime } from "../../../protocol";
import { emitTime } from "../emit";
import { blown } from "../fuse";
import type { ClockApi, GuardApi } from "../modules";
import type { ClockState, Scope } from "../types";
import { post, timeUrl } from "../wire";
import { readTime, verifyTime } from "./verify";

/** The longest nonce of a time request, in characters. */
const NONCE_MAX_CHARS = 64;

/**
 * Builds the clock module.
 *
 * @param scope - The module scope.
 * @param guard - The guard, for the sample, the request and its callbacks.
 * @returns The clock module.
 */
export function createClockApi(scope: Scope, guard: GuardApi): ClockApi {
  const { state, seams, config } = scope;

  const elapsed = (sample: ClockState) => seams.ticks() - sample.atTicks;

  // A tick counter that went back means the page was reloaded or the counter was reset: the sample
  // no longer says anything, and the device clock is the source again.
  const live = (): ClockState | undefined => {
    const sample = state.clock.clock;
    if (sample === undefined || elapsed(sample) >= 0) return sample;
    state.clock.clock = undefined;
    emitTime(scope, { now: seams.now(), source: "device" });
    return undefined;
  };

  const now = () => {
    const sample = live();
    return sample === undefined ? seams.now() : sample.serverNow + elapsed(sample);
  };

  const take = (time: SignedTime, taken: number) => {
    state.clock.clock = { source: "server", serverNow: time.now, atTicks: taken };
    emitTime(scope, { now: now(), source: "server" });
  };

  const check = guard.wrap("clock", async (time: SignedTime, nonce: string) => {
    const taken = seams.ticks();
    if (!Number.isFinite(taken)) return;
    const genuine = await verifyTime(scope, time, nonce);
    if (genuine && state.core.started && !blown(state)) take(time, taken);
  });

  const sample = (time: SignedTime, nonce: string) => {
    void check(time, nonce);
  };

  // One time request a start, only with a time key to check the answer, on an open network, with
  // no packet on the wire and no sample.
  const cannotAsk = () =>
    config.timeKey === "" ||
    !state.transport.network.open ||
    state.clock.timeAsked ||
    state.transport.sending ||
    state.clock.clock !== undefined;

  const ask = guard.wrap("clock", () => {
    if (cannotAsk()) return;
    state.clock.timeAsked = true;

    // The nonce the signed time must carry: base64url characters of the seam's random text.
    const nonce = seams
      .random()
      .replaceAll(/[^\w-]/g, "")
      .slice(0, NONCE_MAX_CHARS);
    if (nonce === "") return;

    post(scope, guard, {
      method: "GET",
      url: timeUrl(config.endpoint, config.project, nonce),
      done: reply => {
        const time = reply?.status === 200 ? readTime(reply.text) : undefined;
        if (time !== undefined) sample(time, nonce);
      }
    });
  });

  const changed: ClockApi["changed"] = event => {
    if (event.reason !== "background") return;
    const current = live();
    if (event.action !== "push" || current?.source !== "server") return;
    state.clock.clock = { ...current, source: "counter" };
    emitTime(scope, { now: now(), source: "counter" });
  };

  return {
    sample,
    ask: () => {
      ask();
    },
    now,
    source: () => live()?.source ?? "device",
    changed
  };
}
