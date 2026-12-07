import { afterEach, describe, expect, it, vi } from "vitest";
import type { PacketRecord } from "../../../../protocol";
import { checkPacket, defaultSwitches, sign } from "../../../../protocol";
import { createKit } from "../../kit";
import { trimQueue } from "../../transport/queue";
import type { State } from "../../types";
import {
  accepted,
  day,
  drain,
  type Fake,
  fakeSeams,
  noon,
  openControl,
  schema,
  setup,
  started
} from "../fixtures/scope";

const offerShown = { name: "offer.shown", fields: { offer: "starter", where: "other" } };

/**
 * One start of the app over the same storage: the stored state is read and the first rest came.
 *
 * @param fake - The seams, shared across starts.
 * @returns The parts of this start.
 */
const restart = async (fake: Fake) => {
  const parts = setup(fake);
  parts.state.core.started = true;
  parts.kit.transport.load();
  parts.kit.transport.rest();
  await drain();
  return parts;
};

/**
 * Stores a queue of `count` small packets made today.
 *
 * @param fake - The seams.
 * @param count - How many.
 */
const storeQueue = (fake: Fake, count: number) => {
  const queue = Array.from({ length: count }, (_, index) => ({
    day: "2026-12-05",
    body: JSON.stringify({ packet: `p-${index}` })
  }));
  fake.stored.set("queue", JSON.stringify(queue));
};

const isOk = (body: string) => checkPacket(JSON.parse(body), schema, defaultSwitches).verdict;

/**
 * One ordinary record of the cut-order scenario.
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

/** The `flow` part of the contexts of the cut-order scenario: about 900 bytes. */
const flowPart = {
  path: "board/merge",
  mode: "live",
  stack: Array.from({ length: 5 }, (_, index) => ({
    flow: "board",
    node: `n${index}`.padEnd(150, "n")
  })),
  waiting: {}
};

/** The `perf` part of the contexts of the cut-order scenario. */
const perfPart = { slowShare: 0.04, ramGb: 4 };

/** A full context: `flow`, `perf` and a player document of about 3000 bytes. */
const fullContext = { flow: flowPart, perf: perfPart, player: { album: "a".repeat(3000) } };

/** What reducing a full context saves, in bytes. */
const reduceSaves =
  JSON.stringify(fullContext).length -
  JSON.stringify({ flow: flowPart, perf: perfPart, cut: ["reduced"] }).length;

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
    context: structuredClone(fullContext)
  }
});

/**
 * Fills the buffer: a session start, then three blocks of 50 ordinary records and one error.
 *
 * @param state - The state to fill.
 */
const seed = (state: State) => {
  const start = { name: "session.start", t: 0, sev: "info", by: "app", a: {} } as const;
  state.records.buffer = [start];
  for (let block = 0; block < 3; block += 1) {
    for (let index = 0; index < 50; index += 1) {
      state.records.buffer.push(ordinary(block * 100 + index));
    }
    state.records.buffer.push(error(block * 100 + 60));
  }
};

/**
 * Packs the seeded buffer under a byte limit and reads what the packet kept.
 *
 * @param packetBytes - The packet size limit.
 * @returns The body, the drop count, the kept times, what each context became and the stack sizes.
 */
const cut = (packetBytes: number) => {
  const parts = started(fakeSeams(), { transport: { dev: "send", packetBytes } });
  seed(parts.state);
  parts.kit.transport.pack();
  const body = parts.state.transport.queue[0]?.body ?? "";
  const records = (JSON.parse(body) as { records: PacketRecord[] }).records;
  const errors = records.filter(record => record.name === "error.flow");
  return {
    body,
    dropped: parts.state.core.dropped,
    ordinary: records.filter(record => record.name === "offer.shown").map(record => record.t),
    contexts: errors.map(record => (record.a.context as { cut?: string[] }).cut?.[0] ?? "full"),
    stacks: errors.map(record => String(record.a.stack).length),
    kept: records.filter(record => record.name !== "offer.shown").length
  };
};

/**
 * A queued packet of a day and a size.
 *
 * @param made - The day it was made.
 * @param size - The body length.
 * @returns The queued packet.
 */
const packet = (made: string, size = 10) => ({ day: made, body: "x".repeat(size) });

afterEach(() => {
  vi.useRealTimers();
});

describe("transport", () => {
  // Bug: the network is touched while the first screen is still loading.
  it("transport: no fetch before the first flow:rest", async () => {
    const { kit, fake } = started();
    kit.records.track(offerShown);
    kit.transport.flush();

    expect(fake.requests).toHaveLength(0);
    expect(kit.transport.queued()).toBe(1);

    kit.transport.rest();
    expect(fake.requests).toHaveLength(1);
    const [request] = fake.requests;
    expect(request?.method).toBe("POST");
    expect(request?.url).toBe(
      `https://analytics.test/v1/ingest/mm?sig=${sign("k3y", request?.body ?? "")}`
    );
    expect(isOk(request?.body ?? "")).toBe("ok");
    await drain();
    expect(kit.transport.queued()).toBe(0);
  });

  // Bug: an oversized packet loses its errors or session records, cuts in the wrong order, counts
  // a context cut as a lost record, or is dropped because of a context.
  it("transport: the pack cut order", () => {
    const base = cut(48_000);
    expect(base.contexts).toEqual(["full", "full", "full"]);
    const ordinaryBytes = base.ordinary.length * (JSON.stringify(ordinary(100)).length + 1);

    const oldest = cut(base.body.length - 50);
    expect(oldest.contexts).toEqual(["reduced", "full", "full"]);
    expect(oldest.ordinary).toHaveLength(150);
    expect(oldest.dropped).toBe(base.dropped);

    const ordinaryToo = cut(base.body.length - 3 * reduceSaves - 2000);
    expect(ordinaryToo.contexts).toEqual(["reduced", "reduced", "reduced"]);
    expect(ordinaryToo.ordinary.length).toBeGreaterThan(0);
    expect(ordinaryToo.ordinary.length).toBeLessThan(150);
    expect(ordinaryToo.ordinary).toEqual(base.ordinary.slice(-ordinaryToo.ordinary.length));
    expect(ordinaryToo.dropped - base.dropped).toBe(150 - ordinaryToo.ordinary.length);

    const removed = cut(base.body.length - 3 * reduceSaves - ordinaryBytes - 100);
    expect(removed.ordinary).toEqual([]);
    expect(removed.contexts).toEqual(["removed", "reduced", "reduced"]);
    expect(removed.stacks).toEqual([2000, 2000, 2000]);
    expect(removed.dropped - base.dropped).toBe(150);

    const stacks = cut(5000);
    expect(stacks.contexts).toEqual(["removed", "removed", "removed"]);
    expect(stacks.stacks).toEqual([500, 500, 500]);
    expect(stacks.dropped - base.dropped).toBe(153);

    for (const result of [oldest, ordinaryToo, removed, stacks]) {
      expect(result.kept).toBe(4);
      expect(isOk(result.body)).toBe("ok");
    }
    expect(oldest.body.length).toBeLessThanOrEqual(base.body.length - 50);
    expect(stacks.body.length).toBeLessThanOrEqual(5000);
  });

  // Bug: a server that keeps failing is hammered at every start.
  it("transport: the pause doubles to 8 starts", async () => {
    const fake = fakeSeams();
    fake.reply = () => ({ status: 503, text: "" });
    storeQueue(fake, 1);
    const sendsAt: number[] = [];

    for (let start = 1; start <= 24; start += 1) {
      const before = fake.requests.length;
      await restart(fake);
      if (fake.requests.length > before) sendsAt.push(start);
    }

    expect(sendsAt).toEqual([1, 2, 4, 8, 16, 24]);
  });

  // Bug: a wrong project id is retried at every start and costs requests forever.
  it("transport: 404 pauses one day", async () => {
    const fake = fakeSeams();
    fake.reply = () => ({ status: 404, text: "" });
    storeQueue(fake, 3);

    const first = await restart(fake);
    expect(fake.requests).toHaveLength(1);
    expect(first.state.transport.queue).toHaveLength(2);
    expect(first.state.core.dropped).toBe(1);

    fake.clock.now = noon + day - 1;
    await restart(fake);
    expect(fake.requests).toHaveLength(1);

    fake.clock.now = noon + day + 1;
    await restart(fake);
    expect(fake.requests).toHaveLength(2);
  });

  // Bug: an accepted packet stays queued, or the server's word is not kept.
  it("200 drops the packet and stores control and the day", async () => {
    const fake = fakeSeams();
    fake.reply = () => accepted({ control: { ...openControl(), off: ["offer"] } });
    storeQueue(fake, 2);

    const { state } = await restart(fake);

    expect(fake.requests).toHaveLength(2);
    expect(state.transport.queue).toHaveLength(0);
    expect(state.transport.control.off).toEqual(["offer"]);
    expect(JSON.parse(fake.stored.get("last") ?? "")).toEqual({ day: "2026-12-05", sent: 2 });
    expect(JSON.parse(fake.stored.get("control") ?? "").control.off).toEqual(["offer"]);
  });

  // Bug: a packet the server can never take is retried forever.
  it.each([
    400, 401, 413
  ])("%i drops the packet, counts it lost and sends the next", async status => {
    const fake = fakeSeams();
    fake.reply = () => ({ status, text: "" });
    storeQueue(fake, 2);

    const { state } = await restart(fake);

    expect(fake.requests).toHaveLength(2);
    expect(state.transport.queue).toHaveLength(0);
    expect(state.core.dropped).toBe(2);
  });

  // Bug: a budget-full server is asked again before quietHours ends, also after a restart.
  it("429 keeps the packet and quietHours survives a restart", async () => {
    const fake = fakeSeams();
    fake.reply = () => ({ status: 429, text: JSON.stringify({ control: { quietHours: 2 } }) });
    storeQueue(fake, 1);

    const first = await restart(fake);
    expect(first.state.transport.queue).toHaveLength(1);

    fake.clock.now = noon + 2 * 3_600_000 - 1;
    await restart(fake);
    expect(fake.requests).toHaveLength(1);

    fake.clock.now = noon + 2 * 3_600_000 + 1;
    await restart(fake);
    expect(fake.requests).toHaveLength(2);
  });

  // Bug: a server error, a network error or junk drops the packet or keeps sending this start.
  it.each([
    { reply: { status: 500, text: "" }, kind: "500" },
    { reply: "reject" as const, kind: "a network error" },
    { reply: { status: 200, text: "<html>" }, kind: "a body that is not the answer" }
  ])("$kind keeps the packet and stops sending until the next start", async ({ reply }) => {
    const fake = fakeSeams();
    fake.reply = () => reply;
    storeQueue(fake, 2);

    const { state, kit } = await restart(fake);
    kit.transport.send();

    expect(fake.requests).toHaveLength(1);
    expect(state.transport.queue).toHaveLength(2);
    expect(state.transport.control).toEqual(openControl());
  });

  // Bug: a stalled request blocks every later send, or the game waits for it.
  it("a request that stalls past requestMs is a retry", async () => {
    vi.useFakeTimers();
    const fake = fakeSeams();
    fake.reply = () => "stall";
    storeQueue(fake, 1);
    const parts = setup(fake);
    parts.kit.transport.load();
    parts.kit.transport.rest();
    expect(parts.state.transport.sending).toBe(true);

    await vi.advanceTimersByTimeAsync(4999);
    expect(parts.state.transport.sending).toBe(true);
    await vi.advanceTimersByTimeAsync(1);

    expect(parts.state.transport.sending).toBe(false);
    expect(parts.state.transport.network.held).toBe(true);
    expect(parts.state.transport.queue).toHaveLength(1);
  });

  // Bug: two requests run at once, or a phone sends more than 30 packets a day.
  it("one request at a time, and the 31st send of a day waits", async () => {
    const fake = fakeSeams();
    storeQueue(fake, 3);
    fake.stored.set("last", JSON.stringify({ day: "2026-12-05", sent: 28 }));
    const parts = setup(fake);
    parts.kit.transport.load();
    parts.kit.transport.rest();
    parts.kit.transport.send();
    expect(fake.requests).toHaveLength(1);

    await drain();
    expect(fake.requests).toHaveLength(2);
    expect(parts.state.transport.queue).toHaveLength(1);
  });

  // Bug: the queue grows past its limits and fills the phone.
  it("the queue keeps at most 20 packets, 7 days and 200 000 bytes, oldest out first", () => {
    const limits = setup().scope.transport;
    const many = Array.from({ length: 21 }, () => packet("2026-12-05"));
    expect(trimQueue(many, limits, "2026-12-05")).toEqual({ queue: many.slice(1), dropped: 1 });

    const old = [packet("2026-11-27"), packet("2026-11-28")];
    expect(trimQueue(old, limits, "2026-12-05").queue).toEqual([old[1]]);

    const big = [packet("2026-12-05", 120_000), packet("2026-12-05", 90_000)];
    expect(trimQueue(big, limits, "2026-12-05").queue).toEqual([big[1]]);
  });

  // Bug: a stored byte count that is not a whole number of bytes (damaged storage) is trusted, so
  // the queue's size is wrong for good.
  it("a stored byte count that is negative, fractional or text is measured again", () => {
    const fake = fakeSeams();
    const body = JSON.stringify({ packet: "p-1" });
    fake.stored.set(
      "queue",
      JSON.stringify([
        { day: "2026-12-05", body, bytes: -5 },
        { day: "2026-12-05", body, bytes: 1.5 },
        { day: "2026-12-05", body, bytes: "9" },
        { day: "2026-12-05", body, bytes: 7 }
      ])
    );
    const loaded = setup(fake);
    loaded.kit.transport.load();
    expect(loaded.state.transport.queue.map(entry => entry.bytes)).toEqual([
      body.length,
      body.length,
      body.length,
      7
    ]);
  });

  // Bug: an upgrade loses the queue an older install stored without byte counts, or measures the
  // bodies again at every trim; or the byte count is not the bytes (Cyrillic is 2 bytes a letter).
  it("a stored queue without lengths is read with its bytes, trimmed by them, and kept as is", () => {
    const fake = fakeSeams();
    const cyrillic = JSON.stringify({ packet: "p-1", note: "ж".repeat(60_000) });
    const ascii = JSON.stringify({ packet: "p-2", note: "x".repeat(90_000) });
    fake.stored.set(
      "queue",
      JSON.stringify([
        { day: "2026-12-05", body: cyrillic },
        { day: "2026-12-05", body: ascii }
      ])
    );
    const loaded = setup(fake);
    loaded.kit.transport.load();
    // 120 000 bytes of Cyrillic and 90 000 of ASCII are over 200 000: the older one goes.
    expect(loaded.state.transport.queue).toEqual([
      { day: "2026-12-05", body: ascii, bytes: ascii.length }
    ]);

    const counted = [
      { day: "2026-12-05", body: "{}", bytes: 150_000 },
      packet("2026-12-05", 60_000)
    ];
    const kept = trimQueue(counted, loaded.scope.transport, "2026-12-05").queue;
    expect(kept).toEqual([counted[1]]);
    expect(kept[0]).toBe(counted[1]);
  });

  // Bug: the from block (and the device behind it) is rebuilt for every packet.
  it("the device is read once a start, however many packets are made", () => {
    const fake = fakeSeams();
    const device = vi.spyOn(fake.seams, "device");
    const parts = started(fake);
    parts.kit.records.track(offerShown);
    parts.kit.transport.pack();
    const second = createKit(parts.scope);
    second.records.track(offerShown);
    second.transport.pack();
    expect(parts.state.transport.queue).toHaveLength(2);
    expect(device).toHaveBeenCalledTimes(1);
    const froms = parts.state.transport.queue.map(entry => JSON.parse(entry.body).from);
    expect(froms[1]).toEqual(froms[0]);

    second.transport.load();
    second.records.track(offerShown);
    second.transport.pack();
    expect(device).toHaveBeenCalledTimes(2);
  });

  // Bug: a dev build sends its test sessions to the real console.
  it('dev "log" writes the packet to the log and queues nothing', () => {
    const { kit, fake, log } = started(fakeSeams(), { transport: { dev: "log" } });
    kit.records.track(offerShown);
    kit.transport.flush();
    kit.transport.rest();

    expect(kit.transport.queued()).toBe(0);
    expect(fake.requests).toHaveLength(0);
    expect(log.info).toHaveBeenCalledWith(
      "analytics:packet",
      expect.stringContaining("offer.shown")
    );
  });
});
