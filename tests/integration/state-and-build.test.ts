// Contract 0.12.0 end to end: the game plugin builds a `state` text and a `from.commit`, signs the
// packet and posts it; the server plugin takes it through the real ingest path of a local D1 (the
// game's `seams.fetch` is the server's `ingest.accept`); `players.history` shows what was stored.
import { describe, expect, it, vi } from "vitest";
import {
  drain,
  fakeSeams,
  schema as gameSchema,
  setup
} from "../../src/plugins/game/__tests__/fixtures/scope";
import { createKit } from "../../src/plugins/game/kit";
import type { GameContext, Scope, StateReader } from "../../src/plugins/game/types";
import {
  at,
  bench,
  playerA,
  project,
  projectKey
} from "../../src/plugins/server/__tests__/integration/harness";
import { readHttp } from "../../src/plugins/server/__tests__/integration/read-bench";

/** One second in milliseconds. */
const second = 1000;

/** The committed player document the game's model holds. */
const committed = { wallet: { crystals: 100 }, tutorial: { step: "" } };

/** The session document of the game's save. */
const sessionDocument = { turn: 2 };

/**
 * The snapshot of the game's save, as the engine's `store.snapshot()` answers it.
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

/** One row of the history, the part this test reads. */
type Row = {
  record: { name: string; a: Record<string, unknown> };
  build: number;
  commit: string | null;
};

describe("a game's state and commit, from the phone to the history", { timeout: 30_000 }, () => {
  // Bug: the two halves agree with themselves and not with each other: a pattern on the phone that
  // the server refuses (or cuts), a `from.commit` the server's `cleanPacket` leaves out, or a
  // `build`/`commit` that the history rows do not carry.
  it("is accepted, and players.history shows the state on the session rows and the build and the commit on every row", async () => {
    const test = await bench();
    at("2026-12-05T10:00:00Z");

    // The game's network is the server's ingest: every answer the game gets is the real one.
    const fake = fakeSeams();
    fake.clock.now = Date.UTC(2026, 11, 5, 10);
    fake.ids.push(playerA);
    const answers: { status: number; body: Record<string, unknown> }[] = [];
    fake.seams.fetch = async (url, init) => {
      const response = await test.app.analytics.ingest.accept(
        test.env,
        test.exec,
        new Request(url, {
          method: init.method,
          headers: { "content-type": "text/plain;charset=UTF-8" },
          ...(init.body === undefined ? {} : { body: init.body })
        })
      );
      const text = await response.text();
      answers.push({ status: response.status, body: JSON.parse(text) });
      return { status: response.status, text: () => Promise.resolve(text) };
    };

    const reader = vi
      .fn<StateReader>()
      .mockReturnValueOnce("L12 X15 E05:4/tea")
      .mockReturnValueOnce("L13 X2 E05:5/tea")
      .mockReturnValue("L14");
    const parts = setup(fake, {
      schema: gameSchema,
      project,
      key: projectKey,
      commit: "a1b2c3d-dirty",
      state: reader
    });
    const scope: Scope = { ...parts.scope, host: hostOf() };
    const kit = createKit(scope);
    parts.state.core.started = true;
    parts.state.core.consent = true;
    kit.transport.load();
    kit.sessions.begin();
    parts.state.transport.network.open = true;

    // The first screen writes the start; a progress step; the app goes to the background (the
    // packet goes out and the state of that moment is kept) and comes back after too long.
    kit.sessions.rest();
    kit.records.track({
      name: "progress.start",
      fields: { track: "main", step: "intro", attempt: 1 }
    });
    fake.clock.ticks += 42 * second;
    kit.sessions.changed({
      reason: "background",
      action: "push",
      reasons: ["background"],
      paused: true,
      resumed: false
    });
    // The real ingest is slower than a turn of timers: wait for the answer, then let it settle.
    await vi.waitFor(() => expect(answers).toHaveLength(1), { timeout: 10_000 });
    await drain();
    fake.clock.ticks += 31 * second;
    fake.clock.now += 31 * second;
    kit.sessions.changed({
      reason: "background",
      action: "pop",
      reasons: [],
      paused: false,
      resumed: true
    });
    kit.transport.send();
    await vi.waitFor(() => expect(answers).toHaveLength(2), { timeout: 10_000 });

    expect(answers.map(answer => [answer.status, answer.body.status])).toEqual([
      [200, "accepted"],
      [200, "accepted"]
    ]);
    // The start, the background and the new session's start: the function ran once for each.
    expect(reader).toHaveBeenCalledTimes(3);

    const history = await readHttp(test, "admin", `/v1/read/projects/${project}/players/history`, {
      player: playerA
    });
    expect(history.status).toBe(200);
    const { rows } = history.body as { rows: Row[] };
    expect(rows.map(row => row.record.name).toSorted()).toEqual([
      "progress.start",
      "session.background",
      "session.end",
      "session.start"
    ]);
    for (const row of rows) {
      expect(row.build).toBe(31);
      expect(row.commit).toBe("a1b2c3d-dirty");
    }
    const byName = (name: string) => rows.find(row => row.record.name === name)?.record.a;
    expect(byName("session.start")).toMatchObject({ clock: "device", state: "L12 X15 E05:4/tea" });
    expect(byName("session.end")).toMatchObject({ status: "exited", state: "L13 X2 E05:5/tea" });
  });
});
