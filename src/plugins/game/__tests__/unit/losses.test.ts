import { describe, expect, it } from "vitest";
import type { LossCounts, Packet, PacketRecord } from "../../../../protocol";
import { limits } from "../../../../protocol";
import { utf8Length } from "../../../../protocol/context";
import { createApi } from "../../api-root";
import { dayOf } from "../../calendar";
import { carry, createState, drop, unreportedOf } from "../../state";
import { writeKey } from "../../store";
import { fitPacket, sentBody } from "../../transport/pack";
import type { GameContext, State } from "../../types";
import { configOf, day, drain, fakeLog, fakeSeams, noon, setup, started } from "../fixtures/scope";

const offerShown = { name: "offer.shown", fields: { offer: "starter", where: "other" } };
const shownFields = { offer: "starter", where: "other" };
const unknown = { name: "nope.never", fields: {} };

/**
 * The parsed body of the newest queued packet.
 *
 * @param state - The plugin state.
 * @returns The packet.
 */
const lastBody = (state: State): Packet =>
  JSON.parse(state.transport.queue.at(-1)?.body ?? "{}") as Packet;

/**
 * The sum of the counts of a split.
 *
 * @param counts - The counts by reason.
 * @returns Their sum.
 */
const sumOf = (counts: LossCounts | undefined): number =>
  Object.values(counts ?? {}).reduce((total, count) => total + count, 0);

/**
 * `app.analytics.status()` over a state, through the real `createApi`.
 *
 * @param state - The plugin state.
 * @returns The status.
 */
const statusOf = (state: State) => {
  const fake = fakeSeams();
  const ctx = {
    global: {},
    config: configOf(fake),
    state,
    log: fakeLog(),
    emit: () => undefined,
    require: () => {
      throw new Error("no engine");
    },
    has: () => false,
    env: { get: () => undefined }
  } as unknown as GameContext;
  return createApi(ctx).status();
};

/**
 * One ordinary record of the cut scenario (from `transport.test.ts`).
 *
 * @param t - Its time.
 * @returns The record.
 */
const ordinary = (t: number): PacketRecord => ({
  name: "offer.shown",
  t,
  sev: "info",
  by: "game",
  a: { offer: "starter", where: "other" }
});

/** The `flow` part of the contexts of the cut scenario: about 900 bytes. */
const flowPart = {
  path: "board/merge",
  mode: "live",
  stack: Array.from({ length: 5 }, (_, index) => ({
    flow: "board",
    node: `n${index}`.padEnd(150, "n")
  })),
  waiting: {}
};

/**
 * One error record with a full context and a 2000-character stack.
 *
 * @param t - Its time.
 * @returns The record.
 */
const error = (t: number): PacketRecord => ({
  name: "error.flow",
  t,
  sev: "error",
  by: "flow",
  a: {
    type: "Error",
    message: `failure ${t}`,
    stack: "s".repeat(2000),
    handled: true,
    context: {
      flow: flowPart,
      perf: { slowShare: 0.04, ramGb: 4 },
      player: { a: "a".repeat(3000) }
    }
  }
});

/**
 * Fills the buffer as `transport.test.ts` does: a session start, three blocks of 50 ordinary
 * records and one error.
 *
 * @param state - The state to fill.
 */
const seed = (state: State) => {
  state.records.buffer = [{ name: "session.start", t: 0, sev: "info", by: "app", a: {} }];
  for (let block = 0; block < 3; block += 1) {
    for (let index = 0; index < 50; index += 1) {
      state.records.buffer.push(ordinary(block * 100 + index));
    }
    state.records.buffer.push(error(block * 100 + 60));
  }
};

/**
 * Packs the seeded buffer under a byte limit, after two `track` calls with names the schema does
 * not know.
 *
 * @param packetBytes - The packet size limit.
 * @returns The queued body.
 */
const packSeeded = (packetBytes: number): string => {
  const parts = started(fakeSeams(), { transport: { dev: "send", packetBytes } });
  parts.kit.records.track(unknown);
  parts.kit.records.track(unknown);
  seed(parts.state);
  parts.kit.transport.pack();
  return parts.state.transport.queue[0]?.body ?? "";
};

describe("losses by reason", () => {
  // Bug: a site counted under a neighbour's reason, or under two; an off-by-one the total hid.
  describe("each loss is counted under its reason", () => {
    it("records.buffer: record 300 of the buffer is kept, record 301 pushes out the oldest", () => {
      const { kit, state } = started();
      for (let index = 0; index < limits.records; index += 1) {
        kit.records.add("offer.shown", "info", "game", shownFields);
      }
      expect(state.records.buffer).toHaveLength(limits.records);
      expect(state.core.lost).toEqual({});
      kit.records.add("offer.shown", "info", "game", shownFields);
      expect(state.core.lost).toEqual({ "records.buffer": 1 });
    });

    it("records.buffer: a buffer of lasting records drops the new record", () => {
      const { kit, state } = started();
      state.records.buffer = Array.from({ length: limits.records }, (_, t) => ({
        name: "session.background",
        t,
        sev: "info" as const,
        by: "app",
        a: {}
      }));
      kit.records.add("offer.shown", "info", "game", shownFields);
      expect(state.core.lost).toEqual({ "records.buffer": 1 });
    });

    it("fields.removed: the fields the schema does not list, the record kept", () => {
      const { kit, state } = started();
      kit.records.add("offer.shown", "info", "game", { ...shownFields, extra: 1, colour: "red" });
      expect(state.records.buffer).toHaveLength(1);
      expect(state.core.lost).toEqual({ "fields.removed": 2 });
    });

    it("errors.limit: distinct error 10 is kept, 11 is counted", () => {
      const { kit, state } = started();
      for (let index = 0; index < limits.errors; index += 1) {
        kit.errors.record("error.exception", new Error(`distinct ${index}`), true);
      }
      expect(state.core.lost).toEqual({});
      kit.errors.record("error.exception", new Error("one too many"), true);
      expect(state.core.lost).toEqual({ "errors.limit": 1 });
    });

    it("packets.queue: packet 20 of the queue is kept, 21 trims the oldest", () => {
      const { kit, state } = started();
      state.transport.queue = Array.from({ length: limits.queuePackets - 1 }, () => ({
        day: "2026-12-05",
        body: "{}"
      }));
      kit.records.track(offerShown);
      kit.transport.pack();
      expect(state.transport.queue).toHaveLength(limits.queuePackets);
      expect(state.core.lost).toEqual({});
      kit.records.track(offerShown);
      kit.transport.pack();
      expect(state.transport.queue).toHaveLength(limits.queuePackets);
      expect(state.core.lost).toEqual({ "packets.queue": 1 });
    });

    it("packets.queue: at a load a packet 7 days old is kept, one 8 days old is counted", () => {
      const fake = fakeSeams();
      const queue = [limits.queueDays + 1, limits.queueDays].map(age => ({
        day: dayOf(noon - age * day),
        body: "{}"
      }));
      fake.stored.set("queue", JSON.stringify(queue));
      const { kit, state } = setup(fake);
      kit.transport.load();
      expect(state.transport.queue.map(entry => entry.day)).toEqual([queue[1]?.day]);
      expect(state.core.lost).toEqual({ "packets.queue": 1 });
    });

    it.each([400, 401, 413, 404])("packets.refused: a %i answer counts 1", async status => {
      const fake = fakeSeams();
      fake.reply = () => ({ status, text: "" });
      fake.stored.set("queue", JSON.stringify([{ day: "2026-12-05", body: '{"packet":"p-0"}' }]));
      const { kit, state } = setup(fake);
      kit.transport.load();
      kit.transport.rest();
      await drain();
      expect(state.transport.queue).toHaveLength(0);
      expect(state.core.lost).toEqual({ "packets.refused": 1 });
    });

    it.each([429, 503])("a %i answer keeps the packet and counts nothing", async status => {
      const fake = fakeSeams();
      fake.reply = () => ({ status, text: "" });
      fake.stored.set("queue", JSON.stringify([{ day: "2026-12-05", body: '{"packet":"p-0"}' }]));
      const { kit, state } = setup(fake);
      kit.transport.load();
      kit.transport.rest();
      await drain();
      expect(state.transport.queue).toHaveLength(1);
      expect(state.core.lost).toEqual({});
    });

    it("failures.storage: a write the storage refuses", () => {
      const fake = fakeSeams();
      fake.seams.storage.set = () => {
        throw new Error("the storage is full");
      };
      const { scope, state } = setup(fake);
      expect(writeKey(scope, "last", { day: "2026-12-05", sent: 1 })).toBe(false);
      expect(state.core.lost).toEqual({ "failures.storage": 1 });
    });

    it("failures.guard: a guarded call that threw", () => {
      const { kit, state } = started();
      kit.guard.fail("track", new Error("the game's callback threw"));
      expect(state.core.lost).toEqual({ "failures.guard": 1 });
    });
  });

  // Bug: every refusal read as "unknown name", which hides that the collector was off; or the
  // `add` rule applied to `track`, which would change what is counted today.
  describe("add and track: records.unknown only where the name is the reason", () => {
    it("add: an unknown name is records.unknown only when the record could have been taken", () => {
      const unknownOn = started();
      unknownOn.kit.records.add("nope.never", "info", "game", {});
      expect(unknownOn.state.core.lost).toEqual({ "records.unknown": 1 });

      const off = started();
      off.state.core.on = false;
      off.kit.records.add("offer.shown", "info", "game", shownFields);
      off.kit.records.add("nope.never", "info", "game", {});
      expect(off.state.core.lost).toEqual({ "records.off": 2 });

      const noSession = setup();
      noSession.state.core.on = true;
      noSession.kit.records.add("offer.shown", "info", "game", shownFields);
      expect(noSession.state.core.lost).toEqual({ "records.off": 1 });

      const family = started();
      family.state.transport.control.off = ["offer"];
      family.kit.records.add("offer.shown", "info", "game", shownFields);
      expect(family.state.core.lost).toEqual({ "records.off": 1 });

      const only = started();
      only.state.transport.control.only = ["game"];
      only.kit.records.add("offer.shown", "info", "game", shownFields);
      expect(only.state.core.lost).toEqual({ "records.off": 1 });

      const sampledOut = started();
      if (sampledOut.state.sessions.session) sampledOut.state.sessions.session.kept = false;
      sampledOut.kit.records.add("nope.never", "info", "game", {});
      sampledOut.kit.records.add("offer.shown", "info", "game", shownFields);
      expect(sampledOut.state.core.lost).toEqual({});
    });

    it("track: a name that resolves to nothing is records.unknown in every state", () => {
      const on = started();
      const off = started();
      off.state.core.on = false;
      const noSession = setup();
      const sampledOut = started();
      if (sampledOut.state.sessions.session) sampledOut.state.sessions.session.kept = false;
      for (const parts of [on, off, noSession, sampledOut]) {
        parts.kit.records.track(unknown);
        expect(parts.state.core.lost).toEqual({ "records.unknown": 1 });
      }

      const knownOff = started();
      knownOff.state.core.on = false;
      knownOff.kit.records.track(offerShown);
      expect(knownOff.state.core.lost).toEqual({ "records.off": 1 });
      const knownOut = started();
      if (knownOut.state.sessions.session) knownOut.state.sessions.session.kept = false;
      knownOut.kit.records.track(offerShown);
      expect(knownOut.state.core.lost).toEqual({});
    });
  });

  // Bug: `"fields.removed": 0` sent on every clean record; the integer and the split drifting
  // apart; carried counts leaking into `status()`.
  it("a count of 0 makes no key, and the integer is the sum of the split", () => {
    const state = createState();
    drop(state, "fields.removed", 0);
    drop(state, "records.off", -1);
    drop(state, "records.off", 1.5);
    expect(state.core.lost).toEqual({});
    expect(state.core.dropped).toBe(0);

    drop(state, "records.buffer", 2);
    drop(state, "fields.removed", 3);
    drop(state, "failures.guard", 1);
    expect(state.core.dropped).toBe(sumOf(state.core.lost));
    expect(statusOf(state).dropped).toBe(6);

    carry(state, { "records.buffer": 4 });
    expect(state.core.dropped).toBe(6);
    expect(state.core.lost).toEqual({
      "records.buffer": 2,
      "fields.removed": 3,
      "failures.guard": 1
    });
    expect(statusOf(state).dropped).toBe(6);
    expect(unreportedOf(state)).toEqual({
      "records.buffer": 6,
      "fields.removed": 3,
      "failures.guard": 1
    });
  });

  // Bug: a count reported in every later packet (the server adds them up).
  it("a packet reports what was lost since the packet before", () => {
    const { kit, state } = started();
    kit.records.track(unknown);
    kit.records.track(unknown);
    kit.records.track(offerShown);
    kit.transport.pack();
    const first = lastBody(state);
    expect(first.droppedBy).toEqual({ "records.unknown": 2 });
    expect(first.dropped).toBe(2);

    state.errors.session = state.sessions.session?.id ?? "";
    state.errors.errors = new Map(
      Array.from({ length: limits.errors }, (_, index) => [`k${index}`, 1])
    );
    kit.errors.record("error.exception", new Error("one too many"), true);
    kit.records.track(offerShown);
    kit.transport.pack();
    const second = lastBody(state);
    expect(second.droppedBy).toEqual({ "errors.limit": 1 });
    expect(second.dropped).toBe(1);
  });

  // Bug: `"droppedBy":{}` on every packet: bytes for nothing and a changed body for every phone.
  it("a packet with no loss has dropped 0 and the key set of today", () => {
    const { kit, state } = started();
    kit.records.track(offerShown);
    kit.transport.pack();
    const body = lastBody(state);
    expect(Object.keys(body)).toEqual([
      "packet",
      "schema",
      "sentAfter",
      "from",
      "player",
      "session",
      "records",
      "dropped"
    ]);
    expect(body.dropped).toBe(0);
  });

  // Bug: the two numbers computed apart and drifting; a cut counted in one and not the other.
  it("the split adds up to dropped in every body fitPacket makes", () => {
    const { kit, state } = started();
    kit.records.track(offerShown);
    kit.transport.pack();
    const made = lastBody(state);
    const packetWith = (records: PacketRecord[]): Packet => ({ ...structuredClone(made), records });

    const clean = fitPacket(packetWith([ordinary(1)]), 48_000, {});
    expect(clean?.body).not.toContain("droppedBy");
    expect(JSON.parse(clean?.body ?? "{}").dropped).toBe(0);

    const based = JSON.parse(
      fitPacket(packetWith([ordinary(1)]), 48_000, { "failures.guard": 1 })?.body ?? "{}"
    );
    expect(based.droppedBy).toEqual({ "failures.guard": 1 });
    expect(based.dropped).toBe(1);

    const records = [error(0), ...Array.from({ length: 20 }, (_, t) => ordinary(t))];
    const fitted = fitPacket(packetWith(records), 1500, { "records.buffer": 3 });
    expect(fitted?.cuts).toEqual({ records: 20, stacks: 1 });
    const cut = JSON.parse(fitted?.body ?? "{}");
    expect(cut.droppedBy).toEqual({ "records.buffer": 3, "fields.removed": 1, "records.fit": 20 });
    expect(cut.dropped).toBe(sumOf(cut.droppedBy));
  });

  // Bug: a cut reported one packet late or under the wrong reason; a body past the cap because the
  // field was added after the measure.
  it("what the fit cuts is counted in the packet that was cut, inside the byte cap", () => {
    const uncut = JSON.parse(packSeeded(48_000)) as Packet;
    expect(uncut.droppedBy).toEqual({ "records.unknown": 2 });
    const body = packSeeded(5000);
    const cut = JSON.parse(body) as Packet;
    expect(cut.droppedBy).toEqual({
      "records.unknown": 2,
      "fields.removed": 3,
      "records.fit": 150
    });
    expect(Object.keys(cut.droppedBy ?? {})).toEqual([
      "records.unknown",
      "fields.removed",
      "records.fit"
    ]);
    expect(cut.dropped).toBe(155);
    expect(utf8Length(body)).toBeLessThanOrEqual(5000 - 24);

    // Every limit from the default down, a byte at a time over more than one record: the field is
    // measured with the body, so no body passes the cap whatever room the last cut left.
    for (let packetBytes = 48_000; packetBytes > 47_900; packetBytes -= 1) {
      const parts = started(fakeSeams(), { transport: { dev: "send", packetBytes } });
      parts.state.records.buffer = Array.from({ length: 600 }, (_, t) => ordinary(t));
      parts.kit.transport.pack();
      const tight = parts.state.transport.queue[0]?.body ?? "";
      expect(utf8Length(tight)).toBeLessThanOrEqual(packetBytes - 24);
      const packet = JSON.parse(tight) as Packet;
      expect(packet.droppedBy).toEqual({ "records.fit": 600 - packet.records.length });
      expect(packet.dropped).toBe(sumOf(packet.droppedBy));
    }
  });

  // Bug: the cuts of a failed fit counted beside the records they belong to.
  it("a packet that fits after no cut counts its records once under records.fit", () => {
    const { kit, state } = started(fakeSeams(), { transport: { dev: "send", packetBytes: 100 } });
    state.records.buffer = [ordinary(0), ordinary(1), error(2)];
    kit.transport.pack();
    expect(state.transport.queue).toHaveLength(0);
    expect(state.core.lost).toEqual({ "records.fit": 3 });
  });

  // Bug: the field dropped by the re-serialisation of a send; a dev page reporting the same loss
  // in every line.
  it("held and the dev log keep the split", () => {
    const { kit, state, scope } = started();
    kit.records.track(unknown);
    kit.records.track(offerShown);
    kit.transport.pack();
    const entry = state.transport.queue[0];
    if (entry === undefined) throw new Error("no packet queued");
    const sent = JSON.parse(sentBody(entry, (entry.at ?? 0) + 5000, scope.transport.packetBytes));
    expect(sent.held).toBe(5);
    expect(sent.droppedBy).toEqual({ "records.unknown": 1 });

    const dev = started(fakeSeams(), { transport: { dev: "log" } });
    dev.kit.records.track(unknown);
    dev.kit.records.track(offerShown);
    dev.kit.transport.pack();
    dev.kit.records.track(offerShown);
    dev.kit.transport.pack();
    const lines = (dev.log.info as unknown as { mock: { calls: [string, string][] } }).mock.calls
      .filter(([event]) => event === "analytics:packet")
      .map(([, text]) => JSON.parse(text) as Packet);
    expect(lines.map(line => line.droppedBy)).toEqual([{ "records.unknown": 1 }, undefined]);
  });

  // Bug: a packet held back by the allowance, or emptied by the player's will, shown to the
  // console as a loss.
  it("the daily allowance and clear() count nothing", () => {
    const { kit, state, fake } = started();
    kit.records.track(offerShown);
    kit.transport.pack();
    state.transport.network.last = { day: "2026-12-05", sent: limits.packetsPerDay };
    state.transport.network.open = true;
    kit.transport.send();
    expect(fake.requests).toHaveLength(0);
    expect(state.transport.queue).toHaveLength(1);
    expect(state.core.dropped).toBe(0);
    expect(state.core.lost).toEqual({});

    kit.transport.clear();
    expect(state.transport.queue).toHaveLength(0);
    expect(state.core.dropped).toBe(0);
    expect(state.core.lost).toEqual({});
  });
});
