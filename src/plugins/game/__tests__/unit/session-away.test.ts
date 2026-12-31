import { describe, expect, it } from "vitest";
import { limits } from "../../../../protocol";
import { createKit } from "../../kit";
import type { GameContext, Scope, State } from "../../types";
import { type Fake, fakeSeams, setup } from "../fixtures/scope";

/** One second in milliseconds. */
const second = 1000;

/** What the engine's pause stack answers in a test. */
type Reasons = () => readonly string[];

/**
 * A host with the pause stack of the engine and a save behind its model.
 *
 * @param reasons - The answer of `lifecycle.reasons()`.
 * @returns The host.
 */
const hostOf = (reasons: Reasons): GameContext =>
  ({
    require: () => ({ reasons, store: { snapshot: () => ({ player: {}, session: {} }) } }),
    emit: () => undefined,
    has: () => false,
    env: { get: () => undefined }
  }) as unknown as GameContext;

/**
 * One start of the game: the storage is read, the save is loaded and the session begins while the
 * engine's pause stack answers `reasons`.
 *
 * @param fake - The seams; the same fake carries the storage from one start to the next.
 * @param reasons - The answer of `lifecycle.reasons()`.
 * @param before - What to set in the state before the session begins.
 * @returns The kit, the state and the seams.
 */
const startOf = (
  fake: Fake,
  reasons: Reasons = () => [],
  before: (state: State) => void = () => undefined
) => {
  const parts = setup(fake, { state: () => "L1 X0" });
  const scope: Scope = { ...parts.scope, host: hostOf(reasons) };
  const kit = createKit(scope);
  parts.state.core.started = true;
  parts.state.core.consent = true;
  kit.transport.load();
  before(parts.state);
  kit.sessions.begin();
  return { fake, kit, state: parts.state };
};

/** The parts of one start. */
type Parts = ReturnType<typeof startOf>;

/**
 * A start with the app in the background, and the pause stack a test may empty.
 *
 * @param fake - The seams.
 * @returns The parts, and the resume: the reason leaves the stack, then the event comes.
 */
const launchedAway = (fake: Fake) => {
  let held: readonly string[] = ["background"];
  const parts = startOf(fake, () => held);
  const resume = () => {
    held = [];
    parts.kit.sessions.changed({
      reason: "background",
      action: "pop",
      reasons: [],
      paused: false,
      resumed: true
    });
  };
  return { ...parts, resume };
};

/**
 * Time passes: the tick counter and the device clock move.
 *
 * @param fake - The seams.
 * @param ticks - Milliseconds of the tick counter.
 * @param clock - Milliseconds of the device clock; the ticks by default.
 */
const pass = (fake: Fake, ticks: number, clock = ticks) => {
  fake.clock.ticks += ticks;
  fake.clock.now += clock;
};

/**
 * The records the collector holds: in the queued packets, then in the buffer.
 *
 * @param state - The plugin state.
 * @returns The name and the fields of each record, in order.
 */
const recordsOf = (state: State) =>
  [
    ...state.transport.queue.flatMap(
      entry => (JSON.parse(entry.body) as { records: typeof state.records.buffer }).records
    ),
    ...state.records.buffer
  ].map(({ name, a }) => ({ name, a }));

/**
 * The late `session.end` the next start writes for the session of `parts`, killed as it is now.
 *
 * @param parts - The killed run.
 * @returns The fields of the record.
 */
const lateEndAfter = (parts: Parts) => startOf(parts.fake).state.records.buffer[0]?.a;

describe("sessions: a session that begins in the background", () => {
  // Bug: the system starts the app in the background and kills it there, and the next start calls
  // it `abnormal`, an end nobody can explain. Also: a state text or a record appears for a
  // background that had no event.
  it("killed there it reads exited with no state, and the start added no record and no packet", () => {
    const parts = launchedAway(fakeSeams());
    const id = parts.state.sessions.session?.id;
    expect(recordsOf(parts.state)).toEqual([]);
    expect(parts.fake.requests).toEqual([]);
    pass(parts.fake, 7 * second);

    expect(lateEndAfter(parts)).toEqual({ status: "exited", session: id, seconds: 0, ago: 7 });
  });

  // Bug: the mark of the first background stays after the player opened the app, and a kill on
  // screen is hidden as `exited`.
  it("resumed in time and killed on screen it reads abnormal", () => {
    const parts = launchedAway(fakeSeams());
    const id = parts.state.sessions.session?.id;
    pass(parts.fake, 29 * second);
    parts.resume();

    expect(parts.state.sessions.session?.id).toBe(id);
    expect(recordsOf(parts.state).map(({ name }) => name)).toEqual(["session.resume"]);
    expect(lateEndAfter(parts)).toMatchObject({ status: "abnormal", session: id });
  });

  // Bug: the wait in the background before the first look counts as play.
  it("resumed in time its length leaves out the time before the resume", () => {
    const parts = launchedAway(fakeSeams());
    pass(parts.fake, 20 * second);
    parts.resume();
    pass(parts.fake, 50 * second);
    parts.kit.sessions.end("ok");

    expect(recordsOf(parts.state).at(-1)).toEqual({
      name: "session.end",
      a: { status: "ok", seconds: 50 }
    });
  });

  // Bug: a phone that woke the app at night and was opened in the morning gives one session of a
  // whole night, also when the tick counter stood still in the sleep.
  it.each([
    { kind: "both clocks moved", ticks: 31 * second },
    { kind: "the ticks stood still", ticks: 0 }
  ])("resumed after the limit it ends exited and a new session begins on screen ($kind)", ({
    ticks
  }) => {
    const parts = launchedAway(fakeSeams());
    const first = parts.state.sessions.session?.id;
    pass(parts.fake, ticks, 31 * second);
    parts.resume();

    expect(recordsOf(parts.state).at(-1)).toEqual({
      name: "session.end",
      a: { status: "exited", seconds: 0 }
    });
    expect(parts.state.sessions.session?.id).not.toBe(first);
    expect(lateEndAfter(parts)).toMatchObject({ status: "abnormal" });
  });

  // Bug: `firstScreenMs` holds the hours the app waited in the background, or the start loses the
  // player's state with it.
  it.each([
    { kind: "in time", away: 20 * second },
    { kind: "after the limit", away: 31 * second }
  ])("the first screen after a resume $kind writes session.start with its state and no firstScreenMs", ({
    away
  }) => {
    const parts = launchedAway(fakeSeams());
    pass(parts.fake, away);
    parts.resume();
    parts.kit.sessions.rest();

    expect(parts.state.records.buffer.at(-1)).toMatchObject({ name: "session.start" });
    expect(parts.state.records.buffer.at(-1)?.a).toEqual({ clock: "device", state: "L1 X0" });
  });

  // Bug: an advertisement or a system dialog over the start is taken for the background, so a
  // crash behind it is hidden, and the launch time is lost.
  it("a pause for another reason leaves it in the foreground, with firstScreenMs", () => {
    const parts = startOf(fakeSeams(), () => ["ad"]);
    parts.kit.sessions.rest();

    expect(parts.state.records.buffer.at(-1)?.a).toMatchObject({ firstScreenMs: 1000 });
    expect(lateEndAfter(parts)).toMatchObject({ status: "abnormal" });
  });

  // Bug: a fault of the pause stack throws into the game, costs the session, or passes unseen.
  it("a pause stack that throws gives a session in the foreground and one counted failure", () => {
    const parts = startOf(fakeSeams(), () => {
      throw new Error("no stack");
    });

    expect(parts.state.guard.failures).toBe(1);
    expect(parts.state.core.on).toBe(true);
    expect(lateEndAfter(parts)).toMatchObject({ status: "abnormal" });
  });

  // Bug: the failure that blows the fuse happens while a session opens, and the opening switches
  // the collector on again behind the blown fuse.
  it("a pause stack whose throw blows the fuse opens no session", () => {
    const parts = startOf(
      fakeSeams(),
      () => {
        throw new Error("no stack");
      },
      state => {
        state.guard.failures = limits.fuse - 1;
      }
    );

    expect(parts.state.core.on).toBe(false);
    expect(parts.state.sessions.session).toBeUndefined();
  });
});
