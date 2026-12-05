/**
 * @file game plugin — `guard`: every function a hook, a listener, a timer or the public API reaches
 * runs inside it. A caught failure is counted, logged once per name, and the third blows the fuse
 * for the session. `guard` itself cannot throw.
 */
import type { GameContext } from "../types";

/**
 * The guard module.
 */
export type GuardApi = {
  /**
   * Wraps `fn` in `try`/`catch`: a caught error adds one to `failures` and `dropped`, is logged
   * once per `name` with `ctx.log.warn` (type and message only), and at 3 switches the collector
   * off and runs the disposers. A promise `fn` returns gets the same `catch`. After the fuse the
   * wrapped function returns `undefined` at once.
   */
  wrap<Inputs extends unknown[], Result>(
    name: string,
    fn: (...values: Inputs) => Result
  ): (...values: Inputs) => Result | undefined;
  /** Counts one caught failure under `name`, as a throw inside `wrap` would. */
  fail(name: string, error: unknown): void;
};

/**
 * Builds the guard module.
 *
 * @param _ctx - The plugin context.
 * @throws {Error} Always, until build stage 3.
 */
export function createGuardApi(_ctx: GameContext): GuardApi {
  throw new Error("not implemented");
}
