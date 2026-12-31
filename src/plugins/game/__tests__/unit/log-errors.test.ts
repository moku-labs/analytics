import type { LogEntry } from "@moku-labs/common/browser";
import { describe, expect, it } from "vitest";
import { limits } from "../../../../protocol";
import { createLogSink } from "../../records/sink";
import type { State } from "../../types";
import { drain, fakeSeams, sentPackets, started } from "../fixtures/scope";

/** What a person typed into the game, which a log entry's data may hold. */
const typed = "typed by a person";

/**
 * An error entry as the logger of `@moku-labs/common` writes it for a third-argument error: the
 * message and the stack under `data.error`, the name lost.
 *
 * @param event - The entry's event.
 * @param error - The exception.
 * @param data - The other data of the entry.
 * @returns The entry.
 */
const merged = (event: string, error: Error, data: Record<string, unknown> = {}): LogEntry => ({
  level: "error",
  event,
  data: { ...data, error: { message: error.message, stack: error.stack } },
  ts: 0
});

/**
 * An error entry with a value inside its data under `error`, as about 16 engine sites write the
 * raw exception.
 *
 * @param event - The entry's event.
 * @param error - The value under `data.error`.
 * @param data - The other data of the entry.
 * @returns The entry.
 */
const raw = (event: string, error: unknown, data: Record<string, unknown> = {}): LogEntry => ({
  level: "error",
  event,
  data: { ...data, error },
  ts: 0
});

/**
 * The name, the writer, the severity and the fields of every record after the session start.
 *
 * @param state - The plugin state.
 * @returns The records, in order.
 */
const recordsOf = (state: State) =>
  state.records.buffer
    .filter(({ name }) => !name.startsWith("session."))
    .map(({ name, by, sev, a }) => ({ name, by, sev, a }));

/**
 * A started collector with its log sink.
 *
 * @param fake - The seams.
 * @returns The parts and the sink.
 */
const withSink = (fake = fakeSeams()) => {
  const parts = started(fake);
  return { ...parts, sink: createLogSink(parts.scope, parts.kit) };
};

describe("records: a caught exception in the log", () => {
  // Bug (incident 2026-12-11): the engine caught an exception and logged it; the message and the
  // stack were dropped on the phone and only `log.unknown` with the event name was sent, so the
  // console could not show a problem.
  it("an error entry with the logger's merged error is one handled error.exception named by its event, and no log record", () => {
    const { sink, state } = withSink();
    state.core.screen = "panorama";
    const error = new Error("Cannot read properties of undefined (reading 'width')");

    sink.write(merged("ui:root-failed", error, { root: typed }));

    const records = recordsOf(state);
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      name: "error.exception",
      by: "log",
      sev: "error",
      a: {
        type: "ui:root-failed",
        message: error.message,
        stack: error.stack,
        handled: true,
        screen: "panorama"
      }
    });
    expect(JSON.stringify(state.records.buffer)).not.toContain(typed);
    expect(state.sessions.session?.error).toBe(false);
  });

  // Bug: the engine sites that put the raw exception into the data (`{ error }`) stay invisible,
  // or the exception's own name is lost when the event name takes the `type`.
  it("a raw Error under data.error gives the same record, its own name kept in the message", () => {
    const { sink, state } = withSink();
    const error = new TypeError("x is undefined");

    sink.write(raw("input: an onTap listener threw", error, { entity: 7 }));

    const [record, ...rest] = recordsOf(state);
    expect(rest).toEqual([]);
    expect(record).toMatchObject({
      name: "error.exception",
      by: "log",
      a: {
        type: "input: an onTap listener threw",
        message: "TypeError: x is undefined",
        stack: error.stack,
        handled: true
      }
    });
    expect(record?.a).not.toHaveProperty("entity");
  });

  // Bug: the stop of the game graph (its event is no log event name: it has brackets) and a failed
  // engine hook, the two sources lost from the design, never reach the problems.
  it("the stop of the game graph and a failed engine hook are error records", () => {
    const { sink, state } = withSink();

    sink.write(merged("[game] The graph stopped.", new Error("no node 'home'")));
    sink.write(merged("game: a hook failed", new Error("hook threw")));

    expect(recordsOf(state).map(({ name, a }) => [name, a.type, a.message])).toEqual([
      ["error.exception", "[game] The graph stopped.", "no node 'home'"],
      ["error.exception", "game: a hook failed", "hook threw"]
    ]);
  });

  // Bug: a hook that threw a string (the logger then writes `message` and `stack` as undefined), or
  // an engine site that logs `String(error)`, falls back to a log record without the text.
  it("an exception without a stack still gives an error record: undefined parts, and a string", () => {
    const { sink, state } = withSink();

    sink.write(raw("game: a hook failed", { message: undefined, stack: undefined }));
    sink.write(raw("assets: bundle failed", "TypeError: Load failed", { bundle: "ep6" }));

    expect(
      recordsOf(state).map(({ name, a }) => [name, a.type, a.message, a.stack, a.handled])
    ).toEqual([
      ["error.exception", "game: a hook failed", "", "", true],
      ["error.exception", "assets: bundle failed", "TypeError: Load failed", "", true]
    ]);
  });

  // Bug: one fact is counted twice: `flow:error` already gives `error.flow` through its hook, and
  // its log entry adds a second record (an error or a `log.unknown`).
  it("flow:error makes no record in the sink", () => {
    const { sink, state } = withSink();

    sink.write(merged("flow:error", new Error("bad cell"), { path: "board/merge" }));

    expect(recordsOf(state)).toEqual([]);
  });

  // Bug: a warning with an error in its data, or an error entry with no exception, becomes a
  // problem; or the empty string and other values under `error` are taken for an exception.
  it("a warning and an error entry with no exception stay log records", () => {
    const { sink, state } = withSink();

    sink.write({ ...merged("assets: slow", new Error("late")), level: "warn" });
    sink.write({ level: "error", event: "ui:slot-cycle", data: { projection: "hud" }, ts: 0 });
    sink.write(raw("platform: open failed", ""));
    sink.write(raw("anim:target-missing", 404));
    sink.write(raw("assets:replace-failed", { path: "a.png", reason: "missing" }));
    sink.write({ level: "error", event: "renderer:gpu-lost", ts: 0 });

    expect(recordsOf(state)).toEqual([
      { name: "log.unknown", by: "log", sev: "warn", a: { event: "assets: slow" } },
      { name: "log.unknown", by: "log", sev: "error", a: { event: "ui:slot-cycle" } },
      { name: "log.unknown", by: "log", sev: "error", a: { event: "platform: open failed" } },
      { name: "log.unknown", by: "log", sev: "error", a: { event: "anim:target-missing" } },
      { name: "log.unknown", by: "log", sev: "error", a: { event: "assets:replace-failed" } },
      { name: "log.unknown", by: "log", sev: "error", a: { event: "renderer:gpu-lost" } }
    ]);
  });

  // Bug: a log event the game listed in its schema loses the fields the game declared for it.
  it("an error entry of a log event the schema lists stays the log record the game declared", () => {
    const { sink, state } = withSink();

    sink.write(merged("save.failed", new Error("disk full"), { code: 3 }));

    expect(recordsOf(state)).toEqual([
      { name: "log.save.failed", by: "log", sev: "error", a: { code: 3 } }
    ]);
  });

  // Bug: an exception caught every frame fills the buffer, or caught errors escape the cap of
  // distinct errors a session, or they use up the 5 `log.unknown` records of their event.
  it("a repeat only counts, the distinct errors stay capped, and the log count of the event is untouched", () => {
    const { sink, state } = withSink();
    const error = new Error("boom");
    for (let index = 0; index < 50; index += 1) sink.write(merged("time: frame failed", error));
    expect(recordsOf(state)).toHaveLength(1);

    for (let index = 1; index < limits.errors; index += 1) {
      sink.write(merged("time: frame failed", new Error(`distinct ${index}`)));
    }
    const dropped = state.core.dropped;
    sink.write(merged("time: frame failed", new Error("one too many")));
    expect(recordsOf(state)).toHaveLength(limits.errors);
    expect(state.core.dropped).toBe(dropped + 1);

    // The same event without an exception still has its five log records.
    for (let index = 0; index < 6; index += 1) {
      sink.write({ level: "error", event: "time: frame failed", ts: 0 });
    }
    expect(recordsOf(state).filter(({ name }) => name === "log.unknown")).toHaveLength(5);
  });

  // Bug: the keys of the errors outlive their session, so a long run with many sessions uses up the
  // 10 distinct errors once and every later session sends no error at all.
  it("a new session starts the distinct errors again", () => {
    const { sink, state } = withSink();
    for (let index = 0; index < limits.errors; index += 1) {
      sink.write(merged("time: frame failed", new Error(`distinct ${index}`)));
    }
    expect(recordsOf(state)).toHaveLength(limits.errors);
    const session = state.sessions.session;
    if (session === undefined) throw new Error("the fixture has an open session");

    state.sessions.session = { ...session, id: `${session.id}-next` };
    sink.write(merged("time: frame failed", new Error("distinct 0")));
    sink.write(merged("time: frame failed", new Error("distinct 0")));

    expect(recordsOf(state)).toHaveLength(limits.errors + 1);
    expect([...state.errors.errors.values()]).toEqual([2]);
  });

  // Bug: a caught error waits in the buffer for the next rest, and a game that then dies takes the
  // only account of its last error with it.
  it("a caught exception is sent at once when the network is open", async () => {
    const fake = fakeSeams();
    const { sink, state } = withSink(fake);
    state.transport.network.open = true;

    sink.write(merged("ui:root-failed", new Error("no width")));
    await drain();

    expect(JSON.stringify(sentPackets(fake))).toContain("ui:root-failed");
  });

  // Bug: the player's id travels inside an error's text, which links the error to the player; or
  // the plugin reports its own failure as an error of the game.
  it("the player's id is cut from the text, and a value the plugin threw is not recorded", () => {
    const { sink, state, kit } = withSink();
    const player = state.sessions.session?.player ?? "";
    expect(player).not.toBe("");

    sink.write(raw(`save of ${player}`, new Error(`no document for ${player}`)));
    const own = new Error("analytics broke");
    kit.guard.fail("test", own);
    sink.write(raw("game: a hook failed", own));

    expect(recordsOf(state)).toHaveLength(1);
    expect(JSON.stringify(state.records.buffer)).not.toContain(player);
  });
});
