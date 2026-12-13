/* oxlint-disable unicorn/no-null -- `null` is one of the values a state function or a note may hold */
import { createHeadless } from "@moku-labs/game/testing";
import { describe, expect, it, vi } from "vitest";
import type { PacketRecord } from "../../../../protocol";
import { keptAt } from "../../../../protocol";
import { blown } from "../../fuse";
import { createKit } from "../../kit";
import { stop } from "../../lifecycle";
import type { Config, GameContext, Scope, State, StateReader } from "../../types";
import { testGame } from "../fixtures/game";
import {
  drain,
  type Fake,
  fakeSeams,
  idOf,
  noon,
  openControl,
  schema,
  sentPackets,
  setup
} from "../fixtures/scope";

/** One second in milliseconds. */
const second = 1000;

/** A player id of the alphabet of `state` only: no `_`, so only the id check can refuse it. */
const plainId = "Qm3x0c1bq7yJfT2aV9dKzA";

/** The committed player document the fake model holds. */
const committed = {
  wallet: { crystals: 100 },
  settings: { analytics: true },
  tutorial: { step: "" }
};

/** The session document of the fake model's save. */
const sessionDocument = { turn: 2 };

/**
 * The snapshot of the fake model's save, as the engine's `store.snapshot()` answers it.
 *
 * @returns The two documents and the random state.
 */
const snapshot = () => ({ player: committed, session: sessionDocument, rng: 7 });

/**
 * A host whose model answers the snapshot of the two documents.
 *
 * @returns The host.
 */
function hostOf(): GameContext {
  return {
    require: () => ({ store: { snapshot } }),
    emit: () => undefined,
    has: () => true,
    env: { get: () => undefined }
  } as unknown as GameContext;
}

/** What a test may set before the session begins. */
type Options = {
  fake?: Fake;
  patch?: Partial<Config>;
  before?: (state: State) => void;
};

/**
 * A started collector whose scope has a model behind its host, with an open session.
 *
 * @param reader - The state function of the config, or `undefined` for none.
 * @param options - The seams, config members, and what to set before the session begins.
 * @returns The scope, the kit, the state, the seams and the log.
 */
function play(reader: StateReader | undefined, options: Options = {}) {
  const parts = setup(options.fake ?? fakeSeams(), {
    ...options.patch,
    ...(reader === undefined ? {} : { state: reader })
  });
  const scope: Scope = { ...parts.scope, host: hostOf() };
  const kit = createKit(scope);
  parts.state.core.started = true;
  parts.state.core.consent = true;
  kit.transport.load();
  options.before?.(parts.state);
  kit.sessions.begin();
  return { ...parts, scope, kit };
}

/** The parts of a started collector. */
type Parts = ReturnType<typeof play>;

/**
 * The app goes to the background.
 *
 * @param parts - The collector.
 */
const toBackground = (parts: Parts) => {
  parts.kit.sessions.changed({
    reason: "background",
    action: "push",
    reasons: ["background"],
    paused: true,
    resumed: false
  });
};

/**
 * The app comes back from the background after some seconds.
 *
 * @param parts - The collector.
 * @param seconds - The seconds away.
 */
const toForeground = (parts: Parts, seconds: number) => {
  parts.fake.clock.ticks += seconds * second;
  parts.fake.clock.now += seconds * second;
  parts.kit.sessions.changed({
    reason: "background",
    action: "pop",
    reasons: [],
    paused: false,
    resumed: true
  });
};

/**
 * Every record of the queue and of the buffer, in order.
 *
 * @param state - The plugin state.
 * @returns The records.
 */
const recordsOf = (state: State): PacketRecord[] => [
  ...state.transport.queue.flatMap(
    entry => (JSON.parse(entry.body) as { records: PacketRecord[] }).records
  ),
  ...state.records.buffer
];

/**
 * The fields of every record of a name, in order.
 *
 * @param state - The plugin state.
 * @param name - The record name.
 * @returns The fields.
 */
const fieldsOf = (state: State, name: string) =>
  recordsOf(state)
    .filter(record => record.name === name)
    .map(record => record.a);

/**
 * The stored session note.
 *
 * @param fake - The seams.
 * @returns The note, or `undefined`.
 */
const noteOf = (fake: Fake): Record<string, unknown> | undefined => {
  const stored = fake.stored.get("trail");
  return stored === undefined ? undefined : (JSON.parse(stored) as Record<string, unknown>);
};

/**
 * Stores the note a previous run left.
 *
 * @param fake - The seams.
 * @param note - The members of the note.
 */
const leaveNote = (fake: Fake, note: Record<string, unknown>) => {
  fake.stored.set("trail", JSON.stringify({ id: "s-old", error: false, kept: true, ...note }));
};

/**
 * A state function that answers any value, typed as the config types it.
 *
 * @param value - What it returns.
 * @returns The function.
 */
const answering = (value: unknown) => vi.fn((() => value) as unknown as StateReader);

/** A state function that throws. */
const throwing = () =>
  vi.fn<StateReader>(() => {
    throw new TypeError("The save has no level.");
  });

/**
 * Seams whose first random id, the player id, is of the alphabet of `state` only.
 *
 * @returns The seams.
 */
function idFake(): Fake {
  const fake = fakeSeams();
  fake.ids.push(plainId);
  return fake;
}

/** A player id that `keptAt` leaves out at a sample of 2. */
const leftOut = Array.from({ length: 50 }, (_, index) => idOf(index + 100)).find(
  id => !keptAt(id, 2)
);

/** The ways a session's records are not taken: sampled out, the session family off. */
const notTaken: { kind: string; set: (fake: Fake) => void }[] = [
  {
    kind: "a player sampling leaves out",
    set: fake => {
      fake.ids.push(leftOut ?? "");
      fake.stored.set("control", JSON.stringify({ control: { ...openControl(), sample: 2 } }));
    }
  },
  {
    kind: "the session family off",
    set: fake => {
      fake.stored.set(
        "control",
        JSON.stringify({ control: { ...openControl(), off: ["session"] } })
      );
    }
  }
];

describe("sessions: the state text on session.start", () => {
  // Bug: the function is never reached through the engine (the hooks' kit has no host or reads
  // the wrong documents), so a real game sends no state, or the game's code gets the wrong save.
  it("G1 session.start carries the text the game's state function returns, and the function gets the committed player, the session document and the game time", async () => {
    const fake = fakeSeams();
    const reader = vi.fn<StateReader>(() => "L1 X0");
    const { app } = testGame({
      project: "mm",
      endpoint: "https://analytics.test",
      key: "k3y",
      version: "1.0.3",
      build: 31,
      schema,
      transport: { dev: "send" },
      seams: fake.seams,
      state: reader
    }).headless();
    const run = await createHeadless(app);
    // The engine emits no `flow:rest` for the start node: the first one comes back at `home`.
    await run.walk([{ at: "home", intent: "open" }]);
    await drain();

    const saved = app.model.store.snapshot();
    expect(reader).toHaveBeenCalledTimes(1);
    expect(reader).toHaveBeenCalledWith(saved.player, saved.session, noon);
    app.analytics.flush();
    await drain();
    const start = sentPackets(fake)
      .flatMap(packet => packet.records as PacketRecord[])
      .find(record => record.name === "session.start");
    expect(start?.a).toEqual({ firstScreenMs: 1000, clock: "device", state: "L1 X0" });
    await run.stop();
  });

  // Bug: the start written at `open` with the network open is taken for a late one and loses the
  // state, or the function gets the device clock while the game trusts the server's time.
  it("G22 a session.start written at open with the network already open carries the state, with one call", () => {
    const reader = vi.fn<StateReader>(() => "L1 X0");
    const serverNow = noon + 5000;
    const parts = play(reader, {
      before: state => {
        state.transport.network.open = true;
        state.clock.clock = { source: "server", serverNow, atTicks: 1000 };
      }
    });
    parts.kit.sessions.rest();

    expect(fieldsOf(parts.state, "session.start")).toEqual([{ clock: "server", state: "L1 X0" }]);
    expect(reader).toHaveBeenCalledTimes(1);
    expect(reader).toHaveBeenCalledWith(committed, sessionDocument, serverNow);
  });

  // Bug: the length check is off by one, or a text cut to 160 is sent, or a refused text counts
  // as a dropped record.
  it.each([
    { length: 160, sent: true },
    { length: 161, sent: false }
  ])("G3 a state of 160 characters is sent and one of 161 is left out, with the rest of the record unchanged and nothing counted as dropped ($length)", ({
    length,
    sent
  }) => {
    const text = "a".repeat(length);
    const plain = play(undefined);
    plain.kit.sessions.rest();
    const parts = play(answering(text));
    parts.kit.sessions.rest();

    const [start] = fieldsOf(parts.state, "session.start");
    expect(start).toEqual({
      firstScreenMs: 1000,
      clock: "device",
      ...(sent ? { state: text } : {})
    });
    expect(parts.state.core.dropped).toBe(plain.state.core.dropped);
    expect(parts.state.records.buffer.length).toBe(plain.state.records.buffer.length);
  });

  // Bug: the alphabet on the phone is wider than the server's, and a packet carries a state the
  // server drops (or `_` slips in).
  it.each([
    "L1_X",
    "L1 {x}",
    "уровень",
    "L1\nX"
  ])("G4 a state with a character outside the alphabet is left out (%j)", text => {
    const parts = play(answering(text));
    parts.kit.sessions.rest();
    expect(fieldsOf(parts.state, "session.start")).toEqual([
      { firstScreenMs: 1000, clock: "device" }
    ]);
  });

  // Bug: the game's function puts the player id into the text and the phone sends it.
  it("G5 a state that holds the player id is left out", () => {
    const withId = play(answering(`L1 ${plainId}`), { fake: idFake() });
    withId.kit.sessions.rest();
    expect(withId.state.sessions.session?.player).toBe(plainId);
    expect(fieldsOf(withId.state, "session.start")).toEqual([
      { firstScreenMs: 1000, clock: "device" }
    ]);

    const other = `L1 ${plainId.slice(0, -1)}B`;
    const near = play(answering(other), { fake: idFake() });
    near.kit.sessions.rest();
    expect(fieldsOf(near.state, "session.start")).toEqual([
      { firstScreenMs: 1000, clock: "device", state: other }
    ]);
  });

  // Bug: a throw of the game's code reaches the game, or counts toward the fuse (three such
  // sessions would switch analytics off), or is logged and becomes a record.
  it("G6 a state function that throws leaves the field out, writes the record, counts nothing toward the fuse and logs nothing", () => {
    const reader = throwing();
    const parts = play(reader);
    for (let run = 0; run < 3; run += 1) {
      parts.kit.sessions.rest();
      toBackground(parts);
      parts.kit.sessions.end("ok");
      expect(parts.state.guard.failures).toBe(0);
      parts.kit.sessions.begin();
    }

    expect(reader).toHaveBeenCalledTimes(6);
    expect(fieldsOf(parts.state, "session.start")[0]).toEqual({
      firstScreenMs: 1000,
      clock: "device"
    });
    expect(fieldsOf(parts.state, "session.end")).toHaveLength(3);
    expect(blown(parts.state)).toBe(false);
    expect(parts.state.core.on).toBe(true);
    expect(parts.state.core.dropped).toBe(0);
    expect(parts.log.warn).not.toHaveBeenCalled();
    expect(parts.log.error).not.toHaveBeenCalled();
    expect(parts.log.info).not.toHaveBeenCalled();
  });

  // Bug: a value that is not a text (an async function's promise among them) is sent or
  // stringified into the field.
  it.each([
    { kind: "a number", value: 12 },
    { kind: "undefined", value: undefined },
    { kind: "null", value: null },
    { kind: "an object", value: {} },
    { kind: "the empty text", value: "" },
    { kind: "a promise of a valid text", value: Promise.resolve("L1 X0") }
  ])("G7 a state function that returns something that is not a text, or the empty text, leaves the field out ($kind)", ({
    value
  }) => {
    const parts = play(answering(value));
    parts.kit.sessions.rest();
    expect(fieldsOf(parts.state, "session.start")).toEqual([
      { firstScreenMs: 1000, clock: "device" }
    ]);
  });

  // Bug: an async function's promise is taken for its text.
  it("G7 the return of an async state function leaves the field out", () => {
    const reader = vi.fn(async () => "L1 X0") as unknown as StateReader;
    const parts = play(reader);
    parts.kit.sessions.rest();
    expect(fieldsOf(parts.state, "session.start")).toEqual([
      { firstScreenMs: 1000, clock: "device" }
    ]);
  });

  // Bug: the promise of an async state function that rejects is left without a handler, so the
  // plugin's own `unhandledrejection` listener records the game's rejection as `error.rejection`
  // and the fuse of the errors module counts it. The unit scope has no errors module: the
  // process-level `unhandledRejection` event is what a missing handler raises here.
  it("G7 an async state function that rejects leaves the field out and leaves its rejection handled", async () => {
    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);
    try {
      // A plain function: `vi.fn` itself settles the promises it returns and would hide the bug.
      const reader = (async () => {
        throw new TypeError("The save has no level.");
      }) as unknown as StateReader;
      const parts = play(reader);
      parts.kit.sessions.rest();
      await drain();

      expect(unhandled).not.toHaveBeenCalled();
      expect(fieldsOf(parts.state, "session.start")).toEqual([
        { firstScreenMs: 1000, clock: "device" }
      ]);
      expect(recordsOf(parts.state).some(record => record.name === "error.rejection")).toBe(false);
      expect(parts.state.sessions.session?.error).toBe(false);
      expect(parts.state.guard.failures).toBe(0);
    } finally {
      process.off("unhandledRejection", unhandled);
    }
  });

  // Bug: a state function whose return value has a hostile `then` getter throws out of the plugin.
  it("G7 a state function that returns an object whose then getter throws leaves the field out", () => {
    const hostile = new Proxy(
      {},
      {
        get: (_target, key) => {
          if (key === "then") throw new TypeError("then is hostile");
          return undefined;
        }
      }
    );
    // A plain function: `vi.fn` would read the result's `then` itself.
    const parts = play((() => hostile) as unknown as StateReader);
    parts.kit.sessions.rest();
    expect(fieldsOf(parts.state, "session.start")).toEqual([
      { firstScreenMs: 1000, clock: "device" }
    ]);
  });

  // Bug: a start written late (before the first screen, with the network closed) calls the game's
  // code and carries a state the decision leaves out.
  it("G9 a late session.start carries no state", () => {
    const reader = vi.fn<StateReader>(() => "L1 X0");
    const parts = play(reader);
    parts.kit.sessions.announce();
    expect(fieldsOf(parts.state, "session.start")).toEqual([{ clock: "device" }]);
    expect(reader).not.toHaveBeenCalled();
  });

  // Bug: a game without a function sends an empty or default state, or the records change shape.
  it("G10 without a state function session.start and session.end are what they were", () => {
    const parts = play(undefined);
    parts.kit.sessions.rest();
    parts.fake.clock.ticks += 20 * second;
    toBackground(parts);
    parts.kit.sessions.end("ok");
    expect(fieldsOf(parts.state, "session.start")).toEqual([
      { firstScreenMs: 1000, clock: "device" }
    ]);
    expect(fieldsOf(parts.state, "session.end")).toEqual([{ status: "ok", seconds: 20 }]);
  });

  // Bug: the game's code runs for a start that is not taken: work on the game's thread for nothing.
  it.each(
    notTaken
  )("G11 the state function is not called when the record would not be taken ($kind)", ({
    set
  }) => {
    const fake = fakeSeams();
    set(fake);
    const reader = vi.fn<StateReader>(() => "L1 X0");
    const parts = play(reader, { fake });
    parts.kit.sessions.rest();
    expect(reader).not.toHaveBeenCalled();
  });
});

describe("sessions: the state of a background", () => {
  // Bug: an own end calls the function at the end, or carries the start's text, not the
  // background's at which the session ended.
  it("G2 the own end of a session that ended in the background carries the state of that background, not the one of the start, with no call at the end", () => {
    const reader = vi
      .fn<StateReader>()
      .mockReturnValueOnce("L1")
      .mockReturnValueOnce("L2")
      .mockReturnValueOnce("L3");
    const parts = play(reader);
    parts.kit.sessions.rest();
    toBackground(parts);
    toForeground(parts, 31);

    expect(fieldsOf(parts.state, "session.end")).toEqual([
      { status: "exited", seconds: 0, state: "L2" }
    ]);
    expect(reader).toHaveBeenCalledTimes(2);
    parts.kit.sessions.rest();
    expect(reader).toHaveBeenCalledTimes(3);
    expect(fieldsOf(parts.state, "session.start").map(fields => fields.state)).toEqual([
      "L1",
      "L3"
    ]);
  });

  // Bug: the note has no state, the function runs before the packet was asked to go (a slow or
  // throwing function would cost the flush), or each note write calls it again.
  it("G8 a background writes the state into the session note, with one call of the function, after the flush was asked", () => {
    const seen: { queued: number; note: Record<string, unknown> | undefined }[] = [];
    const fake = fakeSeams();
    const box: { state?: State } = {};
    const parts = play(
      vi.fn<StateReader>(() => {
        seen.push({ queued: box.state?.transport.queue.length ?? 0, note: noteOf(fake) });
        return "L1 X0";
      }),
      { fake }
    );
    box.state = parts.state;
    parts.kit.sessions.rest();
    seen.length = 0;
    parts.fake.clock.ticks += 42 * second;
    toBackground(parts);

    expect(seen).toHaveLength(1);
    expect(seen[0]?.queued).toBe(1);
    expect(seen[0]?.note).toMatchObject({ background: true, seconds: 42 });
    expect(seen[0]?.note).not.toHaveProperty("state");
    expect(noteOf(fake)).toMatchObject({ background: true, seconds: 42, state: "L1 X0" });

    parts.kit.sessions.markError();
    expect(seen).toHaveLength(1);
    expect(noteOf(fake)).toMatchObject({ error: true, seconds: 42, state: "L1 X0" });
  });

  // Bug: the late end of a session the system killed in the background drops the note's state.
  it("G16 the late session.end of a session killed in the background carries the state of its note", () => {
    const fake = fakeSeams();
    leaveNote(fake, { background: true, seconds: 42, state: "L7 X3" });
    const reader = vi.fn<StateReader>(() => "L1 X0");
    const parts = play(reader, { fake });

    expect(parts.state.records.buffer[0]).toMatchObject({ name: "session.end" });
    expect(parts.state.records.buffer[0]?.a).toEqual({
      status: "exited",
      session: "s-old",
      seconds: 42,
      state: "L7 X3"
    });
    expect(reader).not.toHaveBeenCalled();
  });

  // Bug: a note of an older install (no state) breaks the late end or gets a made-up state.
  it("G17 a note without state, as an older install wrote it, gives a late end without state", () => {
    const fake = fakeSeams();
    leaveNote(fake, { background: true, seconds: 42 });
    const parts = play(
      vi.fn<StateReader>(() => "L1 X0"),
      { fake }
    );
    const end = parts.state.records.buffer[0]?.a ?? {};
    expect("state" in end).toBe(false);
    expect(end).toEqual({ status: "exited", session: "s-old", seconds: 42 });
  });

  // Bug: a note damaged or written by hand sends a state the checks of the phone never saw, or
  // the player id inside it.
  it.each([
    { kind: "161 characters", value: "a".repeat(161) },
    { kind: "an underscore", value: "L7_X" },
    { kind: "the empty text", value: "" },
    { kind: "a number", value: 12 },
    { kind: "null", value: null },
    { kind: "the new session's player id", value: `L7 ${plainId}` }
  ])("G18 an invalid state in the note is left out of the late end and the rest of the end is written ($kind)", ({
    value
  }) => {
    const fake = idFake();
    leaveNote(fake, { background: true, seconds: 42, state: value });
    const parts = play(undefined, { fake });
    expect(parts.state.sessions.session?.player).toBe(plainId);
    expect(parts.state.records.buffer[0]?.a).toEqual({
      status: "exited",
      session: "s-old",
      seconds: 42
    });
  });

  // Bug: a resume keeps the background's text, so a note written in the foreground carries it.
  it("G19 a note written in the foreground has no state: after a resume the note loses it, and a session killed in the foreground ends late without state", () => {
    const fake = fakeSeams();
    const parts = play(
      vi.fn<StateReader>(() => "L1 X0"),
      { fake }
    );
    parts.kit.sessions.rest();
    toBackground(parts);
    expect(noteOf(fake)).toMatchObject({ state: "L1 X0" });
    toForeground(parts, 10);

    const note = noteOf(fake);
    expect(note).toMatchObject({ background: false });
    expect(note).not.toHaveProperty("seconds");
    expect(note).not.toHaveProperty("state");

    const next = play(undefined, { fake });
    expect(next.state.records.buffer[0]?.a).toEqual({
      status: "abnormal",
      session: parts.state.sessions.session?.id,
      ago: 0
    });
  });

  // Bug: a failing function at a background changes the note, the record or the flush, counts
  // toward the fuse, or lets the text of an earlier background reach this one.
  it.each([
    { kind: "throws", reader: throwing },
    { kind: "returns an invalid text", reader: () => answering("L1_X") }
  ])("G20 a state function that throws or returns an invalid text at a background leaves the note as it was written before the call, and the session.background record and the flush are as today ($kind)", ({
    reader
  }) => {
    const plain = play(undefined);
    const parts = play(reader());
    for (const each of [plain, parts]) {
      each.kit.sessions.rest();
      each.fake.clock.ticks += 42 * second;
      toBackground(each);
    }

    expect(noteOf(parts.fake)).toEqual(noteOf(plain.fake));
    expect(parts.state.transport.queue).toEqual(plain.state.transport.queue);
    expect(parts.state.records.buffer).toEqual(plain.state.records.buffer);
    expect(parts.state.guard.failures).toBe(0);
    expect(parts.log.warn).not.toHaveBeenCalled();
  });

  // Bug: the text of an earlier background is left in the state and reaches this background's note
  // and end when the function fails.
  it("G20 a text left from an earlier background does not reach the note or the end when the function throws", () => {
    const parts = play(throwing());
    parts.kit.sessions.rest();
    parts.state.sessions.backgroundState = "L0";
    toBackground(parts);
    expect(noteOf(parts.fake)).not.toHaveProperty("state");
    parts.kit.sessions.end("ok");
    expect(fieldsOf(parts.state, "session.end")).toEqual([{ status: "ok", seconds: 0 }]);
  });

  // Bug: the game's code runs at a background whose end would not be taken.
  it.each(
    notTaken
  )("G21 a session that is not kept or whose session family is off does not call the function at a background ($kind)", ({
    set
  }) => {
    const fake = fakeSeams();
    set(fake);
    const reader = vi.fn<StateReader>(() => "L1 X0");
    const parts = play(reader, { fake });
    toBackground(parts);
    expect(reader).not.toHaveBeenCalled();
    expect(noteOf(fake)).not.toHaveProperty("state");
  });

  // Bug: the end at a stop calls the game's code (there is no save to read in onStop), or an end
  // in the foreground carries a state.
  it.each([
    { kind: "the foreground", away: false, state: undefined, calls: 1 },
    { kind: "the background", away: true, state: "L2", calls: 2 }
  ])("G12 at onStop in $kind the session ends ok with the state of its last background only, and the function is not called at a stop", ({
    away,
    state,
    calls
  }) => {
    const reader = vi.fn<StateReader>().mockReturnValueOnce("L1").mockReturnValue("L2");
    const parts = play(reader);
    parts.kit.sessions.rest();
    parts.fake.clock.ticks += 20 * second;
    if (away) toBackground(parts);
    stop({ global: {}, config: parts.scope.config, state: parts.state });

    expect(fieldsOf(parts.state, "session.end")).toEqual([
      { status: "ok", seconds: 20, ...(state === undefined ? {} : { state }) }
    ]);
    expect(reader).toHaveBeenCalledTimes(calls);
  });
});
