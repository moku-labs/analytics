/**
 * @file game plugin — `clock`: the verified server time. A sample comes with every ingest answer, or
 * from one `GET {endpoint}/v1/time/{project}?nonce=…` after the first `flow:rest` when no packet was
 * sent. Emits `analytics:time` on every verified sample and every change of source; the player's
 * analytics switch does not turn it off (§17).
 */
import type { SignedTime } from "../../../protocol";
import type { ClockSource, GameContext } from "../types";

/**
 * The clock module.
 */
export type ClockApi = {
  /** Checks the signed time of an ingest answer and, when it holds, takes it as the sample. */
  sample(time: SignedTime, nonce: string): void;
  /** Asks the time endpoint once, after the first `flow:rest`, when no packet was sent at the start. */
  ask(): void;
  /** The game time: `serverNow + (ticks - atTicks)` with a sample, else the device clock. */
  now(): number;
  /** Where the game time comes from now. */
  source(): ClockSource;
};

/**
 * Builds the clock module.
 *
 * @param _ctx - The plugin context.
 * @throws {Error} Always, until build stage 7.
 */
export function createClockApi(_ctx: GameContext): ClockApi {
  throw new Error("not implemented");
}
