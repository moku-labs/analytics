/* oxlint-disable unicorn/no-null -- `null` is the wire value of an absent device field */
import { afterEach, describe, expect, it, vi } from "vitest";
import { createKit } from "../../kit";
import type { Device, GameContext } from "../../types";
import {
  accepted,
  drain,
  type Fake,
  fakeSeams,
  openControl,
  setup,
  started
} from "../fixtures/scope";

const offerShown = { name: "offer.shown", fields: { offer: "starter", where: "other" } };

afterEach(() => {
  vi.unstubAllGlobals();
});

/**
 * The packet a start of the app would send for one record, read from the queue.
 *
 * @param parts - A started collector.
 * @returns The queued packet, parsed.
 */
function queuedPacket(parts: ReturnType<typeof started>) {
  parts.kit.records.track(offerShown);
  parts.kit.transport.pack();
  const body = parts.state.transport.queue[0]?.body ?? "{}";
  return JSON.parse(body) as { from: Record<string, unknown> };
}

/**
 * A collector on `dev: "auto"` whose host has this environment, with one packet packed.
 *
 * @param get - The host's environment lookup.
 * @returns The started parts and the kit made over the host.
 */
function onPage(get: (name: string) => string | undefined) {
  const parts = started(fakeSeams(), { transport: { dev: "auto" } });
  const host = { env: { get } } as unknown as GameContext;
  const kit = createKit({ ...parts.scope, host });
  kit.records.track(offerShown);
  kit.transport.pack();
  return { parts, kit };
}

describe("transport: the from block", () => {
  // Catches a device that says what it likes into the packet: a platform nobody ships, text with
  // characters the envelope refuses (the server would quarantine the whole packet), memory that is
  // not a number, a region that is not two capitals, and a build that is not a whole number.
  it("is cleaned to envelope text, with web, null and an empty region where the device is odd", () => {
    const fake = fakeSeams();
    fake.seams.device = (): Device => ({
      platform: "symbian" as never,
      os: "14;<b>",
      device: null,
      ramGb: Number.NaN,
      locale: "ru-RU",
      region: "ukr"
    });
    const parts = started(fake, { version: "1.0.3 (β)", build: 3.5, transport: { dev: "send" } });
    expect(queuedPacket(parts).from).toEqual({
      game: "memory-missing",
      version: "1.0.3 ()",
      build: 0,
      platform: "web",
      os: "14b",
      device: null,
      ramGb: null,
      locale: "ru-RU",
      region: ""
    });
  });

  // Catches a model that is sent as text when the device gave a string and a memory size that is
  // dropped when it is finite: the normal phone must come through unchanged.
  it("keeps a known phone as it is", () => {
    const parts = started(fakeSeams(), { transport: { dev: "send" } });
    expect(queuedPacket(parts).from).toMatchObject({
      platform: "android",
      os: "14",
      device: "SM-A266B",
      ramGb: 4,
      locale: "ru",
      region: "UA"
    });
  });

  // Catches a commit that never reaches the packet: the game set one and the build cannot be told
  // from the next one built from the same version.
  it.each([
    "a1b2c3d",
    "a1b2c3d-dirty"
  ])("G13 from.commit is the config's commit when it is 7 lowercase hex, alone or with -dirty (%s)", commit => {
    const parts = started(fakeSeams(), { commit, transport: { dev: "send" } });
    expect(queuedPacket(parts).from.commit).toBe(commit);
  });

  // Catches a commit sent unchecked (the server leaves it out, and an odd value says nothing) or
  // a bad commit that stops the packet.
  it.each([
    "",
    "a1b2c3",
    "A1B2C3D",
    "a1b2c3d4",
    "a1b2c3d-wip",
    1_234_567 as unknown as string
  ])("G14 a commit that is not one is left out and the packet is still queued (%j)", commit => {
    const parts = started(fakeSeams(), { commit, transport: { dev: "send" } });
    expect("commit" in queuedPacket(parts).from).toBe(false);
    expect(parts.state.transport.queue).toHaveLength(1);
  });
});

describe("transport: a packet that cannot be sent", () => {
  // Catches a packet that does not fit its byte limit even after every cut being queued anyway (the
  // server refuses it with 413 at every start) instead of being counted as dropped records.
  it("a packet over the limit after every cut is counted as dropped and not queued", () => {
    const parts = started(fakeSeams(), { transport: { dev: "send", packetBytes: 100 } });
    parts.kit.records.track(offerShown);
    const before = parts.state.core.dropped;
    parts.kit.transport.pack();
    expect(parts.state.transport.queue).toEqual([]);
    expect(parts.state.core.dropped).toBeGreaterThan(before);
    expect(parts.state.records.buffer).toEqual([]);
  });
});

describe("transport: a dev page", () => {
  // Catches a dev build that sends its test sessions to the real console: the editor's agent, a
  // NODE_ENV of development and a MODE of development each turn the log on, with nothing queued.
  it('"auto" logs instead of sending when the editor agent is on the page or the env says development', () => {
    vi.stubGlobal("__MOKU_GAME_AGENT__", true);
    const agent = onPage(() => undefined);
    expect(agent.parts.state.transport.queue).toEqual([]);
    expect(agent.parts.log.info).toHaveBeenCalledWith("analytics:packet", expect.any(String));
    vi.unstubAllGlobals();

    for (const name of ["NODE_ENV", "MODE"]) {
      const dev = onPage(key => (key === name ? "development" : undefined));
      expect(dev.parts.state.transport.queue, name).toEqual([]);
      expect(dev.parts.log.info, name).toHaveBeenCalledWith("analytics:packet", expect.any(String));
    }
  });

  // Catches a production page taken for a dev page: an agent flag that is false, an env of
  // production, no env at all, and an env that throws when asked (the host is half built).
  it('"auto" queues the packet on a production page', () => {
    vi.stubGlobal("__MOKU_GAME_AGENT__", false);
    for (const get of [
      () => "production",
      () => undefined,
      () => {
        throw new Error("no env yet");
      }
    ]) {
      const { parts } = onPage(get);
      expect(parts.state.transport.queue).toHaveLength(1);
      expect(parts.log.info).not.toHaveBeenCalled();
    }
    const bare = started(fakeSeams(), { transport: { dev: "auto" } });
    bare.kit.records.track(offerShown);
    bare.kit.transport.pack();
    expect(bare.state.transport.queue).toHaveLength(1);
  });
});

/**
 * One start of the app over the same storage, after the first rest.
 *
 * @param fake - The seams, shared across starts.
 * @returns The parts of this start.
 */
async function restart(fake: Fake) {
  const parts = setup(fake);
  parts.state.core.started = true;
  parts.kit.transport.load();
  parts.kit.transport.rest();
  await drain();
  return parts;
}

describe("transport: what the last start left", () => {
  // Catches a stored word that is read without a check: junk instead of an object, a control of the
  // wrong shape, a day count that is negative or not a number, a time that is text. The defaults
  // stay, and the start goes on.
  it("ignores a stored control and day count of the wrong shape", async () => {
    const fake = fakeSeams();
    fake.stored.set("control", JSON.stringify({ control: { collect: "yes" }, quietUntil: "soon" }));
    fake.stored.set("last", JSON.stringify({ day: "2026-12-05", sent: -1 }));
    const parts = setup(fake);
    parts.kit.transport.load();
    expect(parts.state.transport.control).toEqual(openControl());
    expect(parts.state.transport.network.quietUntil).toBe(0);
    expect(parts.state.transport.network.last.sent).toBe(0);

    for (const text of ["5", "null", "[]", "not json"]) {
      fake.stored.set("control", text);
      fake.stored.set("last", text);
      const again = setup(fake);
      expect(() => again.kit.transport.load(), text).not.toThrow();
      expect(again.state.transport.control, text).toEqual(openControl());
    }
  });

  // Catches a pause that is not spent one start at a time: after a stored pause of 2 starts the
  // first start holds the sends, the second holds them too, the third sends.
  it("a stored pause holds the sends for that many starts, then they go on", async () => {
    const fake = fakeSeams();
    fake.stored.set("control", JSON.stringify({ pause: { length: 2, left: 2 } }));
    fake.stored.set("queue", JSON.stringify([{ day: "2026-12-05", body: '{"packet":"p-1"}' }]));
    const sends: number[] = [];
    for (let start = 1; start <= 3; start += 1) {
      const before = fake.requests.length;
      await restart(fake);
      if (fake.requests.length > before) sends.push(start);
    }
    expect(sends).toEqual([3]);
  });
});

describe("transport: the server's answer", () => {
  // Catches a collect: false that is kept and then ignored (the game goes on recording), and an
  // answer with no signed time that breaks the start instead of just skipping the clock.
  it("an answer that switches collection off turns the collector off, and one with no time is fine", async () => {
    const fake = fakeSeams();
    fake.stored.set("queue", JSON.stringify([{ day: "2026-12-05", body: '{"packet":"p-1"}' }]));
    fake.reply = () => accepted({ control: { ...openControl(), collect: false }, time: undefined });
    const parts = setup(fake);
    parts.state.core.started = true;
    parts.state.core.on = true;
    parts.kit.transport.load();
    parts.kit.transport.rest();
    await drain();
    expect(parts.state.core.on).toBe(false);
    expect(parts.state.transport.queue).toEqual([]);
    expect(parts.state.transport.control.collect).toBe(false);
  });
});
