/**
 * @file game plugin — `errors`: the game's errors as records with type, message, stack and the last
 * 50 records as `trail`. At most 10 distinct errors a session; a repeat only counts. The listeners
 * never call `preventDefault` and never swallow; the plugin's own failures stay with `guard`.
 */
import { limits } from "../../../protocol";
import type { GuardApi } from "../guard/api";
import type { RecordsApi } from "../records/api";
import type { SessionsApi } from "../sessions/api";
import { isObject, noop } from "../store";
import type { TransportApi } from "../transport/api";
import type { Scope } from "../types";

/**
 * The record names of the errors module.
 */
export type ErrorName = "error.exception" | "error.rejection" | "error.flow" | "error.gpu-lost";

/**
 * The errors module.
 */
export type ErrorsApi = {
  /**
   * Records one error: keyed by type, message and first stack line; a new key past 10 is counted
   * in `dropped`. Marks the trail and, once the network is open, asks for a flush.
   */
  record(name: ErrorName, error: unknown, handled: boolean): void;
  /**
   * Adds the `error` and `unhandledrejection` listeners on the page when it has them.
   *
   * @returns The remover.
   */
  listen(): () => void;
};

/** The modules errors use. */
type ErrorsDeps = {
  guard: GuardApi;
  records: RecordsApi;
  sessions: SessionsApi;
  transport: TransportApi;
};

/** Who writes each error record. */
const writers: Readonly<Record<ErrorName, string>> = {
  "error.exception": "window",
  "error.rejection": "window",
  "error.flow": "flow",
  "error.gpu-lost": "renderer"
};

/** The page's event target: `addEventListener` on `globalThis`, where the page has one. */
type Page = {
  addEventListener(type: string, listener: (event: Event) => void): void;
  removeEventListener(type: string, listener: (event: Event) => void): void;
};

/**
 * The type, the message and the stack of a thrown value. An `Error` or an object shaped like one
 * gives its own; any other value gives its `typeof` and its text.
 *
 * @param error - The thrown value.
 * @returns Its parts.
 */
export function partsOf(error: unknown): { type: string; message: string; stack: string } {
  if (isObject(error) || error instanceof Error) {
    const { name, message, stack } = error as {
      name?: unknown;
      message?: unknown;
      stack?: unknown;
    };
    return {
      type: typeof name === "string" && name !== "" ? name : "Error",
      message: typeof message === "string" ? message : "",
      stack: typeof stack === "string" ? stack : ""
    };
  }
  return { type: typeof error, message: String(error), stack: "" };
}

/**
 * The page, when `globalThis` has the event methods.
 *
 * @returns The page, or `undefined`.
 */
function pageOf(): Page | undefined {
  const page = globalThis as Partial<Page>;
  return typeof page.addEventListener === "function" &&
    typeof page.removeEventListener === "function"
    ? (page as Page)
    : undefined;
}

/**
 * Builds the errors module.
 *
 * @param scope - The module scope.
 * @param deps - The modules it uses.
 * @returns The errors module.
 */
export function createErrorsApi(scope: Scope, deps: ErrorsDeps): ErrorsApi {
  const { state } = scope;
  const { guard, records, sessions, transport } = deps;

  const record: ErrorsApi["record"] = (name, error, handled) => {
    if (!state.on) return;
    const { type, message, stack } = partsOf(error);
    const key = `${type}|${message}|${stack.split("\n", 1)[0] ?? ""}`;
    const seen = state.errors.get(key);
    if (seen !== undefined) {
      state.errors.set(key, seen + 1);
      return;
    }
    if (state.errors.size >= limits.errors) {
      state.dropped += 1;
      return;
    }
    state.errors.set(key, 1);
    const screen = state.screen === "" ? {} : { screen: state.screen };
    const trail = records.trail();
    records.add(name, "error", writers[name], { type, message, stack, handled, trail, ...screen });
    state.lastError = type;
    sessions.markError();
    if (state.network.open) transport.flush();
  };

  const isOwn = (value: unknown) =>
    typeof value === "object" && value !== null && state.own.has(value);

  const listen: ErrorsApi["listen"] = () => {
    const page = pageOf();
    if (page === undefined) return noop;
    const onError = guard.wrap("errors", (event: Event) => {
      const thrown: unknown = Reflect.get(event, "error");
      if (isOwn(thrown)) return;
      const message: unknown = Reflect.get(event, "message");
      record("error.exception", thrown ?? { name: "Error", message }, false);
    });
    const onRejection = guard.wrap("errors", (event: Event) => {
      const reason: unknown = Reflect.get(event, "reason");
      if (!isOwn(reason)) record("error.rejection", reason, false);
    });
    page.addEventListener("error", onError);
    page.addEventListener("unhandledrejection", onRejection);
    return () => {
      page.removeEventListener("error", onError);
      page.removeEventListener("unhandledrejection", onRejection);
    };
  };

  return { record, listen };
}
