import { describe, expect, it } from "vitest";
import type { PacketRecord } from "../../../../protocol";
import { checkPacket, defaultSwitches } from "../../../../protocol";
import { type Fake, fakeSeams, schema, started } from "../fixtures/scope";

/** One second in milliseconds. */
const second = 1000;

/** The parts of a started collector. */
type Parts = ReturnType<typeof started>;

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
 * The app comes back from the background.
 *
 * @param parts - The collector.
 */
const toForeground = (parts: Parts) => {
  parts.kit.sessions.changed({
    reason: "background",
    action: "pop",
    reasons: [],
    paused: false,
    resumed: true
  });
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
 * The `session.end` records of every queued packet, in order.
 *
 * @param parts - The collector.
 * @returns The records.
 */
const endsOf = (parts: Parts): PacketRecord[] =>
  parts.state.transport.queue
    .flatMap(entry => (JSON.parse(entry.body) as { records: PacketRecord[] }).records)
    .filter(record => record.name === "session.end");

/**
 * Stores the trail a previous start left.
 *
 * @param fake - The seams.
 * @param trail - The stored trail.
 */
const leaveTrail = (fake: Fake, trail: Record<string, unknown>) => {
  fake.stored.set("trail", JSON.stringify({ error: false, kept: true, ...trail }));
};

describe("sessions: the foreground seconds of session.end", () => {
  // Bug: the length of a session counts the time in the background, or is read from `t`.
  it("100 s, a resumed 30 s background and 50 s more end with seconds: 150", () => {
    const parts = started();
    pass(parts.fake, 100 * second);
    toBackground(parts);
    pass(parts.fake, 30 * second);
    toForeground(parts);
    pass(parts.fake, 50 * second);
    parts.kit.sessions.end("ok");

    expect(endsOf(parts).map(({ a }) => a)).toEqual([{ status: "ok", seconds: 150 }]);
  });

  // Bug: a session that returns after a long background is ended at the moment of the return, so
  // its length holds the hours away.
  it("a background past backgroundSeconds ends it exited with the seconds at the background", () => {
    const parts = started();
    const first = parts.state.sessions.session?.id;
    pass(parts.fake, 100 * second);
    toBackground(parts);
    pass(parts.fake, 31 * second);
    toForeground(parts);

    expect(endsOf(parts).map(({ a }) => a)).toEqual([{ status: "exited", seconds: 100 }]);
    expect(parts.state.sessions.session?.id).toBeDefined();
    expect(parts.state.sessions.session?.id).not.toBe(first);
  });

  // Bug: the tick counter stands still while the phone sleeps, and a session goes on after hours.
  it("ticks that stand still while the device clock passes backgroundSeconds end the session", () => {
    const parts = started();
    const first = parts.state.sessions.session?.id;
    pass(parts.fake, 100 * second);
    toBackground(parts);
    pass(parts.fake, 0, 31 * second);
    toForeground(parts);

    expect(endsOf(parts).map(({ a }) => a)).toEqual([{ status: "exited", seconds: 100 }]);
    expect(parts.state.sessions.session?.id).not.toBe(first);
  });

  // Bug: a device clock that went back counts as time away, and a short background ends the
  // session.
  it("a device clock that went back counts as no time away", () => {
    const parts = started();
    pass(parts.fake, 100 * second);
    toBackground(parts);
    pass(parts.fake, 10 * second, -3600 * second);
    toForeground(parts);
    pass(parts.fake, 5 * second);
    parts.kit.sessions.end("ok");

    // One end only: the session went on after the resume.
    expect(endsOf(parts).map(({ a }) => a)).toEqual([{ status: "ok", seconds: 105 }]);
  });

  // Bug: an end in the background counts the time since the background.
  it("end called in the background carries the seconds at the tick of the background", () => {
    const parts = started();
    pass(parts.fake, 20 * second);
    toBackground(parts);
    pass(parts.fake, 5 * second);
    parts.kit.sessions.end("ok");

    expect(endsOf(parts).map(({ a }) => a)).toEqual([{ status: "ok", seconds: 20 }]);
  });
});

describe("sessions: the late end of a killed session", () => {
  // Bug: the end of a session the system killed in the background has no length and no screen.
  it("a start after a kill in the background closes it with its seconds and its screen", () => {
    const fake = fakeSeams();
    const killed = started(fake);
    const id = killed.state.sessions.session?.id;
    killed.state.core.screen = "board";
    pass(fake, 42 * second);
    toBackground(killed);

    const next = started(fake);

    expect(next.state.records.buffer[0]).toMatchObject({ name: "session.end" });
    expect(next.state.records.buffer[0]?.a).toEqual({
      status: "exited",
      session: id,
      seconds: 42,
      screen: "board",
      ago: 0
    });
  });

  // Bug: a trail written in the foreground (a resume) keeps the seconds of the last background,
  // so a session killed in the foreground gets a length that stops at that background.
  it("a session killed in the foreground after a resume has a screen and no seconds", () => {
    const fake = fakeSeams();
    const killed = started(fake);
    const id = killed.state.sessions.session?.id;
    killed.state.core.screen = "board";
    pass(fake, 10 * second);
    toBackground(killed);
    pass(fake, 5 * second);
    toForeground(killed);

    const next = started(fake);

    expect(next.state.records.buffer[0]?.a).toEqual({
      status: "abnormal",
      session: id,
      screen: "board",
      ago: 0
    });
  });

  // Bug: the seconds of a trail written outside the background are sent, and the server counts a
  // length for a session killed in the foreground.
  it("a trail with background false gives a late end with the screen, no seconds, no length cell", () => {
    const fake = fakeSeams();
    leaveTrail(fake, { id: "s-old", background: false, screen: "board", seconds: 12 });
    const next = started(fake);
    expect(next.state.records.buffer[0]?.a).toEqual({
      status: "abnormal",
      session: "s-old",
      screen: "board"
    });

    next.kit.transport.pack();
    const body = next.state.transport.queue[0]?.body ?? "{}";
    const result = checkPacket(JSON.parse(body), schema, defaultSwitches);
    const metrics = result.verdict === "ok" ? result.facts.map(([metric]) => metric) : [];
    expect(metrics).toContain("sessions.status");
    expect(metrics).not.toContain("sessions.length");
    expect(metrics).not.toContain("dist.length");
  });

  // Bug: an upgrade breaks on the trail an older install left, or a damaged one, and sends a
  // made-up length or screen.
  it.each([
    { kind: "an older install", left: {} },
    { kind: "damaged values", left: { seconds: -1, screen: "" } },
    { kind: "values of the wrong type", left: { seconds: "42", screen: 7 } }
  ])("a trail of $kind gives the record of today", ({ left }) => {
    const fake = fakeSeams();
    leaveTrail(fake, { id: "s-old", background: true, ...left });
    const next = started(fake);
    expect(next.state.records.buffer[0]?.a).toEqual({ status: "exited", session: "s-old" });
  });
});

describe("sessions: ago on the late end", () => {
  // Bug: `ago` is missing from the late end, or counted in milliseconds, so the server cannot put
  // the crash on the day the session was last alive.
  it("a start 12 hours after a kill in the background closes it with ago 43200", () => {
    const fake = fakeSeams();
    const killed = started(fake);
    pass(fake, 42 * second);
    toBackground(killed);
    pass(fake, 12 * 3600 * second);

    const next = started(fake);

    expect(next.state.records.buffer[0]?.a).toMatchObject({ seconds: 42, ago: 43_200 });
  });

  // Bug: `ago` is taken from the session's start (or its first background) instead of the last
  // write of the note, so a session resumed and killed later is put hours too far back.
  it("a start after a kill in the foreground has ago from the last resume", () => {
    const fake = fakeSeams();
    const killed = started(fake);
    pass(fake, 10 * second);
    toBackground(killed);
    pass(fake, 5 * second);
    toForeground(killed);
    pass(fake, 100 * second);

    const next = started(fake);

    expect(next.state.records.buffer[0]?.a).toMatchObject({ status: "abnormal", ago: 100 });
  });

  // Bug: an invented `ago` (0 or the session's age) for a note an older install wrote, which holds
  // no time of its write.
  it("a note without at (an older install) gives a late end without ago", () => {
    const fake = fakeSeams();
    leaveTrail(fake, { id: "s-old", background: true, seconds: 42 });
    const next = started(fake);
    expect(next.state.records.buffer[0]?.a).toEqual({
      status: "exited",
      session: "s-old",
      seconds: 42
    });
    expect(next.state.records.buffer[0]?.a).not.toHaveProperty("ago");
  });

  // Bug: a device clock that went back gives a negative `ago`, which the server would read as a
  // time in the future or drop.
  it("a device clock that went back gives a late end without ago", () => {
    const fake = fakeSeams();
    const killed = started(fake);
    pass(fake, 42 * second);
    toBackground(killed);
    fake.clock.now -= 3600 * second;

    const next = started(fake);

    expect(next.state.records.buffer[0]?.a).toMatchObject({ seconds: 42 });
    expect(next.state.records.buffer[0]?.a).not.toHaveProperty("ago");
  });

  // Bug: a damaged note is trusted: a text, a negative time or a time that is no number (NaN and
  // Infinity are stored as null) becomes an `ago`.
  it.each([
    { kind: "text", at: "1700000000000" },
    { kind: "negative", at: -1 },
    { kind: "not a number", at: Number.NaN },
    { kind: "infinite", at: Number.POSITIVE_INFINITY }
  ])("a stored at that is $kind is not read", ({ at }) => {
    const fake = fakeSeams();
    leaveTrail(fake, { id: "s-old", background: true, seconds: 42, at });
    const next = started(fake);
    expect(next.state.records.buffer[0]?.a).toEqual({
      status: "exited",
      session: "s-old",
      seconds: 42
    });
  });
});
