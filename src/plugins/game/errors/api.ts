/**
 * @file game plugin — `errors`: the game's errors as records with type, message, stack and, at the
 * first occurrence, the game state as `context`. At most 10 distinct errors a session; a repeat only
 * counts, and a new session starts the count again. A context build that throws is counted once and switches the context off for the session;
 * the error is still recorded. Only an error nobody caught marks the session. An exception the
 * engine or the game caught and logged at level `error` is recorded too (`caught`), as a handled
 * `error.exception` whose type is the log event.
 * The listeners never call `preventDefault` and never swallow; the plugin's own failures stay with
 * `guard`.
 */
import { limits } from "../../../protocol";
import type { ErrorContext } from "../../../protocol/context";
import { holdsPlayer, withoutPlayer } from "../../../protocol/context";
import type {
  ContextApi,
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
  context: ContextApi;
};

/** Who writes each error record. */
const writers: Readonly<Record<ErrorName, string>> = {
  "error.exception": "window",
  "error.rejection": "window",
  "error.flow": "flow",
  "error.gpu-lost": "renderer"
};

/** Who writes the record of an exception that was caught and logged. */
const logWriter = "log";

/** The name of an error with no name of its own: it says nothing, so it is never shown. */
const plainErrorName = "Error";

/** The type, the message and the stack of an error, as the record carries them. */
type ErrorParts = { type: string; message: string; stack: string };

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
 * @example
 * partsOf("boom"); // { type: "string", message: "boom", stack: "" }
 */
export function partsOf(error: unknown): ErrorParts {
  if (isObject(error) || error instanceof Error) {
    const { name, message, stack } = error as {
      name?: unknown;
      message?: unknown;
      stack?: unknown;
    };
    return {
      type: typeof name === "string" && name !== "" ? name : plainErrorName,
      message: typeof message === "string" ? message : "",
      stack: typeof stack === "string" ? stack : ""
    };
  }
  return { type: typeof error, message: String(error), stack: "" };
}

/**
 * The parts of an exception that was caught and logged: the type is the log event, since the logger
 * of `@moku-labs/common` drops the exception's name and the event says where it was caught. A name
 * other than `Error` that did arrive goes in front of the message; a string is the message.
 *
 * @param event - The event of the log entry.
 * @param error - The exception as the entry's data holds it.
 * @returns Its parts.
 * @example
 * caughtParts("ui:root-failed", new TypeError("x is undefined")); // { type: "ui:root-failed", message: "TypeError: x is undefined", stack: "TypeError: x is …" }
 */
export function caughtParts(event: string, error: unknown): ErrorParts {
  if (typeof error === "string") return { type: event, message: error, stack: "" };
  const { type, message, stack } = partsOf(error);
  const named = type === plainErrorName ? message : `${type}: ${message}`;
  return { type: event, message: named, stack };
}

/**
 * The parts of an error without the player's id: every occurrence in the type, the message and the
 * stack becomes `…`, so the id never reaches the buffer or the dedupe keys. An empty id changes
 * nothing.
 *
 * @param parts - The parts.
 * @param player - The player id.
 * @returns The parts without the id.
 */
function withoutId(parts: ErrorParts, player: string): ErrorParts {
  return {
    type: withoutPlayer(parts.type, player),
    message: withoutPlayer(parts.message, player),
    stack: withoutPlayer(parts.stack, player)
  };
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
  const { guard, records, sessions, transport, context } = deps;

  // The game state at this moment, read once per distinct error. A throw is one counted failure
  // and the context stays off for the rest of the session.
  const contextOf = (flowEvent: Parameters<ErrorsApi["record"]>[3]): { context?: ErrorContext } => {
    if (state.errors.contextOff) return {};
    const off = (): undefined => {
      state.errors.contextOff = true;
      return undefined;
    };
    const built = guard.read("context", () => context.build(flowEvent), off);
    return built === undefined ? {} : { context: built };
  };

  const playerOf = () => state.sessions.session?.player ?? state.identity.player ?? "";

  // The parts of a new error to record, or `undefined` when the collector is off, the error is a
  // repeat (it only counts) or past the cap of distinct errors (it is dropped).
  const admit = (given: ErrorParts): ErrorParts | undefined => {
    if (!state.core.on) return undefined;

    // The keys and the context switch belong to one session: a new one starts them again.
    const session = state.sessions.session?.id ?? "";
    if (state.errors.session !== session) {
      state.errors.session = session;
      state.errors.errors.clear();
      state.errors.contextOff = false;
    }

    // A repeat of an error seen this session only counts; its text never holds the player's id.
    const parts = withoutId(given, playerOf());
    const key = `${parts.type}|${parts.message}|${parts.stack.split("\n", 1)[0] ?? ""}`;
    const seen = state.errors.errors.get(key);
    if (seen !== undefined) {
      state.errors.errors.set(key, seen + 1);
      return undefined;
    }

    // A new error past the cap of distinct errors is dropped.
    if (state.errors.errors.size >= limits.errors) {
      drop(state, "errors.limit", 1);
      return undefined;
    }
    state.errors.errors.set(key, 1);
    return parts;
  };

  // An uncaught error that only counts (a repeat of a caught one, one past the cap) makes no record
  // and still marks the session, once: a repeat every frame writes no note again.
  const markUnrecorded = (): void => {
    if (state.core.on && state.sessions.session?.error === false) sessions.markError();
  };

  const write = (
    name: ErrorName,
    by: string,
    given: ErrorParts,
    handled: boolean,
    flowEvent?: Parameters<ErrorsApi["record"]>[3]
  ): void => {
    const parts = admit(given);
    if (parts === undefined) {
      if (!handled) markUnrecorded();
      return;
    }
    const { type, message, stack } = parts;

    // Record it with the screen and, when the record will be taken, the game state at this moment.
    // A screen that holds the player's id is left out: it would link the error to the player.
    const player = playerOf();
    const hasScreen = state.core.screen !== "" && !holdsPlayer(state.core.screen, player);
    const screen = hasScreen ? { screen: state.core.screen } : {};
    const contextPart = records.accepts(name) ? contextOf(flowEvent) : {};
    records.add(name, "error", by, {
      type,
      message,
      stack,
      handled,
      ...contextPart,
      ...screen
    });

    // An error nobody caught marks the session. The packet goes at once when the network is open.
    state.errors.lastError = type;
    if (!handled) sessions.markError();
    if (state.transport.network.open) transport.flush();
  };

  const record: ErrorsApi["record"] = (name, error, handled, flowEvent) => {
    write(name, writers[name], partsOf(error), handled, flowEvent);
  };

  const isOwn = (value: unknown) =>
    typeof value === "object" && value !== null && state.guard.own.has(value);

  // An exception that was caught and logged: handled, named by its log event. Never a value the
  // plugin itself threw, when the entry holds that value and not the logger's copy of its text.
  const caught: ErrorsApi["caught"] = (event, error) => {
    if (!isOwn(error)) write("error.exception", logWriter, caughtParts(event, error), true);
  };

  // An error of an earlier run: what this run would add (context, screen, the session's mark) is
  // not its own.
  const late: ErrorsApi["late"] = (name, error, handled) => {
    const parts = admit(partsOf(error));
    if (parts !== undefined) records.add(name, "error", writers[name], { ...parts, handled });
  };

  const listen: ErrorsApi["listen"] = () => {
    // A server render or a worker has no page: nothing to listen to.
    const page = pageOf();
    if (page === undefined) return noop;

    // An error event carries the thrown value, or only a message (a cross-origin script).
    const onError = guard.wrap("errors", (event: Event) => {
      const thrown: unknown = Reflect.get(event, "error");
      if (isOwn(thrown)) return;
      const message: unknown = Reflect.get(event, "message");
      record("error.exception", thrown ?? { name: "Error", message }, false);
    });

    // A rejection carries its reason.
    const onRejection = guard.wrap("errors", (event: Event) => {
      const reason: unknown = Reflect.get(event, "reason");
      if (!isOwn(reason)) record("error.rejection", reason, false);
    });

    // Both are added, and the remover takes both off.
    page.addEventListener("error", onError);
    page.addEventListener("unhandledrejection", onRejection);
    return () => {
      page.removeEventListener("error", onError);
      page.removeEventListener("unhandledrejection", onRejection);
    };
  };

  return { record, caught, late, listen };
}
