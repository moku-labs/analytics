import { afterEach, describe, expect, it, vi } from "vitest";
import { base64url, utf8 } from "../../../../protocol";
import { realSeams } from "../../seams";
import {
  accepted,
  drain,
  fakeSeams,
  hosted,
  nonceOf,
  noon,
  type Reply,
  type Request,
  signedReply,
  signing
} from "../fixtures/scope";

const timeKey = "pub-key";

/** The lifecycle event of a trip to the background. */
const trip = (action: "push" | "pop") =>
  ({
    reason: "background",
    action,
    reasons: action === "push" ? ["background"] : [],
    paused: action === "push",
    resumed: action === "pop"
  }) as const;

afterEach(() => {
  vi.useRealTimers();
});

describe("clock", () => {
  // Bug: a replayed or forged answer sets the game's time, or the source never leaves "server".
  it("clock: a wrong nonce or signature is no sample; the source moves server, counter, device", async () => {
    const fake = fakeSeams();
    const asked = signing(fake);
    const { kit, state, emitted } = hosted(fake, { timeKey });
    const good = { now: noon, nonce: "n-1", sig: "good" };

    kit.clock.sample({ ...good, nonce: "n-2" }, "n-1");
    await drain();
    expect(asked).toHaveLength(0);
    kit.clock.sample({ ...good, sig: "forged" }, "n-1");
    await drain();
    expect(kit.clock.source()).toBe("device");
    expect(kit.clock.now()).toBe(fake.clock.now);
    expect(emitted).toEqual([]);

    kit.clock.sample(good, "n-1");
    await drain();
    expect(asked.map(({ sig }) => sig)).toEqual(["forged", "good"]);
    expect(asked.at(-1)).toEqual({ key: timeKey, text: `mm.n-1.${noon}`, sig: "good" });
    expect(kit.clock.source()).toBe("server");
    expect(emitted).toEqual([{ name: "analytics:time", payload: { now: noon, source: "server" } }]);
    fake.clock.ticks += 4000;
    expect(kit.clock.now()).toBe(noon + 4000);

    kit.clock.changed(trip("push"));
    expect(kit.clock.source()).toBe("counter");
    expect(emitted.at(-1)).toEqual({
      name: "analytics:time",
      payload: { now: noon + 4000, source: "counter" }
    });
    kit.clock.changed(trip("push"));
    fake.clock.ticks += 1000;
    kit.clock.changed(trip("pop"));
    expect(kit.clock.source()).toBe("counter");
    expect(kit.clock.now()).toBe(noon + 5000);
    expect(emitted).toHaveLength(2);

    // The tick counter went back: the page was reloaded or the counter reset.
    fake.clock.ticks = 10;
    kit.clock.changed(trip("pop"));
    expect(kit.clock.source()).toBe("device");
    expect(state.clock.clock).toBeUndefined();
    expect(emitted.at(-1)).toEqual({
      name: "analytics:time",
      payload: { now: fake.clock.now, source: "device" }
    });
    expect(emitted).toHaveLength(3);
  });

  // Bug: the time of the player's own old clock is used when the signature cannot be checked.
  it("clock: no timeKey, a verify that throws and a verify that stalls are no sample", async () => {
    vi.useFakeTimers();
    const none = hosted(fakeSeams());
    none.kit.clock.sample({ now: noon, nonce: "n-1", sig: "good" }, "n-1");
    await vi.advanceTimersByTimeAsync(5000);
    expect(none.kit.clock.source()).toBe("device");

    const thrown = fakeSeams();
    thrown.seams.verify = () => {
      throw new Error("no crypto");
    };
    const throwing = hosted(thrown, { timeKey });
    throwing.kit.clock.sample({ now: noon, nonce: "n-1", sig: "good" }, "n-1");
    await vi.advanceTimersByTimeAsync(5000);
    expect(throwing.kit.clock.source()).toBe("device");
    expect(throwing.state.guard.failures).toBe(0);

    const stalled = fakeSeams();
    stalled.seams.verify = () => new Promise(() => undefined);
    const stalling = hosted(stalled, { timeKey });
    stalling.kit.clock.sample({ now: noon, nonce: "n-1", sig: "good" }, "n-1");
    await vi.advanceTimersByTimeAsync(4999);
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(stalling.kit.clock.source()).toBe("device");
    expect(stalling.emitted).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });

  // Bug: the clock goes quiet with the analytics switch, though §17 says the switch does not touch it.
  it("clock: a sample is taken with consent off and with collection off", async () => {
    const fake = fakeSeams();
    signing(fake);
    const { kit, state, emitted } = hosted(fake, { timeKey });
    state.core.consent = false;
    state.core.on = false;
    state.transport.control = { ...state.transport.control, collect: false };

    kit.clock.sample({ now: noon, nonce: "n-1", sig: "good" }, "n-1");
    await drain();

    expect(kit.clock.source()).toBe("server");
    expect(emitted).toHaveLength(1);
  });

  // Bug: a later answer with a newer time is ignored, or the time of a wrong nonce replaces a good one.
  it("clock: a newer verified sample replaces the old one and emits once more", async () => {
    const fake = fakeSeams();
    signing(fake);
    const { kit, emitted } = hosted(fake, { timeKey });
    kit.clock.sample({ now: noon, nonce: "n-1", sig: "good" }, "n-1");
    await drain();
    fake.clock.ticks += 2000;
    kit.clock.sample({ now: noon + 60_000, nonce: "n-2", sig: "good" }, "n-2");
    await drain();
    kit.clock.sample({ now: noon + 90_000, nonce: "n-9", sig: "good" }, "n-3");
    await drain();

    expect(kit.clock.now()).toBe(noon + 60_000);
    expect(emitted.map(event => event.payload)).toEqual([
      { now: noon, source: "server" },
      { now: noon + 60_000, source: "server" }
    ]);
  });

  // Bug: the ingest answer's time is checked against a nonce the server never saw.
  it("clock: the time of an ingest answer is checked against the packet id", async () => {
    const fake = fakeSeams();
    const asked = signing(fake);
    fake.reply = signedReply("good");
    const { kit, state, emitted } = hosted(fake, { timeKey });
    kit.records.track({ name: "offer.shown", fields: { offer: "starter", where: "other" } });
    kit.transport.flush();
    kit.transport.rest();
    await drain();

    const packet = nonceOf(fake.requests[0] as Request);
    expect(packet).toMatch(/^p-/);
    expect(asked.map(question => question.text)).toEqual([`mm.${packet}.${noon}`]);
    expect(state.clock.clock?.source).toBe("server");
    expect(emitted).toHaveLength(1);
  });

  // Bug: an ingest answer whose time is for another packet, or has none, sets the clock.
  it("clock: an ingest answer with another nonce, a broken time or no time is no sample", async () => {
    for (const time of [
      { now: noon, nonce: "p-other", sig: "good" },
      { now: "noon", nonce: "p-1", sig: "good" },
      { now: noon, nonce: 7, sig: "good" },
      "soon",
      undefined
    ]) {
      const fake = fakeSeams();
      const asked = signing(fake);
      fake.reply = () => accepted(time === undefined ? { time: undefined } : { time });
      const { kit, state } = hosted(fake, { timeKey });
      kit.records.track({ name: "offer.shown", fields: { offer: "starter", where: "other" } });
      kit.transport.flush();
      kit.transport.rest();
      await drain();

      expect(fake.requests).toHaveLength(1);
      expect(state.clock.clock).toBeUndefined();
      expect(asked).toHaveLength(0);
    }
  });

  // Bug: the time endpoint is asked before the first rest, on every rest, or beside a packet.
  it("clock: the time endpoint is asked once, after the first rest, when no packet went", async () => {
    const fake = fakeSeams();
    signing(fake);
    fake.reply = signedReply("good");
    const { kit, state, emitted } = hosted(fake, { timeKey });

    kit.clock.ask();
    expect(fake.requests).toHaveLength(0);
    kit.transport.rest();
    kit.clock.ask();
    kit.clock.ask();
    await drain();

    expect(fake.requests).toHaveLength(1);
    const [request] = fake.requests;
    expect(request?.method).toBe("GET");
    expect(request?.body).toBe("");
    expect(request?.url).toMatch(/^https:\/\/analytics\.test\/v1\/time\/mm\?nonce=[\w-]{1,64}$/);
    expect(state.clock.clock?.serverNow).toBe(noon);
    expect(emitted).toHaveLength(1);

    kit.clock.ask();
    await drain();
    expect(fake.requests).toHaveLength(1);
  });

  // Bug: a game without a time key asks the time endpoint at every start, though no answer can
  // ever be checked: a request wasted per start.
  it("clock: no time request without a timeKey, one with it", async () => {
    const fake = fakeSeams();
    fake.reply = signedReply("good");
    const keyless = hosted(fake, { timeKey: "" });
    keyless.kit.transport.rest();
    keyless.kit.clock.ask();
    await drain();
    expect(fake.requests.filter(request => request.method === "GET")).toHaveLength(0);
    expect(keyless.state.clock.timeAsked).toBe(false);

    const keyed = hosted(fake, { timeKey });
    keyed.kit.transport.rest();
    keyed.kit.clock.ask();
    await drain();
    expect(fake.requests.filter(request => request.method === "GET")).toHaveLength(1);
  });

  // Bug: a start with a packet on its way asks the time endpoint too, though its answer carries time.
  it("clock: no time request while a packet is on its way", async () => {
    const fake = fakeSeams();
    signing(fake);
    fake.reply = signedReply("good");
    const { kit, state } = hosted(fake, { timeKey });
    kit.records.track({ name: "offer.shown", fields: { offer: "starter", where: "other" } });
    kit.transport.flush();
    kit.transport.rest();
    kit.clock.ask();
    await drain();

    expect(fake.requests.map(request => request.method)).toEqual(["POST"]);
    expect(state.clock.clock?.source).toBe("server");
  });

  // Bug: a start whose packet gave no usable time stays on the device clock though one ask would fix it.
  it("clock: a start whose answer carried no time asks once", async () => {
    const fake = fakeSeams();
    signing(fake);
    fake.reply = request =>
      request.method === "GET" ? signedReply("good")(request) : accepted({ time: undefined });
    const { kit, state } = hosted(fake, { timeKey });
    kit.records.track({ name: "offer.shown", fields: { offer: "starter", where: "other" } });
    kit.transport.flush();
    kit.transport.rest();
    await drain();
    kit.clock.ask();
    kit.clock.ask();
    await drain();

    expect(fake.requests.map(request => request.method)).toEqual(["POST", "GET"]);
    expect(state.clock.clock?.source).toBe("server");
  });

  // Bug: a refused, broken or silent time endpoint throws, retries or leaves a sample behind.
  it("clock: a 429, a 503, junk, a network error and a stall are no sample and no second request", async () => {
    vi.useFakeTimers();
    const replies: Reply[] = [
      { status: 429, text: "{}" },
      { status: 503, text: "" },
      { status: 200, text: "not json" },
      { status: 200, text: JSON.stringify({ now: noon }) },
      "reject",
      "stall"
    ];
    for (const reply of replies) {
      const fake = fakeSeams();
      const asked = signing(fake);
      fake.reply = () => reply;
      const { kit, state, emitted } = hosted(fake, { timeKey });
      kit.transport.rest();
      kit.clock.ask();
      await vi.advanceTimersByTimeAsync(5000);
      kit.clock.ask();
      await vi.advanceTimersByTimeAsync(5000);

      expect(fake.requests).toHaveLength(1);
      expect(state.clock.clock).toBeUndefined();
      expect(emitted).toEqual([]);
      expect(asked).toHaveLength(0);
      expect(state.guard.failures).toBe(0);
    }
  });

  // Bug: after the fuse the clock still runs, or a throwing seam blows the clock into the game.
  it("clock: after the fuse nothing is sampled and nothing is asked", async () => {
    const fake = fakeSeams();
    signing(fake);
    const { kit, state } = hosted(fake, { timeKey });
    state.guard.failures = 3;
    kit.transport.rest();
    kit.clock.ask();
    kit.clock.sample({ now: noon, nonce: "n-1", sig: "good" }, "n-1");
    await drain();

    expect(fake.requests).toHaveLength(0);
    expect(state.clock.clock).toBeUndefined();
  });
});

/**
 * A P-256 pair and a signature over a text, as the server makes them.
 *
 * @param text - The text to sign.
 * @returns The public key in two forms and the raw signature.
 */
async function realPair(text: string) {
  const pair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
    "sign",
    "verify"
  ])) as CryptoKeyPair;
  const raw = new Uint8Array((await crypto.subtle.exportKey("raw", pair.publicKey)) as ArrayBuffer);
  const spki = new Uint8Array(
    (await crypto.subtle.exportKey("spki", pair.publicKey)) as ArrayBuffer
  );
  const signature = new Uint8Array(
    await crypto.subtle.sign(
      { name: "ECDSA", hash: "SHA-256" },
      pair.privateKey,
      Uint8Array.from(utf8(text))
    )
  );
  return {
    raw: base64url(raw),
    spki: btoa(String.fromCodePoint(...spki)),
    signature: base64url(signature)
  };
}

describe("clock: the default signature check", () => {
  // Bug: the key `project:create` prints (SPKI, base64) or the raw key never verifies a real signature.
  it("accepts the raw base64url key and the SPKI base64 key, and refuses another text or key", async () => {
    const text = `mm.n-1.${noon}`;
    const { raw, spki, signature } = await realPair(text);
    const other = await realPair(text);

    await expect(realSeams.verify(raw, text, signature)).resolves.toBe(true);
    await expect(realSeams.verify(spki, text, signature)).resolves.toBe(true);
    await expect(realSeams.verify(raw, `${text}0`, signature)).resolves.toBe(false);
    await expect(realSeams.verify(other.raw, text, signature)).resolves.toBe(false);
    await expect(realSeams.verify("***", text, signature)).resolves.toBe(false);
    await expect(realSeams.verify(raw, text, "***")).resolves.toBe(false);
  });
});
