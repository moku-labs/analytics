/**
 * @file game plugin — `guard`: every function a hook, a listener, a timer or the public API reaches
 * runs inside it. A caught failure is counted, logged once per name, and the third blows the fuse
 * for the session. `guard` itself cannot throw.
 */
import { blown, dispose } from "../fuse";
import type { GuardApi } from "../modules";
import { drop } from "../state";
import type { Scope } from "../types";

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
      state.guard.failures += 1;
      drop(state, "failures.guard", 1);
      if (typeof error === "object" && error !== null) state.guard.own.add(error);
      if (!state.guard.warned.has(name)) {
        state.guard.warned.add(name);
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
