/**
 * @file game plugin — `guard`: every function a hook, a listener, a timer or the public API reaches
 * runs inside it. A caught failure is counted, logged once per name, and the third blows the fuse
 * for the session. `guard` itself cannot throw.
 */
import { limits } from "../../../protocol";
import type { Scope, State } from "../types";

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
  /** Runs a read even after the fuse; a throw is counted and gives the fallback. */
  read<Result>(name: string, fn: () => Result, fallback: () => Result): Result;
  /** Counts one caught failure under `name`, as a throw inside `wrap` would. */
  fail(name: string, error: unknown): void;
};

/**
 * Whether the fuse of the session is blown.
 *
 * @param state - The plugin state.
 * @returns `true` after three caught failures.
 */
export function blown(state: State): boolean {
  return state.failures >= limits.fuse;
}

/**
 * Switches the collector off and runs every disposer, each on its own.
 *
 * @param state - The plugin state.
 */
export function dispose(state: State): void {
  state.on = false;
  const disposers = state.disposers.splice(0);
  for (const disposer of disposers) {
    try {
      disposer();
    } catch {
      // A remover that throws leaves its listener; the collector is off and it checks `on`.
    }
  }
}

/**
 * The type and the message of a caught value, for the one log line of a failure.
 *
 * @param error - The caught value.
 * @returns Its type and message.
 */
function describe(error: unknown): { type: string; message: string } {
  if (error instanceof Error) return { type: error.name, message: error.message };
  return { type: typeof error, message: "" };
}

/**
 * Builds the guard module.
 *
 * @param scope - The module scope.
 * @returns The guard.
 */
export function createGuardApi(scope: Scope): GuardApi {
  const { state } = scope;

  const fail = (name: string, error: unknown): void => {
    try {
      state.failures += 1;
      state.dropped += 1;
      if (typeof error === "object" && error !== null) state.own.add(error);
      if (!state.warned.has(name)) {
        state.warned.add(name);
        scope.log?.warn("analytics:failed", { name, ...describe(error) });
      }
      if (blown(state)) dispose(state);
    } catch {
      // The log itself failed: the failure is counted, nothing more can be done.
    }
  };

  const settle = <Result>(name: string, result: Result): Result | undefined => {
    if (!(result instanceof Promise)) return result;
    return result.catch((error: unknown) => {
      fail(name, error);
    }) as Result;
  };

  const wrap =
    <Inputs extends unknown[], Result>(name: string, fn: (...values: Inputs) => Result) =>
    (...values: Inputs): Result | undefined => {
      if (blown(state)) return undefined;
      try {
        return settle(name, fn(...values));
      } catch (error) {
        fail(name, error);
        return undefined;
      }
    };

  const read = <Result>(name: string, fn: () => Result, fallback: () => Result): Result => {
    try {
      return fn();
    } catch (error) {
      fail(name, error);
      return fallback();
    }
  };

  return { wrap, read, fail };
}
