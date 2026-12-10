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
const lostBefore = (reloaded: boolean, more: Record<string, unknown> = {}): LogEntry => ({
  level: "warn",
  event: "renderer:gpu-lost-before",
  data: {
    at: 1,
    kind: "webgl",
    reason: "webglcontextlost",
    path: enginePath,
    freed: 3,
    reloaded,
    ...more
  },
  ts: 0
});

/** The key the engine gives a loss (`@moku-labs/game` 0.15.259): `"<wall ms>-<n>"`. */
const lossKey = "1796884910031-1";

/** The key of another loss of the same page. */
const otherKey = "1796884910031-2";

/**
 * The engine's line of a loss, logged in the same call as the lifecycle push (`renderer/loss.ts`).
 *
 * @param lossId - The key of the loss, of any type the test needs.
 * @returns The entry.
 */
const lostNow = (lossId: unknown): LogEntry => ({
  level: "error",
  event: "renderer:gpu-lost",
  data: { lossId, at: 1, kind: "webgl", reason: "webglcontextlost", path: enginePath, freed: 3 },
  ts: 0
});

/**
 * The save the model hands out, with the player's analytics switch.
 *
 * @param analytics - The switch in the save.
 * @returns The reader of the two save documents.
 */
const snapshotOf = (analytics: boolean) => () => ({
  player: { settings: { analytics } },
  session: {}
});

/**
 * One run of the game: `onStart` over a context whose log trace holds `trace`, then the save loads
 * and the session begins, as the engine does after its own start.
 *
 * @param fake - The seams; the same fake carries the storage from one run to the next.
 * @param trace - What the log held when the plugin started.
 * @param beforeLoad - Runs with the sink and the state after the start and before the save loads.
 * @param analytics - The switch in the save: off opens no session.
 * @returns The hooks, the sink `onStart` added, and the parts.
 */
const runOf = (
  fake: Fake,
  trace: LogEntry[] = [],
  beforeLoad: (sink: LogSink, state: State) => void = () => undefined,
  analytics = true
) => {
  const snapshot = snapshotOf(analytics);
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
  beforeLoad(sink, parts.state);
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
    // Only what a start reads: no session id, no time.
    expect(JSON.parse(fake.stored.get(noteKey) ?? "")).toEqual({ reloaded: false });

    run.hooks["lifecycle:changed"](lost("pop"));
    expect(lossesOf(run.state).map(({ a }) => a.handled)).toEqual([true]);
    expect(fake.stored.has(noteKey)).toBe(false);

    const next = runOf(fake);
    next.kit.transport.pack();
    expect(lossesOf(next.state)).toEqual([]);
  });

  // Bug: a loss that reloaded the page is never recorded, or counts as unhandled; or the engine's
  // entry is missed: logged before the plugin's sink existed (the screen set starts first, the live
  // order), or through the sink before the session opened (the plugin listed before the renderer);
  // or the entry's data (its path) reaches the record. The record is decided when the session
  // opens: the engine logs the entry in the renderer's start, and the save loads in `flow.run()`,
  // after every plugin started, so an entry after the open has no live order and changes nothing.
  it.each([
    { when: "before the plugin started (in the trace)", where: "trace", handled: true },
    { when: "through the sink before the session opened", where: "early", handled: true },
    {
      when: "through the sink after the session opened (no live order)",
      where: "late",
      handled: false
    }
  ])("push, then a start with the reload entry $when: one record at the open", ({
    where,
    handled
  }) => {
    const fake = fakeSeams();
    runOf(fake).hooks["lifecycle:changed"](lost("push"));

    const next = runOf(fake, where === "trace" ? [lostBefore(true)] : [], sink => {
      if (where === "early") sink.write(lostBefore(true));
    });

    // Written when the session opened, before any pack.
    expect(lossesOf(next.state)).toHaveLength(1);
    if (where === "late") next.sink.write(lostBefore(true));
    next.kit.transport.pack();

    const losses = lossesOf(next.state);
    expect(losses.map(({ a }) => a)).toEqual([lateFields(handled)]);
    expect(JSON.stringify(next.state.transport.queue)).not.toContain(enginePath);
    expect(fake.stored.has(noteKey)).toBe(false);
  });

  // Bug: a game that stayed stuck on a lost GPU and was closed is counted as handled, or not at
  // all; or an entry of a loss that did not reload counts as a reload.
  it("push, then a start without the reload entry: one record at the session's open, unhandled", () => {
    const fake = fakeSeams();
    runOf(fake).hooks["lifecycle:changed"](lost("push"));

    const next = runOf(fake, [lostBefore(false)]);
    expect(lossesOf(next.state)).toHaveLength(1);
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
    { kind: "a reload mark of the wrong type", stored: JSON.stringify({ reloaded: "yes" }) },
    {
      kind: "no reload mark (the session and time of an earlier build)",
      stored: JSON.stringify({ session: "s-1", at: 1 })
    },
    { kind: "a reload mark that is null", stored: '{"reloaded":null}' }
  ])("a note of $kind records nothing and is removed", ({ stored }) => {
    const fake = fakeSeams();
    fake.stored.set(noteKey, stored);

    const next = runOf(fake, [lostBefore(true)]);
    next.kit.transport.pack();

    expect(lossesOf(next.state)).toEqual([]);
    expect(fake.stored.has(noteKey)).toBe(false);
  });

  // Bug: the note of a loss outlives the deletion of the player's data or the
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

  // Bug (F1, consent): a loss while collection is off (consent off, the server's control, the
  // fuse) still leaves the note and the mark, so it is recorded once collection is back on, at the
  // pop, or at the next start.
  it.each([
    { end: "popped after collection came back on", pop: true },
    { end: "never popped (the game was closed)", pop: false }
  ])("a push with collection off leaves nothing: $end", ({ pop }) => {
    const fake = fakeSeams();
    const run = runOf(fake, [], undefined, false);
    expect(run.state.core.on).toBe(false);

    run.hooks["lifecycle:changed"](lost("push"));
    expect(fake.stored.has(noteKey)).toBe(false);

    applyConsent(run.scope, run.kit, true);
    if (pop) run.hooks["lifecycle:changed"](lost("pop"));
    run.kit.transport.pack();
    expect(lossesOf(run.state)).toEqual([]);

    const next = runOf(fake);
    next.kit.transport.pack();
    expect(lossesOf(next.state)).toEqual([]);
  });

  // Bug (F2): consent going off or `forget()` removes the note but keeps the mark of this run's
  // loss, so its pop records it under the new session.
  it.each([
    {
      how: "consent off then on",
      wipe: (run: ReturnType<typeof runOf>) => {
        applyConsent(run.scope, run.kit, false);
        applyConsent(run.scope, run.kit, true);
      }
    },
    { how: "forget()", wipe: (run: ReturnType<typeof runOf>) => run.kit.forget.request() }
  ])("push, $how, then the pop: no error.gpu-lost", ({ wipe }) => {
    const fake = fakeSeams();
    const run = runOf(fake);
    run.hooks["lifecycle:changed"](lost("push"));

    wipe(run);
    run.hooks["lifecycle:changed"](lost("pop"));
    run.kit.transport.pack();

    expect(lossesOf(run.state)).toEqual([]);
    expect(fake.stored.has(noteKey)).toBe(false);
  });

  // Bug (F2): `forget()` at a start that found the last run's note removes the note but keeps the
  // mark of the late record, so the loss is recorded under the new player id once collection is on.
  it("push, a next start with consent off, forget(), consent on: no error.gpu-lost", () => {
    const fake = fakeSeams();
    runOf(fake).hooks["lifecycle:changed"](lost("push"));

    const next = runOf(fake, [lostBefore(true)], undefined, false);
    next.kit.forget.request();
    applyConsent(next.scope, next.kit, true);
    next.kit.transport.pack();

    expect(next.state.sessions.session).toBeDefined();
    expect(lossesOf(next.state)).toEqual([]);
    expect(fake.stored.has(noteKey)).toBe(false);
  });

  // Bug (F5): a save that loads with consent already off sets the switch directly, not through
  // `applyConsent`, so the note and the mark of the last run's loss stay and are recorded once
  // consent turns on, in this run or a later one: a player who said no has a note kept.
  it("push, a next start whose save has consent off, then consent on, then another start: no error.gpu-lost", () => {
    const fake = fakeSeams();
    runOf(fake).hooks["lifecycle:changed"](lost("push"));
    expect(fake.stored.has(noteKey)).toBe(true);

    const closed = runOf(fake, [lostBefore(true)], undefined, false);
    expect(closed.state.sessions.session).toBeUndefined();
    expect(fake.stored.has(noteKey)).toBe(false);

    applyConsent(closed.scope, closed.kit, true);
    expect(closed.state.sessions.session).toBeDefined();
    closed.kit.transport.pack();
    expect(lossesOf(closed.state)).toEqual([]);

    const next = runOf(fake);
    next.kit.transport.pack();
    expect(lossesOf(next.state)).toEqual([]);
    expect(fake.stored.has(noteKey)).toBe(false);
  });

  // Bug (F3): the next start removes the note when it reads it and the record waits for a session,
  // so a start that opens none loses the loss, and the engine's entry, logged once, with it.
  it.each([
    { kind: "reloaded", trace: [lostBefore(true)], handled: true },
    { kind: "not reloaded", trace: [lostBefore(false)], handled: false }
  ])("push, a start that opens no session, then another start: one record ($kind)", ({
    trace,
    handled
  }) => {
    const fake = fakeSeams();
    runOf(fake).hooks["lifecycle:changed"](lost("push"));

    // No session by the server's `collect: false`, not by consent: only consent off drops the note.
    const closed = runOf(fake, trace, (_sink, state) => {
      state.transport.control = { ...state.transport.control, collect: false };
    });
    expect(closed.state.sessions.session).toBeUndefined();
    closed.kit.transport.pack();
    expect(lossesOf(closed.state)).toEqual([]);
    expect(fake.stored.has(noteKey)).toBe(true);

    // The engine logs its entry once: the next start has none and reads the note's mark.
    const next = runOf(fake);
    next.kit.transport.pack();
    expect(lossesOf(next.state).map(({ a }) => a)).toEqual([lateFields(handled)]);
    expect(fake.stored.has(noteKey)).toBe(false);

    // Once: a later start holds only the packet the run before queued, nothing new.
    const after = runOf(fake);
    after.kit.transport.pack();
    expect(lossesOf(after.state)).toEqual(lossesOf(next.state));
  });

  // Bug (F4): the late record waits for the first pack, so a loss of the new run pushed and popped
  // before it takes the error key: the earlier unhandled loss becomes a count and the one record
  // says handled.
  it("a late unhandled loss, then a push and pop in the new run: the late record keeps handled: false", () => {
    const fake = fakeSeams();
    runOf(fake).hooks["lifecycle:changed"](lost("push"));

    const next = runOf(fake);
    next.hooks["lifecycle:changed"](lost("push"));
    next.hooks["lifecycle:changed"](lost("pop"));
    next.kit.transport.pack();

    expect(lossesOf(next.state).map(({ a }) => a)).toEqual([lateFields(false)]);
    expect([...next.state.errors.errors.values()]).toEqual([2]);
  });
});

/**
 * A run that loses the GPU with collection on and is closed there: the push, then the engine's line
 * of the loss with its key.
 *
 * @param fake - The seams that carry the storage to the next run.
 * @param lossId - The key in the engine's line.
 */
const loseWith = (fake: Fake, lossId: unknown): void => {
  const run = runOf(fake);
  run.hooks["lifecycle:changed"](lost("push"));
  run.sink.write(lostNow(lossId));
};

describe("errors: a lost GPU is matched to the engine's entry by the key of the loss", () => {
  // Bug: the key of the loss is not kept, so the next start cannot tell its own entry from another
  // loss's; or the engine's line brings its other fields (the path) into the note.
  it("the engine's line of an open loss adds its key to the note, and nothing else of the line", () => {
    const fake = fakeSeams();
    loseWith(fake, lossKey);

    expect(JSON.parse(fake.stored.get(noteKey) ?? "")).toEqual({
      reloaded: false,
      lossId: lossKey
    });
  });

  // Bug: the kernel runs only an event's first hook inside `emit`, so in a game the engine's line
  // reaches the sink before this plugin's `lifecycle:changed` hook: a key taken only while the loss
  // is already open is dropped, and every note is written without one. Or the key of a loss that
  // ended (popped, or pushed with collection off) is given to the next loss.
  it("the engine's line before the push gives the same note, and a key never passes to a later loss", () => {
    const fake = fakeSeams();
    const run = runOf(fake);
    run.sink.write(lostNow(lossKey));
    expect(fake.stored.has(noteKey)).toBe(false);

    run.hooks["lifecycle:changed"](lost("push"));
    expect(JSON.parse(fake.stored.get(noteKey) ?? "")).toEqual({
      reloaded: false,
      lossId: lossKey
    });

    // The loss ended; the next one comes from an engine line without a key.
    run.hooks["lifecycle:changed"](lost("pop"));
    run.hooks["lifecycle:changed"](lost("push"));
    expect(JSON.parse(fake.stored.get(noteKey) ?? "")).toEqual({ reloaded: false });
  });

  it("the key of a loss while collection was off is not given to a later loss", () => {
    const fake = fakeSeams();
    const run = runOf(fake, [], undefined, false);
    run.sink.write(lostNow(lossKey));
    run.hooks["lifecycle:changed"](lost("push"));

    applyConsent(run.scope, run.kit, true);
    run.hooks["lifecycle:changed"](lost("push"));
    expect(JSON.parse(fake.stored.get(noteKey) ?? "")).toEqual({ reloaded: false });
  });

  // Bug: a key of any size or type is stored (the note grows without bound), or the line of a loss
  // leaves a note while collection is off or with no loss open.
  it.each([
    { kind: "65 characters", lossId: "9".repeat(65) },
    { kind: "an empty string", lossId: "" },
    { kind: "a number", lossId: 17 }
  ])("a key of $kind is not kept: the note stays as without one", ({ lossId }) => {
    const fake = fakeSeams();
    loseWith(fake, lossId);

    expect(JSON.parse(fake.stored.get(noteKey) ?? "")).toEqual({ reloaded: false });
  });

  it("a key of 64 characters is kept", () => {
    const fake = fakeSeams();
    loseWith(fake, "9".repeat(64));

    expect(JSON.parse(fake.stored.get(noteKey) ?? "")).toEqual({
      reloaded: false,
      lossId: "9".repeat(64)
    });
  });

  it.each([
    { when: "collection is off", analytics: false, push: true },
    { when: "no loss is open", analytics: true, push: false }
  ])("the engine's line leaves no note while $when", ({ analytics, push }) => {
    const fake = fakeSeams();
    const run = runOf(fake, [], undefined, analytics);
    if (push) run.hooks["lifecycle:changed"](lost("push"));
    run.sink.write(lostNow(lossKey));

    expect(fake.stored.has(noteKey)).toBe(false);
  });

  // Bug (the limit of 0.0.7): the reload of another loss marks the waiting one as handled; or the
  // loss's own reload entry is not taken; or a loss whose every restore failed counts as handled
  // because the engine had set `reloaded` before the page left.
  it.each([
    { entry: "its own reload entry", more: { lossId: lossKey }, handled: true },
    { entry: "the reload entry of another loss", more: { lossId: otherKey }, handled: false },
    { entry: "a reload entry with no key", more: {}, handled: false },
    {
      entry: "its own entry with restoreFailed",
      more: { lossId: lossKey, restoreFailed: true },
      handled: false
    }
  ])("a loss with a key, then a start with $entry: handled $handled", ({ more, handled }) => {
    const fake = fakeSeams();
    loseWith(fake, lossKey);

    const next = runOf(fake, [lostBefore(true, more)]);
    next.kit.transport.pack();

    expect(lossesOf(next.state).map(({ a }) => a)).toEqual([lateFields(handled)]);
    expect(JSON.stringify(next.state.transport.queue)).not.toContain(lossKey);
    expect(fake.stored.has(noteKey)).toBe(false);
  });

  // Bug: its own entry among the entries of other losses is missed, or the first entry decides.
  it("its own reload entry is found among the entries of other losses", () => {
    const fake = fakeSeams();
    loseWith(fake, lossKey);

    const next = runOf(fake, [
      lostBefore(false, { lossId: otherKey }),
      lostBefore(true, { lossId: lossKey })
    ]);
    next.kit.transport.pack();

    expect(lossesOf(next.state).map(({ a }) => a)).toEqual([lateFields(true)]);
  });

  // Bug: a note without a key (an older engine, or one 0.0.7 wrote) no longer takes the engine's
  // reload entry once the engine gives keys, so every reloaded loss of the upgrade counts unhandled.
  it("a note without a key takes any reload entry, as 0.0.7", () => {
    const fake = fakeSeams();
    fake.stored.set(noteKey, JSON.stringify({ reloaded: false }));

    const next = runOf(fake, [lostBefore(true, { lossId: otherKey })]);
    next.kit.transport.pack();

    expect(lossesOf(next.state).map(({ a }) => a)).toEqual([lateFields(true)]);
  });

  // Bug: a start that opens no session writes the reload into the note and drops the key, or keeps
  // nothing, so the later start takes another loss's entry or loses the reload.
  it("a start that opens no session keeps the key with the reload; the next start records it once", () => {
    const fake = fakeSeams();
    loseWith(fake, lossKey);

    const closed = runOf(fake, [lostBefore(true, { lossId: lossKey })], (_sink, state) => {
      state.transport.control = { ...state.transport.control, collect: false };
    });
    expect(lossesOf(closed.state)).toEqual([]);
    expect(JSON.parse(fake.stored.get(noteKey) ?? "")).toEqual({ reloaded: true, lossId: lossKey });

    const next = runOf(fake);
    next.kit.transport.pack();
    expect(lossesOf(next.state).map(({ a }) => a)).toEqual([lateFields(true)]);
    expect(fake.stored.has(noteKey)).toBe(false);
  });

  // Bug: a note whose key was damaged or written by another program is matched or kept.
  it.each([
    { kind: "a number", lossId: "17" },
    { kind: "an empty string", lossId: '""' },
    { kind: "65 characters", lossId: `"${"9".repeat(65)}"` },
    { kind: "null", lossId: "null" }
  ])("a note whose key is $kind records nothing and is removed", ({ lossId }) => {
    const fake = fakeSeams();
    fake.stored.set(noteKey, `{"reloaded":false,"lossId":${lossId}}`);

    const next = runOf(fake, [lostBefore(true)]);
    next.kit.transport.pack();

    expect(lossesOf(next.state)).toEqual([]);
    expect(fake.stored.has(noteKey)).toBe(false);
  });

  // Bug: consent going off or `forget()` leaves the key of this run's loss behind.
  it("forget() after a loss with a key removes the note", () => {
    const fake = fakeSeams();
    const run = runOf(fake);
    run.hooks["lifecycle:changed"](lost("push"));
    run.sink.write(lostNow(lossKey));

    run.kit.forget.request();
    run.sink.write(lostNow(lossKey));

    expect(fake.stored.has(noteKey)).toBe(false);
  });
});
