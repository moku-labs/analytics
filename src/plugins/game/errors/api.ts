/**
 * @file game plugin — `errors`: the game's errors as records with type, message, stack and the last
 * 50 records as `trail`. At most 10 distinct errors a session; a repeat only counts. The listeners
 * never call `preventDefault` and never swallow; the plugin's own failures stay with `guard`.
 */
import { limits } from "../../../protocol";
import type {
  ErrorName,
  ErrorsApi,
  GuardApi,
  RecordsApi,
  SessionsApi,
  TransportApi
} from "../modules";
import { drop } from "../state";
import { isObject, noop } from "../store";
import type { Scope } from "../types";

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
    if (!state.core.on) return;

    // A repeat of an error seen this session only counts.
    const { type, message, stack } = partsOf(error);
    const key = `${type}|${message}|${stack.split("\n", 1)[0] ?? ""}`;
    const seen = state.errors.errors.get(key);
    if (seen !== undefined) {
      state.errors.errors.set(key, seen + 1);
      return;
    }

    // A new error past the cap of distinct errors is dropped.
    if (state.errors.errors.size >= limits.errors) {
      drop(state, 1);
      return;
    }

    // Record it with the screen and the trail of records before it.
    state.errors.errors.set(key, 1);
    const screen = state.core.screen === "" ? {} : { screen: state.core.screen };
    const trail = records.trail();
    records.add(name, "error", writers[name], { type, message, stack, handled, trail, ...screen });

    // Mark the session and send the packet at once when the network is open.
    state.errors.lastError = type;
    sessions.markError();
    if (state.transport.network.open) transport.flush();
  };

  const isOwn = (value: unknown) =>
    typeof value === "object" && value !== null && state.guard.own.has(value);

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
