/* oxlint-disable unicorn/no-null -- a thrown `null` is one of the values a page can throw */
import { afterEach, describe, expect, it, vi } from "vitest";
import { started } from "../fixtures/scope";

afterEach(() => {
  vi.unstubAllGlobals();
});

/**
 * The error records of a buffer.
 *
 * @param buffer - The records.
 * @returns The attributes of each error record.
 */
const errorsIn = (buffer: readonly { name: string; a: Record<string, unknown> }[]) =>
  buffer.filter(record => record.name.startsWith("error.")).map(record => record.a);

/**
 * An error with the given first stack line.
 *
 * @param line - The stack line after the message.
 * @returns The error.
 */
const make = (line: string) => Object.assign(new Error("same"), { stack: `Error: same\n${line}` });

/**
 * A page with window events, stubbed on globalThis.
 *
 * @returns The page that events are dispatched on.
 */
const stubPage = () => {
  const page = new EventTarget();
  vi.stubGlobal("addEventListener", page.addEventListener.bind(page));
  vi.stubGlobal("removeEventListener", page.removeEventListener.bind(page));
  return page;
};

/**
 * A cancelable page event with extra fields.
 *
 * @param type - The event type.
 * @param fields - The fields put on the event.
 * @returns The event.
 */
const pageEvent = (type: string, fields: Record<string, unknown>) =>
  Object.assign(new Event(type, { cancelable: true }), fields);

describe("errors: what a thrown value becomes", () => {
  // Catches a throw of something that is not an Error (a string, a number, null, an object without
  // fields) read as one and crashing the listener, a name that is empty or not text sent as the
  // type, and a stack that is not text sent as one.
  it("an Error, an error-shaped object and any other value each give a type, a message and a stack", () => {
    const { kit, state } = started();
    kit.errors.record("error.flow", new RangeError("bad cell"), true);
    kit.errors.record("error.flow", "boom", true);
    kit.errors.record("error.flow", 42, true);
    kit.errors.record("error.flow", null, true);
    kit.errors.record("error.flow", { name: "", message: 7, stack: 5 }, true);
    kit.errors.record("error.flow", { name: "CustomError", message: "custom" }, true);
    const seen = errorsIn(state.records.buffer).map(({ type, message, stack }) => ({
      type,
      message,
      stack: stack === "" ? "" : "text"
    }));
    expect(seen).toEqual([
      { type: "RangeError", message: "bad cell", stack: "text" },
      { type: "string", message: "boom", stack: "" },
      { type: "number", message: "42", stack: "" },
      { type: "object", message: "null", stack: "" },
      { type: "Error", message: "", stack: "" },
      { type: "CustomError", message: "custom", stack: "" }
    ]);
  });

  // Catches an error that counts again for the same type, message and first stack line (the ten
  // slots of a session used up by one bug), two different stacks collapsed into one, a record made
  // while collection is off, and a screen put on the record when there is none.
  it("a repeat only counts, another stack is another error, nothing is recorded when off, and the screen rides along", () => {
    const { kit, state } = started();
    kit.errors.record("error.flow", make("at a (x.js:1:1)"), true);
    kit.errors.record("error.flow", make("at a (x.js:1:1)"), true);
    kit.errors.record("error.flow", make("at a (x.js:1:1)").message, true);
    kit.errors.record(
      "error.flow",
      Object.assign(new Error("same"), { stack: "Error: other" }),
      true
    );
    expect(errorsIn(state.records.buffer)).toHaveLength(3);
    expect([...state.errors.errors.values()].toSorted()).toEqual([1, 1, 2]);
    expect(errorsIn(state.records.buffer)[0]).not.toHaveProperty("screen");

    state.core.screen = "board";
    kit.errors.record("error.flow", new Error("on a screen"), true);
    expect(errorsIn(state.records.buffer).at(-1)).toMatchObject({
      screen: "board",
      message: "on a screen"
    });

    state.core.on = false;
    const before = state.records.buffer.length;
    kit.errors.record("error.flow", new Error("while off"), true);
    expect(state.records.buffer).toHaveLength(before);
  });
});

describe("errors: the player id", () => {
  // The privacy rule: catches the player id reaching the server in the text of an error (a message
  // that names the save, a stack with a path) when the context already leaves it out.
  it("every occurrence of the id in the type, the message and the stack is replaced by …", () => {
    const { kit, state } = started();
    const player = state.sessions.session?.player ?? "";
    expect(player).not.toBe("");
    const error = Object.assign(new Error(`save of ${player} failed for ${player}`), {
      name: `Err${player}`,
      stack: `Error: x\n  at ${player} (a.js:1:1)\n  at ${player}`
    });
    kit.errors.record("error.flow", error, true);
    kit.errors.record("error.flow", error, true);
    expect(errorsIn(state.records.buffer)).toMatchObject([
      {
        type: "Err…",
        message: "save of … failed for …",
        stack: "Error: x\n  at … (a.js:1:1)\n  at …"
      }
    ]);
    expect([...state.errors.errors.keys()].join("")).not.toContain(player);
    expect([...state.errors.errors.values()]).toEqual([2]);
  });

  // The privacy rule: catches the player's id reaching `issue_days.screen` and `issues.get` in the
  // screen of an error record. The field is left out, not replaced by `…`, which is no identifier
  // and would quarantine the packet.
  it("a screen that holds the id is left out of the record, any other screen rides along", () => {
    const { kit, state } = started();
    const player = state.sessions.session?.player ?? "";
    expect(player).not.toBe("");
    state.core.screen = `board/${player}`;
    kit.errors.record("error.flow", new Error("on the leaking screen"), true);
    state.core.screen = "board";
    kit.errors.record("error.flow", new Error("on a clean screen"), true);
    const [leaking, clean] = errorsIn(state.records.buffer);
    expect(leaking).toMatchObject({ message: "on the leaking screen" });
    expect(leaking).not.toHaveProperty("screen");
    expect(clean).toMatchObject({ screen: "board" });
  });

  // Catches an empty id (identity not made yet) read as contained in every text: no screen would
  // ever be sent while the id is empty.
  it("an empty id leaves no screen out", () => {
    const { kit, state } = started();
    if (state.sessions.session) state.sessions.session.player = "";
    state.identity.player = "";
    state.core.screen = "board";
    kit.errors.record("error.flow", new Error("no id yet"), true);
    expect(errorsIn(state.records.buffer).at(-1)).toMatchObject({ screen: "board" });
  });
});

describe("errors: the page listeners", () => {
  // Catches a script error with no error object (a cross-origin "Script error.") dropped, and a
  // rejection of a plugin failure counted as the game's: both come through the page's events.
  it("an error event with only a message is recorded, and an own failure is not recorded as a rejection", () => {
    const page = stubPage();
    const { kit, state } = started();
    kit.errors.listen();
    page.dispatchEvent(pageEvent("error", { message: "Script error." }));
    expect(errorsIn(state.records.buffer)).toMatchObject([
      { type: "Error", message: "Script error." }
    ]);

    const own = new Error("plugin bug");
    kit.guard.fail("records", own);
    page.dispatchEvent(pageEvent("unhandledrejection", { reason: own }));
    page.dispatchEvent(pageEvent("unhandledrejection", { reason: "plain text" }));
    expect(errorsIn(state.records.buffer).map(entry => entry.type)).toEqual(["Error", "string"]);
  });

  // Catches a stop function that leaves the listeners on (every restart doubles the records), and a
  // page with no event methods (a server render, a worker) that throws when listening starts.
  it("the stop function removes both listeners, and a page with no events listens to nothing", () => {
    const page = stubPage();
    const { kit, state } = started();
    const off = kit.errors.listen();
    off();
    page.dispatchEvent(pageEvent("error", { error: new Error("after stop") }));
    page.dispatchEvent(pageEvent("unhandledrejection", { reason: new Error("after stop") }));
    expect(errorsIn(state.records.buffer)).toEqual([]);

    vi.stubGlobal("addEventListener", undefined);
    expect(() => kit.errors.listen()()).not.toThrow();
  });
});
