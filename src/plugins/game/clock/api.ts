/**
 * @file game plugin — `clock`: the verified server time. A sample comes with every ingest answer, or
 * from one `GET {endpoint}/v1/time/{project}?nonce=…` after the first `flow:rest` when no packet was
 * sent. Emits `analytics:time` on every verified sample and every change of source; the player's
 * analytics switch does not turn it off (§17).
 */
import type { SignedTime } from "../../../protocol";
import { emitTime } from "../emit";
import { blown, type GuardApi } from "../guard/api";
import { post, timeUrl } from "../transport/send";
import type { ClockSource, ClockState, GameHooks, Scope } from "../types";
import { readTime, verifyTime } from "./verify";

/**
 * The clock module.
 */
export type ClockApi = {
  /** Checks the signed time of an ingest answer and, when it holds, takes it as the sample. */
  sample(time: SignedTime, nonce: string): void;
  /**
   * Asks the time endpoint once, after the first `flow:rest`, when no packet is on its way and no
   * sample came yet.
   */
  ask(): void;
  /** The game time: `serverNow + (ticks - atTicks)` with a sample, else the device clock. */
  now(): number;
  /** Where the game time comes from now. */
  source(): ClockSource;
  /**
   * Background: a server sample becomes `"counter"`. Resume: a sample whose tick counter went back
   * is dropped and the source is `"device"`. Each change of source is emitted.
   */
  changed: GameHooks["lifecycle:changed"];
};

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
    const sample = state.clock;
    if (sample === undefined || elapsed(sample) >= 0) return sample;
    state.clock = undefined;
    emitTime(scope, { now: seams.now(), source: "device" });
    return undefined;
  };

  const now = () => {
    const sample = live();
    return sample === undefined ? seams.now() : sample.serverNow + elapsed(sample);
  };

  const take = (time: SignedTime, taken: number) => {
    state.clock = { source: "server", serverNow: time.now, atTicks: taken };
    emitTime(scope, { now: now(), source: "server" });
  };

  const check = guard.wrap("clock", async (time: SignedTime, nonce: string) => {
    const taken = seams.ticks();
    if (!Number.isFinite(taken)) return;
    const genuine = await verifyTime(scope, time, nonce);
    if (genuine && state.started && !blown(state)) take(time, taken);
  });

  const sample = (time: SignedTime, nonce: string) => {
    void check(time, nonce);
  };

  const ask = guard.wrap("clock", () => {
    if (!state.network.open || state.timeAsked || state.sending || state.clock !== undefined)
      return;
    state.timeAsked = true;
    const nonce = seams
      .random()
      .replaceAll(/[^\w-]/g, "")
      .slice(0, 64);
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
    state.clock = { ...current, source: "counter" };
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
