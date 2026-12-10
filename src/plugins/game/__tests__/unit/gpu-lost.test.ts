import type { LogEntry, LogSink } from "@moku-labs/common/browser";
import { describe, expect, it, vi } from "vitest";
import type { PacketRecord } from "../../../../protocol";
import { createHooks, start } from "../../lifecycle";
import { applyConsent } from "../../records/consent";
import type { GameContext, GameHooks, State } from "../../types";
import { type Fake, fakeLog, fakeSeams, setup, started } from "../fixtures/scope";

/** The storage key of the note a lost GPU leaves, without the prefix the seam adds. */
const noteKey = "gpu";

/** A field of the engine's log entry that must never reach a record. */
const enginePath = "board/secret-room";

/**
 * A `lifecycle:changed` of the reason `device-lost`, as the renderer pushes and pops it.
 *
 * @param action - The push at the loss or the pop at the restore.
 * @returns The event.
 */
const lost = (action: "push" | "pop"): Parameters<GameHooks["lifecycle:changed"]>[0] => ({
  reason: "device-lost",
  action,
  reasons: action === "push" ? ["device-lost"] : [],
  paused: action === "push",
  resumed: action === "pop"
});

/**
 * The engine's entry of a loss an earlier run kept, as `renderer/loss.ts` logs it at the next start.
 *
 * @param reloaded - Whether the loss reloaded the page.
 * @returns The entry.
 */
const lostBefore = (reloaded: boolean): LogEntry => ({
  level: "warn",
  event: "renderer:gpu-lost-before",
  data: { at: 1, kind: "webgl", reason: "webglcontextlost", path: enginePath, freed: 3, reloaded },
  ts: 0
});

/**
 * The save the model hands out: analytics on.
 *
 * @returns The two save documents.
 */
const snapshot = () => ({ player: { settings: { analytics: true } }, session: {} });

/**
 * One run of the game: `onStart` over a context whose log trace holds `trace`, then the save loads
 * and the session begins, as the engine does after its own start.
 *
 * @param fake - The seams; the same fake carries the storage from one run to the next.
 * @param trace - What the log held when the plugin started.
 * @param beforeLoad - Runs with the sink after the start and before the save loads.
 * @returns The hooks, the sink `onStart` added, and the parts.
 */
const runOf = (
  fake: Fake,
  trace: LogEntry[] = [],
  beforeLoad: (sink: LogSink) => void = () => undefined
) => {
  const parts = setup(fake);
  const log = fakeLog();
  vi.mocked(log.trace).mockReturnValue(trace);
  const ctx = {
    global: {},
    config: parts.scope.config,
    state: parts.state,
    log,
    env: { get: () => undefined },
    has: () => false,
    require: () => ({
      fx: { handle: () => () => undefined },
      onFrame: () => () => undefined,
      store: { snapshot }
    }),
    emit: vi.fn()
  } as unknown as GameContext;
  const hooks = createHooks(ctx);
  start(ctx);
  const sink = vi.mocked(log.addSink).mock.calls[0]?.[0] as LogSink;
  beforeLoad(sink);
  hooks["model:committed"]({ cause: "load" } as never);
  return { ...parts, hooks, sink };
};

/**
 * Every `error.gpu-lost` of a run: in the queued packets, then in the buffer.
 *
 * @param state - The plugin state.
 * @returns The records, in order.
 */
const lossesOf = (state: State): PacketRecord[] =>
  [
    ...state.transport.queue.flatMap(
      entry => (JSON.parse(entry.body) as { records: PacketRecord[] }).records
    ),
    ...state.records.buffer
  ].filter(record => record.name === "error.gpu-lost");

/** The fields of a late record: the loss and its outcome, nothing of the new run or the entry. */
const lateFields = (handled: boolean) => ({
  type: "DeviceLost",
  message: "The GPU device was lost.",
  stack: "",
  handled
});

describe("errors: a lost GPU is recorded once, by its outcome", () => {
  // Bug (F-GPU-LOST-RESUME): the push records `handled: false`, so a loss the engine restored in
  // place counts as an unhandled crash; or the pop leaves the note and the next start records the
  // loss a second time.
  it("push then pop: one error.gpu-lost, handled, written at the pop, and no note left", () => {
    const fake = fakeSeams();
    const run = runOf(fake);

    run.hooks["lifecycle:changed"](lost("push"));
    expect(lossesOf(run.state)).toEqual([]);
    expect(fake.stored.has(noteKey)).toBe(true);

    run.hooks["lifecycle:changed"](lost("pop"));
    expect(lossesOf(run.state).map(({ a }) => a.handled)).toEqual([true]);
    expect(fake.stored.has(noteKey)).toBe(false);

    const next = runOf(fake);
    next.kit.transport.pack();
    expect(lossesOf(next.state)).toEqual([]);
  });

  // Bug: a loss that reloaded the page is never recorded, or counts as unhandled; or the engine's
  // entry is missed: logged before the plugin's sink existed (the screen set starts first, the live
  // order), through the sink before the session opened (the plugin listed before the renderer), or
  // after it; or the entry's data (its path) reaches the record.
  it.each([
    { when: "before the plugin started (in the trace)", where: "trace", atOnce: false },
    { when: "through the sink before the session opened", where: "early", atOnce: false },
    { when: "through the sink after the session opened", where: "late", atOnce: true }
  ])("push, then a start with the reload entry $when: one record, handled", ({ where, atOnce }) => {
    const fake = fakeSeams();
    runOf(fake).hooks["lifecycle:changed"](lost("push"));

    const next = runOf(fake, where === "trace" ? [lostBefore(true)] : [], sink => {
      if (where === "early") sink.write(lostBefore(true));
    });
    if (where === "late") next.sink.write(lostBefore(true));

    // Seen with a session open, the record is written at once; seen before it, at the first pack.
    expect(lossesOf(next.state)).toHaveLength(atOnce ? 1 : 0);
    next.kit.transport.pack();

    const losses = lossesOf(next.state);
    expect(losses.map(({ a }) => a)).toEqual([lateFields(true)]);
    expect(JSON.stringify(next.state.transport.queue)).not.toContain(enginePath);
    expect(fake.stored.has(noteKey)).toBe(false);
  });

  // Bug: a game that stayed stuck on a lost GPU and was closed is counted as handled, or not at
  // all; or an entry of a loss that did not reload counts as a reload.
  it("push, then a start without the reload entry: one record at the first pack, unhandled", () => {
    const fake = fakeSeams();
    runOf(fake).hooks["lifecycle:changed"](lost("push"));

    const next = runOf(fake, [lostBefore(false)]);
    expect(lossesOf(next.state)).toEqual([]);
    next.kit.transport.pack();

    expect(lossesOf(next.state).map(({ a }) => a)).toEqual([lateFields(false)]);
    expect(fake.stored.has(noteKey)).toBe(false);
  });

  // Bug: each push of one loss leaves its own record, at the pop or at the next start.
  it("a second push before the pop still gives one record, at the pop and at a next start", () => {
    const restored = runOf(fakeSeams());
    restored.hooks["lifecycle:changed"](lost("push"));
    restored.hooks["lifecycle:changed"](lost("push"));
    restored.hooks["lifecycle:changed"](lost("pop"));
    restored.hooks["lifecycle:changed"](lost("pop"));
    expect(lossesOf(restored.state)).toHaveLength(1);

    const fake = fakeSeams();
    const stuck = runOf(fake);
    stuck.hooks["lifecycle:changed"](lost("push"));
    stuck.hooks["lifecycle:changed"](lost("push"));
    const next = runOf(fake);
    next.kit.transport.pack();
    next.kit.transport.pack();
    expect(lossesOf(next.state)).toHaveLength(1);
    // Taken once, not again at every pack: no repeat is counted for it.
    expect([...next.state.errors.errors.values()]).toEqual([1]);
  });

  // Bug: another pause reason (a background) or a pop with no loss before it records a lost GPU or
  // leaves a note.
  it("a background push and pop, and a device-lost pop with no push, record nothing and leave no note", () => {
    const fake = fakeSeams();
    const run = runOf(fake);
    run.hooks["lifecycle:changed"]({
      reason: "background",
      action: "push",
      reasons: ["background"],
      paused: true,
      resumed: false
    });
    run.hooks["lifecycle:changed"]({
      reason: "background",
      action: "pop",
      reasons: [],
      paused: false,
      resumed: true
    });
    run.hooks["lifecycle:changed"](lost("pop"));

    expect(lossesOf(run.state)).toEqual([]);
    expect(fake.stored.has(noteKey)).toBe(false);
  });

  // Bug: a damaged note, or one another version or another program left under the key, breaks the
  // start or is counted as a loss; or it stays and is read at every start.
  it.each([
    { kind: "text that is not JSON", stored: "{gpu" },
    { kind: "a list", stored: "[]" },
    { kind: "fields of the wrong type", stored: JSON.stringify({ session: 7, at: "noon" }) },
    {
      kind: "a session id past the text cap",
      stored: JSON.stringify({ session: "s".repeat(65), at: 1 })
    },
    { kind: "a time that is not finite", stored: '{"session":"s-1","at":1e999}' }
  ])("a note of $kind records nothing and is removed", ({ stored }) => {
    const fake = fakeSeams();
    fake.stored.set(noteKey, stored);

    const next = runOf(fake, [lostBefore(true)]);
    next.kit.transport.pack();

    expect(lossesOf(next.state)).toEqual([]);
    expect(fake.stored.has(noteKey)).toBe(false);
  });

  // Bug: the note, which holds a session id, outlives the deletion of the player's data or the
  // player switching analytics off.
  it.each([
    { how: "forget", wipe: (parts: ReturnType<typeof started>) => parts.kit.forget.request() },
    {
      how: "consent off",
      wipe: (parts: ReturnType<typeof started>) => applyConsent(parts.scope, parts.kit, false)
    }
  ])("$how removes the note of a lost GPU", ({ wipe }) => {
    const fake = fakeSeams();
    const parts = started(fake);
    parts.kit.gpu.changed(lost("push"));
    expect(fake.stored.has(noteKey)).toBe(true);

    wipe(parts);
    expect(fake.stored.has(noteKey)).toBe(false);
  });
});
