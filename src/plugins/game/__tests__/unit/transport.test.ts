import { afterEach, describe, expect, it, vi } from "vitest";
import type { PacketRecord } from "../../../../protocol";
import { checkPacket, defaultSwitches, sign } from "../../../../protocol";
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

/**
 * One error record with a 50-record trail and a 2000-character stack.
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
    trail: Array.from({ length: 50 }, (_, index) => ordinary(index))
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
 * @returns The body, the drop count, the kept times, the trail and stack sizes.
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
    trails: errors.map(record => (record.a.trail as PacketRecord[]).length),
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

  // Bug: an oversized packet loses its errors or session records, or cuts in the wrong order.
  it("transport: the pack cut order", () => {
    const base = cut(48_000);
    expect(base.trails).toEqual([50, 50, 50]);

    const oldTrails = cut(base.body.length - 50);
    expect(oldTrails.trails).toEqual([10, 10, 50]);
    expect(oldTrails.ordinary).toHaveLength(150);

    const ordinaryToo = cut(base.body.length - 11_000);
    expect(ordinaryToo.trails).toEqual([10, 10, 50]);
    expect(ordinaryToo.ordinary.length).toBeGreaterThan(0);
    expect(ordinaryToo.ordinary.length).toBeLessThan(150);
    expect(ordinaryToo.ordinary).toEqual(base.ordinary.slice(-ordinaryToo.ordinary.length));

    const stacks = cut(8000);
    expect(stacks.ordinary).toEqual([]);
    expect(stacks.trails).toEqual([10, 10, 10]);
    expect(stacks.stacks).toEqual([500, 500, 500]);

    for (const result of [oldTrails, ordinaryToo, stacks]) {
      expect(result.kept).toBe(4);
      expect(result.dropped).toBeGreaterThan(0);
      expect(isOk(result.body)).toBe("ok");
    }
    expect(oldTrails.body.length).toBeLessThanOrEqual(base.body.length - 50);
    expect(stacks.body.length).toBeLessThanOrEqual(8000);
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
