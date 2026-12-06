import { describe, expect, it } from "vitest";
import { keptAt } from "../../../../protocol";
import { fakeSeams, idOf, openControl, started } from "../fixtures/scope";

const trail = { id: "s-old", start: 0, t: 40, background: false, error: false, kept: true };

describe("sessions", () => {
  // Bug: a killed session is closed with the wrong status, so crash-free numbers lie.
  it.each([
    { left: { background: true }, status: "exited" },
    { left: { error: true }, status: "unhandled" },
    { left: { reason: "out-of-memory" }, status: "crashed" },
    { left: {}, status: "abnormal" }
  ])("sessions: each of the four end statuses from a trail ($status)", ({ left, status }) => {
    const fake = fakeSeams();
    fake.stored.set("trail", JSON.stringify({ ...trail, ...left }));
    const { state } = started(fake);

    expect(state.records.buffer[0]).toMatchObject({
      name: "session.end",
      a: { status, session: "s-old" }
    });
    expect(JSON.parse(fake.stored.get("trail") ?? "").id).toBe(state.sessions.session?.id);
  });

  // Bug: a short trip to the background starts a new session, or a long one does not.
  it("resume at 29 s continues the session, at 31 s ends it exited and starts a new one", () => {
    const fake = fakeSeams();
    const { kit, state } = started(fake);
    kit.sessions.rest();
    kit.transport.rest();
    const first = state.sessions.session?.id;
    const away = (seconds: number) => {
      kit.sessions.changed({
        reason: "background",
        action: "push",
        reasons: ["background"],
        paused: true,
        resumed: false
      });
      fake.clock.ticks += seconds * 1000;
      kit.sessions.changed({
        reason: "background",
        action: "pop",
        reasons: [],
        paused: false,
        resumed: true
      });
    };

    away(29);
    expect(state.sessions.session?.id).toBe(first);
    expect(state.records.buffer.at(-1)?.name).toBe("session.resume");

    away(31);
    expect(state.sessions.session?.id).not.toBe(first);
    const ended = JSON.parse(state.transport.queue.at(-1)?.body ?? "{}").records as {
      name: string;
      a: object;
    }[];
    expect(ended.at(-1)).toMatchObject({ name: "session.end", a: { status: "exited" } });
    expect(state.records.buffer.map(record => record.name)).toEqual(["session.start"]);
  });

  // Bug: a packet made before the first rest carries its session.start after the records it opens.
  it("a session.start written late goes first in the buffer", () => {
    const { kit, state } = started();
    kit.records.track({ name: "offer.shown", fields: { offer: "starter", where: "other" } });
    kit.sessions.announce();

    expect(state.records.buffer.map(record => record.name)).toEqual([
      "session.start",
      "offer.shown"
    ]);
  });

  // Bug: sampling by session instead of by player, or the phone and the server disagree on who is kept.
  it("sample 2 keeps exactly the players keptAt keeps", () => {
    const outcomes = Array.from({ length: 40 }, (_, index) => {
      const fake = fakeSeams();
      fake.ids.push(idOf(index + 100));
      fake.stored.set("control", JSON.stringify({ control: { ...openControl(), sample: 2 } }));
      const { kit, state } = started(fake);
      kit.records.track({ name: "offer.shown", fields: { offer: "starter", where: "other" } });
      return {
        player: idOf(index + 100),
        kept: state.sessions.session?.kept,
        buffered: state.records.buffer.length
      };
    });

    for (const { player, kept, buffered } of outcomes) {
      expect(kept).toBe(keptAt(player, 2));
      expect(buffered).toBe(kept ? 1 : 0);
    }
    expect(new Set(outcomes.map(({ kept }) => kept))).toEqual(new Set([true, false]));
  });
});
